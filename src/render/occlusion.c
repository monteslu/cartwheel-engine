/* Occlusion culling from an earlier frame's depth (PostProcess occlusion_cull, WebGPU).
 *
 * After the scene has drawn, the "occlusion_hiz" POST pass reduces the scene's linear depth (the view depth of each
 * pixel, ctx->depth_tex) to a small grid: each texel the FARTHEST depth of a block of 12 x 12 pixels (160 x 90 at
 * 1080p), its float's bits packed into an RGBA8 texel. The grid is read back (cw_gpu_read_rt: a frame or two later,
 * a cart never waits) together with the camera it was drawn from. Before the next frames draw, the "occlusion_apply"
 * SHADOW pass hands the newest grid to three.c (t3_renderer_set_occlusion): a render through the view's camera leaves
 * out an object whose bounding sphere lies wholly behind the farthest depth of the texels it covers on that older
 * picture. What the depth hides of the view is the same whatever hides it, so the picture does not change; what moves
 * between the grid's frame and this one is allowed for:
 *   - turning: the test projects with the grid's own camera, so a turn changes nothing (the eye did not move)
 *   - travel: as the eye moves an occluder's edge sweeps over what is behind it, nearer edges more; the rectangle a
 *     sphere covers is widened by the sweep of the nearest depth it holds and the sphere grown by the travel;
 *     past OCCL_MAX_TRAVEL metres, or a grid older than OCCL_MAX_AGE frames, nothing is culled that frame
 *   - an object new to the view is drawn (it was culled only by spheres the old depth hid)
 * The shadow cascades, probes and every other camera draw as before (three.c tests the camera).
 * GL is left out: its read would stall the frame (cw_gpu_read_rt is a glReadPixels there). */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "pipeline_internal.h"

#ifdef T3_OCCLUSION /* (three.c with t3_renderer_set_occlusion; without it the setting does nothing) */

#define S(...) #__VA_ARGS__ "\n"
#define OCCL_BLOCK 12        /* pixels a side a grid texel takes the farthest depth of */
#define OCCL_BLOCK1 4        /* in two levels: 4 x 4 pixels, then 3 x 3 of those (many small loops keep the GPU busy;
                              * one loop of 144 loads a texel left it waiting on loads, 1 ms on an RDNA3 iGPU). The
                              * loops' counts are the programs' constants, so each texel's loads are all issued
                              * before the first is waited for (a count from a uniform kept them one at a time:
                              * 0.16 to 0.36 ms on an RX 7600M XT at 1080p) */
_Static_assert(OCCL_BLOCK1 == 4 && OCCL_BLOCK / OCCL_BLOCK1 == 3, "the hiz programs' loop counts (4 x 4, then 3 x 3)");
#define OCCL_READS 4         /* grid reads in flight */
#define OCCL_MAX_TRAVEL 4.0f /* metres the eye may have moved since the grid's frame */
#define OCCL_MAX_AGE 6       /* frames a grid is used for */

typedef struct occl_read {
  uint32_t ticket;
  t3_mat4 vp;
  t3_vec3 eye;
  uint64_t frame;
  float p00; /* the projection's x scale (a perspective's 1 / tan(fov x / 2)) */
} occl_read;

typedef struct occl_state {
  cw_rt *rt, *mid; /* the grid; the first level (OCCL_BLOCK1 pixels a side) */
  int w, h, src_w, src_h, mw, mh;
  occl_read reads[OCCL_READS];
  /* the frame the grid holds now (its pass ran last frame) */
  bool have_prev;
  occl_read prev;
  /* the newest grid read back */
  float *depth;
  uint8_t *rgba;
  int dw, dh;
  bool valid;
  occl_read got;
  t3_occlusion occ;
  t3_renderer *renderer;
  unsigned prog, prog2;
  int32_t tested, culled, age, applied;
} occl_state;

static occl_state *last; /* the newest pipeline's, for the debug command */
static int32_t dbg_tested, dbg_culled, dbg_applied;
static int test_force = -1; /* debug command occlusion 0|1: on or off whatever the settings say (-1: theirs); 2: on, culling
                             * what lies up to half way in front of the depth (the motion check's control: must differ) */

