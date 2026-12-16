/* The terrain's GPU side (cartwheel/terrain.h): textures, the patch grids,
 * the instanced meshes the selection fills, and the fill hook of the
 * terrain extensions (src/terrain/extensions/terrain_shading.mjs names what
 * it sets).
 *
 * Four instanced meshes: {near, far} x {full grid, half grid}. Each patch is
 * one instance; its matrix scales the unit grid (vertices at y = 1) to the
 * patch and carries the patch's level plus one in its Y column, which the
 * vertex stage reads back from positionLocal.y (the grid's y is 1, so that is
 * exactly what lands there; never zero, so r187's instance normal transform
 * stays finite). The objects are never frustum culled by
 * three.c: the selection culled the patches.
 *
 * Textures:
 *   heights   (size + 1)^2 R32UI, nearest: the uint16 steps (read with
 *             textureLoad: exact; r187 types only 32-bit textures as integer)
 *   normals   (size + 1)^2 RGBA8, linear + mipmaps: normal x, z in R, G
 *   control   (size + 1)^2 R32UI, nearest: the Terrain3D control words
 *   pair      (size + 2)^2 RGBA32UI, nearest: per control cell (the four texels
 *             a point between their centres blends), the layers in it (up to
 *             three) and each one's share at the four texels (pair_rows): the
 *             shader's choice of a point's two layers, made here
 *   macro     at most 1024^2 RGBA8, linear + mipmaps, sRGB data decoded in
 *             the shader: the layers' mean colours blended by the control
 *             map (the distant colour)
 *   albedo, layer normals: RGBA8 array textures of 8 layers of TR_TILE^2,
 *             linear + mipmaps, repeat-wrapped (albedo + height as sRGB
 *             data decoded in the shader; normal + roughness). */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/jobs.h"
#include "cartwheel/math.h"
#include "cartwheel/platform.h"
#include "cartwheel/quality.h"
#include "cartwheel/shading.h"
#include "terrain_internal.h"
#include "../render/pipeline_internal.h"
#include "../render/view_layers.h"
#include "render/ext_slots.h"
#include "layer_bc.h"
#include "cartwheel/gpu.h"
#include "../resource/resource_internal.h"



/* the instanced meshes of every terrain, for the fill hook to find its terrain by the drawn object
 * (any number of terrains: a streamed world has one per loaded cell) */
void cw_terrain_set_side_detile(cw_terrain *t, float amount) { if (t) t->def.side_detile = amount; }

static cw_map g_objs;
static bool g_objs_init;

static void reg_obj(const void *obj, cw_terrain *t) {
  if (!g_objs_init) cw_map_init(&g_objs, CW_MEM_RENDER), g_objs_init = true;
  cw_map_set(&g_objs, (uint64_t)(uintptr_t)obj, (uint64_t)(uintptr_t)t);
}
static void unreg_obj(const void *obj) {
  if (g_objs_init) cw_map_remove(&g_objs, (uint64_t)(uintptr_t)obj);
}
static cw_terrain *terrain_of_obj(const void *obj) {
  uint64_t v;
  return g_objs_init && cw_map_get(&g_objs, (uint64_t)(uintptr_t)obj, &v) ? (cw_terrain *)(uintptr_t)v : NULL;
}

/* terrains drawing their near patches with the near-ground options' program (debug field cw.terrain.fx), and of those
 * the ones with the rotation blend across texels (cw.terrain.uv) */
static int32_t g_fx_terrains, g_uv_terrains;

static tr_gpu *gpu(cw_terrain *t) {
  if (!t->gpu) {
    static bool reg;
    if (!reg) reg = true, cw_debug_i32("cw.terrain.fx", &g_fx_terrains), cw_debug_i32("cw.terrain.uv", &g_uv_terrains);
    tr_gpu *g = cw_calloc(1, sizeof(tr_gpu), CW_MEM_RENDER);
    g->root = t3_group_new();
    t->gpu = g;
  }
  return t->gpu;
}

int cw__terrain_quality(const cw_terrain *t) { return t->quality >= 0 ? t->quality : (int)cw_quality_get(); }

float cw__terrain_far(const cw_terrain *t) {
  static const float mul[CW_QUALITY_COUNT] = { 0.5f, 0.5f, 0.75f, 1.0f, 1.5f }; /* Very Low as Low (nearer, the far shading blurs the ground in front of the camera) */
  return t->def.far_distance * mul[cw__terrain_quality(t)];
}

/* the near program: the quality's, with the near-ground options (rotation blend, macro variation, parallax) only while
 * the terrain uses one, so a terrain that uses none draws the program it always drew; and of those, the one with the
 * rotation blend across control texels (terrainfx*uv) only while it has texels to blend (wants_uv) */
static const char *near_ext(int q, bool fx, bool uv) {
  if (fx && uv) return q >= CW_QUALITY_HIGH ? "terrainfxuv" : q > CW_QUALITY_VERY_LOW ? "terrainfxlowuv" : "terrainfxminuv";
  if (fx) return q >= CW_QUALITY_HIGH ? "terrainfx" : q > CW_QUALITY_VERY_LOW ? "terrainfxlow" : "terrainfxmin";
  return q >= CW_QUALITY_HIGH ? "terrain" : q > CW_QUALITY_VERY_LOW ? "terrainlow" : "terrainmin";
}
/* parallax steps per pixel at each quality (Very Low .. Ultra) */
static const float POM_STEPS[CW_QUALITY_COUNT] = { 0, 0, 4, 8, 16 };
/* uv_blend on and neighbouring control texels that differ in uv rotation or scale: the blend program. Without such
 * texels the blend reads every point as its nearest texel, as the program without it does. CW_TEST_TERRAIN_UV_BLEND=1:
 * the blend program whenever an fx program draws (a control: the same picture from the larger program); =0: never (a
 * control: rotations drawn with their seams) */
