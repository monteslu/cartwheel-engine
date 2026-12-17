/* Terrain scatter (cartwheel/terrain.h): grass, rocks and trees placed
 * over the terrain in square cells (32 m or more: see cartwheel/terrain.h).
 *
 * Placement is a pure function of (layer seed, cell): a jittered grid of
 * candidates over the cell (one per stratum, so instances never clump),
 * each kept by an integer hash against the layer's density, its density
 * map, the control layer under it, holes and the slope. Heights come from
 * the triangles (+ - * / only) and rotations from cw_sincos, so the same
 * instances land on every host at any worker count. Each instance also gets
 * a rank in [0, 1): quality thins a layer by drawing the instances whose
 * rank is under the density scale, so thinning never reshuffles.
 *
 * Cells within visible_range are generated on the job pool (each into its
 * own array), get one InstancedMesh per mesh LOD with the cell's bounding
 * sphere, and are frustum culled as a whole. Posing runs on the job pool,
 * four instances at a time: each instance picks its LOD by distance and
 * shrinks to nothing over the last `fade` metres of visible_range. A cell
 * wholly inside one LOD's band and short of the fade keeps its last pose. */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/jobs.h"
#include "cartwheel/math.h"
#include "cartwheel/noise.h"
#include "cartwheel/platform.h"
#include "cartwheel/quality.h"
#include "terrain_internal.h"
#if CW_WGPU
#include "../fx/fx_wgpu.h"
#endif
#include "../render/view_layers.h"
#include "../render/pipeline_internal.h"

#define INST_F 12 /* x y z scale qx qy qz qw rank r g b (the instance colour, when the layer has one) */
#define CELL_MAX 8192

/* a cell as one view draws it: its GPU copies posed for that view's camera (a one-pass split screen's later views
 * keep their own, on their view's layer: src/render/view_layers.h) */
typedef struct sc_view {
  bool live;
  t3_instanced_mesh *im[CW_SCATTER_LODS][CW_SCATTER_PARTS]; /* parts share part 0's instance matrices */
  int posed_state;                /* -2 never; -1 dynamic; else the LOD it was posed whole at */
  float posed_density;
  float posed_cam[3];             /* the camera it was posed for, where the terrain's levels morph under it */
  float olo, ohi;                 /* the lowest and highest offset onto the drawn ground its last pose gave */
  bool ground;                    /* it reaches where the terrain's levels morph: its instances take the offsets */
  int drawn;
  int dlo[CW_SCATTER_LODS], dhi[CW_SCATTER_LODS]; /* the rows its last pose changed, each LOD (none: dlo >= dhi) */
} sc_view;

typedef struct sc_cell {
  int cx, cz;
  bool generated;
  bool generating;                /* in the batch the job pool is placing */
  int n;                          /* instances */
  float *inst;                    /* n * INST_F */
  float sphere[4];
  float ymin, ymax;
  sc_view v[TR_VIEWS];
} sc_cell;

struct tr_scatter {
  cw_scatter_def def;
  uint8_t *dm;
  int nlod, nparts[CW_SCATTER_LODS];
  int cnx, cnz;
  sc_cell *cells;                 /* cnx * cnz, generated lazily */
  float radius;                   /* the finest mesh's bounding radius */
  float cell;                     /* cell size, metres: 32 x a power of two (TR_SCATTER_CELL) */
  t3_object *parent;              /* the terrain's group (cw__terrain_parent), NULL out of a scene */
  /* cells being placed on the job pool (one batch at a time; the main thread never waits for it) */
#if CW_WGPU
  WGPUComputePipeline gpu_pipeline;
  WGPUBindGroupLayout gpu_layout;
  bool gpu_disabled;
#endif
  cw_job *gen;
  struct gen_job *gen_ctx;
  bool view_used[TR_VIEWS];       /* a later view has GPU copies of some cells (freed when the views draw one at a time) */
  float season;                   /* independent of placement jobs */
  bool varied_tree;              /* built-in broadleaf aspect and lean */
  bool icol;                      /* instances carry a colour (seasonal, tint_jitter, root_from_terrain) */
  bool foliage;                   /* the materials are the layer's own copies with the foliage parts */
  bool pixel_dither;              /* DITHER drawn as the screen-door control (CW_TEST_FOLIAGE_PIXEL_DITHER), read each
                                   * update (pixel_dither_tick): its materials and its posing change together */
  int xfade;                      /* DITHER's LOD crossfade per instance (XF_*; CW_TEST_SCATTER_XFADE, read each update) */
  float xfade_dip;                /* XF_SWAP: how far an instance dips in size about its swap (0: none) */
  float xfade_share;              /* XF_SWAP: the share of a band each instance takes to swap */
  float xfade_wide;               /* XF_SWAP: the share of the dip its width takes (its height takes all of it) */
  float foliage_top;              /* LOD 0's top (the foliage parts' height) */
  float tint[3];                  /* the terrain material's colour when cells were last placed (root_from_terrain) */
  struct scatter_pend *pend;      /* cells being posed on the job pool while the main thread goes on (scatter_one with
                                   * defer: cw__scatter_update_end, or any wait for placement, finishes them) */
};

static bool gen_collect(tr_scatter *s, bool wait);
static void pose_join(tr_scatter *s);

cw_scatter_def cw_scatter_default_def(void) {
  cw_wind w = cw_wind_default();
  w.strength = 0;
  return (cw_scatter_def){ .density = 0.5f, .scale_min = 0.8f, .scale_max = 1.2f, .visible_range = 60, .fade = 10,
                           .density_knob = "grass", .align_to_normal = true, .wind = w, .lod_blend = 6 };
}

static bool foliage_wanted(const cw_scatter_def *d) {
  return d->wind.strength > 0 || d->smooth_alpha || d->two_sided_lighting || d->fade_mode == CW_SCATTER_FADE_DITHER ||
         d->root_from_terrain || d->bend > 0 || d->shadow_at_root;
}

static uint32_t mix32(uint32_t h) {
  h ^= h >> 16;
  h *= 0x7FEB352Du;
  h ^= h >> 15;
  h *= 0x846CA68Bu;
  h ^= h >> 16;
  return h;
}
static uint32_t hash4(uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
  return mix32(mix32(mix32(mix32(a) ^ b) ^ c) ^ d);
}
static float unit(uint32_t h) { return (float)(h >> 8) * (1.0f / 16777216.0f); }

/* DITHER as a screen-door on every pixel (0.76.1 and before): CW_TEST_FOLIAGE_PIXEL_DITHER=1, the grain gate's control.
 * A screen-door is a fixed pattern of dropped pixels each frame; TAA resolves it only where the picture holds still
 * (a moving pixel keeps a quarter of its history), so in a run or a pan the dots of the LOD crossfade and the fade
 * stayed on the grass, worst where lit blades cross a dark shadow. */
static bool pixel_dither(void) {
  const char *e = cw_test_env("CW_TEST_FOLIAGE_PIXEL_DITHER");
  return e && *e && *e != '0';
}

/* DITHER's LOD crossfade per instance. XF_SWAP (the default): one LOD per instance in any frame; each instance swaps
 * to the next LOD at its own point of the band, over its own XFADE_SHARE of it: it lowers to 1 - XFADE_DIP of its
 * height (and narrows by XFADE_WIDE of that: to 0.8 of its width), swaps at the lowest and grows back. Measured on
 * samples/foliage_field (tests/foliage-xfade.mjs, foliage.mjs lod, foliage-grain.mjs): the cards dolly's largest block
 * jump 22/255 with no dip (SHRINK's pop), 15 at a uniform dip of 0.5, 10 at 0.8 over 0.15 of the band, 9 with the
 * width kept to 0.8 (8 overlapping); grain within the noise of SHRINK's. A uniform dip of 0.8 drew a tuft's blades a
 * fifth as far apart, closer than the depth buffer tells apart (a game's coplanar check: 28 pairs; kept to 0.8 of the
 * width, none).
 * XF_OVERLAP (0.76.2 to 0.78.2, the control CW_TEST_SCATTER_XFADE=overlap): the next LOD grew in inside the instance
 * and then the old one shrank away, so through the middle of its share both LODs drew it whole at one place:
 * coincident opaque surfaces (two LODs of one tuft share blades millimetres apart: depth fighting) and 27% more
 * instances in the band. CW_TEST_SCATTER_XFADE=swap:<dip>[:<share>] sets the dip (0 to 1) and the share. */
enum { XF_SWAP = 0, XF_OVERLAP = 1 };
#define XFADE_DIP 0.8f
#define XFADE_SHARE 0.15f
#define XFADE_WIDE 0.25f
static void xfade_tick(tr_scatter *s) {
  const char *e = cw_test_env("CW_TEST_SCATTER_XFADE");
  int m = e && !strcmp(e, "overlap") ? XF_OVERLAP : XF_SWAP;
  float dip = XFADE_DIP, share = XFADE_SHARE, wide = XFADE_WIDE;
  if (e && !strncmp(e, "swap:", 5)) {
    dip = CW_CLAMP((float)atof(e + 5), 0.0f, 1.0f);
    const char *c = strchr(e + 5, ':');
    if (c) share = CW_CLAMP((float)atof(c + 1), 0.05f, 1.0f), c = strchr(c + 1, ':');
    if (c) wide = CW_CLAMP((float)atof(c + 1), 0.0f, 1.0f);
  }
  if (m == s->xfade && dip == s->xfade_dip && share == s->xfade_share && wide == s->xfade_wide) return;
  s->xfade = m, s->xfade_dip = dip, s->xfade_share = share, s->xfade_wide = wide;
  for (int i = 0; i < s->cnx * s->cnz; i++)
    for (int v = 0; v < TR_VIEWS; v++) s->cells[i].v[v].posed_state = -2;
}

