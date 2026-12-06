/* prepass_layers: the depth prepass drawn for the objects on some layers only (PostProcess depth_prepass_layers,
 * tests/prepass-layers.mjs). scene3d's level under a strong sun: the crates are the occluders (layers 1 | 2), the
 * floor and the ball are not; the lights go on layer 2 too (three.c finds the lights by the camera's layers).
 *
 * Switches (environment, native runs):
 *   PL_MODE=off (default)  no depth prepass
 *   PL_MODE=full           the depth prepass of everything
 *   PL_MODE=layers         the depth prepass of layer 2 alone
 *   CW_TEST_PREPASS_SHIFT=1 (engine) the prepass's depth squeezed into half the range: what it drew shows (the
 *                          gate's controls)
 *   PL_VIEW=depth          the depth buffer on screen (PostProcess debug_view DEPTH: tests/prepass-loaded.mjs)
 * Debug field: pl.mode (0 off, 1 full, 2 layers). */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/scene.h"
#include "cartwheel/scene_file.h"

static int32_t mode;

static void lights_on_layer2(t3_object *o) {
  if (o->type == T3_AMBIENT_LIGHT || o->type == T3_HEMISPHERE_LIGHT || o->type == T3_DIRECTIONAL_LIGHT || o->type == T3_POINT_LIGHT ||
      o->type == T3_SPOT_LIGHT)
    o->layers |= 2u;
  for (int i = 0; i < o->child_count; i++) lights_on_layer2(o->children[i]);
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("pl.mode", &mode);
  const char *m = getenv("PL_MODE");
  mode = m && !strcmp(m, "full") ? 1 : m && !strcmp(m, "layers") ? 2 : 0;
  cw_tree *t = cw_scene_app_tree();
  cw_node root = cw_tree_root(t);
  cw_node post = cw_node_new("PostProcess", "Post");
  cw_node_add_child(root, post);
  cw_node_set(post, "hdr", cw_val_bool(true));
  cw_node_set(post, "msaa", cw_val_int(4));
  cw_node_set(post, "tonemap", cw_val_enum("ACES_FILMIC"));
  cw_node sun = cw_node_get(root, "Level/Sun");
  if (cw_node_valid(sun)) cw_node_set(sun, "energy", cw_val_float(60));
  if (mode) cw_node_set(post, "depth_prepass", cw_val_bool(true));
  const char *v = getenv("PL_VIEW");
  if (v && !strcmp(v, "depth")) cw_node_set(post, "debug_view", cw_val_enum("DEPTH"));
  if (mode == 2) {
    cw_node_set(post, "depth_prepass_layers", cw_val_int(2));
    static const char *const OCC[] = { "Level/CrateA", "Level/CrateB" };
    for (int i = 0; i < 2; i++) {
      cw_node n = cw_node_get(root, OCC[i]);
      if (cw_node_valid(n)) cw_node_set(n, "layers", cw_val_int(3));
    }
    if (cw_node_valid(sun)) cw_node_set(sun, "layers", cw_val_int(3));
  }
}

/* the environment's lights appear with the first frame: put them on layer 2 each frame (layers mode) */
static void update(void *u, double dt) {
  (void)u, (void)dt;
  if (mode != 2) return;
  cw_node lvl = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Level");
  t3_object *o = cw_node3d_object(lvl);
  while (o && o->parent) o = o->parent;
  if (o) lights_on_layer2(o);
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "prepass_layers", .width = 640, .height = 360, .debug = true, .init = init, .update = update };
  return cw_scene_app("main.cwscene", &base);
}