static bool wants_uv(const cw_terrain *t) {
  static int force = -2;
  if (force == -2 && cw_frame_index() > 0) {
    const char *e = cw_test_env("CW_TEST_TERRAIN_UV_BLEND");
    force = e && *e ? atoi(e) != 0 : -1;
  }
  if (force >= 0) return force > 0;
  const tr_gpu *g = t->gpu;
  return t->def.uv_blend && g && g->uvdiff > 0;
}
static bool wants_fx(const cw_terrain *t, int q) {
  const tr_gpu *g = t->gpu;
  /* CW_TEST_TERRAIN_FX=1: the fx program whatever the terrain uses (a gate's control: what it costs a terrain
   * that uses none) */
  static int force = -1;
  if (force < 0 && cw_frame_index() > 0) force = cw_test_env("CW_TEST_TERRAIN_FX") != NULL;
  if (force > 0) return true;
  /* a control map whose texels differ in uv rotation or scale needs the fx program only to blend them (uv_blend):
   * without it the plain program reads the nearest texel's, as it always did */
  if ((t->def.uv_blend && g && g->uvdiff > 0) || t->def.macro_tint > 0 || t->def.macro_layer > 0) return true;
  if (POM_STEPS[CW_CLAMP(q, 0, CW_QUALITY_COUNT - 1)] > 0)
    for (int i = 0; i < CW_TERRAIN_LAYERS; i++)
      if (t->layer[i].parallax > 0) return true;
  return false;
}

/* ── textures ───────────────────────────────────────────────────────── */

static t3_texture *data_tex(int w, int h, bool linear, bool srgb) {
  t3_texture *x = t3_data_texture_new(w, h, NULL);
  if (!x->pixels) x->pixels = t3_malloc((size_t)w * h * 4);
  memset(x->pixels, 0, (size_t)w * h * 4);
  x->wrap_s = x->wrap_t = T3_CLAMP_TO_EDGE;
  if (linear) {
    x->mag_filter = T3_LINEAR;
    x->min_filter = T3_LINEAR_MIPMAP_LINEAR;
    x->generate_mipmaps = true;
  } else {
    x->mag_filter = x->min_filter = T3_NEAREST;
    x->generate_mipmaps = false;
  }
  if (srgb) x->color_space = T3_SRGB_COLOR_SPACE;
  return x;
}

typedef struct rect_job {
  cw_terrain *t;
  int x0, z0, x1, z1;
} rect_job;

static void heights_rows(int begin, int end, int worker, void *u) {
  (void)worker;
  rect_job *j = u;
  cw_terrain *t = j->t;
  tr_gpu *g = t->gpu;
  for (int z = j->z0 + begin; z < j->z0 + end; z++)
    for (int x = j->x0; x <= j->x1; x++) {
      uint16_t q = t->h[tr_idx(t, x, z)];
      ((uint32_t *)g->heights->pixels)[tr_idx(t, x, z)] = q;
    }
}

static void normal_rows(int begin, int end, int worker, void *u) {
  (void)worker;
  rect_job *j = u;
  cw_terrain *t = j->t;
  tr_gpu *g = t->gpu;
  float inv2 = t->sy / (2.0f * t->def.vertex_spacing);
  for (int z = j->z0 + begin; z < j->z0 + end; z++)
    for (int x = j->x0; x <= j->x1; x++) {
      int xa = CW_MAX(x - 1, 0), xb = CW_MIN(x + 1, t->nx - 1), za = CW_MAX(z - 1, 0), zb = CW_MIN(z + 1, t->nz - 1);
      float dx = ((float)t->h[tr_idx(t, xb, z)] - (float)t->h[tr_idx(t, xa, z)]) * inv2 * 2.0f / (float)(xb - xa);
      float dz = ((float)t->h[tr_idx(t, x, zb)] - (float)t->h[tr_idx(t, x, za)]) * inv2 * 2.0f / (float)(zb - za);
      float l = sqrtf(dx * dx + 1 + dz * dz);
      uint8_t *p = &g->normals->pixels[4 * (size_t)tr_idx(t, x, z)];
      p[0] = (uint8_t)cw_clampf((-dx / l) * 127.5f + 127.5f + 0.5f, 0, 255);
      p[1] = (uint8_t)cw_clampf((-dz / l) * 127.5f + 127.5f + 0.5f, 0, 255);
      p[2] = 255, p[3] = 255;
    }
}

static void control_rows(int begin, int end, int worker, void *u) {
  (void)worker;
  rect_job *j = u;
  cw_terrain *t = j->t;
  tr_gpu *g = t->gpu;
  for (int z = j->z0 + begin; z < j->z0 + end; z++)
    for (int x = j->x0; x <= j->x1; x++) {
      ((uint32_t *)g->control->pixels)[tr_idx(t, x, z)] = t->ctl[tr_idx(t, x, z)];
    }
}

/* the pair texture's cells for control texels x0..x1, z0..z1 (cell c holds texels c - 1 and c, clamped to the map:
 * the shader's i0 + 1). Word 0: the count (bits 0-1) and the layer ids (3 bits each from bit 2); words 1-3: each
 * layer's share at the four texels, a byte each (255 = all of the texel), in the order (i0, i0) (i0 + 1, i0)
 * (i0, i0 + 1) (i0 + 1, i0 + 1). A layer's share at a texel is 1 - blend as its base, blend as its overlay (Terrain3D's
 * blend); more than three layers in one cell keep the three with the most share (four or more meet in a cell
 * almost never). */
