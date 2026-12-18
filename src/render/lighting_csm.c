/* Cascaded shadow maps for the sun (cartwheel/lighting.h), three.js r187's
 * CSMShadowNode (examples/jsm/csm/CSMShadowNode.js, CSMFrustum.js) on the
 * engine's side: the practical split, each cascade's slice of the view
 * fitted with r187's bounding width and texel snapping, the cascades rendered
 * with three.c's caster programs (t3_renderer_render_depth_to) into the
 * quarters of one depth atlas, and the values the "csm" shading part reads
 * (src/render/extensions/csm_part.mjs).
 *
 * A cascade is re-rendered only when its light matrix, filter reach or a shadow caster
 * changed (r187 renders them every frame; the image is the same). */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/gl.h"
#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/math.h"
#include "cartwheel/profile.h"
#include "lighting_internal.h"
#include "quality_internal.h"
#include "render/ext_slots.h"
#if CW_WGPU
#include "pipeline_wgpu.h"
#include "platform/wgpu.h"
#endif

#define LIGHT_MARGIN 200.0f /* r187 CSMShadowNode lightMargin */

struct cw__csm {
  int size, count;            /* one cascade's texels, cascades in use */
  bool fade;
  unsigned gl_tex, gl_fbo;    /* GL: the atlas and its depth-only FBO */
#if CW_WGPU
  WGPUTexture wg_tex;
  WGPUTextureView wg_view;
#endif
  t3_texture *tex;            /* the atlas for three.c (adopted) */
  t3_camera *cam;             /* the cascade's orthographic camera */
  t3_camera *cams[4];         /* each cascade's own (their maps drawn in one call: t3_renderer_render_depth_views) */
  float mats[4][16];          /* world -> atlas uv (before r187's y flip) and depth */
  float ranges[8];
  float near, far, penumbra, filter_samples;
  bool fitted;                /* texel[] holds a fit */
  float texel[4];             /* each cascade's texel, world units (the VisibilityManager's shadow_lod LIGHT) */
  float dir[4], color[4], bias[4];
  float wdir[3]; /* the direction to the sun in world space (a capture's camera turns it into its view space) */
  uint64_t key[4], ckey[4]; /* each cascade's matrix key and the casters' key it was drawn with */
  bool valid[4], ckey_ok[4]; /* (ckey_ok: the casters were keyed the frame it was drawn) */
  int rendered;
  uint64_t grid_key[4]; /* rotation, resolution, projection and casters, excluding translation */
  uint32_t grid_epoch[4];
  /* the shadow casters' key, once a frame (split screen fits the cascades once a
   * view; the casters are the same for every view) */
  uint64_t casters, casters_frame;
  const void *casters_pipe;
};

static void cmd_csm_test(int argc, const char **argv, cw_reply *r);
/* Per cascade: grid origin in texels, size, generation, light-space depth,
 * redraw. Optional diagnostics for the offline virtual page study. */
static float grid_dbg[4 * 6];
static uint32_t total_rendered_dbg; /* all sun cascades rendered since process start */
static int32_t rendered_dbg; /* cascades redrawn in the last fit, including zero on cache hits */
static int32_t culled_dbg; /* the last frame's cascades drawn with their casters culled to the read box */
static int32_t caster_draws_dbg; /* and the draws of their casters */
static uint32_t caster_walks_dbg; /* (cw.csm.caster_walks: the frames the casters were walked for their key) */
/* the redrawn cascades in one call (t3_renderer_render_depth_views, three.c 0.187.32); CW_TEST_CSM_VIEWS=0: a call
 * each, as before (the timing's A) */
static bool views_on(void) {
#ifdef T3_RENDER_DEPTH_VIEWS
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_CSM_VIEWS"); v = !(e && !strcmp(e, "0")); }
  return v;
#else
  return false;
#endif
}
cw__csm *cw__csm_new(void) {
  static bool cmd;
  if (!cmd) {
    cmd = true;
    cw_debug_f32_array("cw.csm.grid", grid_dbg, 24);
    cw_debug_u32("cw.csm.total_rendered", &total_rendered_dbg);
    cw_debug_i32("cw.csm.rendered", &rendered_dbg);
    cw_debug_i32("cw.csm.box_culled", &culled_dbg);
    cw_debug_i32("cw.csm.caster_draws", &caster_draws_dbg);
    cw_debug_u32("cw.csm.caster_walks", &caster_walks_dbg);
    cw_debug_command("csm_test", "csm_test [rect_clear|cull_square|clear_near|cull_shift 0|1 | off]: the sun's cascade test switches (timing A/B and gate controls): each cascade's quarter cleared by a draw, the casters culled by the cascade's whole square, the atlas cleared to the near depth, the cull box moved aside by its width", cmd_csm_test);
  }
  cw__csm *c = cw_calloc(1, sizeof *c, CW_MEM_RENDER);
  c->cam = t3_orthographic_camera_new(-1, 1, 1, -1, 0.5f, 500);
  for (int i = 0; i < 4; i++) c->cams[i] = t3_orthographic_camera_new(-1, 1, 1, -1, 0.5f, 500);
  return c;
}

static void free_maps(cw__csm *c) {
  if (c->tex) t3_release(c->tex);
  c->tex = NULL;
  if (c->gl_fbo) glDeleteFramebuffers(1, &c->gl_fbo);
  if (c->gl_tex) glDeleteTextures(1, &c->gl_tex);
  c->gl_fbo = c->gl_tex = 0;
#if CW_WGPU
  if (c->wg_view) wgpuTextureViewRelease(c->wg_view);
  if (c->wg_tex) wgpuTextureRelease(c->wg_tex);
  c->wg_view = NULL;
  c->wg_tex = NULL;
#endif
  memset(c->valid, 0, sizeof c->valid);
}