/* a layer's foliage description, without the fades */
static cw_foliage_desc layer_desc(const tr_scatter *s) {
  const cw_scatter_def *d = &s->def;
  cw_foliage_desc fd = cw_foliage_default();
  fd.wind = d->wind;
  fd.height = s->foliage_top;
  fd.smooth_alpha = d->smooth_alpha;
  fd.two_sided_lighting = d->two_sided_lighting;
  fd.root_color = d->root_from_terrain;
  fd.root_height = d->root_height;
  fd.tip_jitter = d->root_from_terrain ? d->tint_jitter : 0;
  fd.bend = d->bend;
  fd.shadow_at_root = d->shadow_at_root;
  fd.shadow_soften = d->shadow_soften;
  return fd;
}

/* LOD l's fades in its material: the screen-door control's alone (per instance, the posing drops instances) */
static void layer_fades(const tr_scatter *s, int l, cw_foliage_desc *fd) {
  const cw_scatter_def *d = &s->def;
  if (d->fade_mode != CW_SCATTER_FADE_DITHER || !s->pixel_dither) return;
  float vr = d->visible_range, hw = d->lod_blend * 0.5f, end0 = vr - d->fade;
  if (l > 0) fd->fade_in_from = d->lod_distance[l - 1] - hw, fd->fade_in_to = d->lod_distance[l - 1] + hw;
  if (l + 1 < s->nlod && d->lod_distance[l] - hw < end0) fd->fade_out_from = d->lod_distance[l] - hw, fd->fade_out_to = d->lod_distance[l] + hw;
  else fd->fade_out_from = end0, fd->fade_out_to = vr;
}

/* the control switch, read each update rather than once when the layer is made: a layer a scene file holds is made
 * on frame 0, where cw_test_env answers nothing (no cart host has delivered the env yet), so it never saw it. A
 * change sets the layer's materials' fades again and poses every cell again. */
static void pixel_dither_tick(tr_scatter *s) {
  bool pd = pixel_dither();
  if (pd == s->pixel_dither) return;
  s->pixel_dither = pd;
  if (s->foliage)
    for (int l = 0; l < s->nlod; l++) {
      cw_foliage_desc fd = layer_desc(s);
      layer_fades(s, l, &fd);
      for (int p = 0; p < s->nparts[l]; p++) cw_foliage_apply(s->def.material[l][p], &fd);
    }
  for (int i = 0; i < s->cnx * s->cnz; i++)
    for (int v = 0; v < TR_VIEWS; v++) s->cells[i].v[v].posed_state = -2;
}

/* an instance's own number in [0, 1), from its rank's bits (independent of the rank itself, which the density
 * thins by): where in a band the instance crosses */
static float inst_hash(const float *in) {
  uint32_t h;
  memcpy(&h, &in[8], 4);
  h ^= h >> 16, h *= 0x7FEB352Du, h ^= h >> 15, h *= 0x846CA68Bu, h ^= h >> 16;
  return (float)(h >> 8) * (1.0f / 16777216.0f);
}

/* DITHER per instance: the share of a band (a LOD crossfade, the fade) each instance takes to cross it (each starts at its
 * own point) */
#define FADE_SHARE 0.3f

/* ── placement ──────────────────────────────────────────────────────── */

static float dm_at(const tr_scatter *s, const cw_terrain *t, float fx, float fz) {
  if (!s->dm) return 1;
  float u = fx / (float)(t->nx - 1), v = fz / (float)(t->nz - 1);
  int x = CW_CLAMP((int)(u * (float)s->def.dm_w), 0, s->def.dm_w - 1);
  int z = CW_CLAMP((int)(v * (float)s->def.dm_h), 0, s->def.dm_h - 1);
  return (float)s->dm[z * s->def.dm_w + x] / 255.0f;
}

/* q = rotation taking +Y to n (shortest arc) times a yaw about +Y */
static void orient(float yaw, t3_vec3 n, bool align, float q[4]) {
  float sy, cy;
  cw_sincos(yaw * 0.5f, &sy, &cy);
  float a[4] = { 0, sy, 0, cy };
  if (!align || n.y > 0.9999f) {
    memcpy(q, a, sizeof a);
    return;
  }
  /* from (0,1,0) to n: axis (n.z, 0, -n.x), half-angle via the half vector */
  float w = 1 + n.y;
  float b[4] = { n.z, 0, -n.x, w };
  float l = sqrtf(b[0] * b[0] + b[2] * b[2] + b[3] * b[3]);
  for (int k = 0; k < 4; k++) b[k] /= l;
  /* q = b * a */
  q[0] = b[3] * a[0] + b[0] * a[3] + b[1] * a[2] - b[2] * a[1];
  q[1] = b[3] * a[1] - b[0] * a[2] + b[1] * a[3] + b[2] * a[0];
  q[2] = b[3] * a[2] + b[0] * a[1] - b[1] * a[0] + b[2] * a[3];
  q[3] = b[3] * a[3] - b[0] * a[0] - b[1] * a[1] - b[2] * a[2];
}

static void finish_site(const cw_terrain *t, const tr_scatter *s, float lx, float lz, float fx, float fz,
                        float height, t3_vec3 nrm, uint32_t h3, float *o) {
  const cw_scatter_def *d = &s->def;
  uint32_t h4 = mix32(h3 ^ 0x1B56C4E9u), h5 = mix32(h4 ^ 0x9E3779B9u);
  float scale = d->scale_min + (d->scale_max - d->scale_min) * unit(h4);
  float yaw = unit(h5) * CW_TAU;
  o[0] = lx; /* x, z in the terrain's own frame (posing adds the origin): a moved terrain places nothing again */
  o[1] = height - d->sink * scale;
  o[2] = lz;
  o[3] = scale;
  orient(yaw, nrm, d->align_to_normal, &o[4]);
  o[8] = unit(mix32(h5 ^ 0x2545F491u)); /* rank */
  o[9] = o[10] = o[11] = 1;
  if (s->icol) {
    /* (hashes of their own: the placement above is what it was) */
    uint32_t h6 = mix32(h5 ^ 0x7F4A7C15u), h7 = mix32(h6 ^ 0x94D049BBu);
    float j = cw_clampf(d->tint_jitter, 0, 1);
    float b = 1 + j * (unit(h6) - 0.5f) * 1.2f, y = j * (unit(h7) - 0.5f) * 2; /* brightness; + a dry yellow, - a deep green */
    float col[3] = { b * (1 + 0.45f * y), b * (1 + 0.1f * y), b * (1 - 0.6f * y) };
    if (d->root_from_terrain) {
      t3_vec3 a = cw__terrain_albedo_fast(t, fx, fz);
      col[0] *= a.x * s->tint[0], col[1] *= a.y * s->tint[1], col[2] *= a.z * s->tint[2];
    }
    o[9] = col[0], o[10] = col[1], o[11] = col[2];
  }
}

static int place(const cw_terrain *t, const tr_scatter *s, int cx, int cz, float *out, int cap) {
  const cw_scatter_def *d = &s->def;
  float sp = t->def.vertex_spacing;
  float area = s->cell * s->cell;
  float want = d->density * area;
  if (!(want > 0)) return 0;
  int k = (int)ceilf(sqrtf(want));
  if (k * k > CELL_MAX) k = (int)sqrtf((float)CELL_MAX);
  float p = want / (float)(k * k); /* chance a stratum holds one */
  float cell = s->cell / (float)k;
  float x0 = (float)cx * s->cell, z0 = (float)cz * s->cell; /* terrain-local metres */
  float wx = (float)t->def.size_x * sp, wz = (float)t->def.size_z * sp;
  int n = 0;
  for (int j = 0; j < k && n < cap; j++)
    for (int i = 0; i < k && n < cap; i++) {
      uint32_t h = hash4(d->seed, (uint32_t)cx * 73856093u ^ (uint32_t)cz * 19349663u, (uint32_t)i, (uint32_t)j);
      float lx = x0 + ((float)i + unit(h)) * cell;
      uint32_t h2 = mix32(h ^ 0x68E31DA4u);
      float lz = z0 + ((float)j + unit(h2)) * cell;
      if (lx >= wx || lz >= wz) continue;
      float fx = lx / sp, fz = lz / sp;
      uint32_t h3 = mix32(h2 ^ 0xB5297A4Du);
      if (unit(h3) >= p * dm_at(s, t, fx, fz)) continue;
      int ix = CW_CLAMP((int)(fx + 0.5f), 0, t->nx - 1), iz = CW_CLAMP((int)(fz + 0.5f), 0, t->nz - 1);
      uint32_t c = t->ctl[tr_idx(t, ix, iz)];
      if ((c >> 2) & 1) continue; /* a hole */
      if (d->layers) {
        int base = (int)(c >> 27), over = (int)((c >> 22) & 31), blend = (int)((c >> 14) & 255);
        int layer = blend > 127 ? over : base;
        if (!((d->layers >> layer) & 1)) continue;
      }
      t3_vec3 nrm = cw__terrain_normal_fast(t, fx, fz);
      if (nrm.y < d->min_slope_cos) continue;
      finish_site(t,s,lx,lz,fx,fz,cw__terrain_height_fast(t,fx,fz),nrm,h3,&out[INST_F*n++]);
    }
  return n;
}

int cw_terrain_scatter_cell(cw_terrain *t, int layer, int cx, int cz, float *out, int cap) {
  if (!t || layer < 0 || layer >= TR_MAX_SCATTER || !t->scatter[layer]) return 0;
  float *tmp = cw_alloc(sizeof(float) * INST_F * CELL_MAX, CW_MEM_RENDER);
  int n = place(t, t->scatter[layer], cx, cz, tmp, CELL_MAX);
  int m = CW_MIN(n, cap);
  for (int i = 0; i < m; i++) {
    out[5 * i] = t->def.origin.x + tmp[INST_F * i];
    out[5 * i + 1] = tmp[INST_F * i + 1];
    out[5 * i + 2] = t->def.origin.z + tmp[INST_F * i + 2];
    out[5 * i + 3] = tmp[INST_F * i + 3];
    /* the yaw back from the quaternion's y / w (cw_atan2: the same bits on every host) */
    out[5 * i + 4] = 2 * cw_atan2(tmp[INST_F * i + 5], tmp[INST_F * i + 7]);
  }
  cw_free(tmp);
  return m;
}

