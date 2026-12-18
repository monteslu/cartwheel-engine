/* Lighting internals (cartwheel/lighting.h) shared by src/render/lighting*.c
 * and the light node types (src/scene/render3d.c). */
#ifndef CW_LIGHTING_INTERNAL_H
#define CW_LIGHTING_INTERNAL_H

#include "cartwheel/lighting.h"
#include "cartwheel/pipeline.h"

/* Texture identity, uploads, sampler and UV state for shadow and emission changes. */
uint64_t cw__lighting_texture_key(const t3_texture *t, uint64_t h);

/* Shared by the sun and local-light shadow caches. */
uint64_t cw__caster_material_key(const t3_material *m);

/* The vertex shader can move foliage without changing a world matrix. */
uint64_t cw__foliage_shadow_key(const t3_material *m);

/* what a BatchedMesh casts, as one number: it moves when an instance is added, moved, hidden or deleted */
static inline uint64_t cw__batched_key(const t3_batched_mesh *b) { return ((uint64_t)(uintptr_t)b << 20) ^ b->version; }

/* a DirectionalLight3D's cascades, as its node asks (render3d.c) */
typedef struct cw__csm_cfg {
  int cascades;        /* 1..4 */
  float distance;      /* r187 maxFar: where the last cascade ends (0 = the camera's far) */
  bool fade;           /* r187 CSMShadowNode.fade */
  int size;            /* one cascade's map, texels (quality-adjusted) */
  float light_slope;   /* penumbra growth per unit of blocker distance, 0 for fixed PCF */
  int snap;            /* grid interval in texels on all axes, 0 for the r187 fit */
  float depth_snap;    /* minimum Z interval in world units on the stabilized grid */
  int filter_samples;  /* 5..32, independent of map placement */
} cw__csm_cfg;

/* render3d.c, each frame from the light's pre_render: the tree's cascaded sun
 * (the first one wins; a frame without a call has none) */
void cw__lighting_csm_light(cw_tree *t, t3_light *sun, const cw__csm_cfg *cfg);
/* before a frame of the tree's pipeline: the lighting pass made when the plain part (effects detail Very Low) needs it */
void cw__lighting_frame_begin(cw_tree *t);
void cw__lighting_frame_end(cw_tree *t);
/* render3d.c's light cap check: the kinds the tree clusters (1 omni, 2 spot)
 * and whether a cascaded sun leaves three.c's list */
int cw__lighting_cluster_kinds(cw_tree *t);
bool cw__lighting_takes(cw_tree *t, const t3_object *light);
/* the tree's cascaded sun as last fitted: each cascade's far end (view depth) and texel (world units); 0 when none */
int cw__lighting_csm_texels(cw_tree *t, float *depth_end, float *texel);
/* the scene indexes the lighting pass built so far: once, then again only when the scene's structure moves */
unsigned long cw__lighting_index_builds(cw_tree *t);

/* ── cascades (lighting_csm.c) ─────────────────────────────────────── */

typedef struct cw__csm cw__csm;
cw__csm *cw__csm_new(void);
void cw__csm_free(cw__csm *c);
/* fit the cascades to this frame's camera and render the ones whose light
 * matrix or casters changed; false (nothing to sample) when it cannot */
bool cw__csm_update(cw__csm *c, cw_pass_ctx *ctx, t3_light *sun, const cw__csm_cfg *cfg);
/* the "csm" part's values for a draw (csm_part.mjs names them) */
/* cam: a capture's camera (a probe's cube face), which the sun's direction is given in and every point of which reads
 * the widest cascade; NULL: the view's */
