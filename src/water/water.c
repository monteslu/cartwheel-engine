/* Water3D (cartwheel/water.h): Gerstner waves on the CPU, the surface's
 * three.c mesh with the "water" extension (src/water/extensions/water.mjs),
 * and the planar reflection and refraction, rendered as three.js r187's
 * Reflector / Refractor (and ReflectorNode) render them: a mirrored camera
 * or the view's own, each with an oblique near plane (Lengyel) at the rest
 * level, before the scene pass. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/environment.h"
#include "cartwheel/gpu.h"
#include "cartwheel/math.h"
#include "cartwheel/physics3d.h"
#include "cartwheel/physics_nodes.h"
#include "cartwheel/pipeline.h"
#include "render/pipeline_internal.h"
#include "render/view_layers.h"
#include "scene/scene_internal.h"
#include "scene/render3d_internal.h"
#include "cartwheel/platform.h"
#include "cartwheel/quality.h"
#include "cartwheel/render3d.h"
#include "cartwheel/resource.h"
#include "cartwheel/water.h"
#include "water_internal.h"
#include "render/ext_slots.h"
#include "render/quality_internal.h"
#if CW_WGPU
#include "platform/wgpu.h"
#include "render/pipeline_wgpu.h"
#else
static inline bool cw__wgpu_on(void) { return false; } /* a build without WebGPU never renders with it */
#endif

#define TWO_PI 6.283185307179586
#define GRAVITY 9.81

/* ── the waves ───────────────────────────────────────────────────────── */

/* per wave (wave_eval, water_internal.h): direction, wave number,
 * amplitude, shared-out steepness and the time phase reduced to [0, 2 pi),
 * all from (waves, t) alone */
void cw__waves_prepare(const cw_waves *w, double t, wave_eval *e) {
  memset(e, 0, sizeof *e);
  int n = 0;
  for (int i = 0; i < w->count && i < CW_WATER_MAX_WAVES; i++)
    if (w->wave[i].wavelength > 0 && w->wave[i].amplitude != 0) n++;
  e->n = CW_WATER_MAX_WAVES;
  for (int i = 0; i < CW_WATER_MAX_WAVES; i++) {
    const cw_water_wave *v = &w->wave[i];
    if (i >= w->count || !(v->wavelength > 0) || v->amplitude == 0) continue; /* a = 0: no effect */
    float ang = v->direction_deg * (CW_PI / 180.0f);
    cw_sincos(ang, &e->dz[i], &e->dx[i]);
    double k = TWO_PI / (double)v->wavelength;
    double om = sqrt(GRAVITY * k) * (double)(w->speed > 0 ? w->speed : 1);
    e->k[i] = (float)k;
    e->a[i] = v->amplitude;
    e->om[i] = (float)om;
    /* GPU Gems: Q_i = steepness / (k_i A_i N), so sum Q k A <= 1 (no loops) */
    float st = v->steepness < 0 ? 0 : v->steepness > 1 ? 1 : v->steepness;
    e->q[i] = st / (e->k[i] * fabsf(e->a[i]) * (float)n);
    /* fmod is exact; the product is one rounding, in double */
    e->ph[i] = (float)fmod(om * t, TWO_PI);
  }
}

/* the wave mask at a rest point, bilinear over texel centres and clamped at the edge, as the GPU's linear filter reads it */
static float mask_at(const wave_eval *e, float x0, float z0) {
  float tx = (x0 / e->mask_sx + 0.5f) * (float)e->mask_nx - 0.5f, tz = (z0 / e->mask_sz + 0.5f) * (float)e->mask_nz - 0.5f;
  float mx = (float)(e->mask_nx - 1), mz = (float)(e->mask_nz - 1);
  tx = tx < 0 ? 0 : tx > mx ? mx : tx;
  tz = tz < 0 ? 0 : tz > mz ? mz : tz;
  int i = (int)tx, j = (int)tz;
  float fx = tx - (float)i, fz = tz - (float)j;
  int i1 = i + 1 < e->mask_nx ? i + 1 : i, j1 = j + 1 < e->mask_nz ? j + 1 : j;
  const float *m = e->mask;
  float a = m[j * e->mask_nx + i] + (m[j * e->mask_nx + i1] - m[j * e->mask_nx + i]) * fx;
  float b = m[j1 * e->mask_nx + i] + (m[j1 * e->mask_nx + i1] - m[j1 * e->mask_nx + i]) * fx;
  return a + (b - a) * fz;
}

static void displace(const wave_eval *e, float x0, float z0, float out[3], float *nrm, float *vel, bool raw) {
  float x = x0, y = 0, z = z0;
  float nx = 0, ny = 1, nz = 0, vx = 0, vy = 0, vz = 0;
  float m = e->mask ? mask_at(e, x0, z0) : 1.0f;
  for (int i = 0; i < e->n; i++) {
    if (e->a[i] == 0) continue;
    float th = e->k[i] * (e->dx[i] * x0 + e->dz[i] * z0) - e->ph[i];
    float s, c;
    cw_sincos(th, &s, &c);
    float a = e->a[i] * (1.0f + (m - 1.0f) * e->shelter[i]);
    float qa = e->q[i] * a;
    x += qa * e->dx[i] * c;
    y += a * s;
    z += qa * e->dz[i] * c;
    float wa = e->k[i] * a;
    nx -= e->dx[i] * wa * c;
    ny -= e->q[i] * wa * s;
    nz -= e->dz[i] * wa * c;
    /* d/dt of the displacement: th falls at omega */
    vx += qa * e->dx[i] * e->om[i] * s;
    vy -= a * e->om[i] * c;
    vz += qa * e->dz[i] * e->om[i] * s;
  }
  out[0] = x, out[1] = y, out[2] = z;
  if (nrm) {
    float l = raw ? 1 : sqrtf(nx * nx + ny * ny + nz * nz);
    nrm[0] = nx / l, nrm[1] = ny / l, nrm[2] = nz / l;
  }
  if (vel) vel[0] = vx, vel[1] = vy, vel[2] = vz;
}

void cw_waves_displace(const cw_waves *w, float x0, float z0, double t, float out[3], float out_normal[3]) {
  wave_eval e;
  cw__waves_prepare(w, t, &e);
  displace(&e, x0, z0, out, out_normal, NULL, false);
}

/* the rest point whose displaced position lands on (x, z) */
static void rest_point(const wave_eval *e, float x, float z, float *rx, float *rz) {
  float px = x, pz = z, d[3];
  for (int it = 0; it < 4; it++) {
    displace(e, px, pz, d, NULL, NULL, false);
    px -= d[0] - x;
    pz -= d[2] - z;
  }
  *rx = px, *rz = pz;
}

float cw_waves_height(const cw_waves *w, float x, float z, double t) {
  wave_eval e;
  cw__waves_prepare(w, t, &e);
  float rx, rz, d[3];
  rest_point(&e, x, z, &rx, &rz);
  displace(&e, rx, rz, d, NULL, NULL, false);
  return d[1];
}

/* ── the node ────────────────────────────────────────────────────────── */

static const char *const debug_names[] = { "NONE", "HEIGHT", "REFRACTION_DEPTH", NULL };
static const cw_node_type *water_t;

const cw_node_type *cw__water_type(void) { return water_t; }

static const char *const grid_names[] = { "RECT", "VIEW", NULL };
static const char *const refr_mode_names[] = { "PLANAR", "SCREEN", NULL };

static void water_init(cw_node n, void *data) {
  (void)n;
  water3d *d = data;
  d->size[0] = d->size[1] = 40;
  d->subdivisions = 160;
  d->grid_min_cell = 0.25f;
  d->ocean_wavelength = 24;
  d->wave_count = 3;
  d->wave0[0] = 20, d->wave0[1] = 12, d->wave0[2] = 0.35f, d->wave0[3] = 0.5f;
  d->wave1[0] = 75, d->wave1[1] = 7, d->wave1[2] = 0.18f, d->wave1[3] = 0.5f;
  d->wave2[0] = -40, d->wave2[1] = 3.5f, d->wave2[2] = 0.06f, d->wave2[3] = 0.4f;
  d->wave3[0] = 140, d->wave3[1] = 2, d->wave3[2] = 0.03f, d->wave3[3] = 0.3f;
  d->wave_speed = 1;
  d->color[0] = 0.75f, d->color[1] = 0.9f, d->color[2] = 0.92f, d->color[3] = 1;
  d->deep_color[0] = 0.01f, d->deep_color[1] = 0.05f, d->deep_color[2] = 0.07f, d->deep_color[3] = 1;
  d->reflectivity = 0.02f;
  d->distortion = 0.03f;
  d->detail = 0.35f;
  d->roughness = 0.04f; /* a crisp sun path: broader reads as a smear on the far chop */
  d->murk = 0.7f;
  d->normal_scale = 0.12f;
  d->flow_direction[0] = 1, d->flow_direction[1] = 0;
  d->flow_speed = 0.03f;
  d->reflection = d->refraction = true;
  d->resolution_scale = 0.5f;
  d->refraction_scale = 0.5f;
  d->refraction_sharp = 8.0f;
  d->debug_range[0] = -2, d->debug_range[1] = 2;
  d->floor_map_size = 128;
  d->floor_range = 40;
  d->clarity = 5;
  d->see_through = 0.4f;
  d->see_night = 0.05f;
  d->see_light = 1;
  d->shore_foam = 0.7f;
  d->crest_foam = 0.35f;
  d->foam_scale = 1;
  d->foam_lace = 1.4f;
  d->shallow_color[0] = 0.05f, d->shallow_color[1] = 0.34f, d->shallow_color[2] = 0.38f, d->shallow_color[3] = 1;
  d->scatter = 0.6f;
  d->glint = 1.0f;
  d->ripple_cells = 128;
  d->collar_cells = 256;
  d->collar_size = 10;
  d->collar_glow = 1;
  d->ripple_speed = 2.2f;
  d->ripple_damping = 1.5f;
  d->ripple_strength = 1.0f;
  d->foam_fade = 0.9f;
  d->rain_size = 0.5f;
  d->rain_strength = 0.03f;
  d->splash_fx_min = 0.15f;
  /* a valid inverse projection before the first refraction render (the surface reads it in every state) */
  for (int i = 0; i < 16; i++) d->refr_inv[i] = (i % 5) == 0 ? 1.0f : 0.0f;
  d->caustics = 1.0f;
  d->caustic_size = 5.0f;
  d->underwater = true;
}

water3d *cw__water_data(cw_node n) { return cw_node_data_t(n, water_t); }

cw_waves cw__water_waves(const water3d *d) {
  cw_waves w = { .count = d->wave_count < 0 ? 0 : d->wave_count > 4 ? 4 : d->wave_count, .speed = d->wave_speed };
  const float *v[4] = { d->wave0, d->wave1, d->wave2, d->wave3 };
  for (int i = 0; i < 4; i++) w.wave[i] = (cw_water_wave){ v[i][0], v[i][1], v[i][2], v[i][3] };
  cw__river_waves(d, &w);
  return w;
}

void cw__waves_use_mask(const water3d *d, wave_eval *e) {
  if (!d->mask) return;
  e->mask = d->mask;
  e->mask_nx = d->mask_nx, e->mask_nz = d->mask_nz;
  e->mask_sx = d->size[0] > 0.01f ? d->size[0] : 0.01f, e->mask_sz = d->size[1] > 0.01f ? d->size[1] : 0.01f;
  for (int i = 0; i < CW_WATER_MAX_WAVES; i++) e->shelter[i] = d->river ? 1 : d->wave_shelter[i] < 0 ? 0 : d->wave_shelter[i] > 1 ? 1 : d->wave_shelter[i];
}

/* the tree's waters, in entry order */
typedef struct water_tree {
  CW_ARRAY(cw_node) nodes;
  cw_water_stats stats;
  t3_renderer *bound;
  cw_node first_dir;     /* the tree's first DirectionalLight3D (found again when the tree changes) */
  uint64_t first_dir_ver; /* the tree's structure version it was found at (0: not looked for) */
  t3_scene *bg_scene;     /* empty, its background the scene's: what the water mirrors with no planar reflection and no environment */
  water_screen_copy scr;  /* the SCREEN refraction's copy of the scene target (refraction_screen.c) */
  bool screen_pass;       /* the "water_screen" pass runs this frame (its active hook said so): SCREEN may be drawn */
} water_tree;

static void wtree_free(void *p) {
  water_tree *wt = p;
  if (wt->bg_scene) t3_release(wt->bg_scene);
  cw__water_screen_copy_free(&wt->scr);
  cw_array_free(&wt->nodes);
  cw_free(wt);
}

/* ── the light without a sky ─────────────────────────────────────────── */

/* CW_TEST_WATER_SKY_ONLY=1: only a ProceduralSky lights the water, as before v0.63.0 (the gates' control) */
static bool water_sky_only(void) {
  const char *e = cw_test_env("CW_TEST_WATER_SKY_ONLY");
  return e && atoi(e) > 0;
}

static cw_node first_dir_light(cw_node n) {
  if (cw_node_is(n, "DirectionalLight3D")) return n;
  int c = cw_node_child_count(n);
  for (int i = 0; i < c; i++) {
    cw_node f = first_dir_light(cw_node_child(n, i));
    if (!CW_HANDLE_IS_NULL(f)) return f;
  }
  return (cw_node){ 0 };
}

/* the light that lights a Water3D when no ProceduralSky does: its `sun`, else the tree's first DirectionalLight3D
 * (in tree order). dir: toward the light (world); col: its colour x energy, black while it or a parent is hidden.
 * False: none. */
static bool water_light(cw_tree *t, water_tree *wt, cw_node n, const water3d *d, t3_vec3 *dir, t3_color *col) {
  cw_node l = { 0 };
  if (d->sun_path && d->sun_path[0]) {
    l = cw_node_get(n, d->sun_path);
    if (!cw_node_is(l, "DirectionalLight3D")) {
      static bool warned;
      if (!warned) cw_warn("Water3D: `sun` (%s) is not a DirectionalLight3D: the water takes no light from it", d->sun_path);
      warned = true;
      return false;
    }
  } else {
    if (wt->first_dir_ver != t->structure_version || !cw_node_valid(wt->first_dir)) {
      wt->first_dir = first_dir_light(cw_tree_root(t));
      wt->first_dir_ver = t->structure_version;
    }
    l = wt->first_dir;
    if (!cw_node_valid(l)) return false;
  }
  t3_object *o = cw_node3d_object(l);
  if (!o || o->type != T3_DIRECTIONAL_LIGHT) return false;
  const t3_light *L = (const t3_light *)o;
  bool shown = true;
  for (const t3_object *p = o; p; p = p->parent) shown = shown && p->visible;
  /* cartwheel's lights shine along their -Z: toward the light is +Z */
  const float *m = cw_node3d_global_transform(l)->e;
  t3_vec3 z = { m[8], m[9], m[10] };
  float len = sqrtf(z.x * z.x + z.y * z.y + z.z * z.z);
  if (!(len > 0)) return false;
  *dir = (t3_vec3){ z.x / len, z.y / len, z.z / len };
  float e = shown ? L->intensity : 0.0f;
  *col = (t3_color){ L->color.r * e, L->color.g * e, L->color.b * e };
  return true;
}

cw_node cw__water_at(cw_tree *t, int i) {
  water_tree *wt = t ? cw_tree_slot(t, "water") : NULL;
  return wt && i >= 0 && i < wt->nodes.count ? wt->nodes.data[i] : (cw_node){ 0 };
}

cw_node cw_water_find(cw_tree *t) {
  water_tree *wt = t ? cw_tree_slot(t, "water") : NULL;
  return wt && wt->nodes.count ? wt->nodes.data[0] : (cw_node){ 0 };
}

double cw_water_time(cw_node water) {
  water3d *d = cw_node_data_t(water, water_t);
  cw_tree *t = cw_node_tree(water);
  if (!d || !t) return 0;
  return (double)cw_tree_tick(t) * cw_fixed_dt() + (double)d->time_offset;
}

bool cw_water_get_waves(cw_node water, cw_waves *out) {
  water3d *d = cw_node_data_t(water, water_t);
  if (!d) return false;
  *out = cw__water_waves(d);
  return true;
}

bool cw_water_caustics(cw_node water, cw_water_caustics_info *out) {
  water3d *d = cw_node_data_t(water, water_t);
  memset(out, 0, sizeof *out);
  if (!d || !d->caus_tex) return false;
  out->tile = d->caus_tex;
  out->tile_metres = d->caustic_size > 0.05f ? d->caustic_size : 0.05f;
  out->clock = d->foam_time;
  out->strength = cw__water_quality() >= CW_QUALITY_MEDIUM ? d->caustics : 0.0f;
  out->sun = (t3_vec3){ d->sun[0], d->sun[1], d->sun[2] };
  return true;
}