bool cw_terrain_scatter_season(cw_terrain *t, int layer, float season) {
  if (!t || layer < 0 || layer >= TR_MAX_SCATTER || !isfinite(season)) return false;
  tr_scatter *s = t->scatter[layer];
  if (!s || !s->def.seasonal) return false;
  season -= floorf(season);
  if (season == s->season) return true;
  s->season = season;
  for (int k = 0; k < s->cnx * s->cnz; k++)
    for (int v = 0; v < TR_VIEWS; v++) s->cells[k].v[v].posed_state = -2;
  return true;
}

/* Keep placement colours immutable. Neighbours turn at different dates
 * and reach different autumn hues, independent of density and LOD. */
static const float *season_color(const tr_scatter *s, const float *in, float rgb[3]) {
  if (!s->def.seasonal) return in + 9;
  uint32_t bits;
  memcpy(&bits, in + 8, sizeof bits);
  float date = s->season + 0.11f * (unit(mix32(bits ^ 0xe43921adu)) - 0.5f);
  float red = unit(mix32(bits ^ 0x61e278bdu));
  float palette[4][3] = { { 1.46f, 1.25f, 0.78f }, { 1, 1, 1 },
                          { 3.9f + red, 0.88f - 0.55f * red, 0.26f }, { 1.55f, 0.57f, 0.75f } };
  float x = 4 * (date - floorf(date));
  int i = (int)x;
  float f = cw_smoothstep(0.18f, 0.82f, x - i);
  for (int k = 0; k < 3; k++) {
    float a = palette[i & 3][k], b = palette[(i + 1) & 3][k];
    rgb[k] = in[9 + k] * (a + (b - a) * f);
  }
  return rgb;
}

int cw_terrain_scatter_cell_colors(cw_terrain *t, int layer, int cx, int cz, float *out, int cap) {
  if (!t || layer < 0 || layer >= TR_MAX_SCATTER || !t->scatter[layer]) return 0;
  tr_scatter *s = t->scatter[layer];
  if (s->def.root_from_terrain) {
    t3_material *tm = cw_terrain_material(t); /* (the tint the next placement takes) */
    if (tm) s->tint[0] = tm->color.r, s->tint[1] = tm->color.g, s->tint[2] = tm->color.b;
  }
  float *tmp = cw_alloc(sizeof(float) * INST_F * CELL_MAX, CW_MEM_RENDER);
  int n = place(t, s, cx, cz, tmp, CELL_MAX);
  int m = CW_MIN(n, cap);
  for (int i = 0; i < m; i++) {
    float rgb[3];
    memcpy(&out[3 * i], season_color(s, tmp + INST_F * i, rgb), sizeof rgb);
  }
  cw_free(tmp);
  return m;
}

/* ── layers ─────────────────────────────────────────────────────────── */

static void cell_free_view(tr_scatter *s, sc_cell *c, int view) {
  sc_view *cv = &c->v[view];
  for (int l = 0; l < CW_SCATTER_LODS; l++)
    for (int p = 0; p < CW_SCATTER_PARTS; p++)
      if (cv->im[l][p]) {
        if (s->parent) t3_object_remove(s->parent, cv->im[l][p]);
        cw__velocity_scale_only(&cv->im[l][p]->mesh.base, false);
        t3_release(cv->im[l][p]);
        cv->im[l][p] = NULL;
      }
  cv->live = false;
  cv->posed_state = -2;
  cv->drawn = 0;
}
static void cell_free_gpu(tr_scatter *s, sc_cell *c) {
  for (int v = 0; v < TR_VIEWS; v++) cell_free_view(s, c, v);
}

static void cell_reset(tr_scatter *s, sc_cell *c) {
  cell_free_gpu(s, c);
  cw_free(c->inst);
  int cx = c->cx, cz = c->cz;
  memset(c, 0, sizeof *c);
  c->cx = cx, c->cz = cz;
  for (int v = 0; v < TR_VIEWS; v++) c->v[v].posed_state = -2;
}

t3_geometry *cw__scatter_geometry(const cw_terrain *t, int layer, int lod, int part) {
  const tr_scatter *s = t && layer >= 0 && layer < TR_MAX_SCATTER ? t->scatter[layer] : NULL;
  return s && lod >= 0 && lod < CW_SCATTER_LODS && part >= 0 && part < CW_SCATTER_PARTS ? s->def.geometry[lod][part] : NULL;
}

#if CW_WGPU
static void gpu_drop(tr_scatter *s);
#endif
void cw__scatter_free(tr_scatter *s) {
  if (!s) return;
  gen_collect(s, true);
#if CW_WGPU
  gpu_drop(s);
#endif
  for (int i = 0; i < s->cnx * s->cnz; i++) cell_reset(s, &s->cells[i]);
  for (int l = 0; l < CW_SCATTER_LODS; l++)
    for (int p = 0; p < CW_SCATTER_PARTS; p++) {
      if (s->def.geometry[l][p]) t3_release(s->def.geometry[l][p]);
      if (s->def.material[l][p]) {
        if (s->foliage) cw_foliage_remove(s->def.material[l][p]); /* (the layer's own copy) */
        t3_release(s->def.material[l][p]);
      }
    }
  cw_free(s->cells);
  cw_free(s->dm);
  cw_free(s);
}

void cw__scatter_attach(cw_terrain *t, tr_scatter *s) {
  t3_object *parent = cw__terrain_parent(t);
  if (s->parent == parent) return;
  for (int i = 0; i < s->cnx * s->cnz; i++) cell_free_gpu(s, &s->cells[i]);
  s->parent = parent;
}

int cw_terrain_scatter_add(cw_terrain *t, const cw_scatter_def *def) {
  if (!t || !def || !def->geometry[0][0] || !def->material[0][0]) {
    cw_error("terrain: a scatter layer needs a geometry and a material");
    return -1;
  }
  int slot = -1;
  for (int i = 0; i < TR_MAX_SCATTER; i++)
    if (!t->scatter[i]) {
      slot = i;
      break;
    }
  if (slot < 0) {
    cw_error("terrain: at most %d scatter layers", TR_MAX_SCATTER);
    return -1;
  }
  tr_scatter *s = cw_calloc(1, sizeof *s, CW_MEM_RENDER);
  s->def = *def;
  if (!(s->def.visible_range > 0)) s->def.visible_range = 60;
  s->def.fade = cw_clampf(s->def.fade, 0, s->def.visible_range);
  if (!s->def.density_knob) s->def.density_knob = "grass";
  if (def->density_map && def->dm_w > 0 && def->dm_h > 0) {
    s->dm = cw_alloc((size_t)def->dm_w * def->dm_h, CW_MEM_RENDER);
    memcpy(s->dm, def->density_map, (size_t)def->dm_w * def->dm_h);
  }
  s->def.density_map = NULL;
  for (int l = 0; l < CW_SCATTER_LODS; l++) {
    if (!s->def.geometry[l][0]) break;
    /* a part with fewer LODs than part 0 keeps drawing its coarsest one: a tree's leaf cards rarely simplify
     * (cwpack gives them one level) while its trunk gets three, and the crown vanished at the first switch */
    for (int p = 1; l > 0 && p < CW_SCATTER_PARTS && s->def.geometry[l - 1][p]; p++)
      if (!s->def.geometry[l][p]) s->def.geometry[l][p] = s->def.geometry[l - 1][p], s->def.material[l][p] = s->def.material[l - 1][p];
    int np = 0;
    for (int p = 0; p < CW_SCATTER_PARTS && s->def.geometry[l][p]; p++) {
      if (!s->def.material[l][p]) s->def.material[l][p] = l ? s->def.material[l - 1][p] : NULL;
      if (!s->def.material[l][p]) break;
      t3_retain(s->def.geometry[l][p]);
      t3_retain(s->def.material[l][p]);
      np = p + 1;
    }
    for (int p = np; p < CW_SCATTER_PARTS; p++) s->def.geometry[l][p] = NULL, s->def.material[l][p] = NULL;
    s->nparts[l] = np;
    s->nlod = l + 1;
  }
  for (int l = s->nlod; l < CW_SCATTER_LODS; l++)
    for (int p = 0; p < CW_SCATTER_PARTS; p++) s->def.geometry[l][p] = NULL, s->def.material[l][p] = NULL;
  s->season = isfinite(s->def.season) ? s->def.season - floorf(s->def.season) : 0;
  s->icol = s->def.seasonal || s->def.tint_jitter > 0 || s->def.root_from_terrain;
  s->tint[0] = s->tint[1] = s->tint[2] = 1;
  if (!(s->def.lod_blend >= 0)) s->def.lod_blend = 0;
  s->pixel_dither = pixel_dither();
  if (foliage_wanted(&s->def)) {
    /* the layer's own copy of each LOD's part materials, with the foliage parts: the wind and the fades are this
     * layer's (a glTF's materials are shared with every other user of the file) */
    float top = 0.05f;
    for (int p = 0; p < s->nparts[0]; p++) {
      t3_geometry *g = s->def.geometry[0][p];
      if (!g->has_bounding_box) t3_geometry_compute_bounding_box(g);
      top = CW_MAX(top, g->bounding_box.max.y);
    }
    s->foliage_top = top;
    for (int l = 0; l < s->nlod; l++) {
      cw_foliage_desc fd = layer_desc(s);
      layer_fades(s, l, &fd);
      for (int p = 0; p < s->nparts[l]; p++) {
        t3_material *c = t3_material_clone(s->def.material[l][p]);
        if (!cw_foliage_apply(c, &fd)) cw_warn("terrain: a scatter layer's material takes no foliage (wind, fades): drawn without");
        t3_release(s->def.material[l][p]);
        s->def.material[l][p] = c;
      }
    }
    s->foliage = true;
  }
  /* the bounding radius over LOD 0's parts */
  for (int p = 0; p < s->nparts[0]; p++) {
    t3_geometry *g = s->def.geometry[0][p];
    if (!g->has_bounding_sphere) t3_geometry_compute_bounding_sphere(g);
    float r = g->bounding_sphere.radius + sqrtf(g->bounding_sphere.center.x * g->bounding_sphere.center.x +
                                                g->bounding_sphere.center.y * g->bounding_sphere.center.y +
                                                g->bounding_sphere.center.z * g->bounding_sphere.center.z);
    s->radius = r > s->radius ? r : s->radius;
  }
  float sp = t->def.vertex_spacing;
  /* cells grow with the range (a quarter of it), so a long-range layer (trees) stays a few dozen
   * draws, while a cell holds at most CELL_MAX candidates */
  s->cell = TR_SCATTER_CELL;
  while (s->cell * 2 <= s->def.visible_range * 0.25f && s->def.density * (s->cell * 2) * (s->cell * 2) <= CELL_MAX) s->cell *= 2;
  s->cnx = (int)ceilf((float)t->def.size_x * sp / s->cell);
  s->cnz = (int)ceilf((float)t->def.size_z * sp / s->cell);
  s->cells = cw_calloc((size_t)s->cnx * s->cnz, sizeof(sc_cell), CW_MEM_RENDER);
  for (int z = 0; z < s->cnz; z++)
    for (int x = 0; x < s->cnx; x++) {
      sc_cell *c = &s->cells[z * s->cnx + x];
      c->cx = x, c->cz = z;
      for (int v = 0; v < TR_VIEWS; v++) c->v[v].posed_state = -2;
    }
  t->scatter[slot] = s;
  cw__scatter_attach(t, s);
  return slot;
}

