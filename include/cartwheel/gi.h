/* cartwheel/gi.h: reflections of the real surroundings (reflection probes)
 * and bounce light (a light probe grid).
 *
 * ReflectionProbe3D captures the scene around a point into a prefiltered
 * radiance map (three.js r187's PMREMGenerator.fromScene with its size,
 * position and renderTarget options) and every lit surface in its box
 * reflects that instead of the sky: a chrome ball shows the room's red
 * wall, a polished floor the furniture standing on it.
 *
 *   size            the box the probe affects, world units (axis aligned:
 *                   the node's rotation is ignored, its scale applies)
 *   origin_offset   where the capture is taken, from the box centre
 *                   (lift it off the floor, out of a pillar)
 *   box_projection  reflections are traced to the box's faces (r187's
 *                   getParallaxCorrectNormal) instead of being at infinity:
 *                   right for rooms and corridors, where the walls are near;
 *                   leave it off outdoors
 *   blend_distance  inside the box the probe's weight falls from 1 to 0 over
 *                   this distance at its faces, so overlapping probes and the
 *                   sky outside fade into each other
 *   intensity       multiplier of what it reflects
 *   ambient         the probe also gives the diffuse ambient light (its
 *                   blurriest level along the surface normal), in place of
 *                   the sky's
 *   resolution      the capture's face size in pixels (16 .. 1024, a power of
 *                   two; 128), the size drawn (r187's fromScene would raise
 *                   it to 256). The quality preset scales it (below).
 *   update_mode     ONCE (on its first frame, and again when the sky's
 *                   environment is re-rendered), ON_DEMAND (after
 *                   cw_reflection_probe_update / `call <probe> update`) or
 *                   EVERY_N_FRAMES (every `update_every` frames)
 *   near, far       the capture's clip range (0.1, 100)
 *   cull_mask       what the capture sees: objects whose three.c layers
 *                   share a bit with it (-1, all, by default). A probe can
 *                   see a cheap stand-in of a scene by giving the stand-in a
 *                   layer the view camera does not draw (t3_object_set_layers
 *                   on the camera and the stand-in): the capture draws what
 *                   the mask keeps whatever its layers.
 *   filter          how the capture's blurred levels (what rough surfaces
 *                   read) are made; level 0, what a mirror reads, is the
 *                   faces themselves in every mode:
 *                     GGX     three.js r187's (the default): 256 GGX
 *                             samples a texel on the sharp levels, 768
 *                             reads a texel over a 16-texel source on the
 *                             three roughest (those three cost the same at
 *                             any resolution, so a smaller probe saves
 *                             little)
 *                     FAST    32 samples on the sharp levels and a 8-texel
 *                             source on the rough ones: about a seventh of
 *                             GGX's reads at 256 for nearly the same
 *                             picture (a few 8-bit levels on average, a soft
 *                             highlight's edge up to about 10%: three.c's
 *                             test/test_pmrem_filter.c)
 *                     MIRROR  the faces' own mip chain (a box filter, no
 *                             sampling) on the sharp levels, the rough ones
 *                             as FAST: the cheapest, for a probe only
 *                             near-mirror surfaces (roughness 0.05 or less)
 *                             read; slightly rough pixels see a sharper
 *                             reflection than GGX's, without its soft glow
 *                             round bright spots
 *   spread_filter   with an EVERY_N_FRAMES probe captured over several
 *                   frames (below): the six faces in the first frame and
 *                   the filter split over all of them, so no frame pays for
 *                   the whole filter (off: the faces spread and the filter
 *                   in the last frame). The capture is the same either way;
 *                   only when the faces are drawn moves.
 *
 * Shading. Every Standard and Physical material in a tree that has a probe
 * gets the "gi" shading part (cartwheel/shading.h): r187 TSL that samples up
 * to two probes per object, box projected, weighted per pixel, over the sky.
 * Each object takes the two probes whose boxes reach it (one containing its
 * centre first, then the smaller box). The app's program tables need the
 * xgi states its materials draw with (tools/programs.mjs adds them).
 *
 * Captures run in the pipeline's SHADOW phase (the "gi" pass, order 150:
 * after the sky's environment is made; it also draws the G-buffer of SSR and
 * SSGI, cartwheel/pipeline.h), at most a budget per frame (the quality preset's), the most overdue
 * first, then the nearest to the camera, then by node id. A capture renders
 * the scene six times at `resolution` and runs PMREM's filter passes; each
 * probe keeps two targets (it is drawn into one while the scene samples the
 * other), so nothing is allocated after its first capture. An EVERY_N_FRAMES
 * probe refreshed every 2 frames or more (after the preset's scaling) that
 * has a capture to show spreads each new one over those frames (three.c's
 * t3_pmrem_scene_job: a few faces of the scene a frame, the filter in a frame
 * of its own), so no frame pays for a whole capture; the scene samples the
 * last finished one meanwhile. A first capture, a new size or a request
 * (ONCE, ON_DEMAND) is made whole in its frame. The faces use the shadow
 * maps as the last frame drew them (t3_renderer_set_shadow_hold). Render only:
 * nothing here reaches the simulation.
 *
 * Quality (effects detail): Low captures at half `resolution` (at least 32),
 * refreshes EVERY_N_FRAMES probes a quarter as often, and makes one capture a
 * frame; Medium at half resolution, half as often, one a frame; High as
 * authored, two a frame; Ultra at twice the resolution (up to 512), four a
 * frame.
 *
 * LightProbeGrid3D is three.js r187's LightProbeGrid: bounce light. A grid of
 * probes over a box (size; probes along x, y, z, 2 .. 32 each, 0 = one a
 * metre plus one), each rendering the scene into six cube_size faces (8
 * pixels) that an extension material ("giproj") projects onto L2 spherical
 * harmonics on the GPU (r187's LightProbeGenerator over the faces' texels,
 * solid-angle weighted), packed as r187 packs them (seven RGBA groups) into
 * a 2D atlas: three.c has no 3D textures, so probe (x, y, z)'s group g is
 * texel (z * nx + x, g * ny + y), read with bilinear filtering in x and y and
 * mixed by hand across z (14 fetches a pixel where r187 makes 7). The gi
 * shading part adds the irradiance at each lit surface (offset along the
 * normal by normal_offset probe spacings, r187's 0.5) to its light, as r187's
 * LightProbeGridNode does. update_mode BAKED captures the grid at load, in
 * 1 + bounces sweeps (each sweep sees the light the previous one stored, so
 * each adds a bounce; bake_per_frame spreads a sweep over frames, 0 = the
 * whole grid in one frame), and again when the sky's environment is
 * re-rendered; INCREMENTAL then keeps refreshing probes_per_frame probes
 * every frame (moving lights, opening doors). DIRTY only refreshes the
 * regions queued with cw_light_probe_grid_invalidate, at the same budget.
 * A LightProbeRegion3D child of a moving prop queues its previous and
 * current boxes automatically in overlapping DIRTY grids. Its local size
 * follows rotation and scale. Padding extends the box in world units.
 * Set reflections on the region to refresh overlapping ReflectionProbe3D
 * nodes as well, even without a grid. With track_emission (on by default)
 * a direct MeshInstance3D parent also triggers updates when its effective
 * emission or emissive map changes. Call invalidate for shader-only edits.
 * With prioritize_camera enabled, the first view's nearest queued probe
 * can take one slot a frame. With only one slot it alternates with the
 * normal cursor so changes farther away still receive updates.
 * cw_light_probe_grid_rebake
 * (or `call <grid> rebake`) sweeps it again.
 *
 * With bounded=true and blend_distance=0 a grid lights draws whose sphere
 * center lies in its box. The smallest visible enclosing grid wins, ties
 * in tree entry order. The first unbounded grid is the fallback.
 * A positive blend_distance fades the bounded grid per pixel inside
 * each face, in world units. The second grid is the smallest visible
 * box enclosing the whole local grid, otherwise the fallback. With no
 * second grid the contribution fades to zero. A draw whose center has
 * left the box can still sample it while its sphere overlaps. Split
 * receivers spanning several rooms. Captures never mix grids. The read-only
 * blend_copies counts rectangles copied to this grid's paired atlas.
 * Editing the node transform or box size restarts the bake for local and fallback grids.
 * A moved grid contributes no light until its first new sweep finishes.
 * Enable depth_visibility to reject occluded probes per pixel using six
 * 4x4 depth faces per probe. visibility_bias defaults to 0.05 world units.
 * Changing depth_visibility restarts the bake. Each bounded grid
 * has its own bake and refresh budget. cw_gi_set_grid_budget optionally
 * caps their combined captures.
 *
 * follow_camera adds the first view's camera position snapped to probe
 * spacings to the authored world center. Keep the node stationary. After
 * the initial bake a camera step reuses the overlap on the GPU and queues
 * one refresh for each exposed probe. Until captured, exposed probes
 * use the nearest edge of the previous grid. Each grid snaps independently.
 * follow_hysteresis (0 .. 0.5, default 0) extends each half-cell by
 * this fraction of the probe spacing before moving along that axis.
 * Initial placement always snaps to the nearest cell.
 * No overlap starts a new bake. reused_probes counts the clean probes
 * retained on the last step. The second atlas costs 56 bytes per probe.
 * Camera steps get at least one refresh slot before the shared cap.
 * Cost per probe: six renders of
 * the scene at cube_size and seven one-texel draws. depth_visibility adds
 * one 24-texel draw per probe. Quality: Low skips
 * ordinary incremental and dirty updates and caps faces at 8 pixels; Medium refreshes half of
 * probes_per_frame, High as authored, Ultra twice. */
