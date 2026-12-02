/* The screen-space passes' G-buffer (SSR, SSGI: src/gi/ssr.c) written by the scene pass itself, as MRT outputs
 * beside the colour, as r187's SSR and SSGI examples set mrt() on their scene pass: the gi materials carry the
 * "gimrt" part (extensions/gimrt.mjs) while it is on, and their programs write the view normal, roughness and
 * metalness to a second attachment of the scene pass; with SSGI on they carry "gimrta" (gimrta.mjs) instead, which
 * also writes SSGI's diffuse colour to a third. The G-buffer then costs no draw of the scene of its own (a city's
 * whole scene drawn again at half size cost about as much CPU as the scene pass, and SSGI drew it a third time). The
 * screen-space passes read half-size copies of them (gbuf[k] and albedo[k], the size they always read), taken once a
 * frame by cw__gi_mrt_resolve.
 *
 * Draws without the part (a surface of the game's own, terrain, water, sky) and blended draws leave the attachment as
 * cleared (0: metalness 0, nothing reflected) or as a gi surface drawn before them left it.
 *
 * It is on where the scene pass can take the attachment: three.c says so (t3_renderer_mrt_supported: GLES 3, a core
 * WebGPU device) and the frame is not a split screen drawn in one pass. A multisampled scene gets a multisampled
 * attachment, resolved as the colour is (WebGPU: by the pass; GL: a renderbuffer blitted after the scene's render).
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
  if (off || !ctx->renderer || !ctx->scene3d || ctx->view_count > 0 || !ctx->scene || !ctx->scene->tex) return false;
#ifdef T3_EXTERNAL_TARGET_MRT
  if (!t3_renderer_mrt_supported(ctx->renderer)) return false;
#else
  return false;
#endif
  return true;
}

/* the multisampled attachments (a scene pass with MSAA), one an attachment and view: a WebGPU texture or a GL
 * renderbuffer */
static struct { unsigned id, read_fbo; int w, h, samples; } ms[2][CW_MAX_VIEWS];

static gi_tree *tree_of(const cw_pass_ctx *ctx) { return ctx->tree ? cw_tree_slot(ctx->tree, "gi") : NULL; }

/* attachment a of view k at w x h (samples > 1: multisampled, resolved into it) */
static bool attach(gi_tree *g, int a, int k, int w, int h, int samples, cw__gi_mrt_att *out) {
  cw_rt *rt = &g->mrt_full[a][k];
  if (!rt->tex || rt->w != w || rt->h != h) {
    cw__rt_destroy(rt);
    if (!cw__rt_create(rt, w, h, CW_RT_RGBA16F, false)) return false;
  }
  __typeof__(ms[0][0]) *m = &ms[a][k];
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
  gi_view v = cw__gi_view(ctx);
  g->mrt_drawn[v.k] = false;
  for (int a = 0; a < g->mrt_n; a++)
    if (!attach(g, a, v.k, w, h, samples, out)) return false;
  out->n = g->mrt_n;
  return true;
}

void cw__gi_mrt_scene_end(cw_pass_ctx *ctx, bool drawn) {
  gi_tree *g = tree_of(ctx);
  if (!g) return;
  gi_view v = cw__gi_view(ctx);
  g->mrt_drawn[v.k] = drawn;
  if (drawn) mrt_frames++;
}

/* ── the half-size copy the screen-space passes read ────────────────────── */

static const char *DOWN_GLSL = S(
  uniform sampler2D u_full;
  uniform vec4 u_size; /* the full-size G-buffer's w, h */
  out vec4 o;
  void main() {
    ivec2 p = min(ivec2(gl_FragCoord.xy) * 2, ivec2(u_size.xy) - 1);
    o = texelFetch(u_full, p, 0);
  }
);
#if CW_WGPU
static const char *DOWN_WGSL = S(
  struct U { u_size: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_full: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let p = min(vec2i(cw_frag_coord(pos)) * 2, vec2i(u.u_size.xy) - 1);
    return textureLoad(u_full, p, 0);
  }
);
#endif

/* view v's half-size G-buffer (and SSGI's diffuse colour) from what its scene pass wrote: once a frame (the first
 * screen-space pass to read it) */
bool cw__gi_mrt_resolve(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v) {
  int k = v->k;
  if (!g->mrt_n || !g->mrt_drawn[k]) return false;
  g->mrt_drawn[k] = false;
  static unsigned prog;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (!prog) {
#if CW_WGPU
    if (wg) prog = cw_pass_program_wgsl("gi.mrt_down", DOWN_WGSL);
    else
#endif
      prog = cw_pass_program("gi.mrt_down", DOWN_GLSL);
  }
  if (!prog) return false;
  bool clip = cw__vclip.on;
  cw__vclip.on = false;
  bool ok = true;
  for (int a = 0; a < g->mrt_n && ok; a++) {
    cw_rt *rt = a ? &g->albedo[k] : &g->gbuf[k];
    if (!rt->fbo || rt->w != v->hw || rt->h != v->hh) {
      cw__rt_destroy(rt);
      if (!cw__rt_create(rt, v->hw, v->hh, CW_RT_RGBA16F, true)) { ok = false; break; }
    }
    const cw_rt *full = &g->mrt_full[a][k];
    cw_pass_bind_target(ctx, rt);
    cw_pass_use(prog);
    cw_pass_bind_texture(0, full->tex);
    if (!wg) cw_pass_uniform1i(prog, "u_full", 0);
    cw_pass_uniform4f(prog, "u_size", (float)full->w, (float)full->h, 0, 0);
    cw_pass_fullscreen();
    if (a) g->albedo_ok[k] = true;
    else g->gbuf_ok[k] = true;
  }
  cw__vclip.on = clip;
  return ok;
}
