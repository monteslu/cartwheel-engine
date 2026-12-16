/* Visibility: culling, LOD and impostors for the tree's 3D meshes.
 *
 * A tree opts in with a VisibilityManager node (the first one in tree order
 * counts); without one, three.c's own per-object frustum test is all there
 * is. Everything below works on MeshInstance3D nodes.
 *
 * ── node types (properties: docs/nodes.json) ────────────────────────────
 *   VisibilityManager  (Node) the switches and the read-only statistics:
 *     frustum_cull      BVH over static meshes (O(visible): a BVH4 walked
 *                       four child boxes at a time with SIMD, its top levels
 *                       spread over the job pool) plus a flat SIMD pass over
 *                       moving ones
 *     occlusion_cull    GPU occlusion queries (ANY_SAMPLES_PASSED_CONSERVATIVE)
 *                       on each candidate's bounding box against the depth the
 *                       scene just drew; a frame uses the answers of the
 *                       queries made occlusion_latency (2) frames before it,
 *                       on GL and WebGPU alike, and an answer not back by then
 *                       counts as visible (never a wait in play), so the
 *                       culled set follows the scene, not the GPU's timing.
 *                       Boxes are inflated by occlusion_margin plus the
 *                       camera's motion over the latency, objects new to the
 *                       frustum start visible: disocclusion is seen before
 *                       the object is, so nothing pops in. Visible objects
 *                       are re-queried every occlusion_interval frames
 *                       (staggered), occluded ones every frame.
 *                       occlusion_wait waits for the answers due when the GPU
 *                       is behind (natively; the same counts on every host:
 *                       tests)
 *     occlusion_guard   (true) what keeps queries from popping a moving
 *                       camera: boxes also grow by tan(6 x turn + 6 x step /
 *                       distance to the nearest drawn static box) per metre
 *                       of distance, a box the grown query would clip or
 *                       straddle the frustum edge with is treated as
 *                       visible, and while the camera is closer to a drawn
 *                       static box than occlusion_margin + 3 x its step this
 *                       frame no result is trusted and NO queries are
 *                       issued. So a fast camera brushing past props skips
 *                       occlusion culling altogether: vis_city's street run
 *                       (up to 0.9 m a frame, 0.6 m from the street trees)
 *                       issues no queries from about tick 10 to 220, and
 *                       its occlusion counts only appear once the camera
 *                       slows. Off: plain one-frame-late queries, which pop.
 *     portals           Room3D / Portal3D culling (below), when rooms exist
 *     lod               pick each mesh's LOD: mesh resources and glTF scenes
 *                       use their cwpack LOD chains (the coarsest level whose
 *                       simplification error stays within lod_error_px pixels
 *                       on screen); SPHERE and CYLINDER primitives have
 *                       built-in coarser tessellations picked the same way
 *                       (and each chunk of a procedural mesh with
 *                       cw_mesh3d_set_procedural_lod, render3d.h: a record
 *                       a chunk, culled and queried on its own)
 *     lod_error_px      the screen-space error budget (1 pixel). Perspective
 *                       uses the nearest depth along camera -Z. Orthographic
 *                       uses view height, independent of distance.
 *     lod_peak_px       largest estimated pixel error selected for a mesh
 *                       last frame (read-only, excluding impostors)
 *     impostors         far meshes with `impostor` set draw as octahedral
 *                       impostors (below)
 *     shadow_distance   how far a shadow caster's box is swept along the
 *                       light when frustum culling (a caster outside the view
 *                       still shadows what is inside); casters are never
 *                       occlusion or portal culled while a DirectionalLight3D
 *                       casts shadows; with an omni or spot light casting
 *                       shadows, casters are not culled at all
 *     cull_held_casters (false) a game that holds its shadow maps
 *                       (t3_renderer_set_shadow_hold) draws no map while they
 *                       are held, so casters need not be kept for one: while
 *                       the renderer holds its maps (set by a pass before the
 *                       visibility pass), the maps hold the whole scene and
 *                       every shadow light is as it was last frame (the same
 *                       lights, maps of the same size; no cascaded sun),
 *                       casters are culled as any mesh (frustum without the
 *                       sweep, occlusion queries, portals). A frame that may
 *                       draw the maps culls no caster at all (shadow_distance
 *                       is not applied: the map it draws is the one held). If
 *                       the hold is dropped after the cull, the casters are
 *                       shown again before the first PREPASS or OPAQUE pass
 *                       (stat held_unculled). A pass of the game's own that
 *                       renders the scene with the hold off after the
 *                       visibility pass sees them culled
 *     shadow_lod        (CAMERA) the level the shadow maps draw a mesh at, lod
 *                       on: CAMERA the level picked for the camera; FULL level
 *                       0 (the camera's level can then be coarser without the
 *                       shadows changing; a map drawn every frame draws the
 *                       whole mesh each frame, a held map once); LIGHT the
 *                       coarsest level within shadow_lod_texels texels of the
 *                       shadow map where the mesh is, and within the map's
 *                       depth forgiveness (bias over its depth range plus
 *                       normal_bias). Shadow maps draw it through three.c's
 *                       t3_mesh_set_shadow_geometry; glTF scenes keep the
 *                       camera's. A coarser caster covers the small sunlit
 *                       relief of a surface that shades itself: FULL keeps
 *                       such a wall's picture (rendering-3d guide)
 *     shadow_lod_texels (1) LIGHT's budget in shadow-map texels
 *     stats (read-only) meshes, static_meshes, visible, frustum_culled,
 *                       occlusion_culled, portal_culled, distance_culled,
 *                       queries (issued last frame), query_latency (frames
 *                       the last result took), lod_counts (vec4: meshes drawn
 *                       at LOD 0, 1, 2, 3 and coarser), shadow_lod_counts
 *                       (vec4: casters given a shadow level of their own), impostors (drawn),
 *                       impostor_fading (drawn with their mesh, crossfading),
 *                       bvh_nodes, rooms_visible, cull_ms (CPU),
 *                       held_casters_culled, held_unculled
 *   MeshInstance3D gains:
 *     static            the mesh does not move: it joins the BVH (moving it
 *                       later is allowed; the BVH is refitted)
 *     lod_bias          scales the error budget for this mesh (2 = coarser)
 *     visibility_range  hidden beyond this distance (0 = no limit)
 *     occlusion_cull    may be hidden by occlusion queries (true)
 *     impostor          beyond impostor_distance the mesh draws as an
 *                       impostor: its look from 64 directions (an 8x8
 *                       octahedral grid) baked into an atlas the first time
 *                       it is needed, lit by the tree's directional, ambient
 *                       and hemisphere lights; instances with the same
 *                       geometry, materials and scale share one atlas. Over
 *                       impostor_fade metres the impostor fades in over the
 *                       still-drawn mesh (which goes only once the impostor
 *                       is opaque), so the switch never pops
 *     lod (read-only)   the level drawn last frame (-1 culled, 100 impostor)
 *   Room3D             (Node3D) a box (extents = half sizes) of interior
 *                      space; static meshes whose box centre is inside belong
 *                      to it
 *   Portal3D           (Node3D) a size.x by size.y opening in the node's XY
 *                      plane joining the rooms on its two sides (no room on a
 *                      side = the outside); enabled = false closes it (a shut
 *                      door). From a room, the camera sees other rooms only
 *                      through portals, each narrowing the view to the
 *                      portal's screen rectangle; from outside, rooms are seen
 *                      through their portals to the outside.
 *
 * Where it runs: the pipeline's "visibility" SHADOW-phase pass (order 2000,
 * after engine shadow maps, which so still see every caster)
 * culls, picks LODs and bakes impostors before the scene draws; culled meshes
 * are hidden for the frame and shown again by the "visibility_restore"
 * PRESENT pass, so game code never sees the flags change. "impostors" (OPAQUE,
 * 100) draws the impostors; "occlusion_queries" (OPAQUE, 900) issues the
 * queries against the finished depth.
 *
 * Costs per frame: the BVH walk (visible boxes plus their near misses), a
 * pass over moving meshes, a pass over visible meshes for LOD, one query
 * draw per queried mesh, one instanced draw per impostor atlas. The first use
 * of an impostor atlas renders the mesh 128 times (64 views, albedo and
 * normals). GL and WebGPU bake the same atlas and draw the same impostors. */
