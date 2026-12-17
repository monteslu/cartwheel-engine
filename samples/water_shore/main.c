/* water_shore: Water3D meeting a sloping beach and a flat sea floor: the baked
 * floor depth map gives the water its shallow-to-deep colour, foam where it
 * meets the shore and on the crests (cartwheel/water.h). A boat and two
 * crates float on the waves. Debug state: tick, bodies.hash, floor.depth
 * (cw_water_floor_depth_at at four fixed points: out in the open,
 * mid slope, near the shore, on land), water.surfaces and water.flat_normal
 * (surfaces drawn, and drawn with the flat stand-in for a normal map that did
 * not load: gates water-normal-missing and vfs-gen-resources). */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/physics_nodes.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/water.h"

static uint32_t tick, bodies_hash, ripple_hash;
static float floor_depth[4];
static float frame_ms;
static uint32_t surfaces, flat_normal;
static uint32_t under; /* the frame was drawn from under the water (cw_water_stats.underwater) */ /* the pipeline's GPU ms per frame (0 where the host cannot time it) */

static cw_node node(const char *path) {
  char p[96];
  snprintf(p, sizeof p, "Root/%s", path);
  return cw_node_get(cw_tree_root(cw_scene_app_tree()), p);
}

static uint32_t pulse;
static void breakers(int argc, const char **argv, cw_reply *reply) {
  cw_node water = node("Water");
  cw_node_set(water, "ripple_cells", cw_val_int(192));
  cw_node_set(water, "ripple_size", cw_val_vec2(24, 24));
  cw_node_set(water, "ripple_center", cw_val_vec2(0, -9));
  cw_node_set(water, "ripple_speed", cw_val_float(5));
  cw_node_set(water, "breaker_foam", cw_val_float(1));
  cw_node_set(water, "shallow_ripples", cw_val_bool(argc < 2 || strcmp(argv[1], "flat")));
  cw_node_set(node("Camera"), "position", cw_val_vec3(0, 5, -4));
  cw_node_set(node("Camera"), "rotation", cw_val_vec3(-0.57f, 0, 0));
  pulse = tick+6;
  cw_reply_printf(reply, "ok");
}

/* A shallow sandbar with no collision geometry. Use the physics bake as
 * the control at the same tick, with identical waves and floating bodies. */
static void sandbar(int argc, const char **argv, cw_reply *reply) {
  cw_node water = node("Water");
  enum { N = 256 };
  float *depth = malloc(N * N * sizeof(float));
  for (int j = 0; j < N; j++) for (int i = 0; i < N; i++) {
    float x = (i + 0.5f) * 120 / N - 60, z = (j + 0.5f) * 120 / N - 60;
    depth[j*N+i] = fabsf(z - 4 + 2*sinf(x*0.3f)) < 3 ? 0.125f : 3;
  }
  bool ok = cw_water_set_floor_depth(water, depth, N, N);
  free(depth);
  if (argc > 1 && !strcmp(argv[1], "restore")) cw_water_rebake_floor(water);
  cw_reply_printf(reply, "%s", ok ? "ok" : "failed");
}

static void init(void *u) {
  cw_debug_command("sandbar", "sandbar [restore]: supply depths or switch back to static shapes", sandbar);
  cw_debug_command("breakers", "breakers [flat]: send a wave into the beach, optionally at uniform speed", breakers);
  (void)u;
  cw_debug_u32("water.ripples", &ripple_hash);
  cw_debug_u32("water.tick", &tick);
  cw_debug_u32("bodies.hash", &bodies_hash);
  cw_debug_f32("floor.bar", &floor_depth[1]);
  cw_debug_f32_array("floor.depth", floor_depth, 4);
  cw_debug_f32("water.gpu_ms", &frame_ms);
  cw_debug_u32("water.under", &under);
  cw_debug_u32("water.surfaces", &surfaces);
  cw_debug_u32("water.flat_normal", &flat_normal);
}

/* WATER_SHORE_OFF=1: the shore and foam features off (the cost's baseline);
 * WATER_DEBUG=<n>: the water's debug_view (2: the refraction's depth as colour). The underwater gate moves the
 * camera under the surface with debug commands ("set Root/Camera position ..."). */
static void render(void *u, double alpha) {
  (void)u;
  (void)alpha;
  static bool off_done;
  if (!off_done && getenv("WATER_SHORE_OFF")) {
    cw_node w = node("Water");
    cw_node_set(w, "floor_map_size", cw_val_int(0));
    cw_node_set(w, "shore_foam", cw_val_float(0));
    cw_node_set(w, "crest_foam", cw_val_float(0));
    off_done = true;
  }
  static bool env_done;
  if (!env_done) {
    env_done = true;
    if (getenv("WATER_DEBUG")) cw_node_set(node("Water"), "debug_view", cw_val_int(atoi(getenv("WATER_DEBUG"))));
  }
  frame_ms = cw_pipeline_gpu_ms(cw_pipeline_of(cw_scene_app_tree()));
  cw_water_stats st;
  cw_water_get_stats(cw_scene_app_tree(), &st);
  under = (uint32_t)st.underwater;
  surfaces = (uint32_t)st.surfaces;
  flat_normal = (uint32_t)st.flat_normal;
}

static void update(void *u, double dt) {
  (void)u;
  (void)dt;
  tick++;
  static const char *const bodies[] = { "Boat", "Crate1", "Crate2" };
  uint32_t h = CW_HASH32_INIT;
  for (int i = 0; i < 3; i++) {
    cw_body3d b = cw_collision_object3d_body(node(bodies[i]));
    if (!cw_body3d_valid(b)) continue;
    cw_xform3 x = cw_body3d_transform(b);
    h = cw_hash32(&x, sizeof x, h);
  }
  bodies_hash = h;
  cw_node water = node("Water");
  if (pulse && tick == pulse) cw_water_splash(water, 0, -12, 2.5f, 0.85f, 0);
  if (pulse) ripple_hash = cw_water_ripple_hash(water);
  static const float zs[4] = { 16, 4, -10, -20 };
  for (int i = 0; i < 4; i++) {
    float d = cw_water_floor_depth_at(water, 0, zs[i]);
    floor_depth[i] = d > 1000 ? 1000 : d;
  }
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  static cw_app_desc base = {
    .title = "water_shore", .width = 960, .height = 540, .debug = true, .init = init, .update = update, .render = render,
  };
  return cw_scene_app("main.cwscene", &base);
}