void cw__csm_free(cw__csm *c) {
  if (!c) return;
  free_maps(c);
  t3_release(c->cam);
  for (int i = 0; i < 4; i++) t3_release(c->cams[i]);
  cw_free(c);
}

int cw__csm_texels(const cw__csm *c, float *depth_end, float *texel) {
  if (!c || !c->count || !c->fitted) return 0;
  for (int i = 0; i < c->count; i++) {
    depth_end[i] = c->near + c->ranges[2 * i + 1] * (c->far - c->near);
    texel[i] = c->texel[i];
  }
  return c->count;
}

void cw__csm_stats(const cw__csm *c, cw__csm_info *out) {
  out->cascades = c->count;
  out->rendered = c->rendered;
  out->size = c->size;
}

/* the atlas: 2 x 2 cascades of size texels, a depth texture sampled with compare */
static bool make_maps(cw__csm *c, int size) {
  free_maps(c);
  int n = size * 2;
#if CW_WGPU
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
    WGPUTextureDescriptor d = { .label = CW_WGPU_SV("csm.atlas"),
                                .usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding,
                                .dimension = WGPUTextureDimension_2D, .size = { (uint32_t)n, (uint32_t)n, 1 },
                                .format = WGPUTextureFormat_Depth32Float, .mipLevelCount = 1, .sampleCount = 1 };
    c->wg_tex = wgpuDeviceCreateTexture(cw__wgpu_device(), &d);
    if (!c->wg_tex) return false;
    c->wg_view = wgpuTextureCreateView(c->wg_tex, NULL);
    /* (the wrapper does not own them: free_maps releases them after it) */
    c->tex = t3_texture_from_wgpu(c->wg_tex, c->wg_view, n, n, 1, false, false);
  } else
#endif
  {
    glGenTextures(1, &c->gl_tex);
    glBindTexture(GL_TEXTURE_2D, c->gl_tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_DEPTH_COMPONENT24, n, n, 0, GL_DEPTH_COMPONENT, GL_UNSIGNED_INT, NULL);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_COMPARE_MODE, GL_COMPARE_REF_TO_TEXTURE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_COMPARE_FUNC, GL_LEQUAL);
    glGenFramebuffers(1, &c->gl_fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, c->gl_fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, c->gl_tex, 0);
    GLenum none = GL_NONE;
    glDrawBuffers(1, &none);
    bool ok = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    if (!ok) return false;
    c->tex = t3_texture_from_gl(c->gl_tex, n, n, 1, false, false);
  }
  if (!c->tex) return false;
  /* a texture the GPU makes, as three.js's DepthTexture: sampled the way
   * three.c samples its own shadow maps */
  c->tex->gpu_made = true;
  c->tex->mag_filter = c->tex->min_filter = T3_LINEAR;
  c->size = size;
  return true;
}

#if CW_WGPU
/* A WebGPU render pass clears its whole attachment (loadOp), not a rect:
 * a shadow map tile is cleared by drawing the far depth over it instead
 * (one triangle, depth always written), so the other tiles keep theirs. */
static const char CLEAR_WGSL[] =
    "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n"
    "  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;\n"
    "  return vec4f(p, 1.0, 1.0);\n"
    "}\n"
    "@fragment fn fs() {}\n";

void cw__shadow_clear_rect_wgpu(void *view, int x, int y, int w, int h) {
  static WGPURenderPipeline pipe;
  if (!pipe) {
    WGPUShaderModule sm = cw__wgpu_shader("shadow.clear", CLEAR_WGSL);
    if (!sm) return;
    WGPUDepthStencilState ds = { .format = WGPUTextureFormat_Depth32Float, .depthWriteEnabled = WGPUOptionalBool_True,
                                 .depthCompare = WGPUCompareFunction_Always,
                                 .stencilFront = { .compare = WGPUCompareFunction_Always },
                                 .stencilBack = { .compare = WGPUCompareFunction_Always } };
    WGPUFragmentState fs = { .module = sm, .entryPoint = CW_WGPU_SV("fs") };
    WGPURenderPipelineDescriptor d = { .label = CW_WGPU_SV("shadow.clear"),
                                       .vertex = { .module = sm, .entryPoint = CW_WGPU_SV("vs") },
                                       .primitive = { .topology = WGPUPrimitiveTopology_TriangleList },
                                       .depthStencil = &ds, .multisample = { .count = 1, .mask = 0xffffffffu },
                                       .fragment = &fs };
    pipe = wgpuDeviceCreateRenderPipeline(cw__wgpu_device(), &d);
    wgpuShaderModuleRelease(sm);
    if (!pipe) return;
  }
  WGPURenderPassDepthStencilAttachment da = { .view = (WGPUTextureView)view, .depthLoadOp = WGPULoadOp_Load,
                                              .depthStoreOp = WGPUStoreOp_Store };
  WGPURenderPassDescriptor rp = { .label = CW_WGPU_SV("shadow.clear"), .depthStencilAttachment = &da };
  WGPURenderPassEncoder p = wgpuCommandEncoderBeginRenderPass(cw__pw_encoder(), &rp);
  wgpuRenderPassEncoderSetViewport(p, (float)x, (float)y, (float)w, (float)h, 0, 1);
  wgpuRenderPassEncoderSetScissorRect(p, (uint32_t)x, (uint32_t)y, (uint32_t)w, (uint32_t)h);
  wgpuRenderPassEncoderSetPipeline(p, pipe);
  wgpuRenderPassEncoderDraw(p, 3, 1, 0, 0);
  wgpuRenderPassEncoderEnd(p);
  wgpuRenderPassEncoderRelease(p);
}
#endif