#ifndef CW_VISIBILITY_H
#define CW_VISIBILITY_H

#include "scene.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct cw_visibility_stats {
  int meshes, static_meshes, visible;
  int frustum_culled, occlusion_culled, portal_culled, distance_culled;
  int queries, query_latency;
  int queries_late; /* results not ready when read (counted visible meanwhile) */
  int lod_counts[4];
  int impostors, impostor_fading, impostor_atlases;
  int bvh_nodes, rooms, rooms_visible;
  float cull_ms;
  int held_casters_culled; /* shadow casters culled under a held shadow map (cull_held_casters) */
  int held_unculled;       /* of those, shown again because the hold was dropped after the cull */
  int shadow_lod_counts[4]; /* shadow casters given a shadow level of their own (shadow_lod FULL or LIGHT) at 0..3+ */
  float lod_peak_px;      /* largest projected simplification error of selected camera levels, in pixels */
  cw_node lod_peak_mesh;  /* MeshInstance3D with that error, null if all errors were zero */
  int lod_peak_chunk;     /* procedural chunk index, -1 for an unchunked mesh when lod_peak_mesh is valid */
  int lod_peak_level;     /* selected level, for glTF the level of the primitive with that error */
} cw_visibility_stats;
/* The last frame's numbers (zero without a VisibilityManager). */
void cw_visibility_get_stats(cw_tree *t, cw_visibility_stats *out);

/* Whether the visibility pass drew this MeshInstance3D last frame (as a mesh
 * or an impostor). */
bool cw_visibility_drawn(cw_node mesh);

#ifdef __cplusplus
}
#endif
#endif