/* world <-> the node's local frame (rest plane y = 0) */
static void to_local(cw_node n, float x, float z, float *lx, float *lz, t3_mat4 *inv) {
  const t3_mat4 *m = cw_node3d_global_transform(n);
  t3_mat4_invert(inv, m);
  t3_vec3 p = t3_vec3_apply_mat4((t3_vec3){ x, 0, z }, inv);
  /* the world point's local x, z on the rest plane (a level water: no tilt) */
  *lx = p.x, *lz = p.z;
}

bool cw_water_sample_at(cw_node water, float x, float z, double t, cw_water_sample *out) {
  memset(out, 0, sizeof *out);
  out->normal.y = 1;
  water3d *d = cw_node_data_t(water, water_t);
  if (!d) return false;
  cw_waves w = cw__water_waves(d);
  wave_eval e;
  cw__waves_prepare(&w, t, &e);
  cw__waves_use_mask(d, &e);
  float lx, lz, rx, rz, p[3], nl[3], vl[3];
  t3_mat4 inv;
  to_local(water, x, z, &lx, &lz, &inv);
  rest_point(&e, lx, lz, &rx, &rz);
  displace(&e, rx, rz, p, nl, vl, d->ocean_height > 0);
  if (d->ocean_height > 0)
    cw__ocean_sample(d, t, rx, rz, e.mask ? mask_at(&e, rx, rz) : 1, &p[1], nl, &vl[1]);
  cw__river_velocity(d, lx, lz, vl);
  const t3_mat4 *m = cw_node3d_global_transform(water);
  t3_vec3 wp = t3_vec3_apply_mat4((t3_vec3){ p[0], p[1], p[2] }, m);
  out->height = wp.y;
  /* directions: the rotation part (the node may be yawed) */
  const float *e4 = m->e;
  t3_vec3 nw = { e4[0] * nl[0] + e4[4] * nl[1] + e4[8] * nl[2], e4[1] * nl[0] + e4[5] * nl[1] + e4[9] * nl[2],
                 e4[2] * nl[0] + e4[6] * nl[1] + e4[10] * nl[2] };
  float l = sqrtf(nw.x * nw.x + nw.y * nw.y + nw.z * nw.z);
  out->normal = (t3_vec3){ nw.x / l, nw.y / l, nw.z / l };
  out->velocity = (t3_vec3){ e4[0] * vl[0] + e4[4] * vl[1] + e4[8] * vl[2], e4[1] * vl[0] + e4[5] * vl[1] + e4[9] * vl[2],
                             e4[2] * vl[0] + e4[6] * vl[1] + e4[10] * vl[2] };
  return true;
}

float cw_water_height_at(cw_node water, float x, float z, double t) {
  cw_water_sample s;
  if (!cw_water_sample_at(water, x, z, t, &s)) return cw_node_valid(water) ? cw_node3d_global_position(water).y : 0;
  return s.height;
}

void cw_water_get_stats(cw_tree *t, cw_water_stats *out) {
  memset(out, 0, sizeof *out);
  water_tree *wt = t ? cw_tree_slot(t, "water") : NULL;
  if (wt) *out = wt->stats;
  if (t) out->buoyant = cw__buoyancy_count(t);
  if (wt)
    for (int i = 0; i < wt->nodes.count; i++) {
      water3d *d = cw_node_data_t(wt->nodes.data[i], water_t);
      if (d && d->under_drawn) out->underwater = 1;
    }
}

/* ── the floor map ─────────────────────────────────────────────────────── */

uint16_t cw__water_half(float f) {
  uint32_t x;
  memcpy(&x, &f, 4);
  uint32_t mant = x & 0x7fffffu;
  int e = (int)((x >> 23) & 0xffu) - 127 + 15;
  if (f <= 0) return 0;
  if (e >= 31) return 0x7bffu;
  if (e <= 0) {
    if (e < -10) return 0;
    mant |= 0x800000u;
    return (uint16_t)(mant >> (14 - e));
  }
  uint32_t h = ((uint32_t)e << 10) | (mant >> 13), rem = mant & 0x1fffu;
  if (rem > 0x1000u || (rem == 0x1000u && (h & 1))) h++;
  return (uint16_t)h;
}

static bool floor_dims(const water3d *d, int *nx, int *nz) {
  int n = d->floor_map_size;
  if (n < 2) return false;
  if (n > 512) n = 512;
  float sx = d->size[0] > 0.01f ? d->size[0] : 0.01f, sz = d->size[1] > 0.01f ? d->size[1] : 0.01f;
  *nx = sx >= sz ? n : (int)ceilf((float)n * sx / sz);
  *nz = sz >= sx ? n : (int)ceilf((float)n * sz / sx);
  if (*nx < 2) *nx = 2;
  if (*nz < 2) *nz = 2;
  return true;
}

static void install_floor(water3d *d, int nx, int nz, float *depth, uint16_t *tex) {
  if (d->floor_tex) t3_release(d->floor_tex);
  d->floor_tex = t3_data_texture_new_typed(nx, nz, tex, T3_HALF_FLOAT_TYPE);
  d->floor_tex->mag_filter = T3_LINEAR;
  d->floor_tex->min_filter = T3_LINEAR;
  d->floor_tex->wrap_s = d->floor_tex->wrap_t = T3_CLAMP_TO_EDGE;
  d->floor_tex->version++;
  cw_free(tex);
  cw_free(d->floor_depth);
  d->floor_depth = depth;
  d->floor_n = nx;
  d->floor_nz = nz;
  d->floor_done = true;
  d->floor_dirty = false;
}

bool cw_water_set_floor_depth(cw_node water, const float *metres, int nx, int nz) {
  water3d *d = cw_node_data_t(water, water_t);
  int width, height;
  if (!d || !metres || d->river || !floor_dims(d, &width, &height) || nx != width || nz != height) return false;
  size_t count = (size_t)nx * (size_t)nz;
  for (size_t i = 0; i < count; i++)
    if (!(metres[i] >= 0 && metres[i] <= 65504.0f)) return false;
  float *depth = cw_alloc(count * sizeof(float), CW_MEM_RENDER);
  uint16_t *tex = cw_alloc(count * 4 * sizeof(uint16_t), CW_MEM_RENDER);
  for (size_t i = 0; i < count; i++) {
    depth[i] = metres[i];
    tex[4*i] = tex[4*i+1] = tex[4*i+2] = cw__water_half(metres[i]);
    tex[4*i+3] = 0x3c00;
  }
  install_floor(d, nx, nz, depth, tex);
  return true;
}

/* Bake the water depth under every cell: a ray down from 20 m over the rest
 * level through the tree's static shapes. The highest static hit under the
 * rest level is the floor; only hits above it mean land; none means deep. */
static void bake_floor(cw_node n, water3d *d) {
  int nx, nz;
  cw_world3d w = cw_physics3d_world(cw_node_tree(n));
  if (!floor_dims(d, &nx, &nz) || !cw_world3d_valid(w)) return;
  const t3_mat4 *m = cw_node3d_global_transform(n);
  float sx = d->size[0] > 0.01f ? d->size[0] : 0.01f, sz = d->size[1] > 0.01f ? d->size[1] : 0.01f;
  float range = d->floor_range > 1 ? d->floor_range : 1;
  float *depth = cw_alloc((size_t)nx * (size_t)nz * sizeof(float), CW_MEM_RENDER);
  uint16_t *tex = cw_alloc((size_t)nx * (size_t)nz * 4 * sizeof(uint16_t), CW_MEM_RENDER);
  for (int j = 0; j < nz; j++)
    for (int i = 0; i < nx; i++) {
      float lx = ((float)i + 0.5f) / (float)nx * sx - sx * 0.5f, lz = ((float)j + 0.5f) / (float)nz * sz - sz * 0.5f;
      t3_vec3 p = t3_vec3_apply_mat4((t3_vec3){ lx, 0, lz }, m);
      float v = range;
      bool floor_hit = false;
      /* a static shape holding the point at the rest level: land (and a post's foot) */
      cw_qshape3d q = cw_qshape3d_sphere(p, 0.05f);
      cw_shape3d inside[4];
      int ni = cw_world3d_overlap(w, &q, NULL, inside, 4), land = 0;
      for (int k = 0; k < ni && !land; k++) land = cw_body3d_type(cw_shape3d_body(inside[k])) == CW_BODY_STATIC;
      if (land) { v = 0; floor_hit = true; }
      else {
        /* the highest static hit under the rest level is the floor */
        cw_ray_hit3d hits[6];
        int c = cw_world3d_raycast_all(w, p, (t3_vec3){ 0, -range, 0 }, NULL, hits, 6);
        for (int k = 0; k < c; k++)
          if (cw_body3d_type(hits[k].body) == CW_BODY_STATIC) {
            float under = p.y - hits[k].point.y;
            v = under < range ? under : range;
            floor_hit = true;
            break;
          }
      }
      depth[j * nx + i] = v;
      uint16_t h = cw__water_half(v);
      /* R retains the public floor-query range convention. G is the depth
       * used for shoreline distortion: an unhit ray is open water even when
       * floor_range is shorter than the shoreline attenuation distance. */
      tex[(j * nx + i) * 4] = h;
      tex[(j * nx + i) * 4 + 1] = floor_hit ? h : cw__water_half(1000.0f);
      tex[(j * nx + i) * 4 + 2] = h;
      tex[(j * nx + i) * 4 + 3] = 0x3c00;
    }
  install_floor(d, nx, nz, depth, tex);
}

float cw_water_floor_depth_at(cw_node water, float x, float z) {
  water3d *d = cw_node_data_t(water, water_t);
  int nx, nz;
  if (!d || !d->floor_depth || !floor_dims(d, &nx, &nz) || nx != d->floor_n || nz != d->floor_nz) return 1e6f;
  t3_mat4 inv;
  const t3_mat4 *m = cw_node3d_global_transform(water);
  t3_mat4_invert(&inv, m);
  t3_vec3 p = t3_vec3_apply_mat4((t3_vec3){ x, 0, z }, &inv);
  float u = p.x / (d->size[0] > 0.01f ? d->size[0] : 0.01f) + 0.5f, v = p.z / (d->size[1] > 0.01f ? d->size[1] : 0.01f) + 0.5f;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return 1e6f;
  return d->floor_depth[(int)(v * (float)nz) * nx + (int)(u * (float)nx)];
}

void cw_water_set_wave_mask(cw_node water, const float *mask, int nx, int nz) {
  water3d *d = cw_node_data_t(water, water_t);
  if (!d) return;
  if (d->river) cw__river_mask(d, mask, nx, nz);
  else cw__water_upload_mask(d, mask, nx, nz);
}

void cw__water_upload_mask(water3d *d, const float *mask, int nx, int nz) {
  if (mask && d->mask && d->mask_tex && nx == d->mask_nx && nz == d->mask_nz) {
    uint16_t *pixels = (uint16_t *)d->mask_tex->pixels;
    size_t count = (size_t)nx * nz;
    bool changed = false;
    for (size_t i = 0; i < count; ++i) {
      uint16_t v = cw__water_half(mask[i]);
      if (v != pixels[4*i]) {
        pixels[4*i] = pixels[4*i+1] = pixels[4*i+2] = v;
        changed = true;
      }
    }
    memcpy(d->mask, mask, count*sizeof(float));
    if (changed) {
      d->mask_tex->version++;
      cw_pass_texture_free(d->under_mask);
      d->under_mask = 0;
    }
    return;
  }
  cw_free(d->mask);
  d->mask = NULL;
  if (d->mask_tex) t3_release(d->mask_tex);
  d->mask_tex = NULL;
  cw_pass_texture_free(d->under_mask);
  d->under_mask = 0;
  if (!mask || nx < 1 || nz < 1) return;
  size_t n = (size_t)nx * (size_t)nz;
  d->mask = cw_alloc(n * sizeof(float), CW_MEM_RENDER);
  memcpy(d->mask, mask, n * sizeof(float));
  d->mask_nx = nx, d->mask_nz = nz;
  uint16_t *tex = cw_alloc(n * 4 * sizeof(uint16_t), CW_MEM_RENDER);
  for (size_t k = 0; k < n; k++) {
    uint16_t h = cw__water_half(mask[k]);
    tex[k * 4] = h, tex[k * 4 + 1] = h, tex[k * 4 + 2] = h, tex[k * 4 + 3] = 0x3c00;
  }
  d->mask_tex = t3_data_texture_new_typed(nx, nz, tex, T3_HALF_FLOAT_TYPE);
  d->mask_tex->mag_filter = T3_LINEAR;
  d->mask_tex->min_filter = T3_LINEAR;
  d->mask_tex->wrap_s = d->mask_tex->wrap_t = T3_CLAMP_TO_EDGE;
  d->mask_tex->version++;
  cw_free(tex);
}

void cw_water_refraction_hide(cw_node water, cw_node n) {
  water3d *d = cw_node_data_t(water, water_t);
  if (d && d->refr_hide_n < 16) d->refr_hide[d->refr_hide_n++] = n;
}

void cw_water_rebake_floor(cw_node water) {
  water3d *d = cw_node_data_t(water, water_t);
  if (d) d->floor_dirty = true;
}

/* ── the mesh ────────────────────────────────────────────────────────── */

/* the grid: nx x nz quads over the rectangle, in the node's XZ plane */
/* Preserve a uniform central grid; stretch only the outer fifth to the
 * horizon. One connected surface and material means no overlapping sea,
 * depth fighting or change of reflection at the edge of a local patch. */
static float ocean_coordinate(float t, float size, float horizon) {
  if (horizon <= size * 0.5f) return t * size * 0.5f;
  float a = fabsf(t), inner = size * 0.5f;
  float x = a <= 0.8f ? a * inner / 0.8f
    : inner * expf(logf(horizon / inner) * (a - 0.8f) / 0.2f);
  return copysignf(x, t);
}
static t3_geometry *grid(float sx, float sz, int nx, int nz, float horizon) {
  int vx = nx + 1, vz = nz + 1, nv = vx * vz;
  float *pos = cw_alloc((size_t)nv * 3 * sizeof(float), CW_MEM_RENDER);
  float *nrm = cw_alloc((size_t)nv * 3 * sizeof(float), CW_MEM_RENDER);
  float *uv = cw_alloc((size_t)nv * 2 * sizeof(float), CW_MEM_RENDER);
  for (int j = 0; j < vz; j++)
    for (int i = 0; i < vx; i++) {
      int k = j * vx + i;
      pos[k * 3] = ocean_coordinate(2.0f * (float)i / (float)nx - 1.0f, sx, horizon);
      pos[k * 3 + 1] = 0;
      pos[k * 3 + 2] = ocean_coordinate(2.0f * (float)j / (float)nz - 1.0f, sz, horizon);
      nrm[k * 3] = 0, nrm[k * 3 + 1] = 1, nrm[k * 3 + 2] = 0;
      uv[k * 2] = (float)i / (float)nx;
      uv[k * 2 + 1] = (float)j / (float)nz;
    }
  int ni = nx * nz * 6;
  uint32_t *idx = cw_alloc((size_t)ni * sizeof(uint32_t), CW_MEM_RENDER);
  int w = 0;
  for (int j = 0; j < nz; j++)
    for (int i = 0; i < nx; i++) {
      uint32_t a = (uint32_t)(j * vx + i), b = a + 1, c = a + (uint32_t)vx, d = c + 1;
      /* counter-clockwise seen from +Y */
      idx[w++] = a, idx[w++] = c, idx[w++] = b;
      idx[w++] = b, idx[w++] = c, idx[w++] = d;
    }
  t3_geometry *g = t3_geometry_new();
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, pos, nv, 3); t3_geometry_set_attribute(g, T3_ATTR_POSITION, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, nrm, nv, 3); t3_geometry_set_attribute(g, T3_ATTR_NORMAL, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, uv, nv, 2); t3_geometry_set_attribute(g, T3_ATTR_UV, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_UINT32, idx, ni, 1); t3_geometry_set_index(g, a_); t3_release(a_); }
  cw_free(pos);
  cw_free(nrm);
  cw_free(uv);
  cw_free(idx);
  return g;
}

/* The VIEW grid: rings around the camera with "sectors" quads around each. A
 * ring's distance to the next is the width of a quad there (never under
 * min_cell), so quads stay about square and shrink with distance on screen at
 * the same rate everywhere: dense under the camera, coarse at the horizon, far
 * fewer triangles than a rectangle with the same near detail. Vertex (0, 0) is
 * the camera's foot; the extension adds the camera's x, z each view. */
