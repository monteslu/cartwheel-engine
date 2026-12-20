/* water module internals (water.c, buoyancy.c) */
#ifndef CW_WATER_INTERNAL_H
#define CW_WATER_INTERNAL_H

#include "cartwheel/pipeline.h"
#include "cartwheel/resource.h"
#include "cartwheel/water.h"
#include "three.h"

typedef struct wave_eval {
  int n;
  float dx[CW_WATER_MAX_WAVES], dz[CW_WATER_MAX_WAVES], k[CW_WATER_MAX_WAVES], a[CW_WATER_MAX_WAVES];
  float q[CW_WATER_MAX_WAVES], ph[CW_WATER_MAX_WAVES], om[CW_WATER_MAX_WAVES];
  /* the wave mask (cw_water_set_wave_mask); NULL: every wave at full height */
  const float *mask;
  int mask_nx, mask_nz;
  float mask_sx, mask_sz;
  float shelter[CW_WATER_MAX_WAVES];
} wave_eval;

typedef struct water3d {
  /* properties */
  float size[2];
  float horizon_distance;
  int grid_mode; /* 0 RECT, 1 VIEW */
  float grid_min_cell;
  float wave_shelter[4];
  int subdivisions;
  int wave_count;
  float wave0[4], wave1[4], wave2[4], wave3[4];
  float wave_speed, time_offset;
  float ocean_height, ocean_wavelength, ocean_heading;
  int ocean_seed;
  float color[4], deep_color[4];
  float reflectivity, distortion, swell_reflect, detail, roughness, murk;
  const char *normal_map;
  float normal_scale;
  float flow_direction[2];
  float flow_speed;
  const char *flow_map;
  bool reflection, refraction, keep_refraction;
  float resolution_scale;
  int refraction_mode; /* 0 PLANAR (a render of its own), 1 SCREEN (a copy of the scene drawn under the water, the whole view) */
  float refraction_scale; /* the refraction target's share of the view at High (Ultra 2 x, at most 1), at least the reflection's */
  float refraction_sharp; /* PLANAR under the view's size: a mesh crossing the surface with a bounding radius up to this (m) is
                             drawn into a refraction of its own at the view's size (0: none), refraction_sharp.c */
  int debug_view;
  float debug_range[2];
  /* shore and depth shading, foam */
  int floor_map_size;
  float see_through, see_night, see_light, cam_tan2; /* see_through: property; the others are this frame's */
  float floor_range, clarity, shore_foam, crest_foam, foam_scale, foam_lace, foam_soft, crest_light;
  float shallow_color[4];
  /* the look */
  float scatter, glint;
  const char *sun_path; /* property `sun`: the DirectionalLight3D that lights it without a ProceduralSky (NULL / "": the tree's first) */
  /* the interactive ripple layer (ripples.c) */
  int ripple_cells;
  bool shallow_ripples;
  float breaker_foam;
  float *rip_depth;
  float ripple_size[2], ripple_center[2], ripple_speed, ripple_damping, ripple_strength, foam_fade, foam_spread;
  float rain, rain_size, rain_strength;
  /* the collar layer near the player (ripples.c): collar_cells across a square collar_size metres wide, kept around the
   * ripple grid's follow point or cw_water_collar_follow's; cw_water_collar stamps the bubbles into it */
  int collar_cells;
  float collar_size, collar_glow;
  struct water_fine {
    float *c; /* the collars' bubbles (cw_water_collar), 0..1 */
    int n, built, quality;
    float cell, cx, cz; /* cell size (m); the square's centre (water-local x, z) */
    bool awake, upload, own; /* own: cw_water_collar_follow has placed it (cw_water_ripple_follow no longer moves it) */
    t3_texture *tex;
  } fine;
  const char *splash_fx;
  float splash_fx_min;
  /* caustics and the view from under the water (underwater.c) */
  float caustics, caustic_size;
  bool underwater;
  /* runtime (cleared on destroy from here on) */
  t3_mesh *mesh;
  struct cw_river *river;
  struct ocean *ocean;
  float bands[3][4];
  unsigned ocean_id;
  t3_texture *ocean_tex;
  t3_material *mat;
  t3_render_target *refl, *refr;
  t3_camera *vcam;
  cw_res normal_res, flow_res;
  const char *loaded_normal, *loaded_flow;
  int built_sub, built_mode, triangles;
  float built_min_cell;
  cw_node refr_hide[16]; /* cw_water_refraction_hide */
  int refr_hide_n;
  float grid_off[2]; /* VIEW: the grid's centre this view (water-local x, z) */
  float *mask;       /* mask_nx x mask_nz, row z, col x; NULL: none */
  int mask_nx, mask_nz;
  t3_texture *mask_tex, *mask_white;
  t3_texture *flat_normal; /* stands in for a normal map that did not load (or is loading): the draw needs one */
  bool normal_flat, normal_warned;
  unsigned under_mask; /* the wave mask for the underwater pass (0: to make) */
  float built_size[2], built_amp, built_horizon;
  bool refl_on, refr_on;
  bool refl_bg; /* no planar reflection and no environment: the reflection target holds the scene's background colour */
  wave_eval ev;      /* this frame's waves, as drawn */
  float flow_off[3]; /* Water2's flow offsets 0, 1 and the half cycle */
  float cam[4];      /* the camera world position this frame */
  t3_texture *floor_tex;
  float *floor_depth; /* floor_n x floor_nz metres below the rest level (0: land), row z, col x */
  int floor_n, floor_nz;
  bool floor_dirty, floor_done;
  float foam_time;
  float *rip_h, *rip_v, *rip_f; /* ripple height, velocity, foam: rip_nx x rip_nz, row z, col x */
  int rip_nx, rip_nz, rip_cells_built, rip_quality;
  bool ext_low; /* the material draws with "waterlow" (effects Very Low) */
  /* the surface program takes the view rectangle (waterView): 0 not drawn yet, 1 yes, 2 no (a program table generated
   * before split screen in one pass: its water samples the planar targets at the whole picture's uv) */
  uint8_t view_uniform;
  float rip_ax, rip_az, rain_acc;
  bool rip_awake, rip_upload;
  uint32_t fx_next;
  t3_texture *rip_tex;
  float sun[4], sun_col[4];
  bool lit_by_light; /* this frame's sun is a scene light (no ProceduralSky) */
  float cam_world[16]; /* the view's camera world matrix this frame (the refraction's points back to the world) */
  float refr_inv[16]; /* the refraction camera's inverse projection (its depth texture reads back to view space) */
  bool refr_depth_ok;
  bool refr_above;      /* the camera is under the water: the refraction target holds the view up through the surface */
  bool under_drawn;     /* the full-screen pass drew this view as seen from under the water */
  bool hidden;          /* hidden by itself or an ancestor (cw_node_visible_in_tree, read by the water pass each view) */
  t3_texture *caus_tex; /* the caustic tile for the surface (caustics.c) */
  cw_rt *wg_col, *wg_dep; /* WebGPU: the refraction's colour + depth target and its depth's R32Float copy (refraction_wgpu.c) */
  t3_texture *wg_col_tex, *wg_dep_tex;
  bool wg_fresh;
  bool cam_under; /* this view's camera is under the surface */
  /* SCREEN this view: the surface is left out of the scene pass and drawn by the "water_screen" pass (OPAQUE 5) over
   * the scene, its refraction a copy of what the scene drew (the tree's water_screen_copy) */
  bool screen;
  const struct water_screen_copy *scr;
  /* the crossing meshes' refraction at the view's size this frame (refraction_sharp.c): GL a three.c target with a
   * depth texture; WebGPU colour + depth and the depth's R32Float copy. sharp_rect: what they cover in the refraction's
   * uv (x0, y0, x1, y1, top row first) */
  t3_render_target *sharp;
  cw_rt *wg_scol, *wg_sdep;
  t3_texture *wg_scol_tex, *wg_sdep_tex;
  bool sharp_on;
  float sharp_rect[4];
  int sharp_n;
  /* one-pass split screen (no planar reflection or refraction): each view's camera values, which the fill hook puts in
   * for the draw's camera (every view draws after every view's pass) */
  struct water_view { const void *camera; float cam[4], grid_off[2], cam_tan2, cam_world[16], rect[4], refl_h; bool cam_under; } wv[4];
  float refl_h; /* the height over the rest level the reflection is mirrored about: the drawn surface where the view looks */
  /* the mirror height per camera, following where the view looks without jumps (water.c refl_follow) */
  struct water_refl_track { const void *camera; float h, last, off, cam[3]; double t; } rtrack[4];
  int rtrack_n;
  unsigned rtrack_next;
  float view_rect[4]; /* the drawn view's rectangle in screen uv, from the top left (0, 0, 1, 1 but in one pass) */
  int wv_n;
  /* one-pass split screen with a planar reflection or refraction: views 1 to 3's targets and values (view 0's are the
   * fields above), swapped in around that view's pass and its draws (water.c pv_swap) */
  struct water_planar {
    t3_render_target *refl, *refr;
    cw_rt *wg_col, *wg_dep;
    t3_texture *wg_col_tex, *wg_dep_tex;
    bool wg_fresh, refr_depth_ok, refr_above, refl_bg;
    float refr_inv[16];
  } pv[4];
} water3d;