/* CW_TEST_CSM_RECT_CLEAR=1: every cascade clears its own quarter by a draw, as before (the timing control);
 * CW_TEST_CSM_CLEAR_NEAR=1: the whole-atlas clear writes the near depth (the gate's control: no caster passes, the
 * picture loses its sunlight). Read each frame (cw_test_env); the debug command csm_test sets them in a running cart
 * (an A/B timing run on one cart: csm_test rect_clear 1, csm_test cull_square 1, csm_test off). */
static int test_cmd[4] = { -1, -1, -1, -1 }; /* rect_clear, cull_square, clear_near, cull_shift: -1 = the environment's */
static const char *const test_names[4] = { "rect_clear", "cull_square", "clear_near", "cull_shift" };
static bool test_flag(const char *name) {
  static const char *const envs[4] = { "CW_TEST_CSM_RECT_CLEAR", "CW_TEST_CSM_CULL_SQUARE", "CW_TEST_CSM_CLEAR_NEAR", "CW_TEST_CSM_CULL_SHIFT" };
  for (int k = 0; k < 4; k++)
    if (!strcmp(name, envs[k]) && test_cmd[k] >= 0) return test_cmd[k] != 0;
  const char *e = cw_test_env(name);
  return e && atoi(e);
}
static void cmd_csm_test(int argc, const char **argv, cw_reply *r) {
  if (argc == 2 && !strcmp(argv[1], "off")) for (int k = 0; k < 4; k++) test_cmd[k] = -1;
  else if (argc == 3) {
    int k = 0;
    while (k < 4 && strcmp(argv[1], test_names[k])) k++;
    if (k == 4) { cw_reply_error(r, "usage: csm_test rect_clear|cull_square|clear_near|cull_shift 0|1, or csm_test off"); return; }
    test_cmd[k] = atoi(argv[2]) != 0;
  } else if (argc != 1) { cw_reply_error(r, "usage: csm_test rect_clear|cull_square|clear_near|cull_shift 0|1, or csm_test off"); return; }
  cw_reply_printf(r, "{\"rect_clear\":%d,\"cull_square\":%d,\"clear_near\":%d,\"cull_shift\":%d}", test_cmd[0], test_cmd[1], test_cmd[2], test_cmd[3]);
}
/* CW_TEST_CSM_CULL_SQUARE=1: the casters culled by the cascade's whole square, as before (the timing control);
 * CW_TEST_CSM_CULL_SHIFT=1: the cull box moved aside by its own width (the gate's control: the casters the cascade is
 * read for are left out, so shadows go missing) */
#ifdef T3_EXTERNAL_TARGET_CULL_PROJECTION
static bool test_cull_square(void) { return test_flag("CW_TEST_CSM_CULL_SQUARE"); }
static bool test_cull_shift(void) { return test_flag("CW_TEST_CSM_CULL_SHIFT"); }
#endif
#if CW_WGPU
static bool test_rect_clear(void) { return test_flag("CW_TEST_CSM_RECT_CLEAR"); }
static float clear_all_depth(void);
/* the whole depth texture cleared to the far depth by a pass's clear load (no draw) */
static void shadow_clear_all_wgpu(void *view) {
  WGPURenderPassDepthStencilAttachment da = { .view = (WGPUTextureView)view, .depthLoadOp = WGPULoadOp_Clear,
                                              .depthStoreOp = WGPUStoreOp_Store, .depthClearValue = clear_all_depth() };
  WGPURenderPassDescriptor rp = { .label = CW_WGPU_SV("shadow.clear_all"), .depthStencilAttachment = &da };
  WGPURenderPassEncoder p = wgpuCommandEncoderBeginRenderPass(cw__pw_encoder(), &rp);
  wgpuRenderPassEncoderEnd(p);
  wgpuRenderPassEncoderRelease(p);
}
static float clear_all_depth(void) { return test_flag("CW_TEST_CSM_CLEAR_NEAR") ? 0.0f : 1.0f; }
#endif

/* ── r187 CSMFrustum / CSMShadowNode ────────────────────────────────── */

typedef struct frust { t3_vec3 n[4], f[4]; } frust;

static uint64_t mix64(uint64_t h, uint64_t v) {
  h ^= v + 0x9E3779B97F4A7C15ull + (h << 6) + (h >> 2);
  return h * 0xBF58476D1CE4E5B9ull;
}
static uint64_t mixf(uint64_t h, float f) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return mix64(h, u);
}

/* every shadow caster's state (r187 renders the cascades every frame; a
 * cascade is redrawn here when this or its matrix changed). A world matrix is keyed by three.c's count of its
 * recomputations (_world_version: every path that changes it moves it), a skeleton's by its bones'.
 * CW_TEST_CSM_KEY_FLOATS=1: the matrices' sixteen floats each, as before (the timing check's control);
 * CW_TEST_CSM_KEY_STALE=1: the casters' key never changes (gate csm-key's control: a moving caster's shadow freezes). */