static t3_geometry *view_grid(int sectors, float radius, float min_cell, int *tris) {
  float step = 2.0f * CW_PI / (float)sectors;
  int rings = 0;
  for (float r = 0; r < radius && rings < 4096; rings++) {
    float dr = r * step;
    r += dr > min_cell ? dr : min_cell;
  }
  int vs = sectors + 1, nv = 1 + rings * vs;
  float *pos = cw_alloc((size_t)nv * 3 * sizeof(float), CW_MEM_RENDER);
  float *nrm = cw_alloc((size_t)nv * 3 * sizeof(float), CW_MEM_RENDER);
  float *uv = cw_calloc((size_t)nv * 2, sizeof(float), CW_MEM_RENDER);
  pos[0] = pos[1] = pos[2] = 0;
  float r = 0;
  for (int j = 0; j < rings; j++) {
    float dr = r * step;
    r += dr > min_cell ? dr : min_cell;
    for (int i = 0; i < vs; i++) {
      int k = 1 + j * vs + i;
      float s, c;
      cw_sincos(step * (float)(i % sectors), &s, &c);
      pos[k * 3] = c * r, pos[k * 3 + 1] = 0, pos[k * 3 + 2] = s * r;
    }
  }
  for (int k = 0; k < nv; k++) nrm[k * 3] = 0, nrm[k * 3 + 1] = 1, nrm[k * 3 + 2] = 0;
  int ni = (sectors + (rings - 1) * sectors * 2) * 3;
  uint32_t *idx = cw_alloc((size_t)ni * sizeof(uint32_t), CW_MEM_RENDER);
  int w = 0;
  /* counter-clockwise seen from +Y (angle runs from +X toward +Z) */
  for (int i = 0; i < sectors; i++) idx[w++] = 0, idx[w++] = (uint32_t)(1 + i + 1), idx[w++] = (uint32_t)(1 + i);
  for (int j = 0; j + 1 < rings; j++)
    for (int i = 0; i < sectors; i++) {
      uint32_t a = (uint32_t)(1 + j * vs + i), b = a + 1, c2 = a + (uint32_t)vs, d = c2 + 1;
      idx[w++] = a, idx[w++] = b, idx[w++] = c2;
      idx[w++] = b, idx[w++] = d, idx[w++] = c2;
    }
  t3_geometry *g = t3_geometry_new();
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, pos, nv, 3); t3_geometry_set_attribute(g, T3_ATTR_POSITION, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, nrm, nv, 3); t3_geometry_set_attribute(g, T3_ATTR_NORMAL, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_FLOAT32, uv, nv, 2); t3_geometry_set_attribute(g, T3_ATTR_UV, a_); t3_release(a_); }
  { t3_attribute *a_ = t3_attribute_new(T3_UINT32, idx, ni, 1); t3_geometry_set_index(g, a_); t3_release(a_); }
  cw_free(pos);
  cw_free(nrm);
  cw_free(uv);
  cw_free(idx);
  *tris = ni / 3;
  return g;
}

int cw__water_quality(void) { return cw__quality_effects(); } /* src/render/quality.c */

static void build(cw_node n, water3d *d) {
  int q = cw__water_quality();
  int sub = d->subdivisions < 1 ? 1 : d->subdivisions;
  bool view = d->grid_mode == 1;
  /* a VIEW grid's rings follow its sectors, so its triangles go as the square of them */
  if (view) sub = q <= CW_QUALITY_VERY_LOW ? sub / 4 : q == CW_QUALITY_LOW ? sub / 2 : q == CW_QUALITY_MEDIUM ? sub * 3 / 4 : sub, sub = sub < 8 ? 8 : sub;
  else if (q <= CW_QUALITY_VERY_LOW) sub = sub / 8 < 1 ? 1 : sub / 8;
  else if (q == CW_QUALITY_LOW) sub = sub / 4 < 1 ? 1 : sub / 4;
  else if (q == CW_QUALITY_MEDIUM) sub = sub / 2 < 1 ? 1 : sub / 2;
  float sx = d->size[0] > 0.01f ? d->size[0] : 0.01f, sz = d->size[1] > 0.01f ? d->size[1] : 0.01f;
  float amp = 0;
  cw_waves w = cw__water_waves(d);
  for (int i = 0; i < w.count; i++) amp += fabsf(w.wave[i].amplitude) * 2;
  if (d->ocean_height > 0) amp += 2 * d->ocean_height;
  if (view) amp = 0; /* the rings are not culled and do not depend on the waves: the waves may change every tick */
  if (d->mesh && d->built_sub == sub && d->built_size[0] == sx && d->built_size[1] == sz && d->built_amp == amp && d->built_horizon == d->horizon_distance
      && d->built_mode == d->grid_mode && d->built_min_cell == d->grid_min_cell) return;
  t3_object *group = cw_node3d_object(n);
  int nx = sx >= sz ? sub : (int)ceilf((float)sub * sx / sz), nz = sz >= sx ? sub : (int)ceilf((float)sub * sz / sx);
  if (nx < 1) nx = 1;
  if (nz < 1) nz = 1;
  int view_tris = 0;
  float view_radius = d->horizon_distance > 1 ? d->horizon_distance : (sx > sz ? sx : sz);
  t3_geometry *g = view ? view_grid(sub, view_radius, d->grid_min_cell > 0.01f ? d->grid_min_cell : 0.01f, &view_tris)
                        : grid(sx, sz, nx, nz, d->horizon_distance);
  /* the waves lift and move the surface: bounds that hold every crest */
  t3_geometry_compute_bounding_sphere(g);
  g->bounding_sphere.radius += amp;
  if (!d->mat) {
    d->mat = t3_mesh_standard_material_new(0x000000);
    d->mat->metalness = 0;
    d->mat->emissive = (t3_color){ 1, 1, 1 }; /* the extension multiplies its light by it (white: as computed) */
    d->mat->side = T3_DOUBLE_SIDE;           /* seen from under the water too */
    t3_material_set_extension(d->mat, "water");
    d->ext_low = false;
  }
  d->mat->roughness = d->roughness;
  /* A rebuild (a quality change, a new size or wave height) gives the mesh it has the new geometry: the object stays, as
   * an engine mesh's LOD swap keeps its object. The rebuild runs inside a render (this pass), and a game that keeps a
   * list of the scene's objects across renders (a warm-up drawing every graphics rung over several frames) held a freed
   * object when the rebuild made a new mesh: a use-after-free natively, a memory trap or a corrupt heap in a cart.
   * CW_TEST_WATER_NEW_MESH=1 makes a new mesh as before (the control of gate water-rebuild-keeps-mesh). */
  const char *nm = cw_test_env("CW_TEST_WATER_NEW_MESH");
  if (d->mesh && nm && atoi(nm)) {
    t3_object_remove(group, d->mesh);
    t3_release(d->mesh);
    d->mesh = NULL;
  }
  if (d->mesh) {
    t3_release(d->mesh->geometry);
    d->mesh->geometry = g; /* (the reference made above passes to the mesh) */
    if (view != (d->built_mode == 1)) d->mesh->base.frustum_culled = !view;
  } else {
    d->mesh = t3_mesh_new(g, d->mat);
    t3_release(g);
    d->mesh->base.user_data = d;
    d->mesh->base.receive_shadow = true;
    d->mesh->base.cast_shadow = false;
    if (view) d->mesh->base.frustum_culled = false; /* it is wherever the camera is */
    t3_object_add(group, d->mesh);
  }
  d->built_sub = sub;
  d->built_size[0] = sx, d->built_size[1] = sz;
  d->built_amp = amp;
  d->built_horizon = d->horizon_distance;
  d->triangles = view ? view_tris : nx * nz * 2;
  d->built_mode = d->grid_mode;
  d->built_min_cell = d->grid_min_cell;
}

/* one-pass split screen: view k's planar targets and values in the fields the pass and the fill hook use, and back (k 0:
 * nothing, view 0's are those fields) */
static void pv_swap(water3d *d, int k) {
  if (k <= 0 || k >= 4) return;
  struct water_planar *p = &d->pv[k], t = *p;
  p->refl = d->refl, p->refr = d->refr, p->wg_col = d->wg_col, p->wg_dep = d->wg_dep;
  p->wg_col_tex = d->wg_col_tex, p->wg_dep_tex = d->wg_dep_tex, p->wg_fresh = d->wg_fresh;
  p->refr_depth_ok = d->refr_depth_ok, p->refr_above = d->refr_above, p->refl_bg = d->refl_bg;
  memcpy(p->refr_inv, d->refr_inv, sizeof p->refr_inv);
  d->refl = t.refl, d->refr = t.refr, d->wg_col = t.wg_col, d->wg_dep = t.wg_dep;
  d->wg_col_tex = t.wg_col_tex, d->wg_dep_tex = t.wg_dep_tex, d->wg_fresh = t.wg_fresh;
  d->refr_depth_ok = t.refr_depth_ok, d->refr_above = t.refr_above, d->refl_bg = t.refl_bg;
  memcpy(d->refr_inv, t.refr_inv, sizeof d->refr_inv);
}

static void water_destroy(cw_node n, void *data) {
  (void)n;
  water3d *d = data;
  for (int k = 1; k < 4; k++) { /* the other views' targets */
    pv_swap(d, k);
    if (d->refl) t3_release(d->refl);
    if (d->refr) t3_release(d->refr);
    cw__water_refr_wgpu_free(d);
    d->refl = d->refr = NULL;
    pv_swap(d, k);
  }
  if (d->mesh) t3_release(d->mesh);
  if (d->mat) t3_release(d->mat);
  if (d->refl) t3_release(d->refl);
  if (d->refr) t3_release(d->refr);
  if (d->vcam) t3_release(d->vcam);
  cw_res_release(d->normal_res);
  cw_res_release(d->flow_res);
  if (d->floor_tex) t3_release(d->floor_tex);
  if (d->caus_tex) t3_release(d->caus_tex);
  cw__water_refr_wgpu_free(d);
  cw__water_sharp_free(d);
  cw__ripples_free(d);
  cw__river_destroy(d);
  if (d->ocean_tex) t3_release(d->ocean_tex);
  cw_pass_texture_free(d->ocean_id);
  cw_free(d->ocean);
  cw_free(d->floor_depth);
  cw_free(d->mask);
  if (d->mask_tex) t3_release(d->mask_tex);
  if (d->mask_white) t3_release(d->mask_white);
  if (d->flat_normal) t3_release(d->flat_normal);
  memset(&d->mesh, 0, sizeof *d - offsetof(water3d, mesh));
}

/* the textures the properties name (loaded when they change) */
static void textures(water3d *d) {
  const char *nm = d->normal_map && *d->normal_map ? d->normal_map
                   : "gen://noise?size=256&type=perlin&fractal=fbm&octaves=4&freq=0.035&out=normal&strength=3&seamless=1";
  if (nm != d->loaded_normal) {
    cw_res_release(d->normal_res);
    d->normal_res = cw_res_load(nm, CW_RES_TEXTURE);
    d->loaded_normal = nm;
    d->normal_warned = false;
  }
  if (!d->caus_tex) {
    /* the caustic tile (caustics.c) as RGBA8, repeating, mipmapped */
    const uint8_t *c = cw__water_caustics();
    const int n = CW_WATER_CAUSTIC_N;
    uint8_t *px = cw_alloc((size_t)n * (size_t)n * 4, CW_MEM_RENDER);
    const uint8_t *soft = cw__water_caustics_soft();
    /* red: the sharp web, green: the soft copy */
    for (int k = 0; k < n * n; k++) px[k * 4] = c[k], px[k * 4 + 1] = soft[k], px[k * 4 + 2] = 0, px[k * 4 + 3] = 255;
    d->caus_tex = t3_data_texture_new(n, n, px);
    cw_free(px);
    d->caus_tex->wrap_s = d->caus_tex->wrap_t = T3_REPEAT;
    d->caus_tex->mag_filter = T3_LINEAR;
    d->caus_tex->min_filter = T3_LINEAR_MIPMAP_LINEAR;
    d->caus_tex->generate_mipmaps = true;
    d->caus_tex->version++;
  }
  /* The normal map the draw samples: a map that did not load (a missing file, a generated one a project layer hid) or
   * is still loading draws as a flat normal map instead of leaving waterNormal (and the maps it stands in for) unset,
   * which three.c answers by skipping the whole surface. Said once per node when the map failed.
   * CW_TEST_WATER_NO_FLAT_NORMAL=1 binds nothing in its place, as before (gate water-normal-missing's control). */
  d->normal_flat = !cw_res_texture(d->normal_res) && !cw_test_env("CW_TEST_WATER_NO_FLAT_NORMAL");
  if (d->normal_flat && !d->flat_normal) {
    uint8_t px[4 * 4 * 4];
    for (int k = 0; k < 16; k++) px[k * 4] = 128, px[k * 4 + 1] = 128, px[k * 4 + 2] = 255, px[k * 4 + 3] = 128;
    d->flat_normal = t3_data_texture_new(4, 4, px);
    d->flat_normal->wrap_s = d->flat_normal->wrap_t = T3_REPEAT;
    d->flat_normal->mag_filter = T3_LINEAR;
    d->flat_normal->min_filter = T3_LINEAR_MIPMAP_LINEAR;
    d->flat_normal->generate_mipmaps = true;
    d->flat_normal->version++;
  }
  if (d->normal_flat && !d->normal_warned && cw_res_get_state(d->normal_res) == CW_RES_STATE_FAILED) {
    d->normal_warned = true;
    cw_warn("Water3D: normal_map '%s' did not load (the log above says why): the water draws with a flat normal map", nm);
  }
  const char *fm = d->flow_map && *d->flow_map ? d->flow_map : NULL;
  if (fm != d->loaded_flow) {
    cw_res_release(d->flow_res);
    d->flow_res = fm ? cw_res_load(fm, CW_RES_TEXTURE) : (cw_res){ 0 };
    d->loaded_flow = fm;
  }
}

/* ── planar reflection and refraction ─────────────────────────────────── */

static t3_render_target *target(t3_render_target *rt, int w, int h) {
  if (w < 1) w = 1;
  if (h < 1) h = 1;
  if (!rt) {
    t3_render_target_options o = t3_render_target_options_default();
    o.type = T3_HALF_FLOAT_TYPE;
    rt = t3_render_target_new(w, h, &o);
  } else if (rt->width != w || rt->height != h) {
    t3_render_target_set_size(rt, w, h);
  }
  return rt;
}

/* the refraction target: with a depth texture, so the surface can measure the water over what lies under it */
static t3_render_target *refr_target(t3_render_target *rt, int w, int h, bool depth) {
  if (w < 1) w = 1;
  if (h < 1) h = 1;
  if (rt && (rt->width != w || rt->height != h || (depth && !rt->depth_texture))) {
    t3_release(rt);
    rt = NULL;
  }
  if (!rt) {
    t3_render_target_options o = t3_render_target_options_default();
    o.type = T3_HALF_FLOAT_TYPE;
    t3_texture *dt = depth ? t3_depth_texture_new(w, h, 0) : NULL;
    o.depth_texture = dt;
    rt = t3_render_target_new(w, h, &o);
    if (dt) t3_release(dt);
  }
  return rt;
}