/* the SCREEN refraction's copy of the scene target (one a tree: every SCREEN surface reads it), refraction_screen.c.
 * GL: col holds a colour and depth texture blitted from the scene target (the same layout as three.c's own targets);
 * WebGPU: col the colour and dep an R32Float of the window depth, both rows top-down (the planar targets' order) */
typedef struct water_screen_copy {
  cw_rt *col, *dep;
  t3_texture *col_tex, *dep_tex;
  int w, h;
  bool ok; /* this frame's copy was made */
} water_screen_copy;
bool cw__water_screen_copy(cw_pass_ctx *ctx, water_screen_copy *s);
void cw__water_screen_copy_free(water_screen_copy *s);
/* the scene target can be copied for a SCREEN refraction this frame (GL: an offscreen scene; WebGPU: also its depth
 * readable, not a compatibility-mode device's multisampled one) */
bool cw__water_screen_copy_ok(const cw_pass_ctx *ctx);

/* the waves at time t, phases reduced (water.c) */
void cw__waves_prepare(const cw_waves *w, double t, wave_eval *e);
cw_waves cw__water_waves(const water3d *d);
/* the water's wave mask into a prepared wave_eval */
void cw__waves_use_mask(const water3d *d, wave_eval *e);
const cw_node_type *cw__water_type(void);
water3d *cw__water_data(cw_node n);
void cw__ripples_free(water3d *d);
void cw__ripples_step(cw_node n, water3d *d, uint32_t tick);
void cw__ripples_upload(water3d *d);
int cw__water_quality(void);
/* the tree's i-th Water3D (an invalid node past the last) */
cw_node cw__water_at(cw_tree *t, int i);
/* underwater.c, caustics.c */
#define CW_WATER_CAUSTIC_N 256
const uint8_t *cw__water_caustics(void);      /* CW_WATER_CAUSTIC_N^2 bytes, intensity / 4 */
const uint8_t *cw__water_caustics_soft(void); /* the same, blurred over a few texels */
void cw__water_add_under_pass(cw_tree *t);
/* refraction_wgpu.c: WebGPU's refraction render into d->wg_col and the depth copy into d->wg_dep (cam NULL: cleared) */
bool cw__water_refr_wgpu(cw_pass_ctx *ctx, water3d *d, t3_camera *cam, int w, int h);
void cw__water_refr_wgpu_free(water3d *d);
/* refraction_sharp.c: objs drawn from cam (the planar refraction's camera) into the w x h sharp target; rect is the part
 * the surface reads (pixels, rows from the top). Sets d->sharp_on. */
