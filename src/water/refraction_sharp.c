/* Water3D's sharp crossing meshes (refraction_sharp): the meshes that cross the surface (a hull, a rider's legs, a
 * buoy, a post) left out of the planar refraction, which stays at its own scale (half the view at High), and drawn
 * into a colour + depth target of their own at the view's size. The surface reads the nearer of the two at each point
 * (water_shading.mjs), so an outline under the line follows the object instead of the half-size target's texels,
 * while the floor and everything else under the water is shaded at the planar refraction's size. The meshes are drawn
 * with three.c's t3_renderer_render_objects_lit, lit as the planar refraction's render lit the scene, from its camera
 * (the same oblique near plane): their window depth and the planar target's compare directly.
 *
 * GL: a three.c render target with a depth texture (rows top-down, as the planar target's), read as it is.
 * WebGPU: an engine colour + depth target and the depth copied into R32Float (the window depth, 3e38 where nothing
 * was drawn), as the planar refraction (refraction_wgpu.c); the copy only over the meshes' rectangle, the one part
 * the surface reads. */
#include <string.h>

#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "../render/pipeline_internal.h"
#include "water_internal.h"
#if CW_WGPU
#include "../render/pipeline_wgpu.h"
#endif

static bool wgpu_run(void) { return cw_gpu_backend() == CW_GPU_WEBGPU; }

void cw__water_sharp_free(water3d *d) {
  if (d->sharp) t3_release(d->sharp);
  if (d->wg_scol_tex) t3_release(d->wg_scol_tex);
  if (d->wg_sdep_tex) t3_release(d->wg_sdep_tex);
  cw_rt_free(d->wg_scol);
  cw_rt_free(d->wg_sdep);
  d->sharp = NULL;
  d->wg_scol_tex = d->wg_sdep_tex = NULL;
  d->wg_scol = d->wg_sdep = NULL;
  d->sharp_on = false;
}

static t3_render_target *gl_target(t3_render_target *rt, int w, int h) {
  if (rt && (rt->width != w || rt->height != h || !rt->depth_texture)) {
    t3_release(rt);
    rt = NULL;
  }
  if (!rt) {
    t3_render_target_options o = t3_render_target_options_default();
    o.type = T3_HALF_FLOAT_TYPE;
    t3_texture *dt = t3_depth_texture_new(w, h, 0);
    o.depth_texture = dt;
    rt = t3_render_target_new(w, h, &o);
    if (dt) t3_release(dt);
  }
  return rt;
}

#if CW_WGPU
static bool wg_ensure(water3d *d, int w, int h) {
  if (d->wg_scol && d->wg_scol->w == w && d->wg_scol->h == h && d->wg_sdep) return true;
  if (d->wg_scol_tex) t3_release(d->wg_scol_tex);
  if (d->wg_sdep_tex) t3_release(d->wg_sdep_tex);
  cw_rt_free(d->wg_scol);
  cw_rt_free(d->wg_sdep);
  d->wg_scol_tex = d->wg_sdep_tex = NULL;
  /* (R11G11B10 float where the device renders it: half the bytes of RGBA16F to clear, write and read; the surface caps
   * what it reads at 2) */
  d->wg_scol = cw_rt_new(w, h, cw__small_hdr_render ? CW__RT_RG11B10F : CW_RT_RGBA16F, true);
  d->wg_sdep = cw_rt_new(w, h, CW__RT_R32F, false);
  if (!d->wg_scol || !d->wg_sdep) {
    cw_rt_free(d->wg_scol);
    cw_rt_free(d->wg_sdep);
    d->wg_scol = d->wg_sdep = NULL;
    return false;
  }
  d->wg_scol_tex = t3_texture_from_wgpu(cw__pw_texture(d->wg_scol->tex), cw__pw_view(d->wg_scol->tex), w, h, 1, false, false);
  d->wg_sdep_tex = t3_texture_from_wgpu(cw__pw_texture(d->wg_sdep->tex), cw__pw_view(d->wg_sdep->tex), w, h, 1, false, false);
  return d->wg_scol_tex && d->wg_sdep_tex;
}
#endif

bool cw__water_sharp_render(cw_pass_ctx *ctx, water3d *d, t3_camera *cam, t3_object *const *objs, int n, int w, int h,
                            const int rect[4]) {
  d->sharp_on = false;
  t3_renderer *r = ctx->renderer;
  if (!r || !cam || n <= 0 || w < 1 || h < 1) return false;
  if (wgpu_run()) {
#if CW_WGPU
    if (!wg_ensure(d, w, h)) return false;
    cw_rt *c = d->wg_scol, *z = d->wg_sdep;
    /* (cleared whole: a clear is the render pass's load, nearly free; what is not drawn has depth 1 and is never read
     * as a mesh) */
    t3_external_target et = {
      .color = (uintptr_t)cw__pw_attach(c->tex), .depth = (uintptr_t)cw__pw_attach(c->depth_tex),
      .color_format = (int)cw__pw_format(c->tex), .depth_format = (int)cw__pw_format(c->depth_tex), .samples = 1,
      .load_color = false, .load_depth = false, .clear_rgba = { 0, 0, 0, 1 }, .clear_depth = cw_gpu_reversed_depth() ? 0.0f : 1.0f,
      .x = 0, .y = 0, .w = w, .h = h, .flip_y = false,
    };
    cw__pw_timing_span((void *)cw__pw_encoder(), false);
    t3_renderer_set_external_encoder(r, (uintptr_t)cw__pw_encoder());
    t3_renderer_set_external_target(r, &et);
    t3_renderer_render_objects_lit(r, ctx->scene3d, cam, objs, n);
    t3_renderer_set_external_target(r, NULL);
    t3_renderer_set_external_encoder(r, 0);
    cw__pw_timing_span((void *)cw__pw_encoder(), true);
    /* the window depth into R32Float, over the meshes' rectangle only (the surface reads no other part): the copy's
     * draw is scissored to it as to a split screen view's (rows top-down: the target is not drawn flipped) */
    /* (cleared whole first, to 1: the surface may read any texel of it once a pixel is near a mesh) */
    cw_pass_bind_target(ctx, z);
    cw_pass_clear(1, 1, 1, 1, false);
    cw__view_clip saved = cw__vclip;
    cw__vclip.on = true;
    memcpy(cw__vclip.rect, rect, sizeof cw__vclip.rect);
    cw__vclip.full_w = w, cw__vclip.full_h = h;
    static const float raw[4] = { 2, 1, 0, -1 };
    cw__pw_depth_copy(ctx, c, z, raw);
    cw__vclip = saved;
    d->sharp_on = true;
#endif
  } else {
    d->sharp = gl_target(d->sharp, w, h);
    if (!d->sharp) return false;
    t3_renderer_reset_bindings(r);
    t3_render_target *prev = t3_renderer_get_render_target(r);
    bool auto_clear = t3_renderer_get_auto_clear(r);
    t3_renderer_set_auto_clear(r, true); /* (depth 1 where no mesh is) */
    t3_renderer_set_render_target(r, d->sharp);
    t3_renderer_render_objects_lit(r, ctx->scene3d, cam, objs, n);
    t3_renderer_set_render_target(r, prev);
    t3_renderer_set_auto_clear(r, auto_clear);
    t3_renderer_reset_bindings(r);
    d->sharp_on = d->sharp->depth_texture != NULL;
  }
  return d->sharp_on;
}
