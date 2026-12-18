/* 3D rendering for the scene tree: each tree owns a three.c scene and
 * renderer; Node3D objects attach under it, and the 3D render node types
 * (Camera3D, MeshInstance3D, lights, WorldEnvironment) configure it.
 *
 * Node types registered here:
 *   Camera3D          fov, near, far, current (the first current camera renders)
 * Every node type's properties (type, default, doc) are in docs/nodes.json and
 * answer to the debug channel: `types`, `props <path>`.
 *
 * Conventions: Y is up, -Z is forward. Cameras look down their -Z. Lights
 * (directional, spot) shine down their -Z, NOT at the origin as three.js's
 * default target does: aim them with rotation or cw_node3d_look_at (which
 * points -Z at the target for every Node3D).
 *
 *   MeshInstance3D    primitive (NONE, BOX, SPHERE, PLANE, CYLINDER) with size:
 *                     BOX x/y/z extents; SPHERE size.x = diameter; CYLINDER
 *                     size.x = diameter along Y, size.y = height; PLANE x by z,
 *                     facing +Y. Also color,
 *                     metalness, roughness, emissive, cast_shadow, receive_shadow,
 *                     shadow_dither (fractional coverage from opacity and masks),
 *                     mesh (a resource uid, when a mesh resource is set it wins)
 *   DirectionalLight3D, OmniLight3D, SpotLight3D   color, energy, shadow, range...;
 *                     energy is 0 to 1000000 (a clear-sky sun's real
 *                     illuminance is 100000 to 130000 lux); a value outside
 *                     is clamped, and the first clamp of a light logs a
 *                     warning
 *                     a directional shadow covers shadow_extent metres around
 *                     the light (move the light with the player for sharp
 *                     shadows over a big level), shadow_bias / shadow_normal_bias,
 *                     shadow_radius (PCF texels), shadow_intensity (0..1),
 *                     shadow_light_slope (cascades only, 0 for fixed PCF),
 *                     shadow_filter_samples (cascades only, 5..32)
 *   WorldEnvironment  background, ambient color/energy, fog (linear colours;
 *                     tone curve + exposure live in PostProcess)
 *   PostProcess       the render pipeline's settings (pipeline.h): HDR,
 *                     MSAA, exposure, tone curve,
 *                     bloom, SSAO, TAA, FXAA/SMAA, LUT, lens effects
 *   ProceduralSky, HeightFog   sky / day-night, fog (environment.h)
 *   LightmapGI        baked lightmaps and SH probes (lightmap.h)
 *   MeshInstance3D also carries visibility properties (static, lod_bias,
 *                     visibility_range, occlusion_cull, impostor...): see
 *                     visibility.h (VisibilityManager, Room3D, Portal3D).
 *                     Primitives are unit shapes shared per tree and scaled
 *                     to `size`, so same-shaped meshes instance.
 * Effects node types live in particles.h (GPUParticles3D, GPUParticles2D,
 * ParticleAttractor3D, ParticleCollider3D, Trail3D) and decals.h (Decal3D).
 *
 * Which lights three.c draws and which the engine clusters: the tree's
 * lighting mode (cartwheel/lighting.h, a LightingSettings node). FORWARD,
 * the default, leaves every light to three.c; CLUSTERED shades shadowless
 * omni and spot lights through r187 ClusteredLighting's clusters, hundreds
 * at a time.
 *
 * Drawing goes through the tree's render pipeline (pipeline.h), as three.js
 * r187 draws: linear colours, physical light units, linear HDR.
 */
#ifndef CW_RENDER3D_H
#define CW_RENDER3D_H