bool cw__water_sharp_render(cw_pass_ctx *ctx, water3d *d, t3_camera *cam, t3_object *const *objs, int n, int w, int h,
                            const int rect[4]);
void cw__water_sharp_free(water3d *d);
/* buoyancy.c */
void cw__register_buoyancy_type(void);
int cw__buoyancy_count(cw_tree *t);


void cw__river_destroy(water3d *d);
void cw__river_step(water3d *d, double dt);
void cw__river_waves(const water3d *d, cw_waves *w);
void cw__river_filter_surface(water3d *d);
float cw__river_aperture(const water3d *d, float x, float z);
void cw__hull_ripples(cw_node water, t3_vec3 c, t3_vec3 v, float volume, float was,
                      float submerged, float splash, float wake);
void cw__river_velocity(const water3d *d, float x, float z, float *v);
void cw__river_mask(water3d *d, const float *mask, int nx, int nz);
void cw__water_upload_mask(water3d *d, const float *mask, int nx, int nz);
uint16_t cw__water_half(float f);
void cw__ocean_sample(water3d *d, double time, float x, float z, float gain, float *h, float n[3], float *v);
void cw__ocean_render(water3d *d, double time);
t3_texture *cw__river_floor(water3d *d);
t3_texture *cw__river_flow(water3d *d);
float cw__river_mud(const water3d *d);

#endif