static const char *WGSL_HIZ = S(
  struct U { u_src: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv0: vec2f) -> @location(0) vec4f {
    let o = vec2i(cw_frag_coord(pos)) * 4;
    let lim = vec2i(u.u_src.xy) - 1;
    var d: array<f32, 16>;
    for (var i = 0; i < 16; i++) { d[i] = textureLoad(u_depth, min(o + vec2i(i & 3, i >> 2), lim), 0).r; }
    var far = 0.0;
    for (var i = 0; i < 16; i++) { far = max(far, d[i]); }
    let bits = bitcast<u32>(far);
    return vec4f(f32(bits & 255u), f32((bits >> 8u) & 255u), f32((bits >> 16u) & 255u), f32(bits >> 24u)) / 255.0;
  });
/* the second level: the farthest of b x b texels of the first (floats packed in RGBA8 as above) */
static const char *WGSL_HIZ2 = S(
  struct U { u_src: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv0: vec2f) -> @location(0) vec4f {
    let o = vec2i(cw_frag_coord(pos)) * 3;
    let lim = vec2i(u.u_src.xy) - 1;
    var t: array<vec4f, 9>;
    for (var i = 0; i < 9; i++) { t[i] = textureLoad(u_depth, min(o + vec2i(i % 3, i / 3), lim), 0); }
    var far = 0.0;
    for (var i = 0; i < 9; i++) {
      let c = vec4u(round(t[i] * 255.0));
      far = max(far, bitcast<f32>(c.x | (c.y << 8u) | (c.z << 16u) | (c.w << 24u)));
    }
    let bits = bitcast<u32>(far);
    return vec4f(f32(bits & 255u), f32((bits >> 8u) & 255u), f32((bits >> 16u) & 255u), f32(bits >> 24u)) / 255.0;
  });

/* the debug command's switch, else CW_TEST_OCCLUSION (tests: 0, 1 or 2 as the command) */
static int forced(void) {
  if (test_force >= 0) return test_force;
  const char *e = cw_test_env("CW_TEST_OCCLUSION");
  return e && *e ? atoi(e) : -1;
}
static bool enabled(const cw_pass_ctx *ctx) {
  if (cw_gpu_backend() != CW_GPU_WEBGPU || !ctx->camera || ctx->view_count > 0) return false;
  if (forced() >= 0) return forced() != 0;
  return ctx->settings->occlusion_cull;
}

static bool hiz_active(const cw_pass_ctx *ctx, void *u) {
  (void)u;
  return enabled(ctx); /* (ctx->depth_tex is set only when the pass runs) */
}

/* take the reads that arrived: the newest becomes the grid */
static void poll(occl_state *s) {
  for (int i = 0; i < OCCL_READS; i++) {
    occl_read *rd = &s->reads[i];
    if (!rd->ticket) continue;
    int got = cw_gpu_read_result(rd->ticket, s->rgba);
    if (got == 0) continue;
    uint32_t t = rd->ticket;
    rd->ticket = 0;
    (void)t;
    if (got < 0 || (s->valid && rd->frame <= s->got.frame)) continue;
    for (int k = 0; k < s->w * s->h; k++) {
      uint32_t bits = (uint32_t)s->rgba[4 * k] | (uint32_t)s->rgba[4 * k + 1] << 8 | (uint32_t)s->rgba[4 * k + 2] << 16 |
                      (uint32_t)s->rgba[4 * k + 3] << 24;
      float f;
      memcpy(&f, &bits, 4);
      s->depth[k] = f;
    }
    s->dw = s->w, s->dh = s->h;
    s->got = *rd;
    s->valid = true;
  }
}