static t3_vec3 v3sub(t3_vec3 a, t3_vec3 b) { return (t3_vec3){ a.x - b.x, a.y - b.y, a.z - b.z }; }
static t3_vec3 v3add(t3_vec3 a, t3_vec3 b) { return (t3_vec3){ a.x + b.x, a.y + b.y, a.z + b.z }; }
static t3_vec3 v3scale(t3_vec3 a, float s) { return (t3_vec3){ a.x * s, a.y * s, a.z * s }; }
static float v3dot(t3_vec3 a, t3_vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
/* three.js Vector3.reflect(normal): v - 2 (v . n) n */
static t3_vec3 v3reflect(t3_vec3 v, t3_vec3 n) {
  float k = 2 * v3dot(v, n);
  return (t3_vec3){ v.x - n.x * k, v.y - n.y * k, v.z - n.z * k };
}
static t3_vec3 v3neg(t3_vec3 a) { return (t3_vec3){ -a.x, -a.y, -a.z }; }
static t3_vec3 rot3(const t3_mat4 *m, t3_vec3 v) {
  const float *e = m->e;
  t3_vec3 r = { e[0] * v.x + e[4] * v.y + e[8] * v.z, e[1] * v.x + e[5] * v.y + e[9] * v.z, e[2] * v.x + e[6] * v.y + e[10] * v.z };
  float l = sqrtf(v3dot(r, r));
  return l > 0 ? (t3_vec3){ r.x / l, r.y / l, r.z / l } : r;
}
static float signf(float x) { return x > 0 ? 1.0f : x < 0 ? -1.0f : 0.0f; }

/* Lengyel's oblique near plane (r187 Reflector / Refractor, GL clip space):
 * the plane (normal n, through p, world) in the camera's view space becomes
 * the near plane of proj */
static void oblique(t3_mat4 *proj, const t3_mat4 *view, t3_vec3 n, t3_vec3 p) {
  t3_vec3 nv = rot3(view, n);
  t3_vec3 pv = t3_vec3_apply_mat4(p, view);
  float c[4] = { nv.x, nv.y, nv.z, -v3dot(nv, pv) };
  float *e = proj->e;
  float q[4] = { (signf(c[0]) + e[8]) / e[0], (signf(c[1]) + e[9]) / e[5], -1.0f, (1.0f + e[10]) / e[14] };
  float s = 2.0f / (c[0] * q[0] + c[1] * q[1] + c[2] * q[2] + c[3] * q[3]);
  e[2] = c[0] * s;
  e[6] = c[1] * s;
  e[10] = c[2] * s + 1.0f;
  e[14] = c[3] * s;
}

/* render the scene into rt from cam (the water hidden), as the pipeline's
 * passes that render with three.c must: bindings reset, the renderer's
 * target put back */
static void render_scene_into(cw_pass_ctx *ctx, water_tree *wt, t3_render_target *rt, t3_camera *cam, t3_scene *scene) {
  t3_renderer *r = ctx->renderer;
  for (int i = 0; i < wt->nodes.count; i++) {
    water3d *o = cw_node_data_t(wt->nodes.data[i], water_t);
    if (o && o->mesh) o->mesh->base.visible = false;
  }
#if CW_WGPU
  /* WebGPU: three.c submits this render itself, queued before the frame's
   * work (as the sky's PMREM does) */
  if (cw__wgpu_on()) t3_renderer_set_external_encoder(r, 0);
#endif
  t3_renderer_reset_bindings(r);
  t3_render_target *prev = t3_renderer_get_render_target(r);
  bool auto_clear = t3_renderer_get_auto_clear(r);
  t3_renderer_set_auto_clear(r, true);
  t3_renderer_set_render_target(r, rt);
  if (cam) t3_renderer_render(r, scene, cam);
  else t3_renderer_clear(r, true, true, false);
  t3_renderer_set_render_target(r, prev);
  t3_renderer_set_auto_clear(r, auto_clear);
  t3_renderer_reset_bindings(r);
  for (int i = 0; i < wt->nodes.count; i++) {
    water3d *o = cw_node_data_t(wt->nodes.data[i], water_t);
    if (o && o->mesh) o->mesh->base.visible = true;
  }
}

static void render_into(cw_pass_ctx *ctx, water_tree *wt, t3_render_target *rt, t3_camera *cam) {
  render_scene_into(ctx, wt, rt, cam, ctx->scene3d);
}

/* how far above the rest level the refraction is clipped: the live swell's summed amplitude (d->sun[3], this frame's)
 * plus 5 cm. CW_TEST_WATER_REST_CLIP=1: at the rest level, as before v0.87 (the gates' control). (The reflection stays
 * clipped at the rest level: one plane under it mirrored what lies under a calm, sheltered surface too) */
static bool water_rest_clip(void) {
  const char *e = cw_test_env("CW_TEST_WATER_REST_CLIP");
  return e && atoi(e) > 0;
}
/* CW_TEST_WATER_REFL_SHIFT (the gates' controls): 0 the reflection mirrored about the rest level and read as it is,
 * as before v0.89; -1 its per-pixel move the wrong way (the sign proved by a control) */
static bool water_refl_local(void) {
  const char *e = cw_test_env("CW_TEST_WATER_REFL_SHIFT");
  return !(e && *e && atof(e) == 0);
}
static float water_refl_shift(void) {
  const char *e = cw_test_env("CW_TEST_WATER_REFL_SHIFT");
  return e && *e ? (float)atof(e) : 1.0f;
}
/* The mirror height follows the height where the view looks, per camera, but never jumps: on a steep swell the
 * view's axis meets a crest one frame and the trough behind it the next, and the mirror height jumped metres, and with
 * it every pixel's read (moved by its own height over the mirror height), a flicker over the whole reflection; on a
 * light chop it jumped centimetres from one ripple to the next, and the reflections of far boards and buildings
 * flickered as streaks. A change faster than the water itself moves (4 m/s) is taken in over 0.2 s; a slower one is
 * followed at once, so where the view looks the mirror height is the drawn surface's, and what stands there meets its
 * reflection as before (the reflection's move by height eases near the horizon, which a lag would reach). Snapped on a
 * camera's first frame, a cut (over 20 m in a frame) or a pause of the clock over 0.5 s; kept 0.3 m under the camera.
 * CW_TEST_WATER_REFL_HORIZON=0 (the gates' control): it jumps, as before v0.93. */
static float refl_follow(water3d *d, const void *camera, const float *cw, float h, float top, double t) {
  const char *e = cw_test_env("CW_TEST_WATER_REFL_HORIZON");
  if (e && *e && atoi(e) == 0) return h;
  struct water_refl_track *r = NULL;
  for (int i = 0; i < d->rtrack_n; i++)
    if (d->rtrack[i].camera == camera) r = &d->rtrack[i];
  bool snap = !r;
  if (!r) {
    r = &d->rtrack[d->rtrack_n < 4 ? d->rtrack_n++ : (int)(d->rtrack_next++ & 3)];
    r->camera = camera;
  }
  float dx = cw[12] - r->cam[0], dy = cw[13] - r->cam[1], dz = cw[14] - r->cam[2];
  double dt = t - r->t;
  if (snap || dt < 0 || dt > 0.5 || dx * dx + dy * dy + dz * dz > 400.0f) {
    r->off = 0;
  } else {
    /* the jump (more than the water moves in dt) is kept as an offset that decays; the rest is followed */
    float step = h - r->last, lim = 4.0f * (float)dt;
    if (step > lim) r->off += lim - step;
    else if (step < -lim) r->off += -lim - step;
    r->off *= expf(-(float)dt / 0.2f);
  }
  r->last = h;
  r->h = h + r->off;
  if (r->h > top) r->h = top;
  r->cam[0] = cw[12], r->cam[1] = cw[13], r->cam[2] = cw[14], r->t = t;
  return r->h;
}
/* CW_TEST_WATER_REFL_HORIZON=0 (the gates' control): the reflection's read moved over the horizon, as before v0.93, into
 * the part of the target that holds what is under the mirror plane (clipped, the clear colour), and the mirror height
 * jumping with the waves (refl_follow) */
static bool water_refl_horizon(void) {
  const char *e = cw_test_env("CW_TEST_WATER_REFL_HORIZON");
  return !(e && *e && atoi(e) == 0);
}
static float water_refr_lift(const water3d *d) { return water_rest_clip() ? 0.0f : d->sun[3] + 0.05f; }

/* the refraction: three.c's render target on GL; on WebGPU a target of the engine's own whose depth is copied for
 * the surface to read (refraction_wgpu.c). cam NULL: cleared, 1 x 1 */
static void render_refr(cw_pass_ctx *ctx, water_tree *wt, water3d *d, t3_camera *cam, int w, int h) {
  bool was[16];
  for (int i = 0; i < d->refr_hide_n; i++) {
    t3_object *o = cw_node_valid(d->refr_hide[i]) ? cw_node3d_object(d->refr_hide[i]) : NULL;
    was[i] = o ? o->visible : false;
    if (o) o->visible = false;
  }
  if (cw__wgpu_on()) {
    for (int i = 0; i < wt->nodes.count; i++) {
      water3d *o = cw_node_data_t(wt->nodes.data[i], water_t);
      if (o && o->mesh) o->mesh->base.visible = false;
    }
    cw__water_refr_wgpu(ctx, d, cam, cam ? w : 1, cam ? h : 1);
    for (int i = 0; i < wt->nodes.count; i++) {
      water3d *o = cw_node_data_t(wt->nodes.data[i], water_t);
      if (o && o->mesh) o->mesh->base.visible = true;
    }
  } else {
    render_into(ctx, wt, d->refr, cam);
  }
  for (int i = 0; i < d->refr_hide_n; i++) {
    t3_object *o = cw_node_valid(d->refr_hide[i]) ? cw_node3d_object(d->refr_hide[i]) : NULL;
    if (o) o->visible = was[i];
  }
}

static bool wants_refraction(const water3d *d, int q) {
  return d->refraction && (d->keep_refraction || q >= CW_QUALITY_HIGH);
}

/* SCREEN asked for and possible for this surface this frame, whatever the camera: refraction enabled,
 * nothing left out of it (cw_water_refraction_hide: the copy holds what the scene drew), not split screen in one pass
 * (each view's copy would be the one target's). The gates' controls that measure the planar refraction's clip or
 * scale (CW_TEST_WATER_REST_CLIP, CW_TEST_WATER_REFR_SCALE) take PLANAR, as does CW_TEST_WATER_REFR_MODE=planar. */
static bool screen_wanted(const cw_pass_ctx *ctx, const water3d *d) {
  if (d->refraction_mode != 1 || !wants_refraction(d, cw__water_quality())) return false;
  if (d->refr_hide_n > 0 || ctx->view_count > 0 || water_rest_clip()) return false;
  const char *e = cw_test_env("CW_TEST_WATER_REFR_SCALE");
  if (e && !strcmp(e, "old")) return false;
  /* CW_TEST_WATER_REFR_MODE=planar: every surface PLANAR whatever its refraction_mode (a gate's control) */
  const char *m = cw_test_env("CW_TEST_WATER_REFR_MODE");
  return !(m && !strcmp(m, "planar"));
}

/* ── the meshes that cross the surface, at the view's size (refraction_sharp.c) ── */

#define SHARP_MAX 64

/* the planar refraction is under the view's size (High: half of it), and the meshes crossing the surface are to be drawn
 * at the view's own: refraction_sharp over 0, one view (split screen in one pass keeps them in the planar target).
 * CW_TEST_WATER_SHARP=0: none (the gates' control) */
static bool sharp_wanted(const cw_pass_ctx *ctx, const water3d *d, int rw, int vw) {
  if (d->refraction_sharp <= 0 || rw >= vw || ctx->view_count > 0) return false;
  const char *e = cw_test_env("CW_TEST_WATER_SHARP");
  return !(e && *e && atoi(e) == 0);
}

typedef struct sharp_pick {
  t3_object **out;
  int n;
  const water_tree *wt;
  const water3d *d;
  uint32_t layers;
  t3_vec3 wpos, up;
  float top, bottom; /* the band (over the rest level, m) a mesh's bounding sphere must reach into */
  t3_mat4 vp;        /* the view's projection times its view matrix */
  float r0[2], r1[2]; /* the picked meshes' rectangle in normalized device coordinates */
} sharp_pick;

static bool sharp_excluded(const sharp_pick *p, const t3_object *o) {
  for (int i = 0; i < p->wt->nodes.count; i++) {
    const water3d *w = cw_node_data_t(p->wt->nodes.data[i], water_t);
    if (w && w->mesh && o == &w->mesh->base) return true;
  }
  for (int i = 0; i < p->d->refr_hide_n; i++)
    if (cw_node_valid(p->d->refr_hide[i]) && cw_node3d_object(p->d->refr_hide[i]) == o) return true;
  return false;
}

/* a mesh's bounding sphere in the world (a skinned mesh's bind pose sphere a third larger: its bones move it) */
static bool sharp_sphere(t3_object *o, t3_vec3 *c, float *r) {
  if (o->type != T3_MESH && o->type != T3_SKINNED_MESH) return false;
  t3_geometry *g = ((t3_mesh *)o)->geometry;
  if (!g) return false;
  if (!g->has_bounding_sphere) t3_geometry_compute_bounding_sphere(g);
  if (!g->has_bounding_sphere) return false;
  const float *e = o->matrix_world.e;
  float s0 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2], s1 = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
  float s2 = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
  float s = sqrtf(CW_MAX(s0, CW_MAX(s1, s2)));
  *c = t3_vec3_apply_mat4(g->bounding_sphere.center, &o->matrix_world);
  *r = g->bounding_sphere.radius * s * (o->type == T3_SKINNED_MESH ? 1.33f : 1.0f);
  return true;
}

/* the sphere's screen rectangle grown into p's; false when it is all off the screen */
static bool sharp_rect_add(sharp_pick *p, t3_vec3 c, float r) {
  float lo[2] = { 1e9f, 1e9f }, hi[2] = { -1e9f, -1e9f };
  bool behind = false;
  for (int k = 0; k < 8; k++) {
    t3_vec3 q = { c.x + (k & 1 ? r : -r), c.y + (k & 2 ? r : -r), c.z + (k & 4 ? r : -r) };
    const float *m = p->vp.e;
    float x = m[0] * q.x + m[4] * q.y + m[8] * q.z + m[12], y = m[1] * q.x + m[5] * q.y + m[9] * q.z + m[13];
    float w = m[3] * q.x + m[7] * q.y + m[11] * q.z + m[15];
    if (w < 0.01f) {
      behind = true; /* (a corner behind the camera: the whole screen) */
      break;
    }
    lo[0] = CW_MIN(lo[0], x / w), lo[1] = CW_MIN(lo[1], y / w), hi[0] = CW_MAX(hi[0], x / w), hi[1] = CW_MAX(hi[1], y / w);
  }
  if (behind) lo[0] = lo[1] = -1, hi[0] = hi[1] = 1;
  if (hi[0] < -1 || lo[0] > 1 || hi[1] < -1 || lo[1] > 1) return false;
  for (int i = 0; i < 2; i++) p->r0[i] = CW_MIN(p->r0[i], lo[i]), p->r1[i] = CW_MAX(p->r1[i], hi[i]);
  return true;
}

/* o and every shown mesh under it, on the view's layers, into the list */
static void sharp_take(sharp_pick *p, t3_object *o) {
  if (!o->visible || p->n >= SHARP_MAX || sharp_excluded(p, o)) return;
  if ((o->type == T3_MESH || o->type == T3_SKINNED_MESH) && (o->layers & p->layers)) p->out[p->n++] = o;
  for (int i = 0; i < o->child_count; i++) sharp_take(p, o->children[i]);
}

static void sharp_walk(sharp_pick *p, t3_object *o) {
  if (!o->visible || p->n >= SHARP_MAX || sharp_excluded(p, o)) return;
  t3_vec3 c;
  float r;
  if ((o->layers & p->layers) && sharp_sphere(o, &c, &r) && r <= p->d->refraction_sharp) {
    float h = v3dot(v3sub(c, p->wpos), p->up);
    if (h - r < p->top && h + r > p->bottom && sharp_rect_add(p, c, r)) {
      /* (its children too: hidden with it in the planar refraction, they are drawn with it; their spheres grow the
       * rectangle) */
      int n0 = p->n;
      sharp_take(p, o);
      for (int i = n0 + 1; i < p->n; i++)
        if (sharp_sphere(p->out[i], &c, &r)) sharp_rect_add(p, c, r);
      return;
    }
  }
  for (int i = 0; i < o->child_count; i++) sharp_walk(p, o->children[i]);
}

/* the meshes of the scene that cross the surface's band (from the swell's lowest to the refraction's clip, lift over
 * the rest level), with a bounding radius up to refraction_sharp and on the screen, into out; rect: the pixels of a w x h
 * target they cover (rows from the top, grown by 2), uv: the same in uv */
static int sharp_select(cw_pass_ctx *ctx, water_tree *wt, water3d *d, t3_camera *v, t3_vec3 wpos, t3_vec3 up, float lift,
                        int w, int h, t3_object **out, int rect[4], float uv[4]) {
  t3_scene *sc = ctx->scene3d;
  if (!sc) return 0;
  sharp_pick p = { .out = out, .wt = wt, .d = d, .layers = v->base.layers, .wpos = wpos, .up = up, .top = lift,
                   .bottom = -(d->sun[3] + 0.3f), .r0 = { 1e9f, 1e9f }, .r1 = { -1e9f, -1e9f } };
  t3_mat4 vi;
  t3_mat4_invert(&vi, &v->base.matrix_world);
  t3_mat4_multiply(&p.vp, &ctx->proj, &vi);
  for (int i = 0; i < sc->base.child_count; i++) sharp_walk(&p, sc->base.children[i]);
  if (!p.n) return 0;
  /* normalized device coordinates (y up) to the target's pixels, rows from the top */
  float x0 = (CW_MAX(p.r0[0], -1.0f) * 0.5f + 0.5f) * (float)w, x1 = (CW_MIN(p.r1[0], 1.0f) * 0.5f + 0.5f) * (float)w;
  float y0 = (0.5f - CW_MIN(p.r1[1], 1.0f) * 0.5f) * (float)h, y1 = (0.5f - CW_MAX(p.r0[1], -1.0f) * 0.5f) * (float)h;
  int ix0 = CW_MAX(0, (int)floorf(x0) - 2), iy0 = CW_MAX(0, (int)floorf(y0) - 2);
  int ix1 = CW_MIN(w, (int)ceilf(x1) + 2), iy1 = CW_MIN(h, (int)ceilf(y1) + 2);
  if (ix1 <= ix0 || iy1 <= iy0) return 0;
  rect[0] = ix0, rect[1] = iy0, rect[2] = ix1 - ix0, rect[3] = iy1 - iy0;
  uv[0] = (float)ix0 / (float)w, uv[1] = (float)iy0 / (float)h, uv[2] = (float)ix1 / (float)w, uv[3] = (float)iy1 / (float)h;
  return p.n;
}

