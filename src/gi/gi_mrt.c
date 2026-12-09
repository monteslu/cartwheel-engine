/* The screen-space passes' G-buffer (SSR, SSGI: src/gi/ssr.c) written by the scene pass itself, as MRT outputs
 * beside the colour, as r187's SSR and SSGI examples set mrt() on their scene pass: the gi materials carry the
 * "gimrt" part (extensions/gimrt.mjs) while it is on, and their programs write the view normal to a second attachment
 * of the scene pass (RG16F: octahedral) and roughness and metalness to a third (RG8), as the original port's scene pass
 * keeps its normal in half floats and its reflection terms in bytes (6 bytes a sample, where one RGBA16F attachment
 * took 8; WebGPU: GL keeps the one RGBA16F attachment, att_fmt below); with SSGI on they carry "gimrta" (gimrta.mjs) instead, which also writes SSGI's diffuse colour to a fourth.
 * The other opaque materials carry "gimrtn" / "gimrtna" (a surface that takes no reflection), so every opaque draw
 * writes them, as r187's mrt() on the whole scene pass has every material write them. The G-buffer then costs no draw of the scene of its own (a city's
 * whole scene drawn again at half size cost about as much CPU as the scene pass, and SSGI drew it a third time). The
 * screen-space passes read half-size copies of them (gbuf[k] and albedo[k], the size they always read), taken once a
 * frame by cw__gi_mrt_resolve.
 *
 * Draws without the part (a surface of the game's own, terrain, water, sky) and blended draws leave the attachment as
 * cleared (0: metalness 0, nothing reflected) or as a gi surface drawn before them left it.
 *
 * It is on where the scene pass can take the attachment: three.c says so (t3_renderer_mrt_supported: GLES 3, a core
 * WebGPU device). The attachments are the scene target's size: a split screen drawn in one pass writes each view into
 * its rectangle of them, as it does the colour (a later view drawn view by view keeps the views before it), and each
 * view's copy is read from its rectangle. A multisampled scene gets multisampled attachments, resolved as the colour is
 * (WebGPU: by the pass; GL: a renderbuffer blitted after the scene's render).
 * Elsewhere the G-buffer is a draw of its own, as before.
 * CW_TEST_GI_MRT=0 keeps the draws of their own everywhere (a control). */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gl.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "gi_internal.h"
#include "render/pipeline_internal.h"
#if CW_WGPU
#include "platform/wgpu.h"
#include "render/pipeline_wgpu.h"
#endif

#define S(...) #__VA_ARGS__

/* scene passes that wrote the G-buffer, and draws of the scene of its own for it or for SSGI's diffuse colour (debug
 * fields gi.mrt_passes and gi.gbuf_draws; gate gi-mrt) */
static uint32_t mrt_frames, gbuf_draws;
unsigned long cw__gi_mrt_count(void) { return mrt_frames; }
void cw__gi_gbuf_drawn(void) { gbuf_draws++; }
static void fields(void) {
  static bool done;
  if (done) return;
  done = true;
  cw_debug_u32("gi.mrt_passes", &mrt_frames);
  cw_debug_u32("gi.gbuf_draws", &gbuf_draws);
}

bool cw__gi_mrt_possible(const cw_pass_ctx *ctx) {
  fields();
  static int off = -1;
  if (off < 0) { const char *e = getenv("CW_TEST_GI_MRT"); off = e && !atoi(e); }
  if (off || !ctx->renderer || !ctx->scene3d || !ctx->scene || !ctx->scene->tex) return false;
#ifdef T3_EXTERNAL_TARGET_MRT
  if (!t3_renderer_mrt_supported(ctx->renderer)) return false;
#else
  return false;
#endif
  return true;
}

/* the multisampled attachments (a scene pass with MSAA), one an attachment and view: a WebGPU texture or a GL
 * renderbuffer */
static struct { unsigned id, read_fbo; int w, h, samples; } ms[3];
/* attachment a's format. WebGPU: the normal (RG16F), roughness and metalness (RG8), the diffuse colour (RGBA16F). GL:
 * the normal, roughness and metalness in one RGBA16F, the diffuse colour (gi_mrtenc.mjs gbufOutputs: radeonsi's GL drew
 * a scene pass's colour a few levels apart with the two attachments than without them, gate ssr-mask) */
static bool packed(void) { return cw_gpu_backend() == CW_GPU_WEBGPU; }
static int att_count(int mrt_n) { return packed() ? mrt_n + 1 : mrt_n; }
static cw_rt_format att_fmt(int a) {
  static const cw_rt_format W[3] = { CW_RT_RG16F, CW__RT_RG8, CW_RT_RGBA16F };
  return packed() ? W[a] : CW_RT_RGBA16F;
}

static gi_tree *tree_of(const cw_pass_ctx *ctx) { return ctx->tree ? cw_tree_slot(ctx->tree, "gi") : NULL; }

