#include "cartwheel/debug.h"
#include "cartwheel/project.h"
#include "cartwheel/scene_file.h"

static int32_t tick;
static cw_node lens, panel;

static void init(void *user) {
  (void)user;
  cw_node root = cw_tree_root(cw_scene_app_tree());
  lens = cw_node_get(root, "Hall/Lens");
  panel = cw_node_get(root, "Hall/Bracket");
  cw_debug_i32("game.tick", &tick);
}

static void fixed(void *user, double dt) {
  (void)user;
  (void)dt;
  tick++;
  int frame = tick > 48 ? 48 : tick;
  float move = frame < 18 ? 0.f : frame > 32 ? 1.f : (frame - 18) / 14.f;
  float x = (13 - frame + 24 * move) * .1f;
  cw_node3d_set_position(lens, (t3_vec3){x, 0, 6 + 6 * move});
  float travel = frame == 13 || frame == 37 ? -.003f : .003f;
  cw_node3d_set_position(panel, (t3_vec3){0, 0, travel});
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = {.width=1920,.height=1080,.debug=true,.init=init,.fixed_update=fixed};
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene", &app);
}