static void planar(cw_pass_ctx *ctx, water_tree *wt, cw_node n, water3d *d) {
  int q = cw__water_quality();
  /* Low: neither (the environment and deep_color stand in); Medium: the
   * reflection at half the scale; High: both as asked; Ultra: both at 1.5x */
  float sc = d->resolution_scale * (q == CW_QUALITY_MEDIUM ? 0.5f : q == CW_QUALITY_ULTRA ? 1.5f : 1.0f);
  sc = sc < 0.05f ? 0.05f : sc > 1 ? 1 : sc;
  /* effects Very Low: the cheaper surface program (src/water/extensions/waterlow.mjs: one normal map octave, no
   * refraction, the ripples' slope, caustics, lace or planar reflection) */
  d->refr_on = wants_refraction(d, q);
  bool low = q <= CW_QUALITY_VERY_LOW && !d->refr_on;
  if (d->mat && low != d->ext_low) {
    t3_material_set_extension(d->mat, low ? "waterlow" : "water");
    d->ext_low = low;
  }
  /* and the surface takes no shadows there (its shadowed program costs a tenth of the frame on a wide sea) */
  if (d->mesh) d->mesh->base.receive_shadow = !low;
  d->refl_on = d->reflection && q >= CW_QUALITY_MEDIUM;
  /* (one-pass split screen: the view's own size, as a view drawn on its own has) */
  int vw = ctx->view_count > 0 ? ctx->view_rect[2] : ctx->width, vh = ctx->view_count > 0 ? ctx->view_rect[3] : ctx->height;
  int w = (int)lroundf((float)vw * sc), h = (int)lroundf((float)vh * sc);
  /* the refraction at its own scale (half the view at High, the whole view at Ultra by default), never under the
   * reflection's: what shows through the surface, an object's edge under the line, is read from it texel by texel, and
   * under the view's size a submerged edge steps (at half the view 2 px every 2 rows; 0.75 still steps, measured, and
   * costs 0.66 ms of the reference GPU at High). CW_TEST_WATER_REFR_SCALE=old: the reflection's scale, as before v0.89
   * (the gates' control) */
  float rsc = d->refraction_scale * (q == CW_QUALITY_ULTRA ? 2.0f : 1.0f);
  {
    const char *e = cw_test_env("CW_TEST_WATER_REFR_SCALE");
    if (e && !strcmp(e, "old")) rsc = sc;
  }
  if (q < CW_QUALITY_HIGH && d->refr_on) {
    /* Keep the sharp crossing meshes, but scale the underwater scene down.
     * No reflection target constrains its size on Low or Very Low. */
    float cap = q == CW_QUALITY_MEDIUM ? .5f : q == CW_QUALITY_LOW ? .375f : .25f;
    rsc = fminf(cap, rsc);
    if (d->refl_on) rsc = fmaxf(sc, rsc);
  } else rsc = rsc < sc ? sc : rsc > 1 ? 1 : rsc;
  int rw = (int)lroundf((float)vw * rsc), rh = (int)lroundf((float)vh * rsc);
  t3_camera *cam = ctx->camera;
  const t3_mat4 *m = cw_node3d_global_transform(n);
  t3_vec3 wpos = { m->e[12], m->e[13], m->e[14] };
  t3_vec3 up = rot3(m, (t3_vec3){ 0, 1, 0 });
  t3_vec3 cpos = { cam->base.matrix_world.e[12], cam->base.matrix_world.e[13], cam->base.matrix_world.e[14] };
  /* the camera under the water sees no reflection from above (r187 skips the render) */
  bool below = v3dot(v3sub(wpos, cpos), up) > 0;
  /* the reflection is mirrored about the drawn surface where the view looks (refl_h over the rest level), not the rest
   * level: on a swell an object riding a crest then meets its reflection there, and each pixel's own height over that
   * moves its read (water_shading.mjs). Calm water: the rest level, as before */
  t3_vec3 mpos = v3add(wpos, v3scale(up, d->refl_h));
  /* the camera under the drawn waves (this view's): what the refraction is drawn for. A camera in a trough is under the
   * rest level but above the water, and the surface it sees is seen from above */
  bool under = water_rest_clip() ? below : d->cam_under;
  /* the reflection is drawn while the camera is over its mirror plane and above the drawn waves: a camera in a trough
   * under the rest level still sees the trough mirror what stands in it */
  bool rbelow = water_refl_local() ? d->cam_under || v3dot(v3sub(mpos, cpos), up) > 0 : below;
  bool first = !d->refl;
  d->refl = target(d->refl, d->refl_on ? w : 1, d->refl_on ? h : 1);
  /* always with a depth texture (1 x 1 when off): the surface's program samples one in every state */
  bool scr = d->screen && d->refr_on; /* SCREEN: no render of its own, the scene's copy (water_screen) */
  if (!cw__wgpu_on()) d->refr = refr_target(d->refr, d->refr_on && !scr ? rw : 1, d->refr_on && !scr ? rh : 1, true);
  d->refr_depth_ok = false;
  d->refr_above = false;
  d->sharp_on = false;
  d->sharp_n = 0;
  if (!d->vcam) d->vcam = t3_perspective_camera_new(cam->fov, cam->aspect, cam->near, cam->far);
  t3_camera *v = d->vcam;
  v->fov = cam->fov, v->aspect = cam->aspect, v->near = cam->near, v->far = cam->far, v->zoom = cam->zoom;
  /* the layers the view draws (its Camera3D cull_layers: a backdrop of moon and sky on a layer of its own is mirrored
   * too), and in a one-pass split screen the view's own geometry (its layer: a terrain's patches, what is drawn in some
   * views only). CW_TEST_WATER_REFL_LAYER0=1: layer 0 only, as before v0.63.0 (the gates' control) */
  {
    const char *l0 = cw_test_env("CW_TEST_WATER_REFL_LAYER0");
    uint32_t own = l0 && atoi(l0) > 0 ? 1u : cam->base.layers & ~CW__VIEW_LAYERS;
    v->base.layers = own | (ctx->view_count > 0 ? (cam->base.layers & CW__VIEW_LAYERS) : 0);
  }
  if (d->refl_on && !rbelow) {
    /* r187 ReflectorNode.updateBefore, with the water's up as the normal */
    t3_vec3 view = v3add(v3neg(v3reflect(v3sub(mpos, cpos), up)), mpos);
    t3_vec3 look = v3add(rot3(&cam->base.matrix_world, (t3_vec3){ 0, 0, -1 }), cpos);
    t3_vec3 tgt = v3add(v3neg(v3reflect(v3sub(mpos, look), up)), mpos);
    v->base.matrix_world_external = false;
    v->base.position = view;
    v->base.up = v3reflect(rot3(&cam->base.matrix_world, (t3_vec3){ 0, 1, 0 }), up);
    t3_object_look_at(v, tgt.x, tgt.y, tgt.z);
    t3_object_update_matrix_world(v, true);
    v->projection_matrix = ctx->proj;
    oblique(&v->projection_matrix, &v->matrix_world_inverse, up, mpos);
    t3_mat4_invert(&v->projection_matrix_inverse, &v->projection_matrix);
    /* backdrops lighting the scene (cartwheel/backdrop.h environment): where the mirrored view finds nothing of the
     * scene it shows their worlds, the environment's sharpest level drawn as its background (the backdrops are as far
     * as a sky), so a sea in front of a stage mirrors the stage's lights. Without them the scene's own background */
    t3_scene *s3r = ctx->scene3d;
    t3_texture *bde = s3r ? cw__backdrop_env_texture(ctx->tree) : NULL;
    if (bde) {
      t3_texture *bg = s3r->background_texture;
      float bi = s3r->background_intensity, bb = s3r->background_blurriness;
      t3_euler br = s3r->background_rotation;
      if (bg) t3_retain(bg);
      t3_scene_set_background_texture(s3r, bde);
      s3r->background_intensity = s3r->environment_intensity, s3r->background_blurriness = 0, s3r->background_rotation = (t3_euler){ 0 };
      render_into(ctx, wt, d->refl, v);
      t3_scene_set_background_texture(s3r, bg);
      if (bg) t3_release(bg);
      s3r->background_intensity = bi, s3r->background_blurriness = bb, s3r->background_rotation = br;
    } else
      render_into(ctx, wt, d->refl, v);
  } else if (first || d->refl_on) {
    render_into(ctx, wt, d->refl, NULL); /* cleared: never sampled garbage */
  }
  /* No planar reflection drawn (reflection off, or Low) and nothing standing in for it: no environment for the
   * material's specular (a ProceduralSky's, or the scene's own) and no background texture. The water then mirrors what
   * the scene shows behind everything, its background colour (else the clear colour), as an even reflection: a night
   * sea under a dark blue sky stays dark blue, not black. The 1 x 1 target is drawn by an empty scene whose background
   * is that colour (exact, in the scene's linear HDR, on both backends). */
  t3_scene *s3 = ctx->scene3d;
  d->refl_bg = !d->refl_on && !rbelow && s3 && !s3->environment && !s3->background_texture && !water_sky_only();
  if (d->refl_bg) {
    if (!wt->bg_scene) wt->bg_scene = t3_scene_new();
    float a = 1;
    t3_color c = t3_renderer_get_clear_color(ctx->renderer, &a);
    wt->bg_scene->has_background = true;
    wt->bg_scene->background = s3->has_background ? s3->background : c;
    render_scene_into(ctx, wt, d->refl, v, wt->bg_scene);
  }
  if (scr) {
    /* the view's own camera as the scene pass drew it (its jitter with TAA): the copy's depth reads back through it */
    t3_mat4 pi;
    t3_mat4_invert(&pi, &cam->projection_matrix);
    memcpy(d->refr_inv, pi.e, sizeof d->refr_inv);
    /* (the planar targets cleared 1 x 1: the program samples them in every state; a view that drew PLANAR before gives
     * its full-size ones back) */
    if (first || (d->wg_col && d->wg_col->w > 1)) render_refr(ctx, wt, d, NULL, 1, 1);
  } else if (d->refr_on && !under) {
    /* r187 Refractor: the view's own camera, clipped to below the highest the surface reaches (the rest level plus the
     * live swell's summed amplitude and 5 cm), not the rest level: on a crest a hull's and a rider's submerged part is
     * above the rest level, and the surface in front of it must see it. What the clip now lets in above the moving
     * surface (a dry part beside the contact) the surface's program reads as not under the water (its leak check) */
    t3_object_set_matrix_world(v, &cam->base.matrix_world);
    v->projection_matrix = ctx->proj;
    t3_mat4 vi;
    t3_mat4_invert(&vi, &cam->base.matrix_world);
    /* (and 0.3 m under the camera: an oblique near plane must lie in front of it, and one a few centimetres under it
     * leaves the depth too coarse to read, measured as banding; only what lies within 0.3 m under the camera and
     * under a surface no higher than that is lost, a camera skimming the water) */
    float lift = CW_MIN(water_refr_lift(d), v3dot(v3sub(cpos, wpos), up) - 0.3f);
    if (water_rest_clip()) lift = 0;
    oblique(&v->projection_matrix, &vi, v3neg(up), v3add(wpos, v3scale(up, lift)));
    t3_mat4_invert(&v->projection_matrix_inverse, &v->projection_matrix);
    /* the meshes that cross the surface (refraction_sharp): left out of this render, which stays at its own scale, and
     * drawn after it at the view's size into a target of their own, from the same camera; the surface reads the nearer
     * of the two (water_shading.mjs). This render does not draw the frame's shadow maps without them (held: the maps
     * as the frame drew them, else as the last frame did; the next render draws them) */
    t3_object *sobj[SHARP_MAX];
    int srect[4], sn = 0;
    if (sharp_wanted(ctx, d, rw, vw)) sn = sharp_select(ctx, wt, d, v, wpos, up, lift, vw, vh, sobj, srect, d->sharp_rect);
    for (int i = 0; i < sn; i++) sobj[i]->visible = false;
    bool held = t3_renderer_get_shadow_hold(ctx->renderer); /* (an app's hold, put back after) */
    if (sn) t3_renderer_set_shadow_hold(ctx->renderer, true);
    render_refr(ctx, wt, d, v, rw, rh);
    if (sn) t3_renderer_set_shadow_hold(ctx->renderer, held);
    for (int i = 0; i < sn; i++) sobj[i]->visible = true;
    if (sn && cw__water_sharp_render(ctx, d, v, sobj, sn, vw, vh, srect)) d->sharp_n = sn;
    memcpy(d->refr_inv, v->projection_matrix_inverse.e, sizeof d->refr_inv);
    d->refr_depth_ok = cw__wgpu_on() ? d->wg_dep_tex != NULL : d->refr->depth_texture != NULL;
    v->base.matrix_world_external = false;
  } else if (under && (d->refr_on || d->refl_on)) {
    /* under the water: the refraction target holds the view up through the surface (the scene above the rest
     * level), which the surface shows inside its window of light */
    /* (three.c's own target on both backends: it draws the sky behind the scene, and no depth is read from below) */
    d->refr = refr_target(d->refr, rw, rh, true);
    t3_object_set_matrix_world(v, &cam->base.matrix_world);
    v->projection_matrix = ctx->proj;
    t3_mat4 vi;
    t3_mat4_invert(&vi, &cam->base.matrix_world);
    oblique(&v->projection_matrix, &vi, up, wpos);
    t3_mat4_invert(&v->projection_matrix_inverse, &v->projection_matrix);
    render_into(ctx, wt, d->refr, v);
    memcpy(d->refr_inv, v->projection_matrix_inverse.e, sizeof d->refr_inv);
    d->refr_above = true;
    v->base.matrix_world_external = false;
  } else if (first || d->refr_on) {
    render_refr(ctx, wt, d, NULL, 1, 1);
  }
  /* WebGPU: the surface's program samples the engine's refraction colour and depth in every state, and only the
   * branches above the water make them. A Water3D first drawn from under its surface took the branch below and had
   * neither: its draws were skipped (waterRefractionDepth unset) until the camera came up, and for good with
   * refraction off. Cleared 1 x 1 stand-ins until a refraction is drawn. */
  if (cw__wgpu_on() && (!d->wg_dep_tex || !d->wg_col_tex)) render_refr(ctx, wt, d, NULL, 1, 1);
  wt->stats.reflection_w = d->refl_on ? w : 0;
  wt->stats.reflection_h = d->refl_on ? h : 0;
  wt->stats.refraction_w = d->refr_on ? (scr ? vw : rw) : 0;
  wt->stats.refraction_h = d->refr_on ? (scr ? vh : rh) : 0;
  wt->stats.refraction_screen = scr ? 1 : 0;
  wt->stats.refraction_sharp = d->sharp_on ? d->sharp_n : 0;
}

/* ── the extension's fill hook ──────────────────────────────────────── */

/* view k's camera values into the surface (one-pass split screen) */
static void wv_put(water3d *d, int k) {
  const struct water_view *v = &d->wv[k];
  memcpy(d->cam, v->cam, sizeof d->cam);
  memcpy(d->grid_off, v->grid_off, sizeof d->grid_off);
  d->cam_tan2 = v->cam_tan2;
  memcpy(d->view_rect, v->rect, sizeof d->view_rect);
  memcpy(d->cam_world, v->cam_world, sizeof d->cam_world);
  d->cam_under = v->cam_under;
  d->refl_h = v->refl_h;
}