#include "render2d.h"
#include "scene.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Attach a procedural mesh to a MeshInstance3D for visibility/BVH support.
 * Retains mesh as a child of the node; preserves its local transform, materials
 * and shadow flags. While attached, primitive/resource/look properties are
 * ignored (color, roughness and the rest: write the mesh's own materials, every
 * frame if need be; the node's opacity still fades it). Where the engine draws
 * the mesh with copies of its materials (the node's opacity under 1, an
 * impostor crossfade, a Surface node), each copy takes its material's values
 * every frame, so those writes show there too. NULL restores property-driven geometry. No automatic LOD chain is
 * inferred (cw_mesh3d_set_procedural_lod builds one). Returns false for another node type or an already-parented mesh. */
bool cw_mesh3d_set_procedural(cw_node node, t3_mesh *mesh);

/* cw_mesh3d_set_procedural_lod's options (all 0: the defaults). */
typedef struct cw_procedural_lod_desc {
  int chunk_triangles; /* at most this many triangles a chunk (0: 8192) */
  int levels;          /* levels a chunk may have, level 0 included (0: 4; at most 8) */
  float ratio;         /* a level's target triangles, of the level before (0: 0.25) */
  float max_error;     /* the coarsest error a level may reach, mesh units (0: no limit) */
  float normal_weight; /* how much a level must keep NORMAL (0: positions alone; about 0.5 to 1 keeps shading) */
  float color_weight;  /* how much a level must keep COLOR (0: positions alone) */
  const uint8_t *vertex_locks; /* optional, nonzero keeps this source vertex at every level */
  int vertex_lock_count;       /* one byte per POSITION, zero when vertex_locks is NULL */
} cw_procedural_lod_desc;
/* Distance LOD for a procedural mesh: coarser triangles far away, within the VisibilityManager's lod_error_px.
 *
 *   cw_mesh3d_set_procedural(wall, mesh);
 *   cw_mesh3d_set_procedural_lod(wall, &(cw_procedural_lod_desc){ 0 });   // the defaults
 *
 * The node's procedural mesh is cut into spatial chunks of about chunk_triangles triangles, each drawn as a mesh of
 * its own (in the source's material, flags, layers and transform, followed every frame), so three.c frustum-culls
 * each chunk, PostProcess occlusion_cull tests each, and a VisibilityManager keeps a record of each (frustum, occlusion
 * queries, portals: a long wall whose far end is hidden behind a bend is culled there). Each chunk has up to `levels`
 * levels: level 0 is the mesh's own triangles in that chunk, in their order, with their vertices bit for bit (a chunk
 * at level 0 draws the pixels the whole mesh drew there, but where two triangles of different chunks tie exactly in
 * depth: the draw order decides those); each coarser level is meshoptimizer's simplification of
 * the one before to `ratio` of its triangles, every vertex on the chunk's open edges locked, so chunks at different
 * levels meet without cracks. A level's error is the simplifier's absolute error in the mesh's units, summed over
 * the levels it was made through. With a VisibilityManager whose lod is on, each drawn chunk draws the coarsest
 * level whose error, at the chunk's distance from the camera, is at most lod_error_px pixels on screen (times the
 * node's lod_bias and the quality preset's LOD bias); without one, every chunk draws level 0 (the picture the mesh
 * drew). VisibilityManager lod_counts counts chunks. The shadow maps draw the camera's level unless the manager's
 * shadow_lod says FULL (level 0: the camera's level can then be coarser without the shadows changing) or LIGHT.
 *
 * Cost: the build runs once, on the job pool, when this is called (a loading screen's work);
 * the chunks' vertices are copies (the source's geometry is kept, as is the mesh). The geometry is read once: change it
 * and call this again. Coarser levels move what a far pixel shows a little (the screen-space error is geometric);
 * normal_weight and color_weight keep a level's NORMAL and COLOR (vertex colours, baked light) closer, at the cost of
 * less reduction. To preserve a lip, seam or attachment, set vertex_locks in source vertex order.
 * The build reads the mask only during this call and rejects a mismatched vertex_lock_count.
 * Refused (false, nothing changed): a node without a procedural t3_mesh, a mesh of more than one
 * material, groups, morph targets, a draw range or instanced attributes, a static batch (`batch`) or a LightmapGI
 * STATIC mesh. NULL turns it off (the source mesh drawn again). Opt in: nothing calls it for you. */
bool cw_mesh3d_set_procedural_lod(cw_node node, const cw_procedural_lod_desc *desc);
/* cw_mesh3d_procedural_lod_info's answer. */
typedef struct cw_procedural_lod_info {
  int chunks;
  int tris[8];
  float min_error[8], max_error[8];
  int drawn_tris;
} cw_procedural_lod_info;
/* A node's procedural LOD as built: its chunks (0: none), per level the triangles over all chunks (a chunk with fewer
 * levels counted at its coarsest) and the smallest and largest error of any chunk that has the level (mesh units), and
 * the triangles its chunks draw at the levels they drew last frame (culled chunks included). */
int cw_mesh3d_procedural_lod_info(cw_node node, cw_procedural_lod_info *out);

/* Reorder an indexed geometry's triangles for the GPU's post-transform vertex cache (meshoptimizer's
 * optimizeVertexCache, Forsyth-style): the same triangles and vertices, an order in which each vertex is
 * shaded fewer times. Meshes exported in modelling order often run the vertex shader two or three times a
 * vertex; for a crowd of thousands of instanced characters that is most of its vertex cost. Opaque meshes draw
 * the same picture (depth decides what shows; only exact depth ties between a mesh's own triangles can
 * differ); a transparent mesh drawn without sorting changes its blend order. Call once after building the
 * geometry, before its first draw. acmr_before / acmr_after (either may be NULL): vertices shaded per triangle
 * for a 16-entry cache, before and after (report only). false (nothing changed) without an index or with an
 * index past the vertices. Opt in: nothing calls it for you. */
bool cw_geometry_optimize_vertex_cache(t3_geometry *g, float *acmr_before, float *acmr_after);

/* The tree's three.c scene, created on first use and owned by the tree (freed with it). */
t3_scene *cw_render3d_scene(cw_tree *t);
/* A Node3D whose world matrices the game keeps up to date itself, as three.js code does with
 * scene.matrixWorldAutoUpdate = false and an updateMatrixWorld() of the parts that move: the engine's update of the
 * scene's world matrices (once a view) leaves it and everything below it alone, and the rest of the scene is updated
 * as before. Any Node3D in a tree, at any depth and as many as the game likes: a top node holding a whole region, or
 * each still building, rock and tree inside a world whose other children move (the nodes between such a node and the
 * scene are still updated, each by itself). Setting it brings its matrices up to date once (updateMatrixWorld(true),
 * after its parents'). A city of tens of thousands of still meshes then costs no walk a frame. A Node3D inside it, or
 * the node itself, that moves brings its own matrices up to date (the engine writes its object each frame); three.c
 * objects the game moves itself it updates itself (t3_object_update_matrix_world on its traffic, its crowds' roots, a
 * light it turns), after moving them and before the frame's render, and so does a game that moves a node above a
 * static one (the static subtree keeps the world matrices it had). on = false gives it back to the engine's update.
 * A node with no object under the tree's scene is refused (false). */
bool cw_render3d_set_world_static(cw_node n, bool on);
t3_renderer *cw_render3d_renderer(cw_tree *t); /* NULL before the first draw */
/* A three.c renderer an app drives itself (t3_renderer_render, no scene
 * tree), on whichever GPU API this run uses: t3_renderer_new, plus three.c's
 * WebGPU backend on a WebGPU run (a dual cart must not touch GL once the
 * host selected WebGPU). Draw to the window with cw_render3d_window_target. */
t3_renderer *cw_render3d_window_renderer(int w, int h);
/* Before a t3_renderer_render into a 2D render target (cw_target_create with
 * depth; null handle = the window, as cw_render3d_window_target): the target
 * then draws as a sprite the right way up, on GL and WebGPU. Size the renderer
 * to the target first (t3_renderer_set_size) and back to the window after. */
void cw_render3d_texture_target(t3_renderer *r, cw_texture target);
/* A 2D render target (cw_target_create) as a three.c texture, for any material's map (t3_material_set_texture with
 * T3_MAP, T3_EMISSIVE_MAP, ...): card faces, signs, a score board drawn with the 2D renderer and worn by any number of
 * meshes, no SubViewport per face.
 *
 *   cw_texture face = cw_target_create(&(cw_target_desc){ .width = 256, .height = 384, .filter = CW_FILTER_LINEAR });
 *   cw_r2d_begin(&(cw_r2d_pass_desc){ .target = face, .clear = true, .clear_color = CW_WHITE });
 *   ... the card's art, text ...
 *   cw_r2d_end();                                    // the 3D texture follows (below)
 *   t3_material_set_texture(card_mat, T3_MAP, cw_target_texture3d(face));
 *
 * The texture is a linear-light copy of the target (the 2D renderer stores display-encoded, premultiplied colour;
 * three.c samples an embedder's texture as it is): alpha kept and divided out of the colour, rows the way three.c
 * reads a texture's v, so the picture lies upright on a plane or a box face whichever renderer drew it. The copy is
 * refreshed at the end of every 2D pass into the target (cw_r2d_end) and by cw_target_texture3d_refresh (after three.c
 * or a pipeline drew into it); a pass in a scene app's render shows in 3D from the next frame, a pass in update or
 * init the same frame. Owned by the target: it follows cw_target_resize (from the next refresh) and goes with
 * cw_texture_destroy, so a material must not outlive it. NULL (logged) for a handle that is not a live target.
 * Costs: one copy at the target's size (RGBA16F where the host renders half floats, else RGBA8) and one fullscreen
 * pass per refresh; no program state of its own (a material wearing it draws as with any map: "+map"). Debug fields render.target_texture3d.refreshes and
 * render.target_texture3d.targets. */
t3_texture *cw_target_texture3d(cw_texture target);
/* Refresh the 3D copy of a target that has one (after three.c or a pipeline drew into it); nothing for another. */
void cw_target_texture3d_refresh(cw_texture target);
/* Before each t3_renderer_render of a cw_render3d_window_renderer that draws
 * to the window: point it at this frame's window (the frame texture on
 * WebGPU; nothing to do on GL, where it draws to the default framebuffer). */
void cw_render3d_window_target(t3_renderer *r);
/* Render the tree's 3D scene through its current camera into the bound
 * framebuffer (or the renderer's), w x h pixels. Returns false (and creates
 * nothing) when the tree has no current Camera3D. */
bool cw_render3d_draw(cw_tree *t, int w, int h);
/* What cw_render3d_draw does before it renders: create or resize the
 * renderer to w x h and update the current camera's projection. Returns the
 * camera to render with, NULL (creating nothing) when the tree has no
 * current Camera3D. The render pipeline (pipeline.h) calls this, then
 * renders into its own targets. */
t3_camera *cw_render3d_prepare(cw_tree *t, int w, int h);
/* explicit camera if still valid, else the first current Camera3D (O(nodes) walk); null when none */
cw_node cw_render3d_camera(cw_tree *t);
/* overrides the current Camera3D; a null handle reverts to the search */
void cw_render3d_set_camera(cw_tree *t, cw_node camera);
t3_camera *cw_camera3d_t3(cw_node camera); /* owned by the node; NULL when not a Camera3D */

typedef struct cw_render3d_stats {
  int draw_calls, triangles, programs;
  float cpu_ms;
  int skipped; /* draws three.c could not make since the tree began (each reason logged once): should be 0 */
} cw_render3d_stats;
/* renderer counters from the last draw; zeroed before the first render.
 * cpu_ms: CPU milliseconds the last frame spent issuing its 3D (the render
 * pipeline from its start to the overlay phase, or cw_render3d_draw):
 * submission only, the GPU is not waited for. */
void cw_render3d_get_stats(cw_tree *t, cw_render3d_stats *out);

#ifdef __cplusplus
}
#endif
#endif
