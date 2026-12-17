/* warm_states: the warm-up's shader phase must draw only the program states play draws. A scene with a cascaded sun, a
 * probe grid and many meshes over a few materials is revealed a slice at a time under the loading screen, several slices
 * a frame (most reveal no new program, so they are quick); every slice is a pipeline render of its own, and each takes
 * what the tree registers before it. When only a frame's first slice had that (the cascaded sun), the later ones drew the
 * sun as a plain shadowed light: states play never asks for, so a table surveyed in play (or in a deterministic run,
 * which has no slices) lacked them, and a player's first frames showed the red "no program" banner for good.
 * Control CW_TEST_WARM_NO_PRERENDER=1 (src/scene/runner.c): the later slices without their pre-render, as before.
 * Debug state: warm.tick, warm.observed, warm.no_cascades. */
#include "cartwheel/debug.h"
#include "cartwheel/lighting.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"

static int32_t ticks, observed, no_cascades;

/* The shared shader table can also cover the plain sun. Inspect what
 * lighting actually used on every loading slice, even on a table hit. */
static void inspect(cw_pass_ctx *ctx, void *user) {
  (void)user;
  if (ticks) return;
  cw_lighting_stats lights;
  cw_lighting_get_stats(ctx->tree, &lights);
  observed++;
  if (!lights.cascades) no_cascades++;
}

static void init(void *user) {
  (void)user;
  cw_debug_i32("warm.tick", &ticks);
  cw_debug_i32("warm.observed", &observed);
  cw_debug_i32("warm.no_cascades", &no_cascades);
  cw_pipeline_add_pass(cw_pipeline_of(cw_scene_app_tree()), &(cw_pass_desc){
    .name = "warm.inspect", .phase = CW_PHASE_OVERLAY, .webgpu = true, .execute = inspect });
}

static void fixed(void *user, double dt) {
  (void)user, (void)dt;
  ticks++;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc base_app = { .title = "warm_states", .width = 480, .height = 270, .debug = true, .init = init, .fixed_update = fixed };
  return cw_scene_app("main.cwscene", &base_app);
}