static void fill(t3_extension_ctx *c, void *user) {
  (void)user;
  const t3_object *o = t3_extension_object(c);
  water3d *d = o ? o->user_data : NULL;
  if (!d) return;
  int pk = 0; /* (and its planar targets) */
  if (d->wv_n > 0) { /* a one-pass split screen: the draw's view's camera (the shadow maps and others: the first view's) */
    const void *cam = t3_extension_camera(c);
    int k = 0;
    for (int i = 1; i < d->wv_n; i++)
      if (cam == d->wv[i].camera) k = i;
    wv_put(d, k);
    pk = k;
  }
  pv_swap(d, pk);
  /* (the Very Low program reads a few of these: the rest are set for it as for the full one, on purpose) */
  cw__ext_miss_quiet = d->ext_low;
  float v[4];
  static const char *const wn[4] = { "waterWave0", "waterWave1", "waterWave2", "waterWave3" };
  for (int i = 0; i < 4; i++) {
    v[0] = d->ev.dx[i], v[1] = d->ev.dz[i], v[2] = d->ev.k[i], v[3] = d->ev.a[i];
    static int sl[4];
    cw_ext_uniform_at(c, &sl[i], wn[i], v, 4);
  }
  cw_ext_uniform(c, "waterSteep", d->ev.q, 4);
  cw_ext_uniform(c, "waterPhase", d->ev.ph, 4);
  /* Games with older generated programs can still use authored waves. */
  cw__ext_miss_quiet = d->ext_low || !(d->ocean_height > 0);
  if (cw_ext_uniform(c, "waterOcean0", d->bands[0], 4)) {
    cw_ext_uniform(c, "waterOcean1", d->bands[1], 4);
    cw_ext_uniform(c, "waterOcean2", d->bands[2], 4);
    cw_ext_texture(c, "waterOcean", d->ocean_tex ? d->ocean_tex : d->mask_white);
  }
  cw__ext_miss_quiet = d->ext_low;
  v[0] = d->crest_light, v[1] = d->refr_on ? d->see_through : 0.0f, v[2] = d->see_light, v[3] = d->cam_tan2;
  cw_ext_uniform(c, "waterCrest", v, 4);
  {
    /* the contact (water_shading.mjs): the refraction's offset is whole 1 m under the surface and nothing at it; the
     * leak check's bound 0.3 m; the two-way path. CW_TEST_WATER_CONTACT (the gates' controls): "offset" the offset
     * whatever the depth and no leak check, "path" the vertical depth alone, "old" both (the look before v0.87). CW_TEST_WATER_FOAM_BACK=old: foam stands back over
     * an object's whole visible depth, as v0.87 to v0.88 had it */
    const char *e = cw_test_env("CW_TEST_WATER_CONTACT");
    bool old = e && !strcmp(e, "old");
    bool off = old || (e && !strcmp(e, "offset")), path = old || (e && !strcmp(e, "path"));
    const char *fb = cw_test_env("CW_TEST_WATER_FOAM_BACK");
    v[0] = off ? 0.0f : 1.0f, v[1] = off ? 0.0f : 0.3f, v[2] = path ? 0.0f : 1.0f, v[3] = fb && !strcmp(fb, "old") ? 1.0f : 0.0f;
    cw_ext_uniform(c, "waterContact", v, 4);
    /* the reflection about each point's own height: the target is mirrored about refl_h, the surface where the view
     * looks, and each pixel reads it moved by its own height over that (water_shading.mjs) */
    v[0] = water_refl_local() ? water_refl_shift() : 0.0f, v[1] = d->refl_h, v[2] = d->collar_glow;
    /* and the read kept under the horizon: the target's texel height (water_shading.mjs) */
    v[3] = water_refl_horizon() && d->refl && d->refl->height > 0 ? 1.0f / (float)d->refl->height : 0.0f;
    cw_ext_uniform(c, "waterEdge", v, 4);
  }
  v[0] = d->grid_off[0], v[1] = d->grid_off[1], v[2] = d->grid_mode == 1 ? 1.0f : 0.0f, v[3] = d->foam_scale;
  cw_ext_uniform(c, "waterGrid", v, 4);
  cw_ext_uniform(c, "waterShelter", d->ev.shelter, 4);
  cw_ext_texture(c, "waterWaveMask", d->mask_tex ? d->mask_tex : d->mask_white);
  v[0] = d->reflectivity, v[1] = d->distortion, v[2] = d->detail, v[3] = d->normal_scale;
  cw_ext_uniform(c, "waterLook", v, 4);
  v[0] = d->color[0], v[1] = d->color[1], v[2] = d->color[2], v[3] = d->refl_on || d->refl_bg ? 1.0f : 0.0f;
  cw_ext_uniform(c, "waterTint", v, 4);
  v[0] = d->deep_color[0], v[1] = d->deep_color[1], v[2] = d->deep_color[2], v[3] = d->refr_on ? 1.0f : 0.0f;
  float mud = cw__river_mud(d);
  v[0] += (0.32f - v[0]) * mud;
  v[1] += (0.19f - v[1]) * mud;
  v[2] += (0.07f - v[2]) * mud;
  cw_ext_uniform(c, "waterDeep", v, 4);
  t3_texture *flow = d->river ? cw__river_flow(d) : cw_res_texture(d->flow_res);
  v[0] = d->flow_off[0], v[1] = d->flow_off[1], v[2] = d->flow_off[2], v[3] = flow ? 1.0f : 0.0f;
  cw_ext_uniform(c, "waterFlow", v, 4);
  v[0] = d->flow_direction[0], v[1] = d->flow_direction[1], v[2] = d->size[0], v[3] = d->size[1];
  cw_ext_uniform(c, "waterFlowDir", v, 4);
  v[0] = (float)d->debug_view, v[1] = d->debug_range[0], v[2] = d->debug_range[1], v[3] = d->murk + mud;
  cw_ext_uniform(c, "waterDebug", v, 4);
  cw_ext_uniform(c, "waterCam", d->cam, 4);
  {
    static const float whole[4] = { 0, 0, 1, 1 };
    /* CW_TEST_WATER_STALE (tests/program-tables.mjs): 1, the program behaves as a table made before the view rectangle
     * (the whole picture's uv, and the program said to lack it); 2, the same drawn in one pass all the same (the control) */
    const char *stale = cw_test_env("CW_TEST_WATER_STALE");
    int st = stale ? atoi(stale) : 0;
    bool has = cw_ext_uniform(c, "waterView", d->wv_n > 0 && !st ? d->view_rect : whole, 4) && st != 1;
    if (!d->ext_low) d->view_uniform = has ? 1 : 2; /* (the Very Low program reads no planar target) */
    /* CW_TEST_EXT_MISS=1 (tests/program-tables.mjs): a value the program lacks, which the pipeline must report */
    if (cw_test_env("CW_TEST_EXT_MISS")) cw_ext_uniform(c, "waterNoSuchValue", whole, 4);
  }
  /* shore: floor map on, foam width, 1 / clarity, crest foam; shallow colour; the map's rectangle; foam clock */
  t3_texture *floor_map = d->river ? cw__river_floor(d) : d->floor_tex;
  v[0] = floor_map ? 1.0f : 0.0f, v[1] = d->shore_foam, v[2] = 1.0f / (d->clarity > 0.01f ? d->clarity : 0.01f), v[3] = d->crest_foam;
  cw_ext_uniform(c, "waterShore", v, 4);
  v[0] = d->shallow_color[0], v[1] = d->shallow_color[1], v[2] = d->shallow_color[2], v[3] = d->foam_time;
  cw_ext_uniform(c, "waterShallow", v, 4);
  v[0] = d->size[0], v[1] = d->size[1], v[2] = d->cam_under ? 1.0f : 0.0f, v[3] = d->swell_reflect;
  cw_ext_uniform(c, "waterFloorRect", v, 4);
  /* every texture the program declares is bound in every state (a draw with one unset is skipped): the
   * normal map stands in for maps a feature that is off never reads */
  t3_texture *nm0 = cw_res_texture(d->normal_res);
  if (!nm0 && d->normal_flat) nm0 = d->flat_normal;
  cw_ext_texture(c, "waterFloorMap", floor_map ? floor_map : nm0);
  cw_ext_uniform(c, "waterSun", d->sun, 4);
  cw_ext_uniform(c, "waterSunCol", d->sun_col, 4);
  {
    bool on = d->rip_tex && d->rip_nx > 0;
    /* (no grid: its size 1 m, never 0. The program divides by it before it masks the grid out, and a surface whose grid
     * was never built (ripple_cells 0) read 0 / 0 there: NaN, which survives the mask, drew the water black.
     * CW_TEST_WATER_RIPPLE_ZERO=1: the size 0 as before v0.93, the gates' control) */
    const char *rz = cw_test_env("CW_TEST_WATER_RIPPLE_ZERO");
    float none = rz && atoi(rz) > 0 ? 0.0f : 1.0f;
    v[0] = on ? d->ripple_strength : 0.0f, v[1] = on ? d->rip_ax : none, v[2] = on ? d->rip_az : none, v[3] = d->glint;
    cw_ext_uniform(c, "waterRipple", v, 4);
    v[0] = d->ripple_center[0], v[1] = d->ripple_center[1], v[2] = on ? 1.0f / (float)d->rip_nx : 1.0f, v[3] = on ? 1.0f / (float)d->rip_nz : 1.0f;
    cw_ext_uniform(c, "waterRippleRect", v, 4);
    cw_ext_texture(c, "waterRippleMap", on ? d->rip_tex : nm0);
    /* the collar layer: its centre, size and 1 / cells (0: none); CW_TEST_WATER_COLLAR_DRAW=0 draws none (the gates'
     * control) */
    const char *fe = cw_test_env("CW_TEST_WATER_COLLAR_DRAW");
    bool fon = d->fine.tex && d->fine.n > 0 && !(fe && *fe && atoi(fe) == 0);
    float fs = fon ? d->fine.cell * (float)d->fine.n : 1.0f;
    /* (its centre in the world: the surface reads it where the drawn, displaced surface is, which on a steep crest lies
     * a good part of a metre from its rest position, so a collar sits where the object pierces the drawn water) */
    t3_vec3 fc = t3_vec3_apply_mat4((t3_vec3){ d->fine.cx, 0, d->fine.cz }, &o->matrix_world);
    v[0] = fc.x, v[1] = fc.z, v[2] = fs, v[3] = fon ? 1.0f / (float)d->fine.n : 0.0f;
    cw_ext_uniform(c, "waterFine", v, 4);
    cw_ext_texture(c, "waterFineMap", fon ? d->fine.tex : nm0);
  }
  t3_texture *nm = nm0;
  cw_ext_texture(c, "waterNormal", nm);
  cw_ext_texture(c, "waterFlowMap", flow ? flow : nm);
  if (d->refl) cw_ext_texture(c, "waterReflection", d->refl->texture);
  /* SCREEN: the copy of what the scene pass drew under it (refraction_screen.c) */
  const water_screen_copy *sc = d->screen && d->refr_on && d->scr && d->scr->ok ? d->scr : NULL;
  if (sc) {
    cw_ext_texture(c, "waterRefraction", sc->col_tex);
  } else if (cw__wgpu_on() && !d->refr_above) {
    if (d->wg_col_tex) cw_ext_texture(c, "waterRefraction", d->wg_col_tex);
  } else if (d->refr) {
    cw_ext_texture(c, "waterRefraction", d->refr->texture);
  }
  {
    /* x: the refraction depth is valid; y: caustic strength (Medium and up); z: 1 / the caustic tile (m); w: the
     * camera is under the water (the refraction target holds the view up through the surface) */
    float cs = d->caustic_size > 0.05f ? d->caustic_size : 0.05f;
    v[0] = d->refr_depth_ok || sc ? 1.0f : 0.0f, v[1] = cw__water_quality() >= CW_QUALITY_MEDIUM ? d->caustics : 0.0f;
    v[2] = 1.0f / cs, v[3] = d->refr_above ? 1.0f : 0.0f;
    cw_ext_uniform(c, "waterRefr", v, 4);
    cw_ext_uniform(c, "waterRefrInv", d->refr_inv, 16);
    {
      /* the world height of a refraction point as two dot products: with M the inverse projection (column-major), W the
       * camera's world matrix, row_i of M and w = row 3: y = (sum_i W[1][i] row_i + W[1][3] w) . clip / (w . clip) */
      const float *m = d->refr_inv, *w = d->cam_world;
      float rw[4], ry[4];
      for (int k = 0; k < 4; k++) rw[k] = m[4 * k + 3];
      for (int k = 0; k < 4; k++) ry[k] = w[1] * m[4 * k + 0] + w[5] * m[4 * k + 1] + w[9] * m[4 * k + 2] + w[13] * rw[k];
      cw_ext_uniform(c, "waterRefrRowY", ry, 4);
      cw_ext_uniform(c, "waterRefrRowW", rw, 4);
    }
    {
      int tw = 1, th = 1;
      if (sc) tw = sc->w, th = sc->h;
      else if (cw__wgpu_on() && d->wg_dep) tw = d->wg_dep->w, th = d->wg_dep->h;
      else if (!cw__wgpu_on() && d->refr) tw = d->refr->width, th = d->refr->height;
      float sz[4] = { (float)tw, (float)th, d->foam_lace, d->foam_soft };
      cw_ext_uniform(c, "waterRefrSize", sz, 4);
    }
    /* the window depth under each pixel: GL's depth texture itself, WebGPU's R32Float copy (refraction_wgpu.c) */
    if (sc) {
      cw_ext_texture(c, "waterRefractionDepth", sc->dep_tex);
    } else if (cw__wgpu_on()) {
      if (d->wg_dep_tex) cw_ext_texture(c, "waterRefractionDepth", d->wg_dep_tex);
    } else if (d->refr && d->refr->depth_texture) {
      cw_ext_texture(c, "waterRefractionDepth", d->refr->depth_texture);
    }
    cw_ext_texture(c, "waterCaustic", d->caus_tex ? d->caus_tex : nm0);
    /* the crossing meshes at the view's size (refraction_sharp.c): their rectangle (empty when none was drawn) and
     * target; without them the planar targets stand in (the program declares both in every state, and reads them only
     * inside the rectangle) */
    bool sh = d->sharp_on && !sc && !d->refr_above;
    t3_texture *scol = NULL, *sdep = NULL;
    int sw = 1, shh = 1;
    if (sh && cw__wgpu_on()) scol = d->wg_scol_tex, sdep = d->wg_sdep_tex, sw = d->wg_sdep->w, shh = d->wg_sdep->h;
    else if (sh && d->sharp) scol = d->sharp->texture, sdep = d->sharp->depth_texture, sw = d->sharp->width, shh = d->sharp->height;
    if (!scol || !sdep) {
      sh = false;
      if (sc) scol = sc->col_tex, sdep = sc->dep_tex;
      else if (cw__wgpu_on()) scol = d->wg_col_tex, sdep = d->wg_dep_tex;
      else if (d->refr) scol = d->refr->texture, sdep = d->refr->depth_texture;
    }
    static const float none[4] = { 2, 2, -1, -1 };
    cw_ext_uniform(c, "waterSharpRect", sh ? d->sharp_rect : none, 4);
    v[0] = (float)sw, v[1] = (float)shh, v[2] = v[3] = 0;
    cw_ext_uniform(c, "waterSharpSize", v, 4);
    if (scol) cw_ext_texture(c, "waterSharp", scol);
    if (sdep) cw_ext_texture(c, "waterSharpDepth", sdep);
  }
  cw__ext_miss_quiet = false;
  pv_swap(d, pk);
}

/* ── the pass (SHADOW phase: before the scene) ─────────────────────── */

