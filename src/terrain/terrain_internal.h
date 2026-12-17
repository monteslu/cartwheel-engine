/* Terrain internals (cartwheel/terrain.h): the data and physics
 * (terrain.c), the CDLOD quadtree and selection (cdlod.c), the GPU side
 * (terrain_render.c), scatter (scatter.c) and the nodes (terrain_node.c). */
#ifndef CW_TERRAIN_INTERNAL_H
#define CW_TERRAIN_INTERNAL_H

#include "cartwheel/core.h"
#include "cartwheel/terrain.h"

#define TR_TILE 1024                /* layer texture size: a layer of the array textures */
#define TR_MAX_SCATTER 16
#define TR_VIEWS 4                  /* one-pass split screen: the views a terrain keeps a selection for (CW_MAX_VIEWS) */
#define TR_SCATTER_CELL 32.0f      /* metres */
#define TR_MORPH_END 0.985f         /* morphing ends this far into each level's range (terrain_shading.mjs's terrainLod.w) */

typedef struct tr_gpu {
  t3_scene *scene;
  t3_object *root;             /* a group in the scene holding every mesh of the terrain (patches, scatter): hiding it hides them all */
  t3_geometry *grid[2];
  t3_material *mat_near, *mat_far;
  t3_instanced_mesh *im[2][2]; /* [far][half] */
  int cap[2][2];
  t3_texture *heights, *normals, *control, *macro, *albedo, *lnormal;
  /* the layer arrays in BC7 (layer_bc.h), drawn in place of albedo and lnormal where the device samples BC7; NULL
   * while a set layer has no BC7 chain (its arrays stay RGBA8) */
  t3_texture *albedo_bc, *lnormal_bc;
  t3_texture *pair; /* (nx + 1) x (nz + 1) RGBA32UI: each control cell's layers and their shares (terrain_render.c, pair_rows) */
  int mw, mh, mdiv;
  int near_q;                  /* the quality the near material's program is for */
  bool near_fx;                /* and whether it is the program with the near-ground options (terrainfx*) */
  bool near_uv;                /* and of those, the one with the rotation blend across control texels (terrainfx*uv) */
  int *uvdiff_rows;            /* per pair row: cells whose four texels differ in uv rotation or scale (pair word 0 bit 31) */
  int uvdiff;                  /* their sum: the near-ground program is needed while it is not 0 */
  /* one-pass split screen (src/render/view_layers.h): views after the first draw their own selection with meshes of
   * their own, each on its view's layer (the first view's are im above); cam is the camera the view's patches morph
   * for. views: how many views the last frame drew this way (0: none, im on layer 0) */
  struct tr_view {
    t3_instanced_mesh *im[2][2];
    int cap[2][2];
    t3_vec3 cam;
  } view[TR_VIEWS];
  int views;
} tr_gpu;

typedef struct tr_region {
  cw_heightfield3d field;
  cw_body3d body;
  cw_shape3d shape;
  bool dirty;
} tr_region;

/* one selected patch: a quadtree node (or a quarter of one) drawn at a level */
typedef struct tr_patch {
  int32_t x, z;      /* first sample */
  int32_t size;      /* samples covered (quads) */
  int16_t lod;       /* level whose spacing and morph it draws with */
  uint8_t half;      /* a quarter of a node: drawn with the half grid */
  uint8_t far;       /* wholly past far_distance */
  float dist;        /* nearest distance from the camera to its box (sorting) */
} tr_patch;

typedef CW_ARRAY(tr_patch) tr_patch_array;

/* an object (or instanced mesh) kept on the drawn ground (cw_terrain_follow): per instance the vertical offset last
 * applied and the translation written with it (a translation changed since was placed again by its owner) */
typedef struct tr_follow {
  t3_object *o;
  int n;
  float *st; /* n x 4: offset, x, y, z */
} tr_follow;

typedef struct tr_scatter tr_scatter; /* scatter.c */

struct cw_terrain {
  cw_terrain_def def;
  int nx, nz;              /* samples: size + 1 */
  uint16_t *h;             /* nx * nz */
  uint32_t *ctl;           /* nx * nz */
  float sy;                /* metres per height step */