static void pair_rows(int begin, int end, int worker, void *u) {
  (void)worker;
  rect_job *j = u;
  cw_terrain *t = j->t;
  tr_gpu *g = t->gpu;
  uint32_t *out = (uint32_t *)g->pair->pixels;
  int pw = t->nx + 1;
  for (int pz = j->z0 + begin; pz < j->z0 + end; pz++)
    for (int px = j->x0; px <= j->x1; px++) {
      int lay[8], nl = 0, sh[8][4], tot[8];
      uint32_t uv0 = 0;
      bool uvdiff = false;
      for (int k = 0; k < 4; k++) {
        int x = CW_CLAMP(px - 1 + (k & 1), 0, t->nx - 1), z = CW_CLAMP(pz - 1 + (k >> 1), 0, t->nz - 1);
        uint32_t c = t->ctl[tr_idx(t, x, z)];
        /* uv rotation and scale (bits 13..7): do the four agree? */
        if (k == 0) uv0 = (c >> 7) & 127;
        else uvdiff |= ((c >> 7) & 127) != uv0;
        int base = CW_MIN((int)(c >> 27) & 31, 7), over = CW_MIN((int)(c >> 22) & 31, 7), blend = (int)(c >> 14) & 255;
        int ids[2] = { base, over }, s[2] = { 255 - blend, blend };
        for (int q = 0; q < 2; q++) {
          if (!s[q]) continue;
          int i = 0;
          while (i < nl && lay[i] != ids[q]) i++;
          if (i == nl) { lay[nl] = ids[q], tot[nl] = 0, memset(sh[nl], 0, sizeof sh[nl]), nl++; }
          sh[i][k] += s[q], tot[i] += s[q];
        }
      }
      /* the three with the most share, in that order (equals by layer id) */
      for (int a = 1; a < nl; a++)
        for (int b = a; b > 0 && (tot[b] > tot[b - 1] || (tot[b] == tot[b - 1] && lay[b] < lay[b - 1])); b--) {
          int tl = lay[b], tt = tot[b], ts[4];
          memcpy(ts, sh[b], sizeof ts);
          lay[b] = lay[b - 1], tot[b] = tot[b - 1], memcpy(sh[b], sh[b - 1], sizeof ts);
          lay[b - 1] = tl, tot[b - 1] = tt, memcpy(sh[b - 1], ts, sizeof ts);
        }
      if (nl > 3) nl = 3;
      uint32_t *p = &out[4 * ((size_t)pz * pw + px)];
      g->uvdiff_rows[pz] += (int)uvdiff - (int)(p[0] >> 31); /* (a row is one job's) */
      p[0] = (uint32_t)nl | (uvdiff ? 1u << 31 : 0);
      for (int i = 0; i < 3; i++) {
        p[1 + i] = 0;
        if (i >= nl) continue;
        p[0] |= (uint32_t)lay[i] << (2 + 3 * i);
        for (int k = 0; k < 4; k++) p[1 + i] |= (uint32_t)CW_MIN(sh[i][k], 255) << (8 * k);
      }
    }
}
static void rect_parallel(cw_terrain *t, const int *r, cw_range_fn fn);
/* the pair cells a change of control texels r touches */
static void pair_update(cw_terrain *t, const int *r) {
  int q[4] = { r[0], r[1], CW_MIN(r[2] + 1, t->nx), CW_MIN(r[3] + 1, t->nz) };
  rect_parallel(t, q, pair_rows);
  tr_gpu *g = t->gpu;
  g->uvdiff = 0;
  for (int z = 0; z <= t->nz; z++) g->uvdiff += g->uvdiff_rows[z];
}

static float linear_to_srgb(float c) {
  c = cw_clampf(c, 0, 1);
  return c <= 0.0031308f ? c * 12.92f : 1.055f * powf(c, 1 / 2.4f) - 0.055f;
}

static void macro_rows(int begin, int end, int worker, void *u) {
  (void)worker;
  cw_terrain *t = u;
  tr_gpu *g = t->gpu;
  int d = g->mdiv;
  for (int mz = begin; mz < end; mz++)
    for (int mx = 0; mx < g->mw; mx++) {
      float acc[3] = { 0, 0, 0 };
      int n = 0;
      /* the block of samples this texel stands for, every other one */
      for (int z = mz * d; z <= CW_MIN(mz * d + d - 1, t->nz - 1); z += (d > 2 ? 2 : 1))
        for (int x = mx * d; x <= CW_MIN(mx * d + d - 1, t->nx - 1); x += (d > 2 ? 2 : 1)) {
          uint32_t c = t->ctl[tr_idx(t, x, z)];
          int a = CW_MIN((int)(c >> 27), CW_TERRAIN_LAYERS - 1), b = CW_MIN((int)((c >> 22) & 31), CW_TERRAIN_LAYERS - 1);
          float w = (float)((c >> 14) & 255) / 255.0f;
          for (int k = 0; k < 3; k++) acc[k] += t->layer[a].mean[k] + (t->layer[b].mean[k] - t->layer[a].mean[k]) * w;
          n++;
        }
      uint8_t *p = &g->macro->pixels[4 * ((size_t)mz * g->mw + mx)];
      for (int k = 0; k < 3; k++) p[k] = (uint8_t)(linear_to_srgb(acc[k] / (float)CW_MAX(n, 1)) * 255.0f + 0.5f);
      p[3] = 255;
    }
}

/* the layers into an array texture, one layer each (a default where none is set) */
static void build_layers(cw_terrain *t, t3_texture *tex, bool normal) {
  static const uint8_t def_albedo[4] = { 128, 128, 128, 128 }, def_normal[4] = { 128, 128, 255, 230 };
  size_t n = (size_t)TR_TILE * TR_TILE;
  for (int i = 0; i < CW_TERRAIN_LAYERS; i++) {
    const uint8_t *src = normal ? t->layer[i].normal : t->layer[i].albedo;
    uint8_t *dst = tex->pixels + 4 * n * (size_t)i;
    if (src) memcpy(dst, src, 4 * n);
    else
      for (size_t k = 0; k < n; k++) memcpy(dst + 4 * k, normal ? def_normal : def_albedo, 4);
  }
  tex->version++;
}

/* ── BC7 layer arrays (layer_bc.h) ─────────────────────────────────── */
/* the default layers' colours (build_layers' def_albedo, def_normal) as one BC7 block each, bc7e's, decoding to them
 * exactly (a default layer is one colour on every level) */
static const uint8_t bc_def[2][16] = {
  { 0x20, 0xa1, 0x7f, 0xe8, 0x1f, 0xfa, 0x03, 0x02, 0xae, 0xaa, 0xaa, 0xaa, 0x00, 0x00, 0x00, 0x00 },
  { 0x20, 0xa1, 0x7f, 0xe8, 0xff, 0xff, 0x9b, 0x9b, 0xaf, 0xaa, 0xaa, 0xaa, 0x00, 0x00, 0x00, 0x00 },
};
/* one array (normal: the normal-roughness maps) in BC7 from the layers' chains, or NULL when a layer with pixels has
 * none (pixels set from code, an image of another size, no .cwlayer file) */