static void water_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  water_tree *wt = cw_tree_slot(ctx->tree, "water");
  if (cw__warm_empty || !wt || !ctx->camera || !ctx->renderer) return;
  if (wt->bound != ctx->renderer) {
    t3_renderer_set_extension(ctx->renderer, "water", fill, NULL);
    t3_renderer_set_extension(ctx->renderer, "waterlow", fill, NULL); /* effects Very Low: the same values, those it has */
    wt->bound = ctx->renderer;
  }
  int tri = 0;
  wt->stats.surfaces = 0;
  wt->stats.hidden = 0;
  wt->stats.flat_normal = 0;
  t3_object_update_matrix_world(ctx->camera, true);
  for (int i = 0; i < wt->nodes.count; i++) {
    cw_node n = wt->nodes.data[i];
    water3d *d = cw_node_data_t(n, water_t);
    if (!d) continue;
    d->under_drawn = false; /* the full-screen pass (POST) sets it again when it draws this frame from under the water */
    /* hidden by itself or an ancestor: none of its work (its mesh is hidden with its node) */
    if ((d->hidden = !cw_node_visible_in_tree(n))) {
      wt->stats.hidden++;
      continue;
    }
    build(n, d);
    textures(d);
    if (d->floor_dirty || (!d->floor_done && cw_tree_tick(ctx->tree) >= 1 && d->floor_map_size >= 2)) bake_floor(n, d);
    if (d->floor_dirty && d->floor_map_size < 2) d->floor_dirty = false;
    if (!d->mesh) continue;
    /* the waves drawn as the bodies are: between the last two ticks, at alpha */
    double dt = cw_fixed_dt();
    /* The platform accumulator keeps cycling while a scene is paused.
     * Do not interpolate its frozen water clock with that live alpha. */
    double tick = (double)cw_tree_tick(ctx->tree);
    double t = (cw_tree_paused(ctx->tree) ? tick : tick - 1.0 + ctx->alpha) * dt + (double)d->time_offset;
    if (t < 0) t = 0;
    cw_waves w = cw__water_waves(d);
    cw__waves_prepare(&w, t, &d->ev);
    cw__river_filter_surface(d);
    cw__waves_use_mask(d, &d->ev);
    cw__ocean_render(d, t);
    if (!d->mask_white) {
      static const uint16_t one[4] = { 0x3c00, 0x3c00, 0x3c00, 0x3c00 };
      d->mask_white = t3_data_texture_new_typed(1, 1, one, T3_HALF_FLOAT_TYPE);
      d->mask_white->version++;
    }
    /* Water2's two-phase flow, from the time (no state carried) */
    const double cycle = 0.15, half = cycle * 0.5;
    double o0 = fmod((double)d->flow_speed * t, cycle);
    double o1 = fmod(o0 + half, cycle);
    d->foam_time = (float)fmod(t, 1000.0);
    d->flow_off[0] = (float)o0, d->flow_off[1] = (float)o1, d->flow_off[2] = (float)half;
    const float *cw = ctx->camera->base.matrix_world.e;
    d->cam[0] = cw[12], d->cam[1] = cw[13], d->cam[2] = cw[14];
    if (d->grid_mode == 1) {
      /* (the view's camera, in the node's plane: per view, as the pass is) */
      t3_mat4 inv;
      t3_mat4_invert(&inv, cw_node3d_global_transform(n));
      t3_vec3 lc = t3_vec3_apply_mat4((t3_vec3){ cw[12], cw[13], cw[14] }, &inv);
      d->grid_off[0] = lc.x, d->grid_off[1] = lc.z;
    } else {
      d->grid_off[0] = d->grid_off[1] = 0;
    }
    /* the WebGPU scene pass draws rows bottom-up (GL's order, pipeline_wgpu.h), three.c's own
     * targets top-down: the planar targets are read flipped there */
    d->cam[3] = cw_gpu_backend() == CW_GPU_WEBGPU ? 1.0f : 0.0f;
    {
      /* the camera under the surface (the drawn waves at its x, z): the surface is then seen from below */
      float ch = cw_water_height_at(n, cw[12], cw[14], t);
      d->cam_under = cw[13] < ch;
      /* the reflection's mirror height: the drawn surface where the view's axis meets it (four steps from the rest
       * level: the axis meets the plane at the last height found, the waves' height there is the next; within 60 m, a
       * view looking up 20 m out ahead), kept 0.3 m under the camera */
      d->refl_h = 0;
      if (water_refl_local()) {
        const t3_mat4 *m = cw_node3d_global_transform(n);
        float ry = m->e[13], fx = -cw[8], fy = -cw[9], fz = -cw[10], top = cw[13] - ry - 0.3f, h = 0;
        for (int it = 0; it < 4; it++) {
          float s = fy < -0.02f ? (cw[13] - ry - h) / -fy : 20.0f;
          if (s > 60.0f) s = 60.0f;
          if (s < 0) s = 0;
          h = cw_water_height_at(n, cw[12] + fx * s, cw[14] + fz * s, t) - ry;
          if (h > top) h = top;
        }
        d->refl_h = refl_follow(d, ctx->camera, cw, h, top, t);
      }
    }
    /* SCREEN this view: the surface left out of the scene pass, drawn over it by the water_screen pass, its refraction
     * the scene's copy; a camera under the water (the refraction then holds the view up through the surface) and a scene
     * target that cannot be copied take PLANAR */
    d->screen = wt->screen_pass && screen_wanted(ctx, d) && !d->cam_under && cw__water_screen_copy_ok(ctx);
    d->scr = &wt->scr;
    cw__ripples_upload(d);
    {
      cw_sky_state sk;
      cw_sky_get_state(ctx->tree, &sk);
      float amp = fmaxf(d->ocean_height, 0);
      for (int k = 0; k < 4; k++) amp += fabsf(d->ev.a[k]);
      /* no ProceduralSky: the scene's own light (`sun`, else the tree's first DirectionalLight3D) is the sun, so a sea
       * under a moon has its glint, crest light and see-through light from the moon (CW_TEST_WATER_SKY_ONLY=1: the
       * sky alone, as before, the gates' control) */
      bool lit_by_light = false;
      if (!sk.active && !water_sky_only()) {
        t3_vec3 ld;
        t3_color lc;
        if (water_light(ctx->tree, wt, n, d, &ld, &lc)) {
          sk.sun_direction = ld, sk.sun_color = lc, sk.sun_energy = 1;
          sk.sun_elevation = asinf(CW_CLAMP(ld.y, -1.0f, 1.0f)) * 57.2957795f;
          sk.horizon = (t3_color){ 0, 0, 0 };
          sk.active = true;
          lit_by_light = true;
        }
      }
      d->lit_by_light = lit_by_light;
      d->sun[0] = sk.sun_direction.x, d->sun[1] = sk.sun_direction.y, d->sun[2] = sk.sun_direction.z, d->sun[3] = amp;
      float on = sk.active ? 1.0f : 0.0f;
      d->sun_col[0] = sk.sun_color.r * sk.sun_energy * on, d->sun_col[1] = sk.sun_color.g * sk.sun_energy * on;
      d->sun_col[2] = sk.sun_color.b * sk.sun_energy * on, d->sun_col[3] = d->scatter;
      /* the light reaching the water, for what shows through it: the sun's share (nothing under the horizon, full a few
       * degrees up, smooth between so dusk neither pops nor snaps) plus the sky's own light at night (its horizon
       * colour, which holds the moon's level) as a small residual */
      if (sk.active) {
        float e = sk.sun_elevation;
        float s = CW_CLAMP((e + 4.0f) / 16.0f, 0.0f, 1.0f);
        s = s * s * (3.0f - 2.0f * s);
        if (sk.sun_energy <= 0.0f) s = 0.0f;
        /* a scene light: its share of a ProceduralSky's full sun (energy 4 through clear air), so a moon lets far less
         * show through than a noon sun */
        if (lit_by_light) s *= CW_CLAMP((0.2126f * sk.sun_color.r + 0.7152f * sk.sun_color.g + 0.0722f * sk.sun_color.b) / 4.0f, 0.0f, 1.0f);
        float hl = 0.2126f * sk.horizon.r + 0.7152f * sk.horizon.g + 0.0722f * sk.horizon.b;
        float resid = CW_MIN(1.0f, d->see_night + CW_CLAMP(hl * 2.0f, 0.0f, 0.15f));
        d->see_light = resid + (1.0f - resid) * s;
      } else {
        d->see_light = 1;
      }
      {
        float tn = tanf(ctx->camera->fov * 0.00872664626f) / (ctx->camera->zoom > 0 ? ctx->camera->zoom : 1.0f);
        d->cam_tan2 = 2.0f * tn;
        memcpy(d->cam_world, ctx->camera->base.matrix_world.e, sizeof d->cam_world);
      }
    }
    d->mat->roughness = d->roughness;
    /* the environment's specular is the reflection when no planar one is drawn (this intensity is only a material's own
     * env map's: a ProceduralSky is the scene's environment, and its specular stays on top of the planar reflection) */
    int vk = ctx->view_count > 0 && ctx->view_index < 4 ? ctx->view_index : 0;
    pv_swap(d, vk); /* (one-pass split screen: this view's planar targets) */
    planar(ctx, wt, n, d);
    pv_swap(d, vk);
    /* (and none from under the surface: what the surface mirrors there is the water itself, which the shader draws;
     * the environment's lower half is not that) */
    d->mat->env_map_intensity = d->refl_on || d->cam_under ? 0.0f : 1.0f;
    tri += d->triangles;
    wt->stats.surfaces++;
    if (d->normal_flat) wt->stats.flat_normal++;
    wt->stats.see_light = d->see_light;
    wt->stats.collar_cells = d->fine.c ? d->fine.n : 0;
    wt->stats.collar_awake = d->fine.awake ? 1 : 0;
    {
      float mf = 0;
      if (d->fine.c)
        for (int k = 0; k < d->fine.n * d->fine.n; k++) mf = d->fine.c[k] > mf ? d->fine.c[k] : mf;
      wt->stats.collar_foam = mf > 1 ? 1 : mf;
    }
    wt->stats.sun_light = d->lit_by_light;
    /* one-pass split screen: this view's camera values kept for the draws (its planar reflection and refraction are
     * its own targets, pv); a surface one view sees from below and another from above (its material's environment term
     * is the frame's, and the view from under the water a full-screen pass of its own) is drawn view by view */
    if (ctx->view_count > 0 && ctx->view_index < 4) {
      int k = ctx->view_index;
      struct water_view *v = &d->wv[k];
      v->camera = ctx->camera;
      memcpy(v->cam, d->cam, sizeof v->cam);
      memcpy(v->grid_off, d->grid_off, sizeof v->grid_off);
      v->cam_tan2 = d->cam_tan2;
      memcpy(v->cam_world, d->cam_world, sizeof v->cam_world);
      v->cam_under = d->cam_under;
      v->refl_h = d->refl_h;
      {
        /* its rectangle in screen uv (three.js's, from the top left: GL's rows are bottom-up, the WebGPU scene target's are
         * drawn flipped, so the view's bottom-up rows are its top-down ones there) */
        const int *r = ctx->view_rect;
        float W = (float)CW_MAX(ctx->width, 1), H = (float)CW_MAX(ctx->height, 1);
        int y = cw_gpu_backend() == CW_GPU_WEBGPU ? r[1] : ctx->height - r[1] - r[3];
        v->rect[0] = (float)r[0] / W, v->rect[1] = (float)y / H, v->rect[2] = (float)r[2] / W, v->rect[3] = (float)r[3] / H;
      }
      d->wv_n = ctx->view_count;
      if (k > 0 && v->cam_under != d->wv[0].cam_under && !ctx->pipeline->arr_part) cw__pipeline_array_refuse(ctx, "water"); /* (view by view: each scene its own) */
      /* a surface program without the view rectangle (an app table generated before split screen in one pass) samples
       * every view's planar targets at the whole picture's uv: drawn view by view, where that uv is the view's own */
      if (!d->ext_low && d->view_uniform == 2) {
        static bool warned;
        if (!warned)
          cw_warn("Water3D: the water program in %s's program table has no view rectangle (the table was generated before split "
                  "screen in one pass): split screen is drawn view by view. Regenerate the table: %s",
                  cw__app_target_name(), cw__programs_fix_command());
        warned = true;
        cw__pipeline_array_refuse(ctx, "water (program table out of date)");
      }
      if (k == ctx->view_count - 1) wv_put(d, 0); /* (what a draw with no view's camera gets: the first view's) */
    } else d->wv_n = 0;
  }
  wt->stats.triangles = tri;
  /* the SCREEN surfaces out of the scene pass (and the depth prepass): the water_screen pass draws them after it. Hidden
   * here, after every planar render above (each shows every surface again when it ends) */
  for (int i = 0; i < wt->nodes.count; i++) {
    water3d *d = cw_node_data_t(wt->nodes.data[i], water_t);
    if (d && d->mesh && !d->hidden && d->screen) d->mesh->base.visible = false;
  }
  wt->screen_pass = false; /* (its active hook says so again next frame) */
}

/* ── the SCREEN surfaces' pass (OPAQUE 5: after the scene, before the viewmodel) ── */

static bool water_screen_active(const cw_pass_ctx *ctx, void *u) {
  (void)u;
  water_tree *wt = cw_tree_slot(ctx->tree, "water");
  if (!wt) return false;
  wt->screen_pass = false;
  if (cw__warm_empty || !ctx->camera || !ctx->renderer) return false;
  for (int i = 0; i < wt->nodes.count; i++) {
    cw_node n = wt->nodes.data[i];
    water3d *d = cw_node_data_t(n, water_t);
    if (d && screen_wanted(ctx, d) && cw_node_visible_in_tree(n)) wt->screen_pass = true;
  }
  return wt->screen_pass;
}

/* the scene's colour and depth copied, then the SCREEN surfaces drawn over the scene, lit as the scene's render lights
 * them (t3_renderer_render_objects_lit), and after them the transparent queue the scene pass left out (pipeline.c
 * trans_by_water: what is transparent in front of the water must blend over it) */
static void water_screen_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  water_tree *wt = cw_tree_slot(ctx->tree, "water");
  t3_renderer *r = ctx->renderer;
  if (!wt || !r || !ctx->camera || !ctx->scene3d) return;
  t3_object *objs[32];
  int n = 0;
  for (int i = 0; i < wt->nodes.count && n < 32; i++) {
    water3d *d = cw_node_data_t(wt->nodes.data[i], water_t);
    if (d && d->screen && d->mesh && !d->hidden) objs[n++] = &d->mesh->base;
  }
  if (n) cw__water_screen_copy(ctx, &wt->scr);
  for (int i = 0; i < n; i++) objs[i]->visible = true;
  bool trans = ctx->pipeline->trans_by_water;
  if (!n && !trans) return;
#if CW_WGPU
  if (cw__wgpu_on()) {
    const cw__wgpu_pass_targets *pt = cw__pass_wgpu_targets(ctx);
    if (!pt || !pt->color) return;
    t3_external_target et = {
      .color = (uintptr_t)pt->color, .color_resolve = (uintptr_t)pt->resolve, .depth = (uintptr_t)pt->depth,
      .color_format = (int)pt->color_format, .depth_format = (int)pt->depth_format, .samples = pt->samples,
      .load_color = true, .load_depth = true, .clear_depth = cw_gpu_reversed_depth() ? 0.0f : 1.0f,
      .x = 0, .y = 0, .w = pt->w, .h = pt->h, .flip_y = pt->flip_y,
    };
    t3_renderer_set_external_encoder(r, (uintptr_t)pt->enc);
    t3_renderer_set_external_target(r, &et);
    cw__pw_timing_span((void *)pt->enc, false);
    if (n) t3_renderer_render_objects_lit(r, ctx->scene3d, ctx->camera, objs, n);
    if (trans) t3_renderer_render_transparent(r, ctx->scene3d, ctx->camera);
    cw__pw_timing_span((void *)pt->enc, true);
    t3_renderer_set_external_target(r, NULL);
    cw__render3d_count(ctx->tree);
    return;
  }
#endif
  t3_renderer_reset_bindings(r);
  t3_renderer_set_framebuffer(r, ctx->pipeline->bound_fbo);
  bool auto_clear = t3_renderer_get_auto_clear(r);
  t3_renderer_set_auto_clear(r, false); /* over the picture and the depth */
  if (n) t3_renderer_render_objects_lit(r, ctx->scene3d, ctx->camera, objs, n);
  if (trans) t3_renderer_render_transparent(r, ctx->scene3d, ctx->camera);
  t3_renderer_set_auto_clear(r, auto_clear);
  t3_renderer_reset_bindings(r);
  cw__render3d_count(ctx->tree);
}

static void water_fixed(cw_node n, void *data, double dt) {
  water3d *d = data;
  cw__river_step(d, dt);
  if (!cw_node_visible_in_tree(n)) return; /* hidden: the ripples pause, shown again they go on as they were */
  cw__ripples_step(n, d, cw_tree_tick(cw_node_tree(n)));
}

static void water_enter(cw_node n, void *data) {
  (void)data;
  cw_tree *t = cw_node_tree(n);
  water_tree *wt = cw_tree_slot(t, "water");
  if (!wt) {
    wt = cw_calloc(1, sizeof *wt, CW_MEM_RENDER);
    cw_tree_set_slot(t, "water", wt, wtree_free);
  }
  cw_array_push(&wt->nodes, n);
  cw__water_add_under_pass(t);
  cw_pipeline *p = cw_pipeline_of(t);
  if (!cw_pipeline_has_pass(p, "water"))
    cw_pipeline_add_pass(p, &(cw_pass_desc){ .webgpu = true, .name = "water", .phase = CW_PHASE_SHADOW, .order = 1600,
                                             .execute = water_exec, .views = CW_PASS_VIEWS_EACH });
  if (!cw_pipeline_has_pass(p, "water_screen"))
    cw_pipeline_add_pass(p, &(cw_pass_desc){ .webgpu = true, .name = "water_screen", .phase = CW_PHASE_OPAQUE, .order = 5,
                                             .writes = CW_RES_COLOR | CW_RES_DEPTH, .active = water_screen_active,
                                             .execute = water_screen_exec, .views = CW_PASS_VIEWS_ONCE });
}