#ifndef CW_GI_H
#define CW_GI_H

#include "scene.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum { CW_PROBE_UPDATE_ONCE, CW_PROBE_UPDATE_ON_DEMAND, CW_PROBE_UPDATE_EVERY_N_FRAMES } cw_probe_update;
/* ReflectionProbe3D.filter (v0.100.0) */
typedef enum { CW_PROBE_FILTER_GGX, CW_PROBE_FILTER_FAST, CW_PROBE_FILTER_MIRROR } cw_probe_filter;

/* Automatic placement in an axis-aligned box in parent space. Subdivide
 * the longest cell axis until each span fits spacing or the next split
 * would exceed max_probes (1..4096). blend_distance expands each face
 * to overlap adjacent cells. Keep the parent upright and unrotated. */
typedef struct cw_reflection_layout {
  t3_vec3 center, size;
  float spacing, blend_distance;
  int max_probes;
  /* Optional free-space query in parent space. Try the centre, then
   * the six quarter-span offsets. Omit a cell with no accepted origin. */
  bool (*accept)(t3_vec3 point, void *user);
  void *user;
} cw_reflection_layout;

/* Make a detached Node3D holding ordinary box-projected ONCE probes.
 * Configure children before attaching the group. Free it with cw_node_free.
 * Invalid bounds, spacing, blend or limit return a null handle. */