static t3_texture *bc_array(const cw_terrain *t, bool normal) {
  for (int i = 0; i < CW_TERRAIN_LAYERS; i++) {
    const uint8_t *px = normal ? t->layer[i].normal : t->layer[i].albedo, *bc = normal ? t->layer[i].bc_normal : t->layer[i].bc_albedo;
    if (px && !bc) return NULL;
  }
  int levels = cw_layer_bc_levels(TR_TILE);
  size_t total = cw_layer_bc_bytes(TR_TILE) * CW_TERRAIN_LAYERS;
  uint8_t *d = cw_alloc(total, CW_MEM_RENDER), *o = d;
  size_t at = 0;   /* (the level's offset in each layer's chain) */
  for (int l = 0; l < levels; l++) {
    size_t lb = cw_layer_bc_level_bytes(TR_TILE, l);
    for (int i = 0; i < CW_TERRAIN_LAYERS; i++) {
      const uint8_t *bc = normal ? t->layer[i].bc_normal : t->layer[i].bc_albedo;
      if (bc) memcpy(o, bc + at, lb);
      else for (size_t k = 0; k < lb; k += 16) memcpy(o + k, bc_def[normal], 16);
      o += lb;
    }
    at += lb;
  }
  t3_texture *x = t3_compressed_array_texture_new(TR_TILE, TR_TILE, CW_TERRAIN_LAYERS, T3_RGBA_BPTC_FORMAT, levels, d, total);
  cw_free(d);
  if (x) {   /* (as layer_array's) */
    x->mag_filter = T3_LINEAR;
    x->min_filter = T3_LINEAR_MIPMAP_LINEAR;
    x->anisotropy = 8;
    x->wrap_s = x->wrap_t = T3_REPEAT;
  }
  return x;
}
static void bc_arrays(cw_terrain *t, tr_gpu *g) {
  if (g->albedo_bc) t3_release(g->albedo_bc);
  if (g->lnormal_bc) t3_release(g->lnormal_bc);
  g->albedo_bc = bc_array(t, false);
  g->lnormal_bc = g->albedo_bc ? bc_array(t, true) : NULL;
  if (!g->lnormal_bc && g->albedo_bc) { t3_release(g->albedo_bc); g->albedo_bc = NULL; }
}
/* the arrays a draw reads: BC7 where the device samples it in hardware (WebGPU texture-compression-bc; GL, the format proven by a
 * draw, cw__tex_bc7_ok; not a software device, cw__gpu_software) and the terrain has them. CW_TEST_TERRAIN_BC=0: RGBA8
 * always (the control) */
static int32_t bc_drawn; /* debug field host.terrain.bc7: the last frame's terrain drew its layers in BC7 */
static int32_t bc_device; /* debug field host.terrain.bc7_device: 1 the device samples BC7 in hardware (the BC7 arrays are
                           * drawn), 2 it samples BC7 but rasterises in software (decoding blocks per fetch: the RGBA8
                           * arrays are drawn, cw__gpu_software), 0 it does not sample BC7 */
static bool bc_use(const t3_renderer *r, const tr_gpu *g) {
  static bool field;
  if (!field) field = true, cw_debug_i32("host.terrain.bc7", &bc_drawn), cw_debug_i32("host.terrain.bc7_device", &bc_device);
  const char *e = cw_test_env("CW_TEST_TERRAIN_BC");   /* (read each time: NULL in the first frame, cw_test_env) */
  bool off = e && *e && !atoi(e);
  static int ok = -1, sw = 0;
  if (ok < 0 && r) {
    ok = cw_gpu_backend() == CW_GPU_WEBGPU ? t3_renderer_texture_format_supported(r, T3_RGBA_BPTC_FORMAT) : cw__tex_bc7_ok();
    sw = ok && cw__gpu_software();
  }
  /* CW_TEST_TERRAIN_BC_SOFTWARE=1: the device taken as a software one (terrain-bc7's control on a GPU) */
  const char *se = cw_test_env("CW_TEST_TERRAIN_BC_SOFTWARE");
  bool soft = sw || (se && *se && atoi(se));
  bc_device = ok > 0 ? (soft ? 2 : 1) : 0;
  bool use = !off && bc_device == 1 && g->albedo_bc && g->lnormal_bc;
  bc_drawn = use;
  return use;
}

static t3_texture *layer_array(void) {
  t3_texture *x = t3_data_array_texture_new(TR_TILE, TR_TILE, CW_TERRAIN_LAYERS, NULL, T3_RGBA_FORMAT, T3_UNSIGNED_BYTE_TYPE);
  x->mag_filter = T3_LINEAR;
  x->min_filter = T3_LINEAR_MIPMAP_LINEAR;
  x->generate_mipmaps = true;
  x->anisotropy = 8;
  x->wrap_s = x->wrap_t = T3_REPEAT;
  return x;
}

/* ── meshes ─────────────────────────────────────────────────────────── */

/* the patch grid: (n + 1)^2 vertices at y = 1 over the unit square, plus a skirt: the border's 4n
 * vertices again with uv.x + 2, which the vertex stage hangs below the edge, joined to it by a strip
 * (it fills the rasterizer's pinholes at T-junctions between levels) */
static t3_geometry *grid_geometry(int n) {
  int nv0 = (n + 1) * (n + 1), nb = 4 * n, nv = nv0 + nb;
  float *pos = cw_alloc(sizeof(float) * 3 * (size_t)nv, CW_MEM_RENDER);
  float *nrm = cw_alloc(sizeof(float) * 3 * (size_t)nv, CW_MEM_RENDER);
  float *uv = cw_alloc(sizeof(float) * 2 * (size_t)nv, CW_MEM_RENDER);
  for (int j = 0; j <= n; j++)
    for (int i = 0; i <= n; i++) {
      int v = j * (n + 1) + i;
      pos[3 * v] = (float)i / (float)n, pos[3 * v + 1] = 1, pos[3 * v + 2] = (float)j / (float)n;
      nrm[3 * v] = 0, nrm[3 * v + 1] = 1, nrm[3 * v + 2] = 0;
      uv[2 * v] = (float)i / (float)n, uv[2 * v + 1] = (float)j / (float)n;
    }
  /* the border, counter-clockwise from above: (0,0) .. (n,0) .. (n,n) .. (0,n) */
  int border[4 * 64];
  int b = 0;
  for (int i = 0; i < n; i++) border[b++] = i;                         /* z = 0, x rising */
  for (int j = 0; j < n; j++) border[b++] = j * (n + 1) + n;           /* x = n, z rising */
  for (int i = n; i > 0; i--) border[b++] = n * (n + 1) + i;           /* z = n, x falling */
  for (int j = n; j > 0; j--) border[b++] = j * (n + 1);               /* x = 0, z falling */
  for (int k = 0; k < nb; k++) {
    int s = border[k], v = nv0 + k;
    memcpy(&pos[3 * v], &pos[3 * s], 3 * sizeof(float));
    memcpy(&nrm[3 * v], &nrm[3 * s], 3 * sizeof(float));
    uv[2 * v] = uv[2 * s] + 2, uv[2 * v + 1] = uv[2 * s + 1];
  }
  int ni = 6 * n * n + 6 * nb;
  uint16_t *idx = cw_alloc(sizeof(uint16_t) * (size_t)ni, CW_MEM_RENDER);
  int k = 0;
  for (int j = 0; j < n; j++)
    for (int i = 0; i < n; i++) {
      uint16_t a = (uint16_t)(j * (n + 1) + i), bb = (uint16_t)(a + 1), c = (uint16_t)(a + n + 1), d = (uint16_t)(c + 1);
      /* Box3D's split: the diagonal from (x, z + 1) to (x + 1, z); counter-clockwise from above */
      idx[k++] = a, idx[k++] = c, idx[k++] = bb;
      idx[k++] = c, idx[k++] = d, idx[k++] = bb;
    }
  for (int e = 0; e < nb; e++) {
    /* a quad from border edge (p0, p1) down to its skirt (q0, q1), facing out of the patch */
    uint16_t p0 = (uint16_t)border[e], p1 = (uint16_t)border[(e + 1) % nb];
    uint16_t q0 = (uint16_t)(nv0 + e), q1 = (uint16_t)(nv0 + (e + 1) % nb);
    idx[k++] = p0, idx[k++] = q0, idx[k++] = p1;
    idx[k++] = p1, idx[k++] = q0, idx[k++] = q1;
  }
  t3_geometry *g = t3_geometry_new();
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, pos, nv, 3); t3_geometry_set_attribute(g, T3_ATTR_POSITION, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, nrm, nv, 3); t3_geometry_set_attribute(g, T3_ATTR_NORMAL, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, uv, nv, 2); t3_geometry_set_attribute(g, T3_ATTR_UV, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_UINT16, idx, ni, 1); t3_geometry_set_index(g, a_); t3_release(a_); }
  cw_free(pos);
  cw_free(nrm);
  cw_free(uv);
  cw_free(idx);
  return g;
}