static void water_exit(cw_node n, void *data) {
  water3d *d = data;
  cw_tree *t = cw_node_tree(n);
  water_tree *wt = t ? cw_tree_slot(t, "water") : NULL;
  if (wt)
    for (int i = 0; i < wt->nodes.count; i++)
      if (wt->nodes.data[i].id == n.id) {
        memmove(&wt->nodes.data[i], &wt->nodes.data[i + 1], (size_t)(wt->nodes.count - i - 1) * sizeof(cw_node));
        wt->nodes.count--;
        break;
      }
  if (d->mesh) {
    t3_object_remove(cw_node3d_object(n), d->mesh);
    t3_release(d->mesh);
    d->mesh = NULL;
  }
}

#define WAVE_DOC "Gerstner wave: direction (degrees, 0 = +X, 90 = +Z), wavelength (m), amplitude (m), steepness (0..1)."
static const cw_prop water_props[] = {
  CW_PROP_FIELD(water3d, size, CW_T_VEC2, CW_PROP_DEFAULT, "Rectangle, x by z metres, centred on the node."),
  CW_PROP_FIELD_RANGE(water3d, horizon_distance, CW_T_FLOAT, 0, 1e7, "Optional outer grid extent; keeps the central size densely sampled."),
  CW_PROP_FIELD_RANGE(water3d, subdivisions, CW_T_INT, 1, 2048, "Grid quads along the longer side (quality: Low 1/4, Medium 1/2). VIEW grid: quads around each ring (Low 1/2, Medium 3/4)."),
  { .name = "grid", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(water3d, grid_mode),
    .size = sizeof(int), .enum_names = grid_names, .doc = "RECT: a grid over the rectangle. VIEW: rings around the camera out to horizon_distance, for water much larger than the view's detail." },
  CW_PROP_FIELD_RANGE(water3d, grid_min_cell, CW_T_FLOAT, 0.01, 100, "VIEW grid: the smallest distance between rings, metres."),
  CW_PROP_FIELD(water3d, wave_shelter, CW_T_VEC4, CW_PROP_DEFAULT, "How much the wave mask holds down each wave (0: not at all, 1: fully): cw_water_set_wave_mask."),
  CW_PROP_FIELD_RANGE(water3d, wave_count, CW_T_INT, 0, 4, "Waves in use (wave0 ..)."),
  CW_PROP_FIELD(water3d, wave0, CW_T_VEC4, CW_PROP_DEFAULT, WAVE_DOC),
  CW_PROP_FIELD(water3d, wave1, CW_T_VEC4, CW_PROP_DEFAULT, WAVE_DOC),
  CW_PROP_FIELD(water3d, wave2, CW_T_VEC4, CW_PROP_DEFAULT, WAVE_DOC),
  CW_PROP_FIELD(water3d, wave3, CW_T_VEC4, CW_PROP_DEFAULT, WAVE_DOC),
  CW_PROP_FIELD_RANGE(water3d, wave_speed, CW_T_FLOAT, 0, 10, "Multiplies the deep-water wave speed."),
  CW_PROP_FIELD_RANGE(water3d, ocean_height, CW_T_FLOAT, 0, 100, "Significant wave height in metres for the three FFT bands. Zero disables the ocean layer."),
  CW_PROP_FIELD_RANGE(water3d, ocean_wavelength, CW_T_FLOAT, 1, 1000, "Dominant ocean wavelength in metres."),
  CW_PROP_FIELD(water3d, ocean_heading, CW_T_FLOAT, CW_PROP_DEFAULT, "Ocean travel direction in degrees, from local +X toward +Z."),
  CW_PROP_FIELD(water3d, ocean_seed, CW_T_INT, CW_PROP_DEFAULT, "Deterministic phases and amplitudes for the ocean spectrum."),
  CW_PROP_FIELD(water3d, time_offset, CW_T_FLOAT, CW_PROP_DEFAULT, "Seconds added to the waves' clock."),
  CW_PROP_FIELD(water3d, color, CW_T_COLOR, CW_PROP_DEFAULT, "Tint of what is seen through the water (linear)."),
  CW_PROP_FIELD(water3d, deep_color, CW_T_COLOR, CW_PROP_DEFAULT, "The water body's colour when no refraction is drawn (linear)."),
  CW_PROP_FIELD_RANGE(water3d, murk, CW_T_FLOAT, 0, 1, "Share of the refraction lost into deep_color (0: clear as glass)."),
  CW_PROP_FIELD_RANGE(water3d, reflectivity, CW_T_FLOAT, 0, 1, "Fresnel F0 (0.02: water)."),
  CW_PROP_FIELD_RANGE(water3d, distortion, CW_T_FLOAT, 0, 1, "How far the surface bends reflection and refraction."),
  CW_PROP_FIELD_RANGE(water3d, swell_reflect, CW_T_FLOAT, 0, 1, "How far the swell's own tilt moves the reflection (0: only the ripples do; a hill of water then mirrors like flat water. Keep it low where land stands in the reflection)."),
  CW_PROP_FIELD_RANGE(water3d, detail, CW_T_FLOAT, 0, 4, "Strength of the normal map ripples on the waves."),
  CW_PROP_FIELD_RANGE(water3d, roughness, CW_T_FLOAT, 0, 1, "Surface roughness for the lights' glints."),
  CW_PROP_FIELD(water3d, normal_map, CW_T_STRING, CW_PROP_DEFAULT, "Normal map image (empty: a seamless gen://noise normal map)."),
  CW_PROP_FIELD_RANGE(water3d, normal_scale, CW_T_FLOAT, 0.0001, 1000, "Normal map repeats per metre."),
  CW_PROP_FIELD(water3d, flow_direction, CW_T_VEC2, CW_PROP_DEFAULT, "Flow (x, z) without a flow map."),
  CW_PROP_FIELD_RANGE(water3d, flow_speed, CW_T_FLOAT, 0, 100, "How fast the normal maps scroll along the flow."),
  CW_PROP_FIELD(water3d, flow_map, CW_T_STRING, CW_PROP_DEFAULT, "Optional image: RG = flow direction (0.5 = still) over the rectangle."),
  CW_PROP_FIELD(water3d, reflection, CW_T_BOOL, CW_PROP_DEFAULT, "Planar reflection (Medium and up)."),
  CW_PROP_FIELD(water3d, refraction, CW_T_BOOL, CW_PROP_DEFAULT, "Render refraction (High and up by default)."),
  CW_PROP_FIELD(water3d, keep_refraction, CW_T_BOOL, CW_PROP_DEFAULT, "Keep enabled refraction below High for submerged objects. Very Low uses the full water shader."),
  CW_PROP_FIELD_RANGE(water3d, resolution_scale, CW_T_FLOAT, 0.05, 1, "Reflection target's share of the view (the refraction's too where it is larger than refraction_scale's)."),
  { .name = "refraction_mode", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(water3d, refraction_mode),
    .size = sizeof(int), .enum_names = refr_mode_names, .doc = "PLANAR (the default): what shows through the surface is a render of the scene of its own, clipped under the waves, at refraction_scale (High and up by default). SCREEN: a copy of what the scene pass drew, at the view's own size, the surface drawn after the scene, over it: an outline under the line follows the object instead of the target's texels, and everything under the water is shaded at the view's size (as PLANAR at refraction_scale 1). SCREEN falls back to PLANAR for a camera under the water, a node left out with cw_water_refraction_hide, split screen in one pass and a multisampled scene on a compatibility-mode WebGPU device." },
  CW_PROP_FIELD_RANGE(water3d, refraction_sharp, CW_T_FLOAT, 0, 1000, "PLANAR under the view's size (High): a mesh that crosses the surface (its bounding sphere reaching from the swell's lowest to its highest) with a bounding radius up to this many metres (8) is left out of the refraction target and drawn into one of its own at the view's size, so its outline under the line follows it instead of the target's texels; the floor and the rest stay at refraction_scale. 0: none."),
  CW_PROP_FIELD_RANGE(water3d, refraction_scale, CW_T_FLOAT, 0.05, 1, "Refraction target's share of the view at High (0.5; Ultra 2 x, at most full size; never under the reflection's). What shows through the surface and its depth are read from it: one under the view's size steps along a submerged edge."),
  { .name = "debug_view", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(water3d, debug_view),
    .size = sizeof(int), .enum_names = debug_names, .doc = "HEIGHT: the surface height as colour (tests)." },
  CW_PROP_FIELD_RANGE(water3d, floor_map_size, CW_T_INT, 0, 512, "Cells along the longer side of the baked floor depth map (0: no shore shading)."),
  CW_PROP_FIELD_RANGE(water3d, floor_range, CW_T_FLOAT, 1, 1000, "Metres under the rest level the floor rays probe."),
  CW_PROP_FIELD(water3d, shallow_color, CW_T_COLOR, CW_PROP_DEFAULT, "Colour of the water over a shallow floor (linear)."),
  CW_PROP_FIELD_RANGE(water3d, clarity, CW_T_FLOAT, 0.01, 1000, "Metres of water over which the shallow colour has become deep_color."),
  CW_PROP_FIELD_RANGE(water3d, see_through, CW_T_FLOAT, 0, 20, "Metres of water over which a submerged object (a hull, a rider's legs) fades out of sight through the surface, blurred and tinted by the water, over the light's two-way path down to it and back up the refracted view: unchanged at the line, gone a little deeper. About 0.07 for a murky harbour, 0.2 coastal, 0.4 slightly cloudy, 0.5 clear tropical water (0: objects are not drawn through the surface blurred and faded, the old look). Needs the floor map and refraction; scaled by the light reaching the water, so night shows far less."),
  CW_PROP_FIELD_RANGE(water3d, see_night, CW_T_FLOAT, 0, 1, "The share of see_through's visibility that stays with no sun (night): the light reaching the water scales it between this (plus a little for the sky's own night light) and 1 by day. 1 ignores the light."),
  CW_PROP_FIELD_RANGE(water3d, shore_foam, CW_T_FLOAT, 0, 20, "Width in metres of the foam where the water meets the floor (0: none)."),
  CW_PROP_FIELD_RANGE(water3d, crest_foam, CW_T_FLOAT, 0, 1, "Foam on crests where the surface bunches up (0: none)."),
  CW_PROP_FIELD_RANGE(water3d, foam_scale, CW_T_FLOAT, 0.05, 32, "How much finer the foam's pattern is than its default (1: cells of a few metres, for a view from far above)."),
  CW_PROP_FIELD_RANGE(water3d, foam_lace, CW_T_FLOAT, 0, 4, "How much of the foam's lace pattern cuts holes in it (1.4; 0: solid foam)."),
  CW_PROP_FIELD_RANGE(water3d, foam_soft, CW_T_FLOAT, 0, 1, "0: foam cut out by its lace. 1: thick foam solid and churned, thinning through soft patches to nothing, for water seen close up."),
  CW_PROP_FIELD_RANGE(water3d, crest_light, CW_T_FLOAT, 0, 1, "How much light comes through the thin top of a wave: lighter water over what the refraction shows, and foam at the very top (0: none)."),
  CW_PROP_FIELD_RANGE(water3d, scatter, CW_T_FLOAT, 0, 4, "Light the sun sends through wave crests toward the eye (the turquoise glow): a ProceduralSky's sun, else the scene light (sun)."),
  { .name = "sun", .type = CW_T_STRING, .flags = CW_PROP_DEFAULT, .offset = (int)offsetof(water3d, sun_path), .size = (int)sizeof(const char *), .doc = "Path of the DirectionalLight3D that lights the water when the tree has no ProceduralSky (a moon over a night sea): its colour, energy and direction give the glint, the light through the crests and what shows through the surface. Empty: the tree's first DirectionalLight3D. With a ProceduralSky its sun lights the water and this is not read." },
  CW_PROP_FIELD_RANGE(water3d, glint, CW_T_FLOAT, 0, 8, "Strength of the fine sparkle the sun makes on the small ripples."),
  CW_PROP_FIELD_RANGE(water3d, ripple_cells, CW_T_INT, 0, 512, "Cells along the longer side of the interactive ripple grid (0: no ripples; quality scales it)."),
  CW_PROP_FIELD(water3d, ripple_size, CW_T_VEC2, CW_PROP_DEFAULT, "The rectangle the ripple grid covers, metres (0: the whole water)."),
  CW_PROP_FIELD(water3d, ripple_center, CW_T_VEC2, CW_PROP_DEFAULT, "Where that rectangle is centred, in the water node's x, z."),
  CW_PROP_FIELD_RANGE(water3d, collar_cells, CW_T_INT, 0, 512, "Cells across the collar layer near the player (0: none; off at effects Low): what cw_water_collar writes the ring of bubbles where something stands through the surface into."),
  CW_PROP_FIELD_RANGE(water3d, collar_size, CW_T_FLOAT, 0.1, 200, "The collar layer's square, metres across (10: 4 cm cells at 256), kept around the point cw_water_ripple_follow names, or cw_water_collar_follow's once a game calls it."),
  CW_PROP_FIELD_RANGE(water3d, collar_glow, CW_T_FLOAT, 0, 4, "How much the light comes through a collar's piled-up bubbly water, as through a crest's thin top (0: none)."),
  CW_PROP_FIELD(water3d, shallow_ripples, CW_T_BOOL, CW_PROP_DEFAULT, "Use river or baked floor depths to slow ripples, reflect off dry cells and break in the shallows."),
  CW_PROP_FIELD_RANGE(water3d, breaker_foam, CW_T_FLOAT, 0, 1, "Foam generated by depth-limited ripple breaking."),
  CW_PROP_FIELD_RANGE(water3d, ripple_speed, CW_T_FLOAT, 0, 50, "How fast ripples travel, m/s."),
  CW_PROP_FIELD_RANGE(water3d, ripple_damping, CW_T_FLOAT, 0, 60, "How fast ripples die, per second."),
  CW_PROP_FIELD_RANGE(water3d, ripple_strength, CW_T_FLOAT, 0, 8, "How much the ripples bend the surface normal."),
  CW_PROP_FIELD_RANGE(water3d, foam_fade, CW_T_FLOAT, 0, 60, "How fast the foam of splashes and wakes fades, per second."),
  CW_PROP_FIELD_RANGE(water3d, foam_spread, CW_T_FLOAT, 0, 20, "How fast the foam of splashes and wakes spreads sideways as it fades, m per second (0: it stays where it was left)."),
  CW_PROP_FIELD_RANGE(water3d, rain, CW_T_FLOAT, 0, 20000, "Raindrops per second over the ripple area (0: dry)."),
  CW_PROP_FIELD_RANGE(water3d, rain_size, CW_T_FLOAT, 0.01, 20, "Radius of a raindrop ring, metres."),
  CW_PROP_FIELD_RANGE(water3d, rain_strength, CW_T_FLOAT, 0, 5, "Depth of a raindrop dent, metres."),
  CW_PROP_FIELD(water3d, splash_fx, CW_T_STRING, CW_PROP_DEFAULT, "Path of a node whose GPUParticles3D children are restarted at each big splash (a pool, used in turn)."),
  CW_PROP_FIELD_RANGE(water3d, splash_fx_min, CW_T_FLOAT, 0, 100, "The splash depth (m) from which splash_fx fires."),
  CW_PROP_FIELD_RANGE(water3d, caustics, CW_T_FLOAT, 0, 4, "Strength of the moving light patterns the sun makes through the waves on what lies under the water (0: none; Medium and up)."),
  CW_PROP_FIELD_RANGE(water3d, caustic_size, CW_T_FLOAT, 0.05, 1000, "Size in metres of one tile of the caustic pattern."),
  CW_PROP_FIELD(water3d, underwater, CW_T_BOOL, CW_PROP_DEFAULT, "A camera under the surface sees through the water: colour and murk over distance, the surface from below, the waterline."),
  CW_PROP_FIELD(water3d, debug_range, CW_T_VEC2, CW_PROP_DEFAULT, "debug_view HEIGHT: heights mapped to 0 .. 1."),
  CW_PROP_END,
};

static cw_node_type water_type = {
  .name = "Water3D", .parent = "Node3D", .data_size = sizeof(water3d), .props = water_props,
  .doc = "Gerstner-wave water with planar reflection, refraction and flow (water.h).",
  .init = water_init, .fixed_update = water_fixed, .destroy = water_destroy, .enter_tree = water_enter, .exit_tree = water_exit,
};

void cw__register_water_types(void) {
  cw_node_type_register(&water_type);
  water_t = &water_type;
  cw__register_buoyancy_type();
}