cw_node cw_reflection_probes_place(const cw_reflection_layout *layout);
/* Cap the tree's reflection captures or spread steps per frame. A positive
 * cap can lower the quality preset's limit. Zero restores the preset. */
void cw_gi_set_reflection_budget(cw_tree *tree, int probes_per_frame);
/* Request new captures for probe boxes intersecting the changed world
 * bounds. Returns the number newly queued. Repeated requests coalesce.
 * An unfinished capture of a changed probe is discarded before scheduling. */
int cw_reflection_probes_invalidate(cw_tree *tree, t3_vec3 lower, t3_vec3 upper);

/* Capture this probe again at the next opportunity (any update mode).
 * This replaces any unfinished capture while preserving the last complete map. */
void cw_reflection_probe_update(cw_node probe);
/* Limit LightProbeGrid3D captures across this tree per rendered frame,
 * including initial bakes and requested sweeps. Zero or negative restores
 * independent per-grid budgets. Reflection probes have a separate budget. */
void cw_gi_set_grid_budget(cw_tree *tree, int probes_per_frame);
/* Request one sweep of the grid. With a shared cap it can span frames.
 * Requests during a sweep coalesce into one additional sweep. */
void cw_light_probe_grid_rebake(cw_node grid);
/* Queue probes surrounding a world-space box of changed indirect light in
 * DIRTY mode. Include both the old and new influence of a moving light.
 * Returns the number newly queued, zero outside the grid, before the first
 * capture, for inverted bounds or in other modes. Render-only. */