/* attachment a at w x h (samples > 1: multisampled, resolved into it) */
static bool attach(gi_tree *g, int a, int w, int h, int samples, cw__gi_mrt_att *out) {
  cw_rt *rt = &g->mrt_full[a];
  if (!rt->tex || rt->w != w || rt->h != h) {
    cw__rt_destroy(rt);
    if (!cw__rt_create(rt, w, h, att_fmt(a), false)) return false;
  }
  __typeof__(ms[0]) *m = &ms[a];
  out->gl_tex[a] = rt->tex;
#if CW_WGPU
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
    out->format[a] = (int)cw__pw_format(rt->tex);
    if (samples > 1) {
      if (!m->id || m->w != w || m->h != h || m->samples != samples) {
        if (m->id) cw__pw_release(m->id);
        m->id = cw__pw_ms_texture(w, h, (WGPUTextureFormat)out->format[a], samples);
        m->w = w, m->h = h, m->samples = samples;
      }
      out->view[a] = (uintptr_t)cw__pw_attach(m->id);
      out->resolve[a] = (uintptr_t)cw__pw_attach(rt->tex);
    } else {
      out->view[a] = (uintptr_t)cw__pw_attach(rt->tex);
    }
    return out->view[a] != 0;
  }
#endif
  if (samples > 1) {
    if (!m->id || m->w != w || m->h != h || m->samples != samples) {
      if (m->id) glDeleteRenderbuffers(1, &m->id);
      glGenRenderbuffers(1, &m->id);
      glBindRenderbuffer(GL_RENDERBUFFER, m->id);
      glRenderbufferStorageMultisample(GL_RENDERBUFFER, samples, GL_RGBA16F, w, h);
      glBindRenderbuffer(GL_RENDERBUFFER, 0);
      if (!m->read_fbo) glGenFramebuffers(1, &m->read_fbo);
      glBindFramebuffer(GL_FRAMEBUFFER, m->read_fbo);
      glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, m->id);
      m->w = w, m->h = h, m->samples = samples;
    }
    out->gl_rb[a] = m->id;
    out->gl_resolve_fbo[a] = rt->fbo;
    out->gl_ms_read_fbo[a] = m->read_fbo;
  }
  return true;
}

bool cw__gi_mrt_scene_begin(cw_pass_ctx *ctx, int w, int h, int samples, cw__gi_mrt_att *out) {
  memset(out, 0, sizeof *out);
  gi_tree *g = tree_of(ctx);
  if (!g || !g->mrt_n || w <= 0 || h <= 0) return false;
  int n = att_count(g->mrt_n); /* (the normal, roughness and metalness; with SSGI the diffuse colour) */
  for (int a = 0; a < n; a++)
    if (!attach(g, a, w, h, samples, out)) return false;
  out->n = n;
  g->mrt_live = true; /* (the opaque surfaces without gi take their G-buffer part as this render draws them) */
  /* a later view of a one-pass split screen drawn view by view keeps the views before it, as the colour does */
  out->clear = !(ctx->view_count > 0 && ctx->pipeline && ctx->pipeline->arr_part > 1);
  return true;
}

#if CW_WGPU
/* the attachments cleared to 0 on WebGPU, ahead of a scene pass that loads its colour (a backdrop blended in before it)
 * and would load them as the last frame left them */
void cw__gi_mrt_clear_wgpu(const cw__gi_mrt_att *a, void *enc) {
  for (int k = 0; k < a->n; k++) {
    WGPURenderPassColorAttachment ca = { .view = (WGPUTextureView)a->view[k], .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED,
                                         .loadOp = WGPULoadOp_Clear, .storeOp = WGPUStoreOp_Store, .clearValue = { 0, 0, 0, 0 } };
    WGPURenderPassDescriptor rp = { .label = CW_WGPU_SV("gi.mrt_clear"), .colorAttachmentCount = 1, .colorAttachments = &ca };
    WGPURenderPassEncoder p = wgpuCommandEncoderBeginRenderPass((WGPUCommandEncoder)enc, &rp);
    wgpuRenderPassEncoderEnd(p);
    wgpuRenderPassEncoderRelease(p);
  }
}
#endif

void cw__gi_mrt_scene_end(cw_pass_ctx *ctx, bool drawn) {
  gi_tree *g = tree_of(ctx);
  if (g) g->mrt_live = false;
  if (!g || !drawn) return;
  g->mrt_seq++;
  mrt_frames++;
}

/* ── the half-size copy the screen-space passes read ────────────────────── */