static bool key_floats(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_CSM_KEY_FLOATS"); v = e && atoi(e); }
  return v;
}
static bool casts(const t3_object *o) {
  return (o->type == T3_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_SKINNED_MESH || o->type == T3_BATCHED_MESH) && o->cast_shadow;
}
static uint64_t caster_key(const t3_object *o, uint64_t h) {
  const t3_mesh *m = (const t3_mesh *)o;
  h = mix64(h, (uint64_t)(uintptr_t)o);
  if (o->type == T3_BATCHED_MESH) h = mix64(h, cw__batched_key((const t3_batched_mesh *)o));
  if (key_floats())
    for (int i = 0; i < 16; i++) h = mixf(h, o->matrix_world.e[i]);
  else
    h = mix64(h, o->_world_version);
  const t3_geometry *g = m->shadow_geometry ? m->shadow_geometry : m->geometry; /* (the geometry the maps draw) */
  if (g) h = mix64(mix64(h, (uint64_t)(uintptr_t)g), g->version);
  for (int i = 0; i < m->material_count; i++)
    if (m->materials[i]) h = mix64(h, cw__caster_material_key(m->materials[i]));
  if (o->type == T3_INSTANCED_MESH) {
    const t3_instanced_mesh *im = (const t3_instanced_mesh *)o;
    h = mix64(mix64(h, (uint64_t)im->count), im->instance_matrix ? im->instance_matrix->version : 0);
  }
  if (o->type == T3_SKINNED_MESH) {
    const t3_skinned_mesh *sm = (const t3_skinned_mesh *)o;
    if (sm->skeleton)
      for (int b = 0; b < sm->skeleton->bone_count; b++) {
        if (key_floats())
          for (int i = 0; i < 16; i++) h = mixf(h, sm->skeleton->bones[b]->matrix_world.e[i]);
        else
          h = mix64(mix64(h, (uint64_t)(uintptr_t)sm->skeleton->bones[b]), sm->skeleton->bones[b]->_world_version);
      }
  }
  for (int i = 0; i < m->morph_influence_count; i++) h = mixf(h, m->morph_influences[i]);
  return h;
}

/* Stabilized cascades keep a separate key for each shadow camera. Walk the
 * casters once, hashing rigid meshes only into maps their bounds touch.
 * Leaving a map changes its key just as entering does. Without a reliable
 * rigid sphere (e.g. skin, morph or instance) invalidate conservatively. */
static void map_keys(const t3_object *o, const t3_frustum *maps, uint64_t *keys, int n) {
  if (!o->visible) return;
  if (casts(o)) {
    const t3_mesh *m = (const t3_mesh *)o;
    t3_geometry *g = m->shadow_geometry ? m->shadow_geometry : m->geometry;
    bool bounded = o->type == T3_MESH && o->frustum_culled && !m->morph_influence_count && g && g->attributes[T3_ATTR_POSITION];
    t3_sphere sphere = { 0 };
    if (bounded) {
      if (!g->has_bounding_sphere) t3_geometry_compute_bounding_sphere(g);
      sphere.center = t3_vec3_apply_mat4(g->bounding_sphere.center, &o->matrix_world);
      sphere.radius = g->bounding_sphere.radius * t3_mat4_max_scale_on_axis(&o->matrix_world);
      bounded = g->has_bounding_sphere && sphere.radius >= 0;
    }
    uint64_t key = caster_key(o, 1469598103934665603ull);
    for (int i = 0; i < n; i++)
      if (!bounded || t3_frustum_intersects_sphere(&maps[i], sphere)) keys[i] = mix64(keys[i], key);
  }
  for (int i = 0; i < o->child_count; i++) map_keys(o->children[i], maps, keys, n);
}

static uint64_t casters_key(const t3_object *o, uint64_t h) {
  if (!o->visible) return h;
  if (casts(o)) h = caster_key(o, h);
  for (int i = 0; i < o->child_count; i++) h = casters_key(o->children[i], h);
  return h;
}

/* Matrix4.lookAt(eye, target, up) as three.js builds it (rotation only):
 * z = eye - target, x = up x z, y = z x x */
static void look_rotation(t3_mat4 *m, t3_vec3 eye, t3_vec3 target, t3_vec3 up) {
  t3_vec3 z = t3_vec3_sub(eye, target);
  if (t3_vec3_length_sq(z) == 0) z.z = 1;
  z = t3_vec3_normalize(z);
  t3_vec3 x = t3_vec3_cross(up, z);
  if (t3_vec3_length_sq(x) == 0) {
    if (fabsf(up.z) == 1) z.x += 0.0001f;
    else z.z += 0.0001f;
    z = t3_vec3_normalize(z);
    x = t3_vec3_cross(up, z);
  }
  x = t3_vec3_normalize(x);
  t3_vec3 y = t3_vec3_cross(z, x);
  float e[16] = { x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, 0, 0, 0, 1 };
  memcpy(m->e, e, sizeof e);
}

static t3_vec3 lerp3(t3_vec3 a, t3_vec3 b, float t) { return t3_vec3_add(a, t3_vec3_scale(t3_vec3_sub(b, a), t)); }