/* the meshes view k draws (k > 0: a one-pass split screen's later views) */
static t3_instanced_mesh **view_im(tr_gpu *g, int view, int far, int half) { return view ? &g->view[view].im[far][half] : &g->im[far][half]; }
static int *view_cap(tr_gpu *g, int view, int far, int half) { return view ? &g->view[view].cap[far][half] : &g->cap[far][half]; }

static void make_mesh(cw_terrain *t, int view, int far, int half, int cap) {
  tr_gpu *g = t->gpu;
  t3_instanced_mesh *old = *view_im(g, view, far, half);
  t3_instanced_mesh *im = t3_instanced_mesh_new(g->grid[half], far ? g->mat_far : g->mat_near, cap);
  im->count = 0;
  im->instance_matrix->usage = T3_DYNAMIC_DRAW;
  im->mesh.base.frustum_culled = false;
  /* the shadow maps are drawn once a frame, from the first view's selection (as the views drawn one at a time have them) */
  im->mesh.base.cast_shadow = !far && !t->def.no_shadow_cast && view == 0;
  im->mesh.base.layers = view ? cw__view_layer(view) : g->views ? cw__view_layer(0) : 1;
  im->mesh.base.receive_shadow = true;
  im->mesh.base.visible = false;
  im->mesh.base.render_order = far ? 1 : 0;
  if (old) {
    unreg_obj(old);
    t3_object_remove(g->root, old);
    t3_release(old);
  }
  *view_im(g, view, far, half) = im;
  *view_cap(g, view, far, half) = cap;
  reg_obj(im, t);
  t3_object_add(g->root, im);
}

static void ensure_gpu(cw_terrain *t) {
  tr_gpu *g = gpu(t);
  if (g->grid[0]) return;
  int G = t->def.grid_quads;
  g->grid[0] = grid_geometry(G);
  g->grid[1] = grid_geometry(G / 2);
  g->mat_near = t3_mesh_standard_material_new(0xffffff);
  g->mat_near->roughness = 1;
  g->mat_near->metalness = 0;
  g->near_q = cw__terrain_quality(t);
  g->near_fx = g->near_uv = false;
  t3_material_set_extension(g->mat_near, near_ext(g->near_q, false, false));
  g->mat_far = t3_mesh_standard_material_new(0xffffff);
  g->mat_far->roughness = 1;
  g->mat_far->metalness = 0;
  t3_material_set_extension(g->mat_far, "terrainfar");
  g->heights = t3_data_texture_new_format(t->nx, t->nz, NULL, T3_RED_INTEGER_FORMAT, T3_UNSIGNED_INT_TYPE);
  g->normals = data_tex(t->nx, t->nz, true, false);
  g->control = t3_data_texture_new_format(t->nx, t->nz, NULL, T3_RED_INTEGER_FORMAT, T3_UNSIGNED_INT_TYPE);
  g->pair = t3_data_texture_new_format(t->nx + 1, t->nz + 1, NULL, T3_RGBA_INTEGER_FORMAT, T3_UNSIGNED_INT_TYPE);
  memset(g->pair->pixels, 0, (size_t)(t->nx + 1) * (size_t)(t->nz + 1) * 16); /* (word 0 bit 31 is read back: pair_rows) */
  g->uvdiff_rows = cw_calloc((size_t)t->nz + 1, sizeof(int), CW_MEM_RENDER);
  g->uvdiff = 0;
  g->mdiv = 1;
  while ((t->nx - 1) / g->mdiv + 1 > 1025 || (t->nz - 1) / g->mdiv + 1 > 1025) g->mdiv *= 2;
  g->mw = (t->nx - 1) / g->mdiv + 1;
  g->mh = (t->nz - 1) / g->mdiv + 1;
  g->macro = data_tex(g->mw, g->mh, true, false);
  if (!g->albedo) g->albedo = layer_array();   /* (shared ones are set already) */
  if (!g->lnormal) g->lnormal = layer_array();
  for (int f = 0; f < 2; f++)
    for (int h = 0; h < 2; h++) make_mesh(t, 0, f, h, 256);
}

void cw__terrain_gpu_free(cw_terrain *t) {
  tr_gpu *g = t->gpu;
  if (!g) return;
  for (int v = 0; v < TR_VIEWS; v++)
    for (int f = 0; f < 2; f++)
      for (int h = 0; h < 2; h++) {
        t3_instanced_mesh *im = *view_im(g, v, f, h);
        if (!im) continue;
        unreg_obj(im);
        t3_object_remove(g->root, im);
        t3_release(im);
      }
  t3_texture *tx[] = { g->heights, g->normals, g->control, g->pair, g->macro, g->albedo, g->lnormal, g->albedo_bc, g->lnormal_bc };
  for (int i = 0; i < (int)CW_ARRAY_LEN(tx); i++)
    if (tx[i]) t3_release(tx[i]);
  if (g->grid[0]) t3_release(g->grid[0]);
  if (g->grid[1]) t3_release(g->grid[1]);
  if (g->mat_near) t3_release(g->mat_near);
  if (g->mat_far) t3_release(g->mat_far);
  if (g->scene) t3_object_remove(&g->scene->base, g->root);
  t3_release(g->root);
  cw_free(g->uvdiff_rows);
  if (g->near_fx) g_fx_terrains--;
  if (g->near_uv) g_uv_terrains--;
  cw_free(g);
  t->gpu = NULL;
}