void cw__cull_ahead_finish(t3_renderer *r); /* cull_ahead.c */
static void hiz_exec(cw_pass_ctx *ctx, void *u) {
  occl_state *s = u;
  if (!ctx->depth_tex) return;
  cw__cull_ahead_finish(ctx->renderer); /* (a run reading the grid is done before the grid is taken again in place) */
  int w = (ctx->width + OCCL_BLOCK - 1) / OCCL_BLOCK, h = (ctx->height + OCCL_BLOCK - 1) / OCCL_BLOCK;
  if (!s->rt || s->w != w || s->h != h) {
    cw_rt_free(s->rt), cw_rt_free(s->mid);
    s->mw = (ctx->width + OCCL_BLOCK1 - 1) / OCCL_BLOCK1, s->mh = (ctx->height + OCCL_BLOCK1 - 1) / OCCL_BLOCK1;
    s->rt = cw_rt_new(w, h, CW_RT_RGBA8, false);
    s->mid = cw_rt_new(s->mw, s->mh, CW_RT_RGBA8, false);
    if (!s->rt || !s->mid) return;
    s->w = w, s->h = h;
    free(s->depth), free(s->rgba);
    s->depth = malloc(sizeof(float) * (size_t)(w * h));
    s->rgba = malloc((size_t)(w * h * 4));
    s->valid = s->have_prev = false;
    for (int i = 0; i < OCCL_READS; i++) {
      if (s->reads[i].ticket) cw_gpu_read_drop(s->reads[i].ticket);
      s->reads[i].ticket = 0;
    }
  }
  poll(s);
  /* the grid as the last frame's pass left it: a read submitted now copies it before this frame's work */
  if (s->have_prev)
    for (int i = 0; i < OCCL_READS; i++)
      if (!s->reads[i].ticket) {
        s->reads[i] = s->prev;
        s->reads[i].ticket = cw_gpu_read_rt(s->rt, 0, 0, w, h);
        break;
      }
  if (!s->prog) s->prog = cw_pass_program_wgsl("occlusion.hiz", WGSL_HIZ);
  if (!s->prog2) s->prog2 = cw_pass_program_wgsl("occlusion.hiz2", WGSL_HIZ2);
  if (!s->prog || !s->prog2) return;
  cw_pass_bind_target(ctx, s->mid);
  cw_pass_use(s->prog);
  cw_pass_bind_texture(0, ctx->depth_tex);
  cw_pass_uniform4f(s->prog, "u_src", (float)ctx->width, (float)ctx->height, (float)OCCL_BLOCK1, 0);
  cw_pass_fullscreen();
  cw_pass_bind_target(ctx, s->rt);
  cw_pass_use(s->prog2);
  cw_pass_bind_texture(0, s->mid->tex);
  cw_pass_uniform4f(s->prog2, "u_src", (float)s->mw, (float)s->mh, (float)(OCCL_BLOCK / OCCL_BLOCK1), 0);
  cw_pass_fullscreen();
  /* what this frame's grid is of */
  t3_mat4_multiply(&s->prev.vp, &ctx->camera->projection_matrix, &ctx->camera->matrix_world_inverse);
  s->prev.eye = t3_mat4_get_position(&ctx->camera->base.matrix_world);
  s->prev.frame = ctx->frame;
  s->prev.p00 = ctx->camera->projection_matrix.e[0];
  s->have_prev = true;
  s->src_w = ctx->width, s->src_h = ctx->height;
  unsigned tested = 0, culled = 0;
  if (ctx->renderer) t3_renderer_occlusion_stats(ctx->renderer, &tested, &culled);
  s->tested = (int32_t)tested, s->culled = (int32_t)culled;
  dbg_tested = s->tested, dbg_culled = s->culled;
}

static bool apply_active(const cw_pass_ctx *ctx, void *u) {
  occl_state *s = u;
  if (enabled(ctx)) return true;
  /* switched off: three.c forgets the grid */
  if (s->renderer) t3_renderer_set_occlusion(s->renderer, NULL);
  s->applied = 0;
  return false;
}

static void apply_exec(cw_pass_ctx *ctx, void *u) {
  occl_state *s = u;
  if (!ctx->renderer) return;
  s->renderer = ctx->renderer;
  cw__cull_ahead_finish(ctx->renderer);
  poll(s);
  s->applied = 0;
  t3_vec3 eye = t3_mat4_get_position(&ctx->camera->base.matrix_world);
  float travel = s->valid ? t3_vec3_length(t3_vec3_sub(eye, s->got.eye)) : 1e9f;
  s->age = s->valid ? (int32_t)(ctx->frame - s->got.frame) : -1;
  if (!s->valid || travel > OCCL_MAX_TRAVEL || s->age > OCCL_MAX_AGE) {
    t3_renderer_set_occlusion(ctx->renderer, NULL);
    dbg_applied = 0;
    return;
  }
  /* an occluder at depth z shifts by up to travel / z of the view's tangent across what is behind it: in grid texels,
   * times the projection's x scale and half the grid's width (three.c divides by the nearest depth a sphere's
   * rectangle holds) */
  float sweep = travel * s->got.p00 * 0.5f * (float)s->dw;
  s->occ = (t3_occlusion){ .camera = ctx->camera, .depth = s->depth, .w = s->dw, .h = s->dh, .view_proj = s->got.vp,
                           .eye = s->got.eye, .grow = travel + 0.05f, .margin = 0.02f, .dilate = 1, .sweep = sweep };
  if (forced() == 2) s->occ.margin = -0.5f, s->occ.grow = 0, s->occ.dilate = 0, s->occ.sweep = 0; /* the checks' control: culls what is in front */
  t3_renderer_set_occlusion(ctx->renderer, &s->occ);
  s->applied = 1;
  dbg_applied = 1;
}

