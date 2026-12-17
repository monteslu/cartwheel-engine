/* MeshInstance3D internals the visibility module (src/visibility) uses:
 * its culling / LOD / impostor properties and LOD switching. */
#ifndef CW_RENDER3D_INTERNAL_H
#define CW_RENDER3D_INTERNAL_H

#include "cartwheel/scene.h"

/* The visibility properties of a MeshInstance3D (cartwheel/visibility.h),
 * stored in its data: the pointer stays valid while the node lives. */
typedef struct cw__mesh_vis {
  bool is_static;          /* "static" */
  bool occlusion_cull;
  bool impostor;
  float lod_bias;
  float visibility_range;
  float impostor_distance;
  float impostor_fade;
  int lod;                 /* read-only: the level drawn last frame (-1 culled, 100 impostor) */
} cw__mesh_vis;

enum { CW__MESH_PRIMITIVE, CW__MESH_RESOURCE, CW__MESH_GLTF };

typedef struct cw__mesh_info {
  cw__mesh_vis *vis;
  t3_object *obj;          /* what draws (the primitive's mesh, a resource mesh or a glTF instance); NULL = nothing */
  int kind;                /* CW__MESH_* */
  int lod_levels;          /* 1 = no chain */
  bool cast_shadow;
  uint64_t look_key;       /* equal for instances that look the same (geometry, materials, colours) */
} cw__mesh_info;

const cw_node_type *cw__mesh3d_type(void);
/* cw_render3d_stats.cpu_ms: the render pipeline (and cw_render3d_draw)
 * report the CPU time their 3D phases took; no-op without 3D state. */
void cw__render3d_set_cpu_ms(cw_tree *t, float ms);
double cw__render3d_now_ms(void);
/* keep: cw_render3d_prepare leaves the shadow maps drawn by the last view,
 * and the scene's world matrices as the last view updated them (splitscreen
 * draws the maps and updates the matrices once per frame, for the first view) */
void cw__render3d_keep_shadows(cw_tree *t, bool keep);
cw_node cw__render3d_explicit_camera(cw_tree *t); /* what cw_render3d_set_camera set (null: the tree searches) */
/* true while the shadow maps are being kept (a later view of a split screen: it draws no maps of its own) */
bool cw__render3d_shadows_kept(cw_tree *t);
/* The shadow maps as last drawn hold part of the scene: a warm-up slice drew them (src/scene/runner.c shows the scene a
 * slice at a time under the loading screen), so no render may keep them as they stand (a held map, t3_renderer_set_shadow_hold,
 * would freeze a few casters for good) until a render of the whole scene has drawn them again (src/render/pipeline.c) */
bool cw__render3d_shadows_partial(cw_tree *t);
/* A light's shadow maps as they stand (0: it casts none): the node, its kind and its map size, so a change between frames
 * shows (a held map of a new size is drawn again). cascaded: a cascaded sun (src/render/lighting_csm.c). */
uint64_t cw__light3d_shadow_key(cw_node n, bool *cascaded);
/* Before each PREPASS or OPAQUE pass (src/render/pipeline.c): casters the VisibilityManager culled under a held
 * shadow map are shown again if the hold has been dropped since, so no map is drawn without them. */
void cw__visibility_hold_check(cw_tree *t, t3_renderer *r);
void cw__render3d_set_shadows_partial(cw_tree *t, bool partial);
/* the scene's world matrices up to date, but the subtrees the game keeps itself (cw_render3d_set_world_static) */
void cw__render3d_update_world(cw_tree *t, t3_scene *sc);
/* the frame's draw counts (cw_render3d_get_stats): start over, and add the
 * render just made (the pipeline's scene and prepass renders, every view) */
void cw__render3d_frame_begin(cw_tree *t);
void cw__render3d_count(cw_tree *t);
/* the viewmodel pass's camera (see Camera3D viewmodel_layers); NULL when none. After cw_render3d_prepare. */
t3_camera *cw__render3d_viewmodel_camera(cw_tree *t);
/* the same for a given Camera3D (a split screen view's, posed as it was prepared): NULL without viewmodel layers */
t3_camera *cw__render3d_viewmodel_camera_of(cw_node cam);
/* cw_render3d_prepare without the renderer: the camera's matrices only */
t3_camera *cw__render3d_camera_prepare(cw_tree *t, int w, int h); /* monotonic clock, milliseconds */
/* Fill info for a MeshInstance3D (builds what is pending first); false when
 * n is not one. */
bool cw__mesh3d_info(cw_node n, cw__mesh_info *out);
/* Per-draw geometry level for the object mask. Unknown meshes return -1. */
int cw__mesh3d_draw_lod(cw_node n, const t3_mesh *mesh);
/* Restore transient visibility after one split-screen view. */
void cw__visibility_end_view(cw_tree *t);
t3_camera *cw__render3d_view_camera(cw_node cam, int w, int h);
/* The object-space error of a level (mesh units before the node's scale; 0
 * for level 0). glTF scenes answer per mesh: use cw_gltf_instance_auto_lod. */
float cw__mesh3d_lod_error(cw_node n, int level);
/* Draw level `level` (clamped to the chain). */
void cw__mesh3d_set_lod(cw_node n, int level);
/* A procedural mesh drawn as chunks (cw_mesh3d_set_procedural_lod): how many (0: none), and each chunk as a mesh of
 * its own: its info (the node's, with the chunk's object and levels), its levels' object-space errors, its level. */
int cw__mesh3d_chunks(cw_node n);
bool cw__mesh3d_chunk_info(cw_node n, int chunk, cw__mesh_info *out);
float cw__mesh3d_chunk_lod_error(cw_node n, int chunk, int level);
void cw__mesh3d_set_chunk_lod(cw_node n, int chunk, int level);
/* the level the shadow maps draw (t3_mesh_set_shadow_geometry; the VisibilityManager's shadow_lod): -1 the level drawn
 * for the camera; a mesh resource's LOD chain, a SPHERE or CYLINDER primitive, or a chunk (chunk >= 0) */
void cw__mesh3d_set_shadow_lod(cw_node n, int chunk, int level);

#endif