void cw_terrain_scatter_remove(cw_terrain *t, int layer) {
  if (!t || layer < 0 || layer >= TR_MAX_SCATTER || !t->scatter[layer]) return;
  cw__scatter_free(t->scatter[layer]);
  t->scatter[layer] = NULL;
}

cw_forest_def cw_forest_default_def(void) {
  cw_scatter_def trees = cw_scatter_default_def(), grass = trees, litter = trees;
  trees.seed = 7;
  trees.density = 0.052f;
  trees.scale_min = 0.76f;
  trees.scale_max = 1.65f;
  trees.min_slope_cos = 0.79f;
  trees.align_to_normal = false;
  trees.sink = 0.18f;
  trees.cast_shadow = true;
  trees.cast_shadow_lods = 2;
  trees.visible_range = 140;
  trees.lod_distance[0] = 36;
  trees.tint_jitter = 0.44f;
  trees.density_knob = "scatter";
  grass.seed = 11;
  grass.density = 1.5f;
  grass.min_slope_cos = 0.68f;
  grass.lod_distance[0] = 16;
  grass.tint_jitter = 0.4f;
  litter.seed = 17;
  litter.density = 2.6f;
  litter.min_slope_cos = 0.72f;
  litter.scale_min = 0.5f;
  litter.scale_max = 1.65f;
  litter.visible_range = 30;
  litter.lod_distance[0] = 12;
  litter.tint_jitter = 0.55f;
  return (cw_forest_def){ .trees = trees, .grass = grass, .litter = litter, .seed = 1,
                          .grove_size = 35, .coverage = 0.65f, .crown_radius = 2.1f, .transmission = 0.16f };
}

/* Apply the artist's mask before copying into the layer. A map is sampled
 * at texel centres using the same nearest-neighbour convention as dm_at. */
static int forest_layer(cw_terrain *t, cw_scatter_def d, int kind, uint32_t seed, uint8_t *map, int w, int h) {
  if (d.density_map) {
    for (int z = 0; z < h; z++) {
      size_t row = (size_t)(((int64_t)(2 * z + 1) * d.dm_h) / (2 * h)) * d.dm_w;
      for (int x = 0; x < w; x++) {
        int i = z * w + x, col = (int)(((int64_t)(2 * x + 1) * d.dm_w) / (2 * w));
        map[i] = (uint8_t)((map[i] * d.density_map[row + col] + 127) / 255);
      }
    }
  }
  d.density_map = map;
  d.dm_w = w;
  d.dm_h = h;
  d.seed = mix32(seed ^ d.seed);
  bool builtin = !d.geometry[0][0];
  if (builtin) cw__forest_mesh(&d, kind);
  int layer = cw_terrain_scatter_add(t, &d);
  if (builtin && kind == 0 && layer >= 0) {
    t->scatter[layer]->varied_tree = true;
    t->scatter[layer]->radius *= 1.4f;
  }
  if (builtin) cw_scatter_def_release(&d);
  return layer;
}

void cw_terrain_forest_remove(cw_terrain *t, cw_forest *f) {
  if (!t || !f || f->trees == f->grass || f->trees == f->litter || f->grass == f->litter) return;
  cw_terrain_scatter_remove(t, f->trees);
  cw_terrain_scatter_remove(t, f->grass);
  cw_terrain_scatter_remove(t, f->litter);
  *f = (cw_forest){ -1, -1, -1, 0 };
}

static bool forest_valid(const cw_scatter_def *d) {
  if (!(d->density >= 0 && d->density <= 8 && d->scale_min > 0 && d->scale_max >= d->scale_min &&
        d->scale_max <= 256 && isfinite(d->visible_range))) return false;
  if (d->density_map && (d->dm_w <= 0 || d->dm_h <= 0 || (size_t)d->dm_w > SIZE_MAX / d->dm_h)) return false;
  if (d->geometry[0][0]) return d->material[0][0] != NULL;
  for (int l = 0; l < CW_SCATTER_LODS; l++)
    for (int p = 0; p < CW_SCATTER_PARTS; p++)
      if (d->geometry[l][p] || d->material[l][p]) return false;
  return true;
}

bool cw_terrain_forest_add(cw_terrain *t, const cw_forest_def *d, cw_forest *out) {
  if (!t || !d || !out || !forest_valid(&d->trees) || !forest_valid(&d->grass) || !forest_valid(&d->litter) ||
      !(d->grove_size >= 1 && isfinite(d->grove_size) && d->coverage >= 0 && d->coverage <= 1 &&
        d->crown_radius > 0 && d->crown_radius <= 256 && d->transmission >= 0 && d->transmission <= 1)) return false;
  int free_layers = 0;
  for (int i = 0; i < TR_MAX_SCATTER; i++) free_layers += !t->scatter[i];
  if (free_layers < 3) return false;
  cw_forest f = { -1, -1, -1, 0 };
  float width = t->def.vertex_spacing * t->def.size_x, depth = t->def.vertex_spacing * t->def.size_z;
  if (!(width <= 8192 && depth <= 8192)) return false;
  /* Half-metre samples, bounded to 4 MiB per layer. */
  int w = (int)ceilf(CW_MIN(width * 2, 2048)), h = (int)ceilf(CW_MIN(depth * 2, 2048));
  float dx = width / w, dz = depth / h;
  uint8_t *map = cw_alloc(w * h, CW_MEM_RENDER);
  cw_noise n = cw_noise_default();
  n.seed = (int32_t)(d->seed & 0x7fffffffu);
  n.frequency = 1 / d->grove_size;
  n.fractal = CW_NOISE_FRACTAL_FBM;
  n.octaves = 4;
  for (int z = 0; z < h; z++)
    for (int x = 0; x < w; x++) {
      float a = cw_noise_2d(&n, (x + 0.5f) * dx, (z + 0.5f) * dz);
      float p = cw_smoothstep(-0.18f, 0.18f, a + 1.5f * (d->coverage - 0.5f));
      map[z * w + x] = d->coverage == 0 ? 0 : d->coverage == 1 ? 255 : (uint8_t)(255 * p + 0.5f);
    }
  f.trees = forest_layer(t, d->trees, 0, d->seed, map, w, h);
  if (f.trees < 0) goto done;
  tr_scatter *s = t->scatter[f.trees];
  float *sites = cw_alloc(sizeof(float) * INST_F * CELL_MAX, CW_MEM_RENDER);
  uint8_t *light = cw_alloc(w * h, CW_MEM_RENDER);
  memset(light, 255, w * h);
  /* Stamp the actual accepted sites, including crowns crossing cell edges.
   * A radial falloff keeps grass growing along the edge of each clearing. */
  for (int cz = 0; cz < s->cnz; cz++)
    for (int cx = 0; cx < s->cnx; cx++) {
      int count = place(t, s, cx, cz, sites, CELL_MAX);
      f.tree_count += count;
      for (int i = 0; i < count; i++) {
        float *site = sites + INST_F * i;
        float r = site[3] * d->crown_radius;
        int x0 = (int)CW_MAX(0, (site[0] - r) / dx), x1 = (int)CW_MIN(w - 1, (site[0] + r) / dx);
        int z0 = (int)CW_MAX(0, (site[2] - r) / dz), z1 = (int)CW_MIN(h - 1, (site[2] + r) / dz);
        for (int z = z0; z <= z1; z++)
          for (int x = x0; x <= x1; x++) {
            float a = ((x + 0.5f) * dx - site[0]) / r, b = ((z + 0.5f) * dz - site[2]) / r;
            float tr = d->transmission + (1 - d->transmission) * cw_smoothstep(0.1f, 1, a * a + b * b);
            light[z * w + x] = (uint8_t)(light[z * w + x] * tr + 0.5f);
          }
      }
    }
  cw_free(sites);
  for (int i = 0; i < w * h; i++) map[i] = 255 - light[i];
  f.grass = forest_layer(t, d->grass, 1, d->seed, light, w, h);
  cw_free(light);
  if (f.grass >= 0) f.litter = forest_layer(t, d->litter, 2, d->seed, map, w, h);
done:
  cw_free(map);
  if (f.litter < 0) {
    cw_terrain_scatter_remove(t, f.trees);
    cw_terrain_scatter_remove(t, f.grass);
    return false;
  }
  *out = f;
  return true;
}