  /* physics */
  int rnx, rnz;
  tr_region *regions;
  cw_world3d world;
  cw_shape3d_def shape_def;
  bool physics;

  /* what edits made stale: GPU rectangles (samples, inclusive) and flags */
  int dirty_h[4], dirty_c[4]; /* x0, z0, x1, z1; x0 > x1 = clean */
  bool tree_dirty, normals_dirty, macro_dirty, layers_dirty;
  bool layers_shared;      /* the layer textures are another terrain's (cw_terrain_share_layers) */
  struct tr_build *build;  /* a background build in flight (cw__terrain_build_start) */
  float build_ms;          /* how long the last one took on its worker */

  /* quadtree: per level, the min / max height step of each node */
  int lods;
  int lnx[CW_TERRAIN_MAX_LODS], lnz[CW_TERRAIN_MAX_LODS];
  uint16_t *lmin[CW_TERRAIN_MAX_LODS], *lmax[CW_TERRAIN_MAX_LODS];
  float range[CW_TERRAIN_MAX_LODS]; /* metres each level reaches */
  float range_scale;                /* quality's patch range factor */

  /* selection: per root chunk outputs, merged in order */
  tr_patch_array *chunk_out;
  int *chunk_counts; /* visited, culled per chunk */
  int chunk_cap;
  tr_patch_array patches;

  /* layers */
  struct {
    uint8_t *albedo, *normal; /* TR_TILE^2 RGBA8, NULL = default */
    /* each image's BC7 mip chain from its .cwlayer file (layer_bc.h: the level blocks, cw_layer_bc_bytes(TR_TILE)),
     * NULL when it has none (set from pixels, or no such file) */
    uint8_t *bc_albedo, *bc_normal;
    float uv_scale;
    float sharpness;          /* height-blend sharpness (0 = the def's) */
    float parallax;           /* parallax depth, metres (0 = flat) */
    float mean[3];            /* linear mean albedo, for the macro bake */
    bool set;
  } layer[CW_TERRAIN_LAYERS];

  /* GPU */
  void *gpu;                  /* terrain_render.c */
  int quality;                /* -1 = cw_quality_get() */

  /* scatter */
  tr_scatter *scatter[TR_MAX_SCATTER];

  t3_vec3 camera;
  cw_terrain_stats stats;
  CW_ARRAY(tr_follow) follow; /* cw_terrain_follow */
};

/* terrain.c */
static inline int tr_idx(const cw_terrain *t, int x, int z) { return z * t->nx + x; }
static inline float tr_height_m(const cw_terrain *t, uint16_t q) { return t->def.origin.y + t->def.min_height + (float)q * t->sy; }
void cw__terrain_mark(cw_terrain *t, int x0, int z0, int x1, int z1, bool heights, bool control);
/* the height of the drawn / collided triangles at sample-space (fx, fz), metres (render use: scatter) */
float cw__terrain_height_fast(const cw_terrain *t, float fx, float fz);
t3_vec3 cw__terrain_normal_fast(const cw_terrain *t, float fx, float fz);
/* the layers' mean albedo there, weighted by the control words (linear, no tint) */
t3_vec3 cw__terrain_albedo_fast(const cw_terrain *t, float fx, float fz);

/* cdlod.c */
void cw__terrain_tree_init(cw_terrain *t);
void cw__terrain_tree_free(cw_terrain *t);
void cw__terrain_tree_rebuild(cw_terrain *t); /* min / max pyramid of the dirty part (all, for now) */
void cw__terrain_ranges(cw_terrain *t);
void cw__terrain_select(cw_terrain *t, t3_vec3 cam, const t3_mat4 *vp);
/* The drawn surface for a camera at cam (the selection's levels and the vertex stage's morph, on the CPU) at
 * sample-space (fx, fz), metres; and its offset from the finest level's surface there (0 where the finest level draws
 * unmorphed). The quadtree must be current (any thread). *lod: the level drawn there (may be NULL). */