void cw_terrain_add_to_scene(cw_terrain *t, t3_scene *scene) {
  if (!t) return;
  ensure_gpu(t);
  tr_gpu *g = t->gpu;
  if (g->scene == scene) return;
  if (g->scene) t3_object_remove(&g->scene->base, g->root);
  if (scene) t3_object_add(&scene->base, g->root);
  g->scene = scene;
  for (int i = 0; i < TR_MAX_SCATTER; i++)
    if (t->scatter[i]) cw__scatter_attach(t, t->scatter[i]);
}

t3_object *cw__terrain_parent(cw_terrain *t) { return t->gpu && ((tr_gpu *)t->gpu)->scene ? ((tr_gpu *)t->gpu)->root : NULL; }

void cw__terrain_set_shown(cw_terrain *t, bool shown) {
  if (t) gpu(t)->root->visible = shown;
}

t3_material *cw_terrain_material(cw_terrain *t) {
  if (!t) return NULL;
  ensure_gpu(t);
  return ((tr_gpu *)t->gpu)->mat_near;
}

void cw__terrain_gpu_share_layers(cw_terrain *t, cw_terrain *src) {
  ensure_gpu(src);
  tr_gpu *sg = src->gpu;
  if (src->layers_dirty && !src->layers_shared) {
    build_layers(src, sg->albedo, false);
    build_layers(src, sg->lnormal, true);
    bc_arrays(src, sg);
    src->layers_dirty = false;
  }
  tr_gpu *g = gpu(t);
  if (g->albedo) t3_release(g->albedo);
  if (g->lnormal) t3_release(g->lnormal);
  g->albedo = t3_retain(sg->albedo);
  g->lnormal = t3_retain(sg->lnormal);
  if (g->albedo_bc) t3_release(g->albedo_bc);
  if (g->lnormal_bc) t3_release(g->lnormal_bc);
  g->albedo_bc = sg->albedo_bc ? t3_retain(sg->albedo_bc) : NULL;
  g->lnormal_bc = sg->lnormal_bc ? t3_retain(sg->lnormal_bc) : NULL;
}

void cw__terrain_gpu_set_origin(cw_terrain *t) { (void)t; /* the uniforms carry the origin */ }

/* ── per frame ──────────────────────────────────────────────────────── */

static void rect_parallel(cw_terrain *t, const int *r, cw_range_fn fn) {
  rect_job j = { t, r[0], r[1], r[2], r[3] };
  cw_parallel_for(r[3] - r[1] + 1, 16, fn, &j);
}

void cw__terrain_gpu_update(cw_terrain *t) {
  double t0 = tr_now_ms();
  ensure_gpu(t);
  tr_gpu *g = t->gpu;
  if (t->dirty_h[0] <= t->dirty_h[2]) {
    rect_parallel(t, t->dirty_h, heights_rows);
    /* normals one sample beyond the edit (central differences) */
    int r[4] = { CW_MAX(t->dirty_h[0] - 1, 0), CW_MAX(t->dirty_h[1] - 1, 0), CW_MIN(t->dirty_h[2] + 1, t->nx - 1),
                 CW_MIN(t->dirty_h[3] + 1, t->nz - 1) };
    rect_parallel(t, r, normal_rows);
    g->heights->version++, g->normals->version++;
    t->dirty_h[0] = 1, t->dirty_h[2] = 0;
    t->normals_dirty = false;
  }
  if (t->dirty_c[0] <= t->dirty_c[2]) {
    rect_parallel(t, t->dirty_c, control_rows);
    pair_update(t, t->dirty_c);
    g->control->version++, g->pair->version++;
    t->dirty_c[0] = 1, t->dirty_c[2] = 0;
  }
  if (t->macro_dirty) {
    cw_parallel_for(g->mh, 8, macro_rows, t);
    g->macro->version++;
    t->macro_dirty = false;
  }
  if (t->layers_dirty && t->layers_shared) t->layers_dirty = false;
  if (t->layers_dirty) {
    build_layers(t, g->albedo, false);
    build_layers(t, g->lnormal, true);
    bc_arrays(t, g);
    t->layers_dirty = false;
  }
  int q = cw__terrain_quality(t);
  bool fx = wants_fx(t, q), uv = fx && wants_uv(t);
  if (q != g->near_q || fx != g->near_fx || uv != g->near_uv) {
    /* swap the surface part only: parts a game added (cartwheel/shading.h) and the lighting's stay */
    cw_shading_remove(g->mat_near, near_ext(g->near_q, g->near_fx, g->near_uv));
    g_fx_terrains += (int)fx - (int)g->near_fx;
    g_uv_terrains += (int)uv - (int)g->near_uv;
    g->near_q = q, g->near_fx = fx, g->near_uv = uv;
    cw_shading_add(g->mat_near, near_ext(q, fx, uv));
  }
  t->stats.upload_ms = (float)(tr_now_ms() - t0);
}

/* one-pass split screen: the first view's meshes on its layer while views draw together (each later view's are made
 * as it first draws); the later views' meshes out of sight while the views draw one at a time */
void cw__terrain_gpu_views(cw_terrain *t, int views) {
  tr_gpu *g = t->gpu;
  if (!g || !g->grid[0]) return;
  g->views = views;
  for (int f = 0; f < 2; f++)
    for (int h = 0; h < 2; h++) {
      if (g->im[f][h]) g->im[f][h]->mesh.base.layers = views ? cw__view_layer(0) : 1;
      for (int v = CW_MAX(views, 1); v < TR_VIEWS; v++)
        if (g->view[v].im[f][h]) g->view[v].im[f][h]->mesh.base.visible = false, g->view[v].im[f][h]->count = 0;
    }
}