int cw_light_probe_grid_invalidate(cw_node grid, t3_vec3 lower, t3_vec3 upper);

#define CW_HAS_PROBE_CAPTURE_HOOK 1
/* A probe's capture hook (cw_reflection_probe_set_capture_hook). */
typedef void (*cw_probe_capture_fn)(cw_node probe, bool before, void *user);
/* Called around each capture of this probe (a whole capture, or each frame's steps of a spread one): before = true
 * just before its faces are drawn, false just after, inside the frame's renders: change three.c objects there
 * (cw_node3d_object: visible, position, a material's values; the faces' renders bring world matrices up to date), not
 * node properties, which reach three.c before the frame's renders; put it back in the after call. The faces use the
 * frame's shadow maps as they stand, so a caster moved here casts no new shadow in them. A course of ONCE probes, each
 * captured with a moving object placed where that probe is (a ball shown in its own reflection's light), is one hook.
 * NULL removes it. */
void cw_reflection_probe_set_capture_hook(cw_node probe, cw_probe_capture_fn fn, void *user);
/* Captures the tree still owes before its reflections and bounce light are whole: probes with no capture yet (or at
 * the wrong size), ON_DEMAND requests, ONCE and requested captures in flight, and unfinished LightProbeGrid3D bakes or camera steps.
 * A scene app's warm-up (cw_scene_app) renders whole frames under the loading screen until this is 0, so they are
 * made before play starts (up to the capture budget a frame: see Quality above). */
int cw_gi_pending(cw_tree *t);

typedef struct cw_gi_stats {
  int reflection_probes;   /* ReflectionProbe3D nodes in the tree */
  int captures;            /* captures made in the last frame */
  int captures_total;      /* since the tree started */
  int materials;           /* materials carrying the gi part */
  int probes_bound_max;    /* the most probes one draw had bound in the last frame (0..2) */
  int grid_updates;        /* light probe grid probes captured in the last frame */
  int hidden;              /* ReflectionProbe3D and LightProbeGrid3D nodes hidden by themselves or an ancestor (they shade and capture nothing) */
  float filter_share;      /* the largest share of one capture's filter a probe ran in the last frame (0 .. 1; 1: a whole filter) */
  int grid_budget;         /* shared probe cap, zero for independent grids */
  int grid_deferred;       /* captures ready this frame that the shared cap deferred */
  int reflection_budget;   /* effective capture slots in the last frame */
  int reflection_steps;    /* whole captures and spread job steps attempted */
  int reflection_deferred; /* ready probes waiting for a slot */
  int planar_views;        /* mirrored views rendered in the last frame */
  int reflection_discarded; /* unfinished jobs replaced by a request or resize in the last frame */
  int grid_face_allocations; /* capture face render targets created in the last frame */
} cw_gi_stats;
/* The tree's GI counters (zeros for a tree without GI nodes). */
void cw_gi_get_stats(cw_tree *t, cw_gi_stats *out);

#ifdef __cplusplus
}
#endif
#endif
