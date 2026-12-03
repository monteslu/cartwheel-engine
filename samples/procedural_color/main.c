/* procedural_color: meshes of the game's own (cw_mesh3d_set_procedural) whose basic materials' colour the game writes
 * every tick: red, green from tick 10, blue from tick 20. Left, an opaque one; right, the same on a MeshInstance3D whose
 * `opacity` is 0.6 (the node draws its meshes with see-through copies of their materials: tests/procedural-color.mjs
 * reads that each one shows the colour written last).
 *
 * Debug fields: pc.tick, pc.phase (0 red, 1 green, 2 blue: the colour written). */
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"

static t3_material *mat[2];
static int32_t tick, phase;

static void init(void *u) {
  (void)u;
  cw_node world = cw_node_get(cw_tree_root(cw_scene_app_tree()), "World");
  t3_geometry *g = t3_plane_geometry_new(2.4f, 3, 1, 1);
  for (int i = 0; i < 2; i++) {
    mat[i] = t3_mesh_basic_material_new(0xff0000);
    t3_mesh *mesh = t3_mesh_new(g, mat[i]);
    mesh->base.position = (t3_vec3){ i ? 1.5f : -1.5f, 0, 0 };
    cw_node n = cw_node_new("MeshInstance3D", i ? "Faded" : "Opaque");
    cw_node_add_child(world, n);
    cw_mesh3d_set_procedural(n, mesh);
    if (i) cw_node_set(n, "opacity", cw_val_float(0.6f));
    t3_release(mesh);
  }
  t3_release(g);
  cw_debug_i32("pc.tick", &tick);
  cw_debug_i32("pc.phase", &phase);
}

static void fixed_update(void *u, double dt) {
  (void)u, (void)dt;
  tick++;
  phase = tick < 10 ? 0 : tick < 20 ? 1 : 2;
  static const t3_color C[3] = { { 1, 0, 0 }, { 0, 1, 0 }, { 0, 0, 1 } };
  for (int i = 0; i < 2; i++) mat[i]->color = C[phase];
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc app = { .title = "procedural_color", .width = 640, .height = 360, .debug = true, .init = init, .fixed_update = fixed_update };
  return cw_scene_app("main.cwscene", &app);
}