bool cw__csm_update(cw__csm *c, cw_pass_ctx *ctx, t3_light *sun, const cw__csm_cfg *cfg) {
  CW_PROFILE_SCOPE("lighting.csm");
  rendered_dbg = c->rendered = 0;
  int boxes = 0;
  unsigned draws = 0;
  int n = CW_CLAMP(cfg->cascades, 1, 4);
  int size = CW_CLAMP(cfg->size, 64, 8192);
  if (!c->tex || c->size != size)
    if (!make_maps(c, size)) {
      cw_error("lighting: a %dx%d depth texture for the sun's cascades cannot be made here", size * 2, size * 2);
      free_maps(c);
      return false;
    }
  if (n != c->count || cfg->fade != c->fade) memset(c->valid, 0, sizeof c->valid);
  c->count = n;
  c->fade = cfg->fade;
  t3_camera *cam = ctx->camera;
  const t3_light_shadow *ls = sun->shadow;
  /* r187 _getBreaks, practical (lambda 0.5) over [near, min(far, maxFar)] */
  /* (no distance: the camera's far, shortened as the Shadows setting shortens a distance, cartwheel/quality.h) */
  float near = cam->near, far = cfg->distance > 0 ? CW_MIN(cam->far, cfg->distance) : cam->far * CW_MIN(1.0f, cw__quality_shadow_distance());
  if (far <= near * 1.01f) far = near * 2;
  float breaks[4];
  for (int i = 1; i < n; i++) {
    float u = (near + (far - near) * (float)i / (float)n) / far;
    float l = (near * cw_pow(far / near, (float)i / (float)n)) / far;
    breaks[i - 1] = u + (l - u) * 0.5f;
  }
  breaks[n - 1] = 1;
  for (int i = 0; i < 4; i++) {
    c->ranges[2 * i] = i < n ? (i ? breaks[i - 1] : 0) : 2;
    c->ranges[2 * i + 1] = i < n ? breaks[i] : 2;
  }
  c->near = near;
  c->far = far;
  /* r187 CSMFrustum.setFromProjectionMatrix (WebGL clip z -1 .. 1: three.c's
   * matrices), the far corners pulled in to maxFar */
  t3_mat4 ip;
  t3_mat4_invert(&ip, &ctx->proj);
  bool ortho = ctx->proj.e[11] == 0;
  frust main;
  static const float cx[4] = { 1, 1, -1, -1 }, cy[4] = { 1, -1, -1, 1 };
  for (int k = 0; k < 4; k++) {
    main.n[k] = t3_vec3_apply_mat4((t3_vec3){ cx[k], cy[k], -1 }, &ip);
    t3_vec3 f = t3_vec3_apply_mat4((t3_vec3){ cx[k], cy[k], 1 }, &ip);
    float s = CW_MIN(far / fabsf(f.z), 1.0f);
    if (ortho) f.z *= s;
    else f = t3_vec3_scale(f, s);
    main.f[k] = f;
  }
  /* split */
  frust fr[4];
  float fn = main.n[0].z, ff = main.f[0].z;
  for (int i = 0; i < n; i++) {
    float a0 = i == 0 ? 0 : (breaks[i - 1] * ff - fn) / (ff - fn);
    float a1 = i == n - 1 ? 1 : (breaks[i] * ff - fn) / (ff - fn);
    for (int k = 0; k < 4; k++) {
      fr[i].n[k] = i == 0 ? main.n[k] : lerp3(main.n[k], main.f[k], a0);
      fr[i].f[k] = i == n - 1 ? main.f[k] : lerp3(main.n[k], main.f[k], a1);
    }
  }
  /* the light: where it shines, its orientation (r187 _lightOrientationMatrix) */
  t3_vec3 lp = t3_mat4_get_position(&sun->base.matrix_world);
  t3_vec3 tp = sun->target ? t3_mat4_get_position(&sun->target->matrix_world) : t3_vec3_add(lp, (t3_vec3){ 0, -1, 0 });
  t3_vec3 ldir = t3_vec3_normalize(t3_vec3_sub(tp, lp));
  t3_mat4 orient, orient_inv, cam_to_light;
  look_rotation(&orient, lp, tp, (t3_vec3){ 0, 1, 0 });
  t3_mat4_invert(&orient_inv, &orient);
  t3_mat4_multiply(&cam_to_light, &orient_inv, &cam->base.matrix_world);
  float bias = ls ? ls->bias : 0, nbias = ls ? ls->normal_bias : 0;
  float snear = ls && ls->camera ? ls->camera->near : 0.5f, sfar = ls && ls->camera ? ls->camera->far : 500;
  /* the casters' key, walked once a frame and only when a cascade's matrix held still (a cascade that moved is redrawn
   * whatever its casters did: with the view moving every cascade usually does, and the walk of a city's casters is
   * skipped) */
  bool ck_now = c->casters_frame == ctx->frame + 1 && c->casters_pipe == ctx->pipeline;
  bool webgpu = cw_gpu_backend() == CW_GPU_WEBGPU;
  /* two rounds: the first finds which cascades are redrawn (their light matrix or a caster changed), the second draws
   * them. On WebGPU a pass clears its whole attachment, so a cascade redrawn alone clears its quarter by drawing the far
   * depth over it (cw__shadow_clear_rect_wgpu), a full-quarter depth write that costs as much as a small cascade and
   * leaves the quarter uncompressed; when every cascade in use is redrawn (the usual case: the view or a caster
   * moved), one pass clears the whole atlas instead (a clear load, which the GPU does without writing every texel). */
  bool redraw[4] = { false, false, false, false };
  int redraws = 0;
  bool clear_all = false;
  /* the cascades redrawn, drawn in one call after the loop (the scene walked once for its casters) */
  t3_camera *vcam[4];
  t3_external_target vet[4];
  float vcull[4][16];
  int nv = 0;
  bool views = views_on();
  bool force = cfg->snap && test_flag("CW_TEST_CSM_FORCE_REDRAW");
  bool trace_grid = cfg->snap && test_flag("CW_CSM_PAGES");
  memset(grid_dbg, 0, sizeof grid_dbg);
  t3_frustum maps[4];
  uint64_t keys[4] = { 0 };
  for (int round = 0; round < 2; round++) {
  if (round == 1) {
    if (cfg->snap && !force) {
      map_keys(&ctx->scene3d->base, maps, keys, n);
      caster_walks_dbg++;
      for (int i = 0; i < n; i++)
        if (!redraw[i] && (!c->ckey_ok[i] || c->ckey[i] != keys[i])) redraw[i] = true, redraws++;
    }
    if (trace_grid) {
      for (int i = 0; i < n; i++) {
        uint64_t g = mixf(mixf(mixf(keys[i], snear), sfar), c->texel[i]);
        for (int k = 0; k < 3; k++) g = mixf(g, orient.e[8 + k]);
        if (!c->valid[i] || c->grid_key[i] != g) c->grid_epoch[i]++;
        c->grid_key[i] = g;
        grid_dbg[i * 6 + 3] = (float)c->grid_epoch[i];
        grid_dbg[i * 6 + 5] = (float)redraw[i];
      }
    }
    if (!redraws) break;
#if CW_WGPU
    clear_all = webgpu && redraws == n && !test_rect_clear();
    if (clear_all) shadow_clear_all_wgpu(c->wg_view);
#endif
  }
  for (int i = 0; i < n; i++) {
    /* r187 _updateShadowBounds: the slice's longest diagonal, widened by the fade margin */
    t3_vec3 p1 = fr[i].f[0];
    t3_vec3 p2 = t3_vec3_distance(p1, fr[i].f[2]) > t3_vec3_distance(p1, fr[i].n[2]) ? fr[i].f[2] : fr[i].n[2];
    float width = t3_vec3_distance(p1, p2);
    if (c->fade) {
      float fmax = CW_MAX(cam->far, cfg->distance > 0 ? cfg->distance : cam->far);
      float lin = fr[i].f[0].z / (fmax - near);
      width += 0.25f * lin * lin * (fmax - near);
    }
    /* Leave half a grid cell on both sides for rounding the centre. This
     * keeps the slice inside the map even at the coarsest setting. */
    if (cfg->snap) width *= (float)size / (float)(size - cfg->snap);
    float half = width / 2, texel = width / (float)size;
    c->texel[i] = texel;
    c->fitted = true;
    /* r187 updateBefore: the slice's box in light space, its centre snapped to texels */
    float mn[3] = { 1e30f, 1e30f, 1e30f }, mx[3] = { -1e30f, -1e30f, -1e30f };
    for (int k = 0; k < 8; k++) {
      t3_vec3 v = t3_vec3_apply_mat4(k < 4 ? fr[i].n[k] : fr[i].f[k - 4], &cam_to_light);
      float a[3] = { v.x, v.y, v.z };
      for (int q = 0; q < 3; q++) mn[q] = CW_MIN(mn[q], a[q]), mx[q] = CW_MAX(mx[q], a[q]);
    }
    t3_vec3 ctr = { (mn[0] + mx[0]) * 0.5f, (mn[1] + mx[1]) * 0.5f, mx[2] + LIGHT_MARGIN };
    if (cfg->snap) {
      float cell = texel * (float)cfg->snap;
      ctr.x = floorf(ctr.x / cell + 0.5f) * cell;
      ctr.y = floorf(ctr.y / cell + 0.5f) * cell;
      /* Move back only if the far plane still covers the slice. */
      float dz = CW_MAX(cell, cfg->depth_snap);
      float z = ceilf(ctr.z / dz) * dz;
      if (z - mn[2] + fabsf(nbias) + texel < sfar) ctr.z = z;
    } else {
      ctr.x = floorf(ctr.x / texel) * texel;
      ctr.y = floorf(ctr.y / texel) * texel;
    }
    t3_vec3 lctr = ctr; /* (in light space: the cascade camera's view is light space less this) */
    (void)lctr;
    ctr = t3_vec3_apply_mat4(ctr, &orient);
    /* the cascade's camera at ctr looking along the light */
    t3_camera *oc = views ? c->cams[i] : c->cam;
    oc->left = -half, oc->right = half, oc->top = half, oc->bottom = -half;
    oc->near = snear, oc->far = sfar, oc->zoom = 1;
    t3_camera_update_projection_matrix(oc);
    oc->base.position = ctr;
    oc->base.up = (t3_vec3){ 0, 1, 0 };
    /* Reuse the light basis so rounding a distant eye + direction never
     * rotates the map when a grid boundary is crossed. */
    if (cfg->snap) t3_object_set_quaternion(oc, t3_quat_from_rotation_matrix(&orient));
    else t3_object_look_at(oc, ctr.x + ldir.x, ctr.y + ldir.y, ctr.z + ldir.z);
    t3_object_update_matrix_world(oc, false);
    /* LightShadow.updateMatrices: bias * projection * view; then the quarter
     * (before the y flip) and r187's per-cascade bias, bias * (i + 1) */
    t3_mat4 b = { { 0.5f, 0, 0, 0, 0, 0.5f, 0, 0, 0, 0, 0.5f, 0, 0.5f, 0.5f, 0.5f, 1 } }, t, m;
    t3_mat4 qm = { { 0.5f, 0, 0, 0, 0, 0.5f, 0, 0, 0, 0, 1, 0, (float)(i & 1) * 0.5f, (float)(1 - (i >> 1)) * 0.5f,
                     bias * (float)(i + 1), 1 } };
    t3_mat4_multiply(&t, &b, &oc->projection_matrix);
    t3_mat4_multiply(&m, &t, &oc->matrix_world_inverse);
    t3_mat4_multiply(&t, &qm, &m);
    memcpy(c->mats[i], t.e, sizeof c->mats[i]);
    uint64_t key = 1469598103934665603ull;
    for (int k = 0; k < 16; k++) key = mixf(key, t.e[k]);
    /* The caster volume extends beyond the receiver by the normal bias
     * and PCF footprint. Widening either can bring omitted casters into
     * range even when the camera, light and objects all stay still. */
    key = mixf(key, nbias);
    key = mixf(key, ls ? ls->radius : 1);
    key = mix64(key, (uint64_t)cfg->snap);
    if (round == 0) {
      bool same = !force && c->valid[i] && c->key[i] == key;
      if (cfg->snap) {
        t3_mat4 vp;
        t3_mat4_multiply(&vp, &oc->projection_matrix, &oc->matrix_world_inverse);
        t3_frustum_from_matrix(&maps[i], &vp);
        if (trace_grid) {
          float *g = grid_dbg + i * 6;
          g[0] = roundf(lctr.x / texel) - (float)size * 0.5f;
          g[1] = roundf(lctr.y / texel) - (float)size * 0.5f;
          g[2] = (float)size;
          g[4] = lctr.z;
        }
        redraw[i] = !same;
        redraws += redraw[i];
        continue;
      }
      if (same && !ck_now) {
        c->casters = cw_test_env("CW_TEST_CSM_KEY_STALE") ? 1 : casters_key(&ctx->scene3d->base, 1469598103934665603ull);
        c->casters_frame = ctx->frame + 1;
        c->casters_pipe = ctx->pipeline;
        ck_now = true;
        caster_walks_dbg++;
      }
      redraw[i] = !(same && c->ckey_ok[i] && c->ckey[i] == c->casters);
      redraws += redraw[i];
      continue;
    }
    if (!redraw[i]) continue;
    /* render the cascade into its quarter (GL counts rows from the bottom,
     * and three.c flips a GPU-made texture there; WebGPU from the top) */
    int row = i >> 1;
    t3_external_target et = { 0 };
    et.x = (i & 1) * size;
    et.y = (webgpu ? row : 1 - row) * size;
    et.w = et.h = size;
    et.samples = 1;
    et.clear_depth = 1;
    et.load_depth = false; /* GL clears the scissored rect */
#if CW_WGPU
    if (webgpu) {
      et.depth = (uintptr_t)c->wg_view;
      et.depth_format = WGPUTextureFormat_Depth32Float;
      /* recorded on the frame's encoder, ahead of the scene pass that samples it;
       * the quarter cleared by a draw (a cleared pass would clear the others too) */
      if (!clear_all) cw__shadow_clear_rect_wgpu(c->wg_view, et.x, et.y, et.w, et.h);
      t3_renderer_set_external_encoder(ctx->renderer, (uintptr_t)cw__pw_encoder());
      et.load_depth = true;
    }
#endif
    if (!webgpu) et.color = c->gl_fbo;
#ifdef T3_EXTERNAL_TARGET_CULL_PROJECTION
    /* the casters culled to the part of the map the csm part reads: the light-space box of the view between the
     * nearest and farthest depth this cascade is sampled at (its range widened by r187's fade margin), grown by the
     * normal bias and the filter's reach, from the light down to the farthest of those points. The map is drawn
     * through the cascade's own camera as before; a caster wholly outside the box can put no shadow where the
     * cascade is read (its shadow falls along the light, at the same light-space x and y). */
    float *cull = vcull[nv];
    /* With a stabilized fit the camera may rotate inside the same cell.
     * Cache the entire square so newly exposed receivers see their casters. */
    if (!cfg->snap && !test_cull_square()) {
      float r0 = c->ranges[2 * i], r1 = c->ranges[2 * i + 1];
      float l0 = r0, l1 = r1;
      if (c->fade) {
        if (i > 0) l0 = r0 - 0.125f * r0 * r0;
        if (i < n - 1) l1 = r1 + 0.125f * r1 * r1;
      }
      float d0 = near + CW_MAX(l0, 0.0f) * (far - near), d1 = near + CW_MIN(l1, 1.0f) * (far - near);
      float bmn[3] = { 1e30f, 1e30f, 1e30f }, bmx[3] = { -1e30f, -1e30f, -1e30f };
      for (int k = 0; k < 8; k++) {
        float d = k < 4 ? d0 : d1;
        float a = (-d - fn) / (ff - fn);
        t3_vec3 v = t3_vec3_apply_mat4(lerp3(main.n[k & 3], main.f[k & 3], CW_CLAMP(a, 0.0f, 1.0f)), &cam_to_light);
        float q[3] = { v.x, v.y, v.z };
        for (int j = 0; j < 3; j++) bmn[j] = CW_MIN(bmn[j], q[j]), bmx[j] = CW_MAX(bmx[j], q[j]);
      }
      float pad = nbias + ((ls ? ls->radius : 1) + 2) * texel + 0.01f * width;
      float l = CW_MAX(bmn[0] - lctr.x - pad, -half), rr = CW_MIN(bmx[0] - lctr.x + pad, half);
      float b = CW_MAX(bmn[1] - lctr.y - pad, -half), t = CW_MIN(bmx[1] - lctr.y + pad, half);
      float fz = CW_MIN(sfar, lctr.z - bmn[2] + pad);
      if (test_cull_shift()) {
        float w = rr - l;
        l += w, rr += w;
      }
      if (l < rr && b < t && fz > snear) {
        t3_mat4 cp;
        t3_mat4_make_orthographic(&cp, l, rr, t, b, snear, fz);
        memcpy(cull, cp.e, sizeof vcull[0]);
        et.cull_projection = cull;
        boxes++;
      }
    }
#endif
    if (views) {
      vcam[nv] = oc, vet[nv] = et;
      nv++;
    } else {
      unsigned calls0 = t3_renderer_info(ctx->renderer)->calls;
      cw__render_shadow_depth(ctx->renderer, ctx->scene3d, oc, &et);
      draws += t3_renderer_info(ctx->renderer)->calls - calls0;
    }
    c->key[i] = key;
    /* The ordinary fit walks casters only when at least one matrix held
     * still. Stabilized maps have individual keys on every update. */
    c->ckey[i] = cfg->snap ? keys[i] : c->casters;
    c->ckey_ok[i] = cfg->snap ? !force : ck_now;
    /* (not kept from the renderer's first frame: three.c's GL depth pass filled no
     * camera for casters drawn before its first scene render, so the map was
     * empty; the next frame draws it again) */
    c->valid[i] = ctx->frame > 0;
    c->rendered++;
  }
  }
  if (nv) {
    unsigned calls0 = t3_renderer_info(ctx->renderer)->calls;
    cw__render_shadow_depth_views(ctx->renderer, ctx->scene3d, vcam, vet, nv);
    draws += t3_renderer_info(ctx->renderer)->calls - calls0;
  }
  total_rendered_dbg += (uint32_t)c->rendered;
  rendered_dbg = c->rendered;
  if (c->rendered) culled_dbg = boxes, caster_draws_dbg = (int32_t)draws;
  if (!webgpu) {
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    t3_renderer_reset_bindings(ctx->renderer);
  }
  /* the light as the part shades it: r187 lightTargetDirection (to the
   * light, view space), colour x intensity, shadow intensity */
  t3_vec3 d = t3_vec3_normalize(t3_vec3_transform_direction(t3_vec3_sub(lp, tp), &ctx->view));
  c->dir[0] = d.x, c->dir[1] = d.y, c->dir[2] = d.z, c->dir[3] = ls ? ls->intensity : 1;
  {
    t3_vec3 wd = t3_vec3_normalize(t3_vec3_sub(lp, tp));
    c->wdir[0] = wd.x, c->wdir[1] = wd.y, c->wdir[2] = wd.z;
  }
  c->color[0] = sun->color.r * sun->intensity, c->color[1] = sun->color.g * sun->intensity;
  c->color[2] = sun->color.b * sun->intensity, c->color[3] = (float)n;
  c->filter_samples = (float)cfg->filter_samples;
  c->penumbra = cfg->light_slope * CW_MAX(0, sfar - snear);
  float radius = ls ? ls->radius : 1;
  c->bias[0] = 0, c->bias[1] = nbias, c->bias[2] = 1.0f / (float)(size * 2), c->bias[3] = radius;
  return true;
}