float cw__terrain_drawn_m(const cw_terrain *t, t3_vec3 cam, float fx, float fz, int *lod);
/* Zero once per camera update or worker job. Never share across cameras or workers. */
typedef struct tr_level_cache {
  uint32_t slots[128];
} tr_level_cache;
float cw__terrain_lod_offset(const cw_terrain *t, t3_vec3 cam, float fx, float fz, tr_level_cache *levels);
/* cw_terrain_follow's objects moved to the drawn ground for cam (cw_terrain_update); and freed */
void cw__terrain_follow_update(cw_terrain *t, t3_vec3 cam);
void cw__terrain_follow_free(cw_terrain *t);

/* terrain_render.c */
void cw__terrain_gpu_free(cw_terrain *t);
void cw__terrain_gpu_update(cw_terrain *t);
void cw__terrain_gpu_draw_setup(cw_terrain *t, int view);
/* one-pass split screen: the frame's views (0 when the views draw one at a time, or there is one) */
void cw__terrain_gpu_views(cw_terrain *t, int views);
/* view k's selection, patches and scatter for its camera (k > 0: after view 0's cw_terrain_update this frame) */
void cw__terrain_update_view(cw_terrain *t, int view, int views, t3_vec3 cam, const t3_mat4 *vp);
void cw__terrain_gpu_set_origin(cw_terrain *t);
void cw__terrain_gpu_share_layers(cw_terrain *t, cw_terrain *src);
void cw__terrain_gpu_prepare(cw_terrain *t);
void cw__terrain_gpu_fill(cw_terrain *t);   /* any thread: texels only */
void cw__terrain_gpu_filled(cw_terrain *t); /* main thread */
/* a background build (terrain.c) */
void cw__terrain_build_start(cw_terrain *t);
bool cw__terrain_build_finish(cw_terrain *t, bool wait); /* true once done (and adopted) */
int cw__terrain_quality(const cw_terrain *t);
float cw__terrain_far(const cw_terrain *t);

/* scatter.c */
void cw__scatter_free(tr_scatter *s);
t3_geometry *cw__scatter_geometry(const cw_terrain *t, int layer, int lod, int part); /* a layer's mesh (tests) */
void cw__scatter_update(cw_terrain *t, t3_vec3 cam, const t3_mat4 *vp, int view, int views);
/* the same update, its cells posed on the job pool while the caller goes on; _end finishes it (before anything reads the
 * layers' instances; any wait for placement finishes it too) */
void cw__scatter_update_begin(cw_terrain *t, t3_vec3 cam, const t3_mat4 *vp, int view, int views);
void cw__scatter_update_end(cw_terrain *t);
void cw__scatter_attach(cw_terrain *t, tr_scatter *s);
void cw__scatter_shift(cw_terrain *t, t3_vec3 d);
void cw__scatter_sync(cw_terrain *t); /* placement in flight done (before heights, control or origin change) */
void cw__forest_mesh(cw_scatter_def *d, int kind);
void cw__scatter_colors_dirty(cw_terrain *t); /* the layers' colours changed: layers with root_from_terrain place again */

/* ── SIMD (GCC / clang vector extensions: SSE natively, simd128 in carts) ── */
typedef float tr_v4f __attribute__((vector_size(16)));
typedef int32_t tr_v4i __attribute__((vector_size(16)));
typedef uint16_t tr_u16x8 __attribute__((vector_size(16)));
/* blends by mask (compares give all-ones lanes): C has no vector ?: */
static inline tr_u16x8 tr_u16_min(tr_u16x8 a, tr_u16x8 b) { tr_u16x8 m = (tr_u16x8)(a < b); return (a & m) | (b & ~m); }
static inline tr_u16x8 tr_u16_max(tr_u16x8 a, tr_u16x8 b) { tr_u16x8 m = (tr_u16x8)(a > b); return (a & m) | (b & ~m); }
static inline tr_v4f tr_v4_max(tr_v4f a, tr_v4f b) {
  tr_v4i m = (tr_v4i)(a > b);
  return (tr_v4f)(((tr_v4i)a & m) | ((tr_v4i)b & ~m));
}

#include <time.h>
static inline double tr_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec / 1e6;
}

/* the group the terrain's meshes go under while it is in a scene (NULL when it is in none) */
t3_object *cw__terrain_parent(cw_terrain *t);
/* shown or hidden as a whole (the Terrain3D node's visible, with its ancestors'): physics is untouched */
void cw__terrain_set_shown(cw_terrain *t, bool shown);

#endif