/* the selected patches into the four meshes' instances (view k's: a one-pass split screen) */
void cw__terrain_gpu_draw_setup(cw_terrain *t, int view) {
  tr_gpu *g = t->gpu;
  if (view)
    for (int f = 0; f < 2; f++)
      for (int h = 0; h < 2; h++)
        if (!g->view[view].im[f][h]) make_mesh(t, view, f, h, 256);
  int need[2][2] = { { 0, 0 }, { 0, 0 } };
  for (int i = 0; i < t->patches.count; i++) need[t->patches.data[i].far][t->patches.data[i].half]++;
  for (int f = 0; f < 2; f++)
    for (int h = 0; h < 2; h++)
      if (need[f][h] > *view_cap(g, view, f, h)) {
        int c = *view_cap(g, view, f, h);
        while (c < need[f][h]) c *= 2;
        make_mesh(t, view, f, h, c);
      }
  int fill[2][2] = { { 0, 0 }, { 0, 0 } };
  float sp = t->def.vertex_spacing;
  for (int i = 0; i < t->patches.count; i++) {
    const tr_patch *p = &t->patches.data[i];
    t3_instanced_mesh *im = *view_im(g, view, p->far, p->half);
    float *m = t3_attribute_f32(im->instance_matrix) + 16 * fill[p->far][p->half]++;
    float s = (float)p->size * sp;
    /* column major: x scaled to the patch, Y column = the level + 1, z scaled, translation to its corner */
    m[0] = s, m[1] = 0, m[2] = 0, m[3] = 0;
    m[4] = 0, m[5] = (float)p->lod + 1, m[6] = 0, m[7] = 0;
    m[8] = 0, m[9] = 0, m[10] = s, m[11] = 0;
    m[12] = t->def.origin.x + (float)p->x * sp, m[13] = 0, m[14] = t->def.origin.z + (float)p->z * sp, m[15] = 1;
  }
  for (int f = 0; f < 2; f++)
    for (int h = 0; h < 2; h++) {
      t3_instanced_mesh *im = *view_im(g, view, f, h);
      im->count = fill[f][h];
      im->mesh.base.visible = fill[f][h] > 0;
      if (fill[f][h]) {
        im->instance_matrix->version++;
        t3_attribute_add_update_range(im->instance_matrix, 0, fill[f][h]);
      }
    }
}

/* ── the extensions' fill hook ─────────────────────────────────────── */

static void fill(t3_extension_ctx *c, void *user) {
  (void)user;
  cw_terrain *t = terrain_of_obj(t3_extension_object(c));
  if (!t) t = user; /* (a renderer bound to one terrain) */
  if (!t || !t->gpu) return;
  tr_gpu *g = t->gpu;
  const cw_terrain_def *d = &t->def;
  int q = cw__terrain_quality(t);
  float far = cw__terrain_far(t), fade = CW_MIN(d->far_fade, far * 0.5f);
  /* the camera the drawn patches were selected for: a later view's own meshes in a one-pass split screen */
  t3_vec3 cam = t->camera;
  const void *obj = t3_extension_object(c);
  for (int k = 1; k < g->views && obj; k++)
    for (int m = 0; m < 4; m++)
      if (obj == g->view[k].im[m >> 1][m & 1]) cam = g->view[k].cam;
  float v[4];
  /* w: 1 reads every point's uv rotation and scale from its nearest control texel: uv_blend off (an fx program
   * drawn for another option), or a gate's control, the seams the blend across texels removes
   * (CW_TEST_TERRAIN_NEAREST_UV) */
  static int nearest_uv = -1;
  if (nearest_uv < 0 && cw_frame_index() > 0) nearest_uv = cw_test_env("CW_TEST_TERRAIN_NEAREST_UV") != NULL;
  v[0] = cam.x, v[1] = cam.y, v[2] = cam.z, v[3] = nearest_uv > 0 || !d->uv_blend ? 1.0f : 0.0f;
  cw_ext_uniform(c, "terrainCam", v, 4);
  v[0] = d->origin.x, v[1] = d->origin.z, v[2] = 1.0f / d->vertex_spacing, v[3] = d->vertex_spacing;
  cw_ext_uniform(c, "terrainGrid", v, 4);
  v[0] = d->origin.y + d->min_height, v[1] = t->sy, v[2] = (float)(t->nx - 1), v[3] = (float)(t->nz - 1);
  cw_ext_uniform(c, "terrainHeight", v, 4);
  /* morphing ends a little inside each range: the selection's ranges and the shader's exp2 agree to rounding */
  v[0] = t->range[0], v[1] = log2f(d->lod_ratio), v[2] = d->morph_start, v[3] = TR_MORPH_END;
  cw_ext_uniform(c, "terrainLod", v, 4);
  v[0] = far - fade, v[1] = 1.0f / fade, v[2] = 0.12f, v[3] = q >= CW_QUALITY_HIGH ? 2.0f : q == CW_QUALITY_MEDIUM ? 1.0f : 0.0f;
  /* Gate control for the old single-read tile. Like 0, -1 keeps side projections off. */
  static int repeat_uv = -1;
  if (repeat_uv < 0 && cw_frame_index() > 0) repeat_uv = cw_test_env("CW_TEST_TERRAIN_REPEAT_UV") != NULL;
  if (q == CW_QUALITY_VERY_LOW && repeat_uv == 1) v[3] = -1.0f;
  cw_ext_uniform(c, "terrainFar", v, 4);
  cw_ext_texture(c, "terrainHeights", g->heights);
  cw_ext_texture(c, "terrainMacro", g->macro);
  cw_ext_texture(c, "terrainNormals", g->normals);
  /* the layers (the far shading reads the macro colour instead: its program has none of these) */
  cw__ext_miss_quiet = t3_extension_material(c) == g->mat_far;
  for (int k = 0; k < 4; k++) v[k] = t->layer[k].uv_scale;
  cw_ext_uniform(c, "terrainUv0", v, 4);
  for (int k = 0; k < 4; k++) v[k] = t->layer[4 + k].uv_scale;
  cw_ext_uniform(c, "terrainUv1", v, 4);
  /* triplanar from normal.y 0.75 down over 0.2; side_detile */
  v[0] = 0.75f, v[1] = 0.2f, v[2] = t->def.side_detile, v[3] = 0.15f;
  cw_ext_uniform(c, "terrainSlope", v, 4);
  /* each layer's height-blend sharpness (its own, or the def's) and parallax depth */
  float s8[8], p8[8];
  for (int k = 0; k < 8; k++)
    s8[k] = t->layer[k].sharpness > 0 ? t->layer[k].sharpness : d->blend_sharpness, p8[k] = t->layer[k].parallax;
  cw_ext_uniform(c, "terrainSharp0", s8, 4);
  cw_ext_uniform(c, "terrainSharp1", s8 + 4, 4);
  /* the near-ground options' values: only the fx programs have them (near_ext) */
  bool far_mat = t3_extension_material(c) == g->mat_far;
  cw__ext_miss_quiet = far_mat || !g->near_fx;
  cw_ext_uniform(c, "terrainPom0", p8, 4);
  cw_ext_uniform(c, "terrainPom1", p8 + 4, 4);
  /* macro variation: tint strength and frequency; the second read's tile factor and share */
  v[0] = d->macro_tint, v[1] = 1.0f / d->macro_tint_scale, v[2] = 1.0f / d->macro_layer_scale, v[3] = d->macro_layer;
  cw_ext_uniform(c, "terrainMacroNear", v, 4);
  /* the second read's ramp; parallax distance and steps (the quality's cap) */
  v[0] = d->macro_layer_near, v[1] = 1.0f / CW_MAX(d->macro_layer_far - d->macro_layer_near, 0.01f);
  v[2] = d->parallax_distance, v[3] = POM_STEPS[CW_CLAMP(q, 0, CW_QUALITY_COUNT - 1)];
  cw_ext_uniform(c, "terrainMacroDist", v, 4);
  cw__ext_miss_quiet = far_mat;
  cw_ext_texture(c, "terrainControl", g->control);
  cw_ext_texture(c, "terrainPair", g->pair);
  bool bc = bc_use(t3_extension_renderer(c), g);
  const char *sw = cw_test_env("CW_TEST_TERRAIN_BC_SWAP");   /* =1: the two BC7 arrays swapped (a control) */
  bool swap = sw && *sw && atoi(sw);
  cw_ext_texture(c, "terrainAlbedo", bc ? (swap ? g->lnormal_bc : g->albedo_bc) : g->albedo);
  cw_ext_texture(c, "terrainLayerNormals", bc ? (swap ? g->albedo_bc : g->lnormal_bc) : g->lnormal);
  cw__ext_miss_quiet = false;
}