void cw__csm_fill_draw(cw__csm *c, t3_extension_ctx *x) {
  (void)c;
  const t3_object *o = t3_extension_object(x);
  float rec = o && o->receive_shadow ? 1.0f : 0.0f;
  cw_ext_uniform(x, "csmReceive", &rec, 1);
}
void cw__csm_fill(cw__csm *c, t3_extension_ctx *x, const t3_camera *cam) {
  cw__csm_fill_render(c, x, cam);
  cw__csm_fill_draw(c, x);
}
void cw__csm_fill_render(cw__csm *c, t3_extension_ctx *x, const t3_camera *cam) {
  static const char *const names[4] = { "csmMatrix0", "csmMatrix1", "csmMatrix2", "csmMatrix3" };
  static int sl[4];
  for (int i = 0; i < 4; i++) cw_ext_uniform_at(x, &sl[i], names[i], c->mats[i < c->count ? i : 0], 16);
  cw_ext_uniform(x, "csmColor", c->color, 4);
  cw_ext_uniform(x, "csmSamples", &c->filter_samples, 1);
  cw_ext_uniform(x, "csmBias", c->bias, 4);
  if (cam) {
    /* a capture's camera: the sun's direction in its view space; the cascades follow the view's camera, so a capture's
     * depth says nothing of which one holds a point: every point reads the widest (the last), no fade */
    t3_vec3 d = t3_vec3_normalize(t3_vec3_transform_direction(t3_v3(c->wdir[0], c->wdir[1], c->wdir[2]), &cam->matrix_world_inverse));
    float dir[4] = { d.x, d.y, d.z, c->dir[3] };
    cw_ext_uniform(x, "csmDir", dir, 4);
    float depth[4] = { 0, 1, 0, c->penumbra }, ranges[8];
    for (int i = 0; i < 4; i++) {
      bool widest = i == CW_MAX(c->count, 1) - 1;
      ranges[2 * i] = widest ? -1e30f : 1e30f, ranges[2 * i + 1] = 1e30f;
    }
    cw_ext_uniform(x, "csmDepth", depth, 4);
    cw_ext_uniform(x, "csmRanges0", ranges, 4);
    cw_ext_uniform(x, "csmRanges1", ranges + 4, 4);
  } else {
    cw_ext_uniform(x, "csmDir", c->dir, 4);
    float depth[4] = { c->near, c->far, c->fade ? 1.0f : 0.0f, c->penumbra };
    cw_ext_uniform(x, "csmDepth", depth, 4);
    cw_ext_uniform(x, "csmRanges0", c->ranges, 4);
    cw_ext_uniform(x, "csmRanges1", c->ranges + 4, 4);
  }
  cw_ext_texture(x, "csmMap", c->tex);
}