void cw__csm_fill(cw__csm *c, t3_extension_ctx *x, const t3_camera *cam);
void cw__csm_fill_render(cw__csm *c, t3_extension_ctx *x, const t3_camera *cam);
void cw__csm_fill_draw(cw__csm *c, t3_extension_ctx *x);
/* Capture mode: while on, a draw the lighting parts fill for a camera other than the view's (a reflection probe's or
 * the probe grid's cube faces) gets light data of that camera: the clustered lights in its view space, all of them
 * in one cluster, and the sun's direction in its view space with every point in the widest cascade. r187 lights a
 * render with its own camera's light data; the view's froxels and view space are wrong in any other camera.
 * CW_TEST_LIGHTING_NO_CAPTURE_MODE=1: the view's data everywhere, as before (a test's control). */
void cw__lighting_capture(cw_tree *t, bool on);
typedef struct cw__csm_info { int cascades, rendered, size; } cw__csm_info;
void cw__csm_stats(const cw__csm *c, cw__csm_info *out);
/* the cascades as last fitted: each one's far end (view depth from the camera) and texel (world units); 0 before a fit */
int cw__csm_texels(const cw__csm *c, float *depth_end, float *texel);

/* WebGPU: clear a rect of a Depth32Float view to the far depth with a draw on
 * the frame's encoder (a render pass would clear the whole view) */
void cw__shadow_clear_rect_wgpu(void *view, int x, int y, int w, int h);

/* a shadow map's depth pass: shadow maps stay forward under a reversed depth
 * buffer (a light's short range needs no extra precision, and the shading parts'
 * compares are written for it) */
void cw__render_shadow_depth(t3_renderer *r, t3_scene *scene, t3_camera *cam, const t3_external_target *et);
void cw__render_shadow_depth_views(t3_renderer *r, t3_scene *scene, t3_camera *const *cams, const t3_external_target *et, int n);

/* ── the spot / omni shadow atlas (lighting_atlas.c) ───────────────── */

typedef struct cw__shadow_req {
  const t3_light *light;
  bool omni;                /* a 3 x 2 block of cube faces, else one spot tile */
  int size;                 /* wanted texels (a face's for omni), a power of two */
  float priority;           /* bigger first: layout and the update budget */
  float range;              /* the shadow camera's far */
} cw__shadow_req;
typedef struct cw__shadow_out {
  int type;                 /* 0 no shadow (yet), 1 spot, 2 omni */
  float mat[16];            /* spot: world -> atlas uv (before the y flip) and depth */
  t3_vec3 pos;              /* omni: the light where the faces were drawn */
  float near, far;
  float rect[4];            /* texels, rows top-down: x, y, face size */
} cw__shadow_out;
/* casters: every shadow caster of the scene as the update found them, folded (one-pass split screen: whether a view's
 * casters are another's) */
typedef struct cw__atlas_info { int shadowed, faces_rendered, faces_cached; uint64_t casters; } cw__atlas_info;
typedef struct cw__atlas cw__atlas;
cw__atlas *cw__atlas_new(void);
void cw__atlas_free(cw__atlas *a);
/* lay the tiles out (when the lights or sizes changed), redraw what changed
 * (at most budget faces, most important first) and say what each request's
 * shader reads (out[i]) */
void cw__atlas_update(cw__atlas *a, cw_pass_ctx *ctx, const cw__shadow_req *req, int n, int atlas_size, int budget,
                      bool cache, cw__shadow_out *out);
t3_texture *cw__atlas_texture(cw__atlas *a);
/* what a light's tile holds now (false: no tile, or not every face drawn yet), as cw__atlas_update's out */
bool cw__atlas_lookup(cw__atlas *a, const t3_light *l, cw__shadow_out *out);
/* changes whenever the tiles are laid out again */
uint64_t cw__atlas_layout_key(const cw__atlas *a);
void cw__atlas_get_info(const cw__atlas *a, cw__atlas_info *out);

/* cw_froxel_grid_bin in two halves: the second on a worker while the caller goes on (src/render/froxel.c); wait before
 * anything reads the grid */
#include "cartwheel/froxel.h"
#include "cartwheel/jobs.h"
cw_job *cw__froxel_grid_bin_start(cw_froxel_grid *g, const cw_froxel_volume *in, int n);
void cw__froxel_grid_bin_wait(cw_job *j);

#endif
