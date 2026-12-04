/* shadow_hold_warm: a held shadow map and a ONCE reflection probe must not freeze before their casters exist
 * (tests/shadow-hold-warm.mjs).
 *
 * A sun's shadow map of a world that never moves is drawn once and held (t3_renderer_set_shadow_hold, set by a pass
 * of the game's in the SHADOW phase after the engine's): the game counts the renders its pass ran in and holds from
 * the third on, as a game that "draws the map once the course is built" writes it. On a player's host the warm-up's
 * shader phase shows the scene a slice at a time under the loading screen (the casters arrive over several renders and
 * frames), so the first renders the game counted drew maps of a few casters; held, the ground kept those few shadows
 * for good. A deterministic run (every test before the gate) does the warm-up inside one frame with no slices and never
 * showed it. The engine now draws the maps whatever the hold while they hold part of the scene (src/render/pipeline.c,
 * shadow_guard), and probe captures wait for maps of the whole scene (src/gi/reflection_probe.c).
 *
 * The mirror ball reflects a ONCE ReflectionProbe3D; with five more ONCE probes in a corner, six captures that the
 * capture budget (two a frame at High) spreads over frames, all made under the loading screen (the warm-up's probe
 * bake, cw_gi_pending), and the probe's capture hook (cw_reflection_probe_set_capture_hook) shows a red marker during its
 * capture only: the reflection holds it, the scene does not.
 *
 * Switches (cw_test_env, read when used): SH_HOLD=0 never holds (the reference of a live map); SH_NO_HOOK=1 no capture
 * hook. Engine controls: CW_TEST_PARTIAL_HOLD=scene|probe|both, CW_TEST_NO_WARM_BAKE=1.
 * Debug fields: sh.loading_runs (renders the hold pass ran in under the loading screen), sh.held (1 once the game
 * holds), sh.captures_at_play (the six probes' captures at the first frame of play), sh.hook_calls. */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gi.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"

static int32_t loading_runs, held, captures_at_play = -1, hook_calls;
static int runs;

static void hold_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  if (!ctx->renderer) return;
  if (cw_loading_active()) loading_runs++;
  const char *h = cw_test_env("SH_HOLD");
  if (h && !atoi(h)) return;
  /* the map drawn in the game's first renders, then held */
  if (runs < 2) {
    runs++;
    return;
  }
  held = 1;
  t3_renderer_set_shadow_hold(ctx->renderer, true);
}

static void hook(cw_node probe, bool before, void *user) {
  (void)probe, (void)user;
  const char *nh = cw_test_env("SH_NO_HOOK");
  if (nh && atoi(nh)) return;
  cw_node marker = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Root/Marker");
  if (!cw_node_valid(marker)) marker = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Marker");
  /* (the three.c object itself: node properties reach it before the frame's renders, so a capture inside the frame
   * would not see a node property set here) */
  t3_object *o = cw_node_valid(marker) ? cw_node3d_object(marker) : NULL;
  if (o) o->visible = before;
  if (before) hook_calls++;
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("sh.loading_runs", &loading_runs);
  cw_debug_i32("sh.held", &held);
  cw_debug_i32("sh.captures_at_play", &captures_at_play);
  cw_debug_i32("sh.hook_calls", &hook_calls);
  cw_tree *t = cw_scene_app_tree();
  cw_node root = cw_tree_root(t);
  cw_node probe = cw_node_get(root, "Root/Probe");
  if (!cw_node_valid(probe)) probe = cw_node_get(root, "Probe");
  if (cw_node_valid(probe)) cw_reflection_probe_set_capture_hook(probe, hook, NULL);
  cw_pipeline_add_pass(cw_pipeline_of(t), &(cw_pass_desc){ .name = "sh_hold", .phase = CW_PHASE_SHADOW, .order = 1000,
                                                          .execute = hold_exec, .webgpu = true });
}

static void update(void *u, double dt) {
  (void)u, (void)dt;
  if (captures_at_play < 0 && !cw_loading_active()) {
    cw_gi_stats gs;
    cw_gi_get_stats(cw_scene_app_tree(), &gs);
    captures_at_play = gs.captures_total;
  }
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc base = { .title = "shadow_hold_warm", .width = 640, .height = 360, .debug = true, .init = init, .update = update };
  return cw_scene_app("main.cwscene", &base);
}
