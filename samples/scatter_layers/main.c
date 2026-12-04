/* scatter_layers: a terrain's scatter on render layers of its own and casting from a far LOD (TerrainScatter3D
 * render_layers and cast_shadow_lods; tests/scatter-layers.mjs). foliage_field's grass field with a layer of the
 * built-in TREE (two LODs, the coarser from 10 m) under a low sun, seen from a play camera 3 m up.
 *
 * Switches (environment, native runs):
 *   SL_PREPASS=off (default) | full | layers   no depth prepass, the prepass of everything, or of layer 0 alone
 *                                             (depth_prepass_layers 1: the terrain)
 *   SL_LAYER=1      the grass and the trees on render layer 1 (render_layers 2) and the camera drawing layers 0 and 1
 *                   (cull_layers 3): the picture is the same, the scatter is no longer on layer 0
 *   SL_CULL=1       the camera drawing layer 0 alone (cull_layers 1): with SL_LAYER the scatter is not drawn
 *   SL_CAST=<n>     the trees' cast_shadow_lods (default 0: LOD 0 alone)
 *   CW_TEST_PREPASS_SHIFT=1, CW_TEST_PREPASS_SEPARATE=1 (engine) the prepass's depth squeezed into half the range, in a
 *                   pass of its own: what it drew shows (the gate's controls)
 *   CW_TEST_SCATTER_RENDER_LAYERS=0, CW_TEST_SCATTER_CAST_LODS=1 (engine) the two properties ignored (controls) */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/scene.h"
#include "cartwheel/scene_file.h"

static void init(void *u) {
  (void)u;
  cw_tree *t = cw_scene_app_tree();
  cw_node root = cw_tree_root(t);
  const char *pp = getenv("SL_PREPASS"), *ly = getenv("SL_LAYER"), *cs = getenv("SL_CAST");
  bool layer = ly && atoi(ly);
  cw_node terrain = cw_node_get(root, "World/Terrain"), grass = cw_node_get(root, "World/Terrain/Grass");
  cw_node trees = cw_node_new("TerrainScatter3D", "Trees");
  cw_node_add_child(terrain, trees);
  cw_node_set(trees, "shape", cw_val_enum("TREE"));
  cw_node_set(trees, "density", cw_val_float(0.03f));
  cw_node_set(trees, "min_slope", cw_val_float(40));
  cw_node_set(trees, "align", cw_val_bool(false));
  cw_node_set(trees, "scale_min", cw_val_float(1.5f));
  cw_node_set(trees, "scale_max", cw_val_float(2.2f));
  cw_node_set(trees, "visible_range", cw_val_float(60));
  cw_node_set(trees, "lod_distance", cw_val_float(10));
  cw_node_set(trees, "cast_shadow", cw_val_bool(true));
  cw_node_set(trees, "seed", cw_val_int(5));
  if (cs) cw_node_set(trees, "cast_shadow_lods", cw_val_int(atoi(cs)));
  cw_node sky = cw_node_get(root, "World/Sky");
  if (cw_node_valid(sky)) cw_node_set(sky, "time_of_day", cw_val_float(16.5f)); /* a low sun: long shadows over the field */
  cw_node cam = cw_node_get(root, "World/Camera");
  cw_node_set(cam, "position", cw_val_vec3(0, 3, -6));
  if (layer) {
    cw_node_set(grass, "render_layers", cw_val_int(2));
    cw_node_set(trees, "render_layers", cw_val_int(2));
    cw_node_set(cam, "cull_layers", cw_val_int(3));
  }
  const char *cu = getenv("SL_CULL");
  if (cu && atoi(cu)) cw_node_set(cam, "cull_layers", cw_val_int(1));
  cw_node post = cw_node_get(root, "World/Post");
  cw_node_set(post, "hdr", cw_val_bool(true));
  cw_node_set(post, "msaa", cw_val_int(4));
  cw_node_set(post, "tonemap", cw_val_enum("ACES_FILMIC"));
  if (pp && strcmp(pp, "off")) cw_node_set(post, "depth_prepass", cw_val_bool(true));
  if (pp && !strcmp(pp, "layers")) cw_node_set(post, "depth_prepass_layers", cw_val_int(1));
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "scatter_layers", .width = 640, .height = 360, .debug = true, .init = init };
  return cw_scene_app("main.cwscene", &base);
}