void cw_terrain_bind_renderer(cw_terrain *t, t3_renderer *r) {
  if (!r) return;
  static const char *names[] = { "terrain", "terrainlow", "terrainmin", "terrainfx", "terrainfxlow", "terrainfxmin", "terrainfxuv", "terrainfxlowuv", "terrainfxminuv", "terrainfar" };
  for (int i = 0; i < (int)CW_ARRAY_LEN(names); i++) cw_shading_part(r, names[i], fill, t); /* (parts: they compose with others, cartwheel/shading.h) */
}

void cw_terrain_update(cw_terrain *t, t3_vec3 cam, const t3_mat4 *vp) {
  if (!t) return;
  if (t->build && !cw__terrain_build_finish(t, false)) return; /* still building in the background: not drawn yet */
  t->camera = cam;
  for (int i = 0; i < t->rnx * t->rnz; i++)
    if (t->regions[i].dirty) {
      cw_terrain_sync_physics(t);
      break;
    }
  /* quality: Ultra reaches farther with each level, Very Low switches to the coarser levels sooner (they morph in
   * as before: no cracks, no popping, the ground's shape a little softer at a distance) */
  int tq = cw__terrain_quality(t);
  float rs = tq == CW_QUALITY_ULTRA ? 1.25f : tq == CW_QUALITY_VERY_LOW ? 0.6f : 1.0f;
  if (rs != t->range_scale) {
    t->range_scale = rs;
    cw__terrain_ranges(t);
  }
  cw__terrain_gpu_update(t);
  cw__terrain_select(t, cam, vp);
  /* the scatter's cells are posed on the job pool while the objects kept on the drawn ground follow it here (neither
   * reads what the other writes: both read the levels the selection chose) */
  cw__terrain_gpu_draw_setup(t, 0);
  cw__scatter_update_begin(t, cam, vp, 0, t->gpu ? ((tr_gpu *)t->gpu)->views : 0);
  cw__terrain_follow_update(t, cam);
  cw__scatter_update_end(t);
}

void cw__terrain_update_view(cw_terrain *t, int view, int views, t3_vec3 cam, const t3_mat4 *vp) {
  if (!t) return;
  if (view == 0) {
    if (t->gpu) cw__terrain_gpu_views(t, views);
    cw_terrain_update(t, cam, vp);
    return;
  }
  tr_gpu *g = t->gpu;
  if (!g) return;
  if (view >= TR_VIEWS || t->build) return; /* (still building: view 0 drew nothing either) */
  g->view[view].cam = cam;
  cw__terrain_select(t, cam, vp);
  cw__terrain_gpu_draw_setup(t, view);
  cw__scatter_update(t, cam, vp, view, views);
}

/* ── the background build's GPU share (terrain.c: cw__terrain_build_start) ── */
void cw__terrain_gpu_prepare(cw_terrain *t) { ensure_gpu(t); }

/* worker: every texel the dirty flags ask for, without uploading anything */
void cw__terrain_gpu_fill(cw_terrain *t) {
  tr_gpu *g = t->gpu;
  if (t->dirty_h[0] <= t->dirty_h[2]) {
    rect_parallel(t, t->dirty_h, heights_rows);
    int r[4] = { CW_MAX(t->dirty_h[0] - 1, 0), CW_MAX(t->dirty_h[1] - 1, 0), CW_MIN(t->dirty_h[2] + 1, t->nx - 1),
                 CW_MIN(t->dirty_h[3] + 1, t->nz - 1) };
    rect_parallel(t, r, normal_rows);
  }
  if (t->dirty_c[0] <= t->dirty_c[2]) rect_parallel(t, t->dirty_c, control_rows), pair_update(t, t->dirty_c);
  if (t->macro_dirty) cw_parallel_for(g->mh, 8, macro_rows, t);
}

/* main thread, after the fill: the textures upload at their next draw */
void cw__terrain_gpu_filled(cw_terrain *t) {
  tr_gpu *g = t->gpu;
  if (t->dirty_h[0] <= t->dirty_h[2]) g->heights->version++, g->normals->version++;
  if (t->dirty_c[0] <= t->dirty_c[2]) g->control->version++, g->pair->version++;
  if (t->macro_dirty) g->macro->version++;
  t->dirty_h[0] = 1, t->dirty_h[2] = 0;
  t->dirty_c[0] = 1, t->dirty_c[2] = 0;
  t->normals_dirty = t->macro_dirty = false;
}