void cw_terrain_scatter_invalidate(cw_terrain *t) {
  if (!t) return;
  for (int i = 0; i < TR_MAX_SCATTER; i++) {
    tr_scatter *s = t->scatter[i];
    if (!s) continue;
    gen_collect(s, true);
    for (int k = 0; k < s->cnx * s->cnz; k++) cell_reset(s, &s->cells[k]);
  }
}

/* ── per frame ──────────────────────────────────────────────────────── */

#if CW_WGPU
typedef struct sc_site {
  float x, y, z;
  uint32_t hash;
  float nx, ny, nz;
  uint32_t alive;
} sc_site;
#endif
typedef struct gen_job {
  cw_terrain *t;
  tr_scatter *s;
  sc_cell **list;
  int n;
#if CW_WGPU
  cw__wg_readback *rb;
  const sc_site *sites;
  uint64_t frame;
  int candidates;
#endif
} gen_job;

#if CW_WGPU
#include "scatter_gpu.inc"

static int expand_sites(gen_job *j, int index, float *tmp) {
  int n=0;
  const sc_site *row=j->sites+index*j->candidates;
  float sp=j->t->def.vertex_spacing;
  for (int i=0;i<j->candidates;i++) {
    const sc_site *p=row+i;
    if (!p->alive) continue;
    finish_site(j->t,j->s,p->x,p->z,p->x/sp,p->z/sp,p->y,(t3_vec3){p->nx,p->ny,p->nz},p->hash,tmp+INST_F*n++);
  }
  return n;
}
#endif

static void gen_cells(int begin, int end, int worker, void *u) {
  (void)worker;
  gen_job *j = u;
  float *tmp = cw_alloc(sizeof(float) * INST_F * CELL_MAX, CW_MEM_RENDER);
  for (int i = begin; i < end; i++) {
    sc_cell *c = j->list[i];
    int n;
#if CW_WGPU
    if (j->sites) n = expand_sites(j,i,tmp);
    else
#endif
    n = place(j->t, j->s, c->cx, c->cz, tmp, CELL_MAX);
    c->n = n;
    c->inst = n ? cw_alloc(sizeof(float) * INST_F * (size_t)n, CW_MEM_RENDER) : NULL;
    if (n) memcpy(c->inst, tmp, sizeof(float) * INST_F * (size_t)n);
    float lo = 1e30f, hi = -1e30f;
    for (int k = 0; k < n; k++) {
      lo = CW_MIN(lo, c->inst[INST_F * k + 1]);
      hi = CW_MAX(hi, c->inst[INST_F * k + 1]);
    }
    c->ymin = n ? lo : 0;
    c->ymax = n ? hi : 0;
  }
  cw_free(tmp);
}

/* Only consume a completed mapping. An edit can discard a pending snapshot
 * immediately. Once workers read the mapping, join them before freeing it. */
static bool gen_collect(tr_scatter *s, bool wait) {
  if (wait) pose_join(s);
  gen_job *j=s->gen_ctx;
  if (!j) return true;
  bool discard=false;
#if CW_WGPU
  if (!s->gen && j->rb) {
    if (wait) discard=true;
    else {
      j->sites=cw__wg_readback_latest(j->rb,NULL);
      if (!j->sites) {
        if (cw_frame_index()-j->frame<16) return false;
        s->gpu_disabled=true;
      }
      s->gen=cw_job_range(j->n,1,gen_cells,j);
    }
  }
#endif
  if (!discard) {
    if (!wait && !cw_job_done(s->gen)) return false;
    cw_job_wait(s->gen);
    s->gen=NULL;
  }
  for (int i=0;i<j->n;i++) {
    sc_cell *c=j->list[i];
    c->generating=false;
    if (discard) continue;
    c->generated=true;
#if CW_WGPU
    if (j->sites) {
      j->t->stats.scatter_gpu_cells++;
      j->t->stats.scatter_gpu_candidates+=j->candidates;
      j->t->stats.scatter_gpu_kept+=c->n;
      continue;
    }
#endif
    j->t->stats.scatter_cpu_cells++;
  }
#if CW_WGPU
  if (j->rb) cw__wg_readback_free(j->rb);
#endif
  cw_free(j->list);
  cw_free(j);
  s->gen_ctx=NULL;
  return true;
}

typedef struct pose_job {
  const cw_terrain *t;
  tr_scatter *s;
  sc_cell **list;
  float cam[3];
  float origin[2]; /* the terrain's x, z: instances are stored relative to it */
  float density;
  int view;
  float morph0;    /* where the finest level starts to morph (metres from the camera) */
} pose_job;

/* row i of a LOD's instances (its matrix and colour) where they differ from what the row holds, noting it changed: a
 * pose that leaves a cell's rows as they were uploads none of them (the camera moved a little where the ground under
 * it is not morphed, a cell that came back to the pose it had) */
static void put_row(float *dst, float *col, int i, const float *m, const float *c3, int *lo, int *hi) {
  bool ch = memcmp(dst + 16 * i, m, 16 * sizeof(float)) != 0;
  if (ch) memcpy(dst + 16 * i, m, 16 * sizeof(float));
  if (col && memcmp(col + 3 * i, c3, 3 * sizeof(float))) memcpy(col + 3 * i, c3, 3 * sizeof(float)), ch = true;
  if (ch) {
    if (i < *lo) *lo = i;
    if (i + 1 > *hi) *hi = i + 1;
  }
}

/* instance in's offset from the samples' ground to the ground as drawn for the job's camera (cw_terrain_follow's,
 * for each scatter instance: past the finest level's reach the coarser levels draw a steep face metres off) */
static float drawn_offset(const pose_job *j, const float *in, tr_level_cache *levels) {
  float sp = j->t->def.vertex_spacing;
  t3_vec3 cam = { j->cam[0], j->cam[1], j->cam[2] };
  return cw__terrain_lod_offset(j->t, cam, in[0] / sp, in[2] / sp, levels);
}

/* instance i's matrix (column major) at scale k */
static void write_matrix(bool tree, float *m, const float *in, float k, float ox, float oz, float oy) {
  float x = in[4], y = in[5], z = in[6], w = in[7], s = in[3] * k;
  float xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  m[0] = (1 - 2 * (yy + zz)) * s, m[1] = 2 * (xy + wz) * s, m[2] = 2 * (xz - wy) * s, m[3] = 0;
  m[4] = 2 * (xy - wz) * s, m[5] = (1 - 2 * (xx + zz)) * s, m[6] = 2 * (yz + wx) * s, m[7] = 0;
  m[8] = 2 * (xz + wy) * s, m[9] = 2 * (yz - wx) * s, m[10] = (1 - 2 * (xx + yy)) * s, m[11] = 0;
  if (tree) {
    uint32_t bits;
    memcpy(&bits, in + 8, sizeof bits);
    float tall = 0.76f + 0.48f * unit(mix32(bits ^ 0x4cb281edu));
    float lean = 0.23f * (unit(mix32(bits ^ 0xb765a9c3u)) - 0.5f);
    for (int i = 0; i < 3; i++) m[4 + i] = m[4 + i] * tall + m[i] * lean;
  }
  m[12] = in[0] + ox, m[13] = in[1] + oy, m[14] = in[2] + oz, m[15] = 1;
}

