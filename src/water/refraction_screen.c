/* Water3D's SCREEN refraction: a copy of what the scene pass drew (colour and depth, the whole view), which the
 * surface then reads as it reads the planar refraction. The surface is left out of the scene pass and drawn after it,
 * over the scene, by the "water_screen" pass (water.c), so what lies under the water is in the copy at the view's own
 * size: a submerged outline follows the object, not a smaller target's texels, for the cost of a copy instead of a
 * render of the scene.
 *
 * GL: the scene target is blitted with its rows turned over into a target of the same format with a depth texture:
 * top-down, as three.c's own targets hold their rows, so the surface samples it as it samples the planar one, and its
 * depth texture is GL's window depth, as the planar refraction's is (a multisampled scene is resolved into the scene
 * target first: a blit from it cannot turn the rows over).
 *
 * WebGPU: the scene colour (resolved) and the depth attachment (multisampled with MSAA on a core device: its sample
 * 0) are copied with their rows turned over, into an RGBA16F colour and an R32Float of the window depth, top-down as
 * the planar refraction's targets are (refraction_wgpu.c), so the surface reads either the same way. A
 * compatibility-mode device cannot read a multisampled depth: there the water keeps the planar refraction. */
#include <string.h>

#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "../render/pipeline_internal.h"
#include "water_internal.h"
#if CW_WGPU
#include "../render/pipeline_wgpu.h"
#endif

static bool wgpu_run(void) { return cw_gpu_backend() == CW_GPU_WEBGPU; }

void cw__water_screen_copy_free(water_screen_copy *s) {
  if (s->col_tex) t3_release(s->col_tex);
  if (s->dep_tex) t3_release(s->dep_tex);
  cw_rt_free(s->col);
  cw_rt_free(s->dep);
  memset(s, 0, sizeof *s);
}

bool cw__water_screen_copy_ok(const cw_pass_ctx *ctx) {
  const cw_pipeline *p = ctx->pipeline;
  if (!ctx->offscreen || !ctx->scene || !p->scene_draw_rt || !ctx->scene->depth_tex) return false;
#if CW_WGPU
  /* (compatibility mode: no read of a multisampled depth) */
  if (wgpu_run() && p->scene_draw_rt != ctx->scene && !cw__pw_core()) return false;
#endif
  return true;
}

static bool ensure(water_screen_copy *s, int w, int h, cw_rt_format f) {
  bool wg = wgpu_run();
  if (s->col && s->col->w == w && s->col->h == h && (wg || s->col->format == f) && (!wg || s->dep)) return true;
  cw__water_screen_copy_free(s);
  if (wg) {
#if CW_WGPU
    /* (R11G11B10 float where the device renders it: half the bytes of RGBA16F to write and to read, and the surface
     * reads only the colour; this copy is bandwidth on an integrated GPU) */
    s->col = cw_rt_new(w, h, cw__small_hdr_render ? CW__RT_RG11B10F : CW_RT_RGBA16F, false);
    s->dep = cw_rt_new(w, h, CW__RT_R32F, false);
    if (!s->col || !s->dep) {
      cw__water_screen_copy_free(s);
      return false;
    }
    s->col_tex = t3_texture_from_wgpu(cw__pw_texture(s->col->tex), cw__pw_view(s->col->tex), w, h, 1, false, false);
    s->dep_tex = t3_texture_from_wgpu(cw__pw_texture(s->dep->tex), cw__pw_view(s->dep->tex), w, h, 1, false, false);
#endif
  } else {
    /* the scene's own format and depth (a blit from a multisampled framebuffer needs them the same) */
    s->col = cw_rt_new(w, h, f, true);
    if (!s->col || !s->col->depth_tex) {
      cw__water_screen_copy_free(s);
      return false;
    }
    s->col_tex = t3_texture_from_gl(s->col->tex, w, h, 1, false, false);
    s->dep_tex = t3_texture_from_gl(s->col->depth_tex, w, h, 1, false, false);
  }
  s->w = w, s->h = h;
  if (!s->col_tex || !s->dep_tex) {
    cw__water_screen_copy_free(s);
    return false;
  }
  return true;
}

bool cw__water_screen_copy(cw_pass_ctx *ctx, water_screen_copy *s) {
  s->ok = false;
  if (!cw__water_screen_copy_ok(ctx)) return false;
  const cw_rt *scene = ctx->scene, *draw = ctx->pipeline->scene_draw_rt;
  int w = scene->w, h = scene->h;
  if (!ensure(s, w, h, scene->format)) return false;
  if (wgpu_run()) {
#if CW_WGPU
    /* the scene colour (each render pass into the multisampled colour resolves into it), then the depth: z rows
     * (2, 1, 0, -1) make the copy store the window depth itself, as the planar refraction's (refraction_wgpu.c) */
    static const float raw[4] = { 2, 1, 0, -1 };
    cw__pw_color_copy_flip(scene->tex, s->col);
    cw__pw_depth_copy_flip(ctx, draw, s->dep, raw);
    cw__pw_state_reset();
    cw__pw_bind_target(draw); /* (the phase's target again, for the draws over it) */
#endif
  } else {
    /* a multisampled scene resolved first into the scene target (the opaque phase's end resolves into it again: a blit
     * from a multisampled framebuffer cannot turn its rows over), then the rows turned over into the copy */
    if (draw->fbo != scene->fbo) {
      glBindFramebuffer(GL_READ_FRAMEBUFFER, draw->fbo);
      glBindFramebuffer(GL_DRAW_FRAMEBUFFER, scene->fbo);
      glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT, GL_NEAREST);
    }
    glBindFramebuffer(GL_READ_FRAMEBUFFER, scene->fbo);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, s->col->fbo);
    glBlitFramebuffer(0, 0, w, h, 0, h, w, 0, GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT, GL_NEAREST);
    glBindFramebuffer(GL_FRAMEBUFFER, draw->fbo);
    if (ctx->renderer) t3_renderer_reset_bindings(ctx->renderer);
  }
  s->ok = true;
  return true;
}