/* this frame's occlusion depth handed to three.c (occlusion_apply ran and applied a grid) */
bool cw__occlusion_applied(const t3_renderer *r);
bool cw__occlusion_applied(const t3_renderer *r) { return last && last->renderer == r && last->applied; }

static void cmd_occlusion(int argc, const char **argv, cw_reply *r) {
  if (argc >= 2) test_force = atoi(argv[1]);
  occl_state z = { 0 }, *s = last ? last : &z;
  /* the grid's depths: nearest, farthest finite, texels with nothing drawn, its centre texel */
  float mn = 1e30f, mx = 0, mid = -1;
  int empty = 0;
  if (s->valid && s->depth)
    for (int k = 0; k < s->dw * s->dh; k++) {
      float d = s->depth[k];
      if (!(d < 1e30f)) { empty++; continue; }
      mn = d < mn ? d : mn, mx = d > mx ? d : mx;
    }
  if (s->valid && s->depth) mid = s->depth[(s->dh / 2) * s->dw + s->dw / 2];
  cw_reply_printf(r, "{\"force\":%d,\"applied\":%d,\"tested\":%d,\"culled\":%d,\"age\":%d,\"grid\":[%d,%d],\"depth\":{\"near\":%g,\"far\":%g,\"empty\":%d,\"centre\":%g},\"dilate\":%d}",
                  test_force, s->applied, s->tested, s->culled, s->age, s->w, s->h, mn, mx, empty, mid, s->occ.dilate);
}
static void occl_free(void *u) {
  occl_state *s = u;
  if (s->renderer) t3_renderer_set_occlusion(s->renderer, NULL);
  for (int i = 0; i < OCCL_READS; i++)
    if (s->reads[i].ticket) cw_gpu_read_drop(s->reads[i].ticket);
  cw_rt_free(s->rt), cw_rt_free(s->mid);
  free(s->depth), free(s->rgba);
  if (last == s) last = NULL;
  free(s);
}

void cw__occlusion_add_passes(cw_pipeline *p);
void cw__occlusion_add_passes(cw_pipeline *p) {
  static bool once;
  if (!once) {
    once = true;
    cw_debug_i32("cw.occlusion.culled", &dbg_culled);
    cw_debug_i32("cw.occlusion.tested", &dbg_tested);
    cw_debug_i32("cw.occlusion.applied", &dbg_applied);
    cw_debug_command("occlusion", "occlusion [-1|0|1|2]: occlusion culling from the last frames' depth forced off or on (-1: the PostProcess setting; 2: on and culling too much, a control); the grid's age, objects tested and culled by the last render", cmd_occlusion);
  }
  occl_state *s = calloc(1, sizeof *s);
  if (!s) return;
  s->age = -1;
  last = s;
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "occlusion_apply", .phase = CW_PHASE_SHADOW, .order = -100000,
                                           .active = apply_active, .execute = apply_exec, .user = s, .webgpu = true });
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "occlusion_hiz", .phase = CW_PHASE_POST, .order = -1000,
                                           .reads = CW_RES_DEPTH, .active = hiz_active, .execute = hiz_exec, .user = s,
                                           .destroy = occl_free, .webgpu = true });
}
#else
void cw__occlusion_add_passes(cw_pipeline *p);
void cw__occlusion_add_passes(cw_pipeline *p) { (void)p; }
bool cw__occlusion_applied(const t3_renderer *r);
bool cw__occlusion_applied(const t3_renderer *r) { (void)r; return false; }
#endif