static void pose_cells(int begin, int end, int worker, void *u) {
  (void)worker;
  pose_job *j = u;
  tr_level_cache levels = { 0 };
  const cw_scatter_def *d = &j->s->def;
  int nl = j->s->nlod;
  float vr = d->visible_range, fs = vr - d->fade;
  bool dither = d->fade_mode == CW_SCATTER_FADE_DITHER, per_pixel = dither && j->s->pixel_dither;
  int xf = j->s->xfade;
  float dip = j->s->xfade_dip, xs = j->s->xfade_share, wide = j->s->xfade_wide, xst = 0;
  float hw = d->lod_blend * 0.5f, rr = j->s->radius * d->scale_max + d->wind.strength;
  for (int ci = begin; ci < end; ci++) {
    sc_cell *c = j->list[ci];
    float *dst[CW_SCATTER_LODS] = { 0 }, *col[CW_SCATTER_LODS] = { 0 };
    int cnt[CW_SCATTER_LODS] = { 0 };
    sc_view *cv = &c->v[j->view];
    float olo = 0, ohi = 0;
    for (int l = 0; l < CW_SCATTER_LODS; l++) cv->dlo[l] = INT32_MAX, cv->dhi[l] = 0;
    float mt[16];
    for (int l = 0; l < nl; l++) {
      dst[l] = t3_attribute_f32(cv->im[l][0]->instance_matrix);
      if (j->s->icol) col[l] = t3_attribute_f32(cv->im[l][0]->instance_color);
    }
    tr_v4f cx = { j->cam[0], j->cam[0], j->cam[0], j->cam[0] }, cy = { j->cam[1], j->cam[1], j->cam[1], j->cam[1] },
           cz = { j->cam[2], j->cam[2], j->cam[2], j->cam[2] };
    for (int i = 0; i < c->n; i += 4) {
      /* four distances at once */
      tr_v4f px, py, pz;
      for (int k = 0; k < 4; k++) {
        const float *in = &c->inst[INST_F * CW_MIN(i + k, c->n - 1)];
        px[k] = in[0] + j->origin[0], py[k] = in[1], pz[k] = in[2] + j->origin[1];
      }
      tr_v4f dx = px - cx, dy = py - cy, dz = pz - cz;
      tr_v4f d2 = dx * dx + dy * dy + dz * dz;
      for (int k = 0; k < 4 && i + k < c->n; k++) {
        const float *in = &c->inst[INST_F * (i + k)];
        if (in[8] >= j->density) continue;
        float rgb[3];
        const float *color = season_color(j->s, in, rgb);
        float dist = sqrtf(d2[k]);
        /* (0 where the finest level draws its triangles unmorphed: well inside its morph start, its vertices are too) */
        float oy = cv->ground && dist > j->morph0 - 10 * j->t->def.vertex_spacing ? drawn_offset(j, in, &levels) : 0;
        olo = CW_MIN(olo, oy), ohi = CW_MAX(ohi, oy);
        if (dither && !per_pixel) {
          /* each instance crosses each band at its own point (inst_hash), over its own share of the band, and over
           * the fade it shrinks away. Whole instances that change size smoothly: no pattern of dropped pixels for
           * TAA to resolve (no dots in motion). At a LOD crossfade (XF_SWAP) it is drawn by one LOD only: it lowers
           * over the first half of its own share of the band, swaps to the next LOD at its lowest and grows back
           * over the second, so no two LODs of it ever stand in one place (no depth fighting) and it draws what
           * SHRINK draws */
          if (dist >= vr) continue;
          float h = inst_hash(in), st = h * (1 - FADE_SHARE);
          float k = 1;
          if (dist > fs && vr > fs) {
            k = 1 - cw_smoothstep(st, st + FADE_SHARE, (dist - fs) / (vr - fs));
            if (k < 0.02f) continue;
          }
          if (xf == XF_SWAP) {
            xst = h * (1 - xs);
            int l = 0;
            float e = 0; /* how far into the dip (0: none, 1: the swap) */
            for (; l + 1 < nl && d->lod_distance[l] - hw < fs; l++) {
              float a = d->lod_distance[l];
              float u = hw > 0 ? cw_clampf((dist - (a - hw)) / (2 * hw), 0, 1) : dist >= a ? 1.0f : 0.0f;
              float w = hw > 0 ? cw_clampf((u - xst) / xs, 0, 1) : u;
              if (w < 0.5f) { /* still LOD l: dipping towards its swap */
                e = CW_MAX(e, cw_smoothstep(0, 0.5f, w));
                break;
              }
              e = 1 - cw_smoothstep(0.5f, 1, w); /* LOD l + 1: growing back from the swap */
            }
            /* the dip lowers the instance by all of it and narrows it by the share `wide` of it: a uniform shrink
             * would draw its parts closer together than the depth buffer tells apart (two blades of a tuft a
             * centimetre apart at their roots, a fifth of that at a fifth of the size) */
            float gy = 1 - dip * e, gx = 1 - dip * wide * e, kl = k * gy;
            if (kl >= 0.02f) {
              float *mm = mt;
              write_matrix(j->s->varied_tree, mm, in, kl, j->origin[0], j->origin[1], oy);
              if (gx != gy)
                for (int c = 0; c < 3; c++) mm[c] *= gx / gy, mm[8 + c] *= gx / gy; /* (local x and z: the width) */
              put_row(dst[l], col[l], cnt[l]++, mm, color, &cv->dlo[l], &cv->dhi[l]);
            }
            continue;
          }
          /* XF_OVERLAP (the control): the next LOD grows in inside it over the first half of its share, then it
           * shrinks away over the second */
          float grow = 1; /* the share this LOD has grown in (from the band before it) */
          for (int l = 0; l < nl; l++) {
            float shrink = 1, next_grow = 0;
            if (l + 1 < nl && d->lod_distance[l] - hw < fs) {
              float a = d->lod_distance[l];
              float u = hw > 0 ? cw_clampf((dist - (a - hw)) / (2 * hw), 0, 1) : dist >= a ? 1.0f : 0.0f;
              float w = hw > 0 ? cw_clampf((u - st) / FADE_SHARE, 0, 1) : u;
              next_grow = cw_smoothstep(0, 0.5f, w);
              shrink = 1 - cw_smoothstep(0.5f, 1, w);
            }
            float kl = k * grow * shrink;
            if (kl >= 0.02f) {
              write_matrix(j->s->varied_tree, mt, in, kl, j->origin[0], j->origin[1], oy);
              put_row(dst[l], col[l], cnt[l]++, mt, color, &cv->dlo[l], &cv->dhi[l]);
            }
            if (next_grow <= 0) break;
            grow = next_grow;
          }
          continue;
        }
        if (dither) {
          /* whole instances; the shaders dissolve them over the fade and crossfade each LOD band (foliage.h): an
           * instance within its reach (rr) of a band is drawn by both LODs */
          if (dist >= vr + rr) continue;
          for (int l = 0; l < nl; l++) {
            if (l > 0 && dist < d->lod_distance[l - 1] - hw - rr) continue;
            if (l + 1 < nl && dist >= d->lod_distance[l] + hw + rr) continue;
            write_matrix(j->s->varied_tree, mt, in, 1, j->origin[0], j->origin[1], oy);
            put_row(dst[l], col[l], cnt[l]++, mt, color, &cv->dlo[l], &cv->dhi[l]);
          }
          continue;
        }
        if (dist >= vr) continue;
        float f = dist > fs ? 1 - cw_smoothstep(fs, vr, dist) : 1;
        int l = 0;
        while (l + 1 < nl && dist >= d->lod_distance[l]) l++;
        write_matrix(j->s->varied_tree, mt, in, f, j->origin[0], j->origin[1], oy);
        put_row(dst[l], col[l], cnt[l]++, mt, color, &cv->dlo[l], &cv->dhi[l]);
      }
    }
    int drawn = 0;
    for (int l = 0; l < nl; l++) {
      for (int p = 0; p < j->s->nparts[l]; p++) {
        cv->im[l][p]->count = cnt[l];
        cv->im[l][p]->mesh.base.visible = cnt[l] > 0; /* no draw for an empty LOD */
      }
      drawn += cnt[l];
    }
    cv->drawn = drawn;
    cv->olo = olo, cv->ohi = ohi;
  }
}

static bool scatter_rows_all(void) {
  const char *e = cw_test_env("CW_TEST_SCATTER_ROWS");
  return e && *e == '0';
}

static float cell_dist2(const float cam[3], const float mn[3], const float mx[3]) {
  float d = 0;
  for (int k = 0; k < 3; k++) {
    float v = cam[k] < mn[k] ? mn[k] - cam[k] : cam[k] > mx[k] ? cam[k] - mx[k] : 0;
    d += v * v;
  }
  return d;
}

/* DITHER: 2 l inside LOD l alone, 2 l + 1 in the band where LODs l and l + 1 both draw */
static int dither_region(const tr_scatter *s, float dist) {
  /* (the screen-door crossfades in the shaders, at every pixel: an instance within its reach of a band draws in both
   * LODs; per instance the band is at its root, and a cell's box already holds its instances' reach) */
  float hw = s->def.lod_blend * 0.5f, rr = s->pixel_dither ? s->radius * s->def.scale_max + s->def.wind.strength : 0;
  int r = 0;
  for (int l = 0; l + 1 < s->nlod; l++) {
    if (dist < s->def.lod_distance[l] - hw - rr) return r;
    if (dist < s->def.lod_distance[l] + hw + rr) return r + 1;
    r += 2;
  }
  return r;
}

/* the render layers of a layer's meshes outside a split screen's views (cw_scatter_def.render_layers; 0 = layer 0).
 * CW_TEST_SCATTER_RENDER_LAYERS=0: layer 0 whatever the def says (tests/scatter-layers.mjs's control) */
static uint32_t scatter_render_layers(const cw_scatter_def *d) {
  static int off = -1;
  if (off < 0 && cw_frame_index() > 0) { const char *e = cw_test_env("CW_TEST_SCATTER_RENDER_LAYERS"); off = e && !atoi(e); }
  return d->render_layers && off <= 0 ? d->render_layers : 1u;
}
/* how many of the finest LODs cast (cw_scatter_def.cast_shadow_lods: 0 or 1 = LOD 0 alone).
 * CW_TEST_SCATTER_CAST_LODS=1: LOD 0 alone whatever the def says (tests/scatter-layers.mjs's control) */
static int scatter_cast_lods(const cw_scatter_def *d) {
  static int one = -1;
  if (one < 0 && cw_frame_index() > 0) one = cw_test_env("CW_TEST_SCATTER_CAST_LODS") != NULL;
  return one > 0 || d->cast_shadow_lods < 1 ? 1 : d->cast_shadow_lods;
}

/* the cells of one update being posed (pose_cells) and what the update does with them after */
typedef struct scatter_pend {
  cw_job *job;
  pose_job pj;
  int np, view;
  int x0, x1, z0, z1;
} scatter_pend;
static void pose_finish(cw_terrain *t, tr_scatter *s, sc_cell **pose, int np, int view, int x0, int x1, int z0, int z1);
static void pose_join(tr_scatter *s) {
  scatter_pend *p = s->pend;
  if (!p) return;
  s->pend = NULL;
  cw_job_wait(p->job);
  pose_finish((cw_terrain *)p->pj.t, s, p->pj.list, p->np, p->view, p->x0, p->x1, p->z0, p->z1);
  cw_free(p->pj.list);
  cw_free(p);
}
/* CW_TEST_SCATTER_POSE_WAIT=1: the update poses its cells and waits for them where it starts them (a reference); =2:
 * posed on the pool, the rows a pose changed never uploaded (a control that must draw other pictures) */