static const char *DOWN_GLSL = S(
  uniform sampler2D u_full;
  uniform vec4 u_size; /* the full-size G-buffer's w, h; the view's rectangle's x, y in it */
  out vec4 o;
  void main() {
    ivec2 p = min(ivec2(u_size.zw) + ivec2(gl_FragCoord.xy) * 2, ivec2(u_size.xy) - 1);
    o = texelFetch(u_full, p, 0);
  }
);
/* the G-buffer's two attachments gathered: the normal's r, g and roughness, metalness */
static const char *GATHER_GLSL = S(
  uniform sampler2D u_full;
  uniform sampler2D u_rm;
  uniform vec4 u_size;
  out vec4 o;
  void main() {
    ivec2 p = min(ivec2(u_size.zw) + ivec2(gl_FragCoord.xy) * 2, ivec2(u_size.xy) - 1);
    o = vec4(texelFetch(u_full, p, 0).rg, texelFetch(u_rm, p, 0).rg);
  }
);
#if CW_WGPU
static const char *DOWN_WGSL = S(
  struct U { u_size: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_full: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let p = min(vec2i(u.u_size.zw) + vec2i(cw_frag_coord(pos)) * 2, vec2i(u.u_size.xy) - 1);
    return textureLoad(u_full, p, 0);
  }
);
static const char *GATHER_WGSL = S(
  struct U { u_size: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_full: texture_2d<f32>;
  @group(0) @binding(2) var u_rm: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let p = min(vec2i(u.u_size.zw) + vec2i(cw_frag_coord(pos)) * 2, vec2i(u.u_size.xy) - 1);
    return vec4f(textureLoad(u_full, p, 0).rg, textureLoad(u_rm, p, 0).rg);
  }
);
#endif

static int direct_on = -1;
int cw__gi_mrt_direct_mode(void) { return direct_on; }
bool cw__gi_mrt_direct(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v) {
  int on = direct_on;
  if (on < 0 && ctx->frame > 0) { const char *e = cw_test_env("CW_TEST_GI_MRT_DIRECT"); direct_on = on = e && *e ? atoi(e) : 1; }
  /* (WebGPU: the normal and the roughness and metalness attachments; GL: the one RGBA16F attachment holding both) */
  if (!on || g->mrt_n != 1 || !g->mrt_seq || !g->mrt_full[0].tex || (packed() && !g->mrt_full[1].tex)) return false;
  int k = v->k;
  if (g->mrt_resolved[k] != g->mrt_seq) {
    g->mrt_resolved[k] = g->mrt_seq;
    g->gbuf_ok[k] = true;
  }
  return g->gbuf_ok[k];
}

/* view v's half-size G-buffer (and SSGI's diffuse colour) from its rectangle of what the scene pass wrote: once after
 * each scene render that wrote it (the first screen-space pass to read it) */
bool cw__gi_mrt_resolve(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v) {
  int k = v->k;
  if (!g->mrt_n || !g->mrt_seq || g->mrt_resolved[k] == g->mrt_seq) return false;
  g->mrt_resolved[k] = g->mrt_seq;
  static unsigned prog, gather;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (!prog) {
#if CW_WGPU
    if (wg) prog = cw_pass_program_wgsl("gi.mrt_down", DOWN_WGSL), gather = cw_pass_program_wgsl("gi.mrt_gather", GATHER_WGSL);
    else
#endif
      prog = cw_pass_program("gi.mrt_down", DOWN_GLSL), gather = cw_pass_program("gi.mrt_gather", GATHER_GLSL);
  }
  if (!prog || !gather) return false;
  bool clip = cw__vclip.on;
  cw__vclip.on = false;
  bool ok = true;
  /* (copy 0 the G-buffer, gathered from attachments 0 and 1; copy 1 SSGI's diffuse colour, attachment 2) */
  for (int a = 0; a < g->mrt_n && ok; a++) {
    cw_rt *rt = a ? &g->albedo[k] : &g->gbuf[k];
    if (!rt->fbo || rt->w != v->hw || rt->h != v->hh) {
      cw__rt_destroy(rt);
      if (!cw__rt_create(rt, v->hw, v->hh, CW_RT_RGBA16F, true)) { ok = false; break; }
    }
    const cw_rt *full = &g->mrt_full[a ? att_count(g->mrt_n) - 1 : 0];
    unsigned p = a || !packed() ? prog : gather;
    cw_pass_bind_target(ctx, rt);
    cw_pass_use(p);
    cw_pass_bind_texture(0, full->tex);
    if (!wg) cw_pass_uniform1i(p, "u_full", 0);
    if (p == gather) {
      cw_pass_bind_texture(1, g->mrt_full[1].tex);
      if (!wg) cw_pass_uniform1i(p, "u_rm", 1);
    }
    cw_pass_uniform4f(p, "u_size", (float)full->w, (float)full->h, (float)v->rect[0], (float)v->rect[1]);
    cw_pass_fullscreen();
    if (a) g->albedo_ok[k] = true;
    else g->gbuf_ok[k] = true;
  }
  cw__vclip.on = clip;
  return ok;
}