static int pose_wait_mode(void) {
  static int m = -1;
  if (m < 0 && cw_frame_index() > 0) { const char *e = cw_test_env("CW_TEST_SCATTER_POSE_WAIT"); m = e ? atoi(e) : 0; }
  return m > 0 ? m : 0;
}

/* defer: the cells to pose are started on the job pool and finished by pose_join (cw__scatter_update_end) */
static void scatter_one(cw_terrain *t, tr_scatter *s, t3_vec3 cam, const t3_frustum *fr, int view, int views, bool defer) {
  /* the layer this view's copies are on: layer 0 while the views draw one at a time */
  uint32_t layer = views ? cw__view_layer(view) : scatter_render_layers(&s->def);
  if (view) s->view_used[view] = true;
  const cw_scatter_def *d = &s->def;
  float sp = t->def.vertex_spacing;
  float vr = d->visible_range;
  float camv[3] = { cam.x, cam.y, cam.z };
  float lx = cam.x - t->def.origin.x, lz = cam.z - t->def.origin.z;
  int x0 = CW_MAX(0, (int)floorf((lx - vr) / s->cell)), x1 = CW_MIN(s->cnx - 1, (int)floorf((lx + vr) / s->cell));
  int z0 = CW_MAX(0, (int)floorf((lz - vr) / s->cell)), z1 = CW_MIN(s->cnz - 1, (int)floorf((lz + vr) / s->cell));
  float density = cw_quality_scale(d->density_knob);
  int casts = d->cast_shadow ? scatter_cast_lods(d) : 0;
  /* cells that left the range drop their GPU copies (their placement stays: it is cheap to keep) */
  for (int i = 0; i < s->cnx * s->cnz; i++) {
    sc_cell *c = &s->cells[i];
    if (c->v[view].live && (c->cx < x0 - 1 || c->cx > x1 + 1 || c->cz < z0 - 1 || c->cz > z1 + 1)) cell_free_view(s, c, view);
    if (c->v[view].live)
      for (int l = 0; l < s->nlod; l++)
        for (int p = 0; p < s->nparts[l]; p++) {
          c->v[view].im[l][p]->mesh.base.layers = layer;
          c->v[view].im[l][p]->mesh.base.cast_shadow = l < casts && view == 0;
        }
  }
  (void)sp;
  if (x1 < x0 || z1 < z0) return;
  int span = (x1 - x0 + 1) * (z1 - z0 + 1);
  sc_cell **gen = cw_alloc(sizeof(sc_cell *) * (size_t)span, CW_MEM_RENDER);
  sc_cell **pose = cw_alloc(sizeof(sc_cell *) * (size_t)span, CW_MEM_RENDER);
  int ng = 0, np = 0;
  /* the finest level morphs from here on (cdlod.c, terrain_shading.mjs): instances nearer stand on the samples' ground */
  float morph0 = t->range[0] * TR_MORPH_END * t->def.morph_start;
  /* CW_TEST_SCATTER_NO_GROUND=1: every instance on the samples' ground, as before (tests/terrain-ground.mjs's control) */
  static int no_ground = -1;
  if (no_ground < 0 && cw_frame_index() > 0) no_ground = cw_test_env("CW_TEST_SCATTER_NO_GROUND") != NULL;
  if (no_ground > 0) morph0 = 1e30f;
  for (int z = z0; z <= z1; z++)
    for (int x = x0; x <= x1; x++) {
      sc_cell *c = &s->cells[z * s->cnx + x];
      float mn[3] = { t->def.origin.x + (float)x * s->cell, -1e30f, t->def.origin.z + (float)z * s->cell };
      float mx[3] = { mn[0] + s->cell, 1e30f, mn[2] + s->cell };
      mn[1] = camv[1], mx[1] = camv[1]; /* height unknown before generation: horizontal distance */
      if (cell_dist2(camv, mn, mx) < vr * vr && !c->generated && !c->generating) gen[ng++] = c;
    }
  /* placement runs on the job pool without the frame waiting for it: a cell is placed a frame or two
   * after it comes into range, where it is still faded to nothing (the last `fade` metres) */
  gen_collect(s, false);
  if (ng && !s->gen_ctx) {
    if (d->root_from_terrain) {
      /* the terrain's tint, as cw_terrain_albedo_at gives it (read here, on the main thread) */
      t3_material *tm = cw_terrain_material(t);
      if (tm) s->tint[0] = tm->color.r, s->tint[1] = tm->color.g, s->tint[2] = tm->color.b;
    }
    gen_job *gj = cw_calloc(1, sizeof *gj, CW_MEM_RENDER);
    gj->t = t, gj->s = s, gj->n = ng;
    gj->list = cw_alloc(sizeof(sc_cell *) * (size_t)ng, CW_MEM_RENDER);
    memcpy(gj->list, gen, sizeof(sc_cell *) * (size_t)ng);
    s->gen_ctx = gj;
#if CW_WGPU
    if (!gpu_start(gj))
#endif
      s->gen = cw_job_range(ng, 1, gen_cells, gj);
    for (int i = 0; i < gj->n; i++) gen[i]->generating = true;
  }
  for (int z = z0; z <= z1; z++)
    for (int x = x0; x <= x1; x++) {
      sc_cell *c = &s->cells[z * s->cnx + x];
      if (!c->generated || !c->n) continue;
      float r = s->radius * d->scale_max + d->wind.strength; /* (the wind leans the tops out by up to its strength) */
      /* (and the offsets onto the drawn ground its last pose gave: they move slowly with the camera) */
      sc_view *cv0 = &c->v[view];
      float olo = cv0->live ? cv0->olo : 0, ohi = cv0->live ? cv0->ohi : 0;
      float mn[3] = { t->def.origin.x + (float)x * s->cell - r, c->ymin - r + olo, t->def.origin.z + (float)z * s->cell - r };
      float mx[3] = { mn[0] + s->cell + 2 * r, c->ymax + r + ohi, mn[2] + s->cell + 2 * r };
      float d2 = cell_dist2(camv, mn, mx);
      bool vis = d2 < vr * vr;
      if (vis && fr) {
        for (int p = 0; p < 6 && vis; p++) {
          const t3_plane *pl = &fr->planes[p];
          float far = pl->normal.x * (pl->normal.x >= 0 ? mx[0] : mn[0]) + pl->normal.y * (pl->normal.y >= 0 ? mx[1] : mn[1]) +
                      pl->normal.z * (pl->normal.z >= 0 ? mx[2] : mn[2]) + pl->constant;
          if (far < 0) vis = false;
        }
      }
      if (!c->v[view].live && vis) {
        /* GPU copies for a cell coming into view */
        for (int l = 0; l < s->nlod; l++)
          for (int p = 0; p < s->nparts[l]; p++) {
            t3_instanced_mesh *im = t3_instanced_mesh_new(d->geometry[l][p], d->material[l][p], c->n);
            im->count = 0;
            if (p) {
              /* the parts draw part 0's instances: one pose, one upload */
              t3_release(im->instance_matrix);
              im->instance_matrix = t3_retain(c->v[view].im[l][0]->instance_matrix);
            }
            im->instance_matrix->usage = T3_DYNAMIC_DRAW;
            /* The built-in broadleaf keeps bark on part 1 outside the seasonal palette. */
            if (s->icol && !(s->varied_tree && p == 1)) {
              if (p) im->instance_color = t3_retain(c->v[view].im[l][0]->instance_color);
              else t3_instanced_mesh_set_color_at(im, 0, (t3_color){ 1, 1, 1 });
              im->instance_color->usage = T3_DYNAMIC_DRAW;
            }
            im->mesh.base.cast_shadow = l < scatter_cast_lods(d) && d->cast_shadow && view == 0; /* (the first view's draw the shadow maps) */
            im->mesh.base.receive_shadow = true;
            t3_sphere sph = { { (mn[0] + mx[0]) * 0.5f, (mn[1] + mx[1]) * 0.5f, (mn[2] + mx[2]) * 0.5f }, 0 };
            float ex = (mx[0] - mn[0]) * 0.5f, ey = (mx[1] - mn[1]) * 0.5f, ez = (mx[2] - mn[2]) * 0.5f;
            sph.radius = sqrtf(ex * ex + ey * ey + ez * ez);
            t3_instanced_mesh_set_bounding_sphere(im, &sph);
            im->mesh.base.layers = layer;
            /* (its instances only ever rescale in place: still for the velocity pass, as the wind is) */
            cw__velocity_scale_only(&im->mesh.base, true);
            c->v[view].im[l][p] = im;
            if (s->parent) t3_object_add(s->parent, im);
          }
        c->v[view].live = true;
        c->v[view].posed_state = -2;
      }
      if (!c->v[view].live) continue;
      if (!vis) {
        for (int l = 0; l < s->nlod; l++)
          for (int p = 0; p < s->nparts[l]; p++) c->v[view].im[l][p]->mesh.base.visible = false;
        c->v[view].drawn = 0;
        c->v[view].posed_state = -2; /* posed again when it comes back into view */
        continue;
      }
      /* a cell wholly in one LOD band, short of the fade, keeps its pose */
      float dmin = sqrtf(d2), dmax;
      {
        /* the farthest corner */
        float fx = camv[0] - mn[0] > mx[0] - camv[0] ? camv[0] - mn[0] : mx[0] - camv[0];
        float fy = camv[1] - mn[1] > mx[1] - camv[1] ? camv[1] - mn[1] : mx[1] - camv[1];
        float fz = camv[2] - mn[2] > mx[2] - camv[2] ? camv[2] - mn[2] : mx[2] - camv[2];
        dmax = sqrtf(fx * fx + fy * fy + fz * fz);
      }
      int la = 0, lb = 0, state;
      if (d->fade_mode == CW_SCATTER_FADE_DITHER) {
        /* which LODs draw an instance changes only at a band's edges, pushed out by an instance's reach */
        la = dither_region(s, dmin), lb = dither_region(s, dmax);
        state = la == lb && !(la & 1) && dmax < vr - d->fade ? la / 2 : -1;
      } else {
        while (la + 1 < s->nlod && dmin >= d->lod_distance[la]) la++;
        while (lb + 1 < s->nlod && dmax >= d->lod_distance[lb]) lb++;
        state = la == lb && dmax < vr - d->fade ? la : -1;
      }
      /* where the terrain's levels morph under it, its instances stand on the ground as drawn for this camera: posed
       * again when the camera moved */
      sc_view *cv = &c->v[view];
      /* (the drawn ground moves smoothly with the camera: a level's morph over its band, a third of its range wide, so
       * at most about 1.5% of the morph's height for a move of 0.5% of the distance: posed again once the camera has gone
       * that far, a quarter metre at the least) */
      float mx_ = camv[0] - cv->posed_cam[0], my_ = camv[1] - cv->posed_cam[1], mz_ = camv[2] - cv->posed_cam[2];
      float step_ = CW_MAX(0.25f, 0.005f * dmin);
      bool moved = mx_ * mx_ + my_ * my_ + mz_ * mz_ > step_ * step_;
      bool was_ground = cv->ground;
      cv->ground = dmax >= morph0;
      if (state >= 0 && state == cv->posed_state && cv->posed_density == density && !(cv->ground && moved) && cv->ground == was_ground) continue;
      cv->posed_state = state;
      cv->posed_density = density;
      memcpy(cv->posed_cam, camv, sizeof camv);
      pose[np++] = c;
    }
  pose_job pj = { t, s, pose, { cam.x, cam.y, cam.z }, { t->def.origin.x, t->def.origin.z }, density, view, morph0 };
  cw_free(gen);
  if (np && defer && pose_wait_mode() != 1) {
    scatter_pend *p = cw_alloc(sizeof *p, CW_MEM_RENDER);
    *p = (scatter_pend){ NULL, pj, np, view, x0, x1, z0, z1 };
    p->job = cw_job_range(np, 1, pose_cells, &p->pj);
    s->pend = p;
    return;
  }
  if (np) cw_parallel_for(np, 1, pose_cells, &pj);
  pose_finish(t, s, pose, np, view, x0, x1, z0, z1);
  cw_free(pose);
}

/* after the cells are posed: their spheres, the rows to upload, the stats */
static void pose_finish(cw_terrain *t, tr_scatter *s, sc_cell **pose, int np, int view, int x0, int x1, int z0, int z1) {
  const cw_scatter_def *d = &s->def;
  if (np) {
    bool rows_all = scatter_rows_all();
    for (int i = 0; i < np; i++) {
      sc_view *pv = &pose[i]->v[view];
      if (pv->olo < 0 || pv->ohi > 0) {
        /* the instances' sphere holds them where they stand now */
        sc_cell *c = pose[i];
        float r = s->radius * d->scale_max + d->wind.strength;
        float mn[3] = { t->def.origin.x + (float)c->cx * s->cell - r, c->ymin - r + pv->olo, t->def.origin.z + (float)c->cz * s->cell - r };
        float mx[3] = { mn[0] + s->cell + 2 * r, c->ymax + r + pv->ohi, mn[2] + s->cell + 2 * r };
        t3_sphere sph = { { (mn[0] + mx[0]) * 0.5f, (mn[1] + mx[1]) * 0.5f, (mn[2] + mx[2]) * 0.5f }, 0 };
        float ex = (mx[0] - mn[0]) * 0.5f, ey = (mx[1] - mn[1]) * 0.5f, ez = (mx[2] - mn[2]) * 0.5f;
        sph.radius = sqrtf(ex * ex + ey * ey + ez * ez);
        for (int l = 0; l < s->nlod; l++)
          for (int p = 0; p < s->nparts[l]; p++) t3_instanced_mesh_set_bounding_sphere(pv->im[l][p], &sph);
      }
      /* the rows the pose changed go up (CW_TEST_SCATTER_ROWS=0: every drawn row, as before, a reference) */
      for (int l = 0; l < s->nlod; l++) {
        t3_instanced_mesh *im = pose[i]->v[view].im[l][0];
        int lo = pv->dlo[l], hi = CW_MIN(pv->dhi[l], im->count);
        if (rows_all) lo = 0, hi = im->count;
        if (lo < hi && pose_wait_mode() != 2) {
          im->instance_matrix->version++;
          t3_attribute_add_update_range(im->instance_matrix, lo, hi - lo);
          if (s->icol) {
            im->instance_color->version++;
            t3_attribute_add_update_range(im->instance_color, lo, hi - lo);
          }
        }
      }
    }
  }
  for (int z = z0; z <= z1; z++)
    for (int x = x0; x <= x1; x++) {
      sc_cell *c = &s->cells[z * s->cnx + x];
      if (!c->v[view].live) continue;
      t->stats.scatter_cells++;
      if (c->v[view].drawn) {
        t->stats.scatter_cells_visible++;
        t->stats.scatter_instances += c->v[view].drawn;
        for (int l = 0; l < s->nlod; l++) t->stats.scatter_draws += (c->v[view].im[l][0]->count > 0) * s->nparts[l];
      }
    }
}

static void scatter_update(cw_terrain *t, t3_vec3 cam, const t3_mat4 *vp, int view, int views, bool defer) {
  double t0 = tr_now_ms();
  /* the views draw one at a time: later views' copies go (the first view's are the ones drawn) */
  if (view == 0 && views == 0)
    for (int i = 0; i < TR_MAX_SCATTER; i++) {
      tr_scatter *s = t->scatter[i];
      if (!s) continue;
      for (int v = 1; v < TR_VIEWS; v++)
        if (s->view_used[v]) {
          for (int k = 0; k < s->cnx * s->cnz; k++) cell_free_view(s, &s->cells[k], v);
          s->view_used[v] = false;
        }
    }
  t->stats.scatter_cells = t->stats.scatter_cells_visible = t->stats.scatter_instances = t->stats.scatter_draws = 0;
  t3_frustum fr;
  if (vp) t3_frustum_from_matrix(&fr, vp);
  for (int i = 0; i < TR_MAX_SCATTER; i++)
    if (t->scatter[i]) {
      cw__scatter_attach(t, t->scatter[i]);
      if (view == 0) pixel_dither_tick(t->scatter[i]), xfade_tick(t->scatter[i]);
      scatter_one(t, t->scatter[i], cam, vp ? &fr : NULL, view, views, defer);
    }
  t->stats.scatter_ms = (float)(tr_now_ms() - t0);
}
void cw__scatter_update(cw_terrain *t, t3_vec3 cam, const t3_mat4 *vp, int view, int views) {
  scatter_update(t, cam, vp, view, views, false);
}
/* the update with its posing left running on the job pool (the same work, the same results): the caller does other
 * main-thread work that touches no scatter layer, then cw__scatter_update_end */
void cw__scatter_update_begin(cw_terrain *t, t3_vec3 cam, const t3_mat4 *vp, int view, int views) {
  scatter_update(t, cam, vp, view, views, true);
}
void cw__scatter_update_end(cw_terrain *t) {
  double t0 = tr_now_ms();
  for (int i = 0; i < TR_MAX_SCATTER; i++)
    if (t->scatter[i]) pose_join(t->scatter[i]);
  t->stats.scatter_ms += (float)(tr_now_ms() - t0);
}

/* The terrain moved by d (cw_terrain_set_origin): placement is the same in
 * the terrain's own frame, so the generated cells move with it instead of
 * being placed again; live cells keep their GPU copies (bounds moved) and
 * are posed again at the next update. */
void cw__scatter_shift(cw_terrain *t, t3_vec3 d) {
  for (int i = 0; i < TR_MAX_SCATTER; i++) {
    tr_scatter *s = t->scatter[i];
    if (!s) continue;
    gen_collect(s, true); /* (cw__scatter_sync ran before the origin moved) */
    for (int k = 0; k < s->cnx * s->cnz; k++) {
      sc_cell *c = &s->cells[k];
      if (!c->generated) continue;
      if (d.y != 0)
        for (int n = 0; n < c->n; n++) c->inst[INST_F * n + 1] += d.y; /* x, z are relative to the terrain already */
      c->ymin += d.y, c->ymax += d.y;
      for (int v = 0; v < TR_VIEWS; v++) {
        for (int l = 0; l < CW_SCATTER_LODS; l++)
          for (int p = 0; p < CW_SCATTER_PARTS; p++) {
            t3_instanced_mesh *im = c->v[v].im[l][p];
            if (!im) continue;
            t3_sphere sph = { { im->_isph[0] + d.x, im->_isph[1] + d.y, im->_isph[2] + d.z }, im->_isph[3] };
            t3_instanced_mesh_set_bounding_sphere(im, &sph);
          }
        c->v[v].posed_state = -2;
      }
    }
  }
}

/* Wait for placement in flight: before the terrain's heights, control or
 * origin change (the jobs read them). */
void cw__scatter_sync(cw_terrain *t) {
  for (int i = 0; i < TR_MAX_SCATTER; i++)
    if (t->scatter[i]) gen_collect(t->scatter[i], true);
}

/* The layers' colours changed (cw_terrain_set_layer): the layers whose roots take the terrain's colour place
 * their cells again (their colours are made with the placement). */
void cw__scatter_colors_dirty(cw_terrain *t) {
  for (int i = 0; i < TR_MAX_SCATTER; i++) {
    tr_scatter *s = t->scatter[i];
    if (!s || !s->def.root_from_terrain) continue;
    gen_collect(s, true);
    for (int k = 0; k < s->cnx * s->cnz; k++) cell_reset(s, &s->cells[k]);
  }
}
