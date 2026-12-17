#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/project.h"
#include "cartwheel/render2d.h"
#include "cartwheel/scene_file.h"

static int32_t x, y, speed = 96, hits, wall, step_us;
static int32_t west = 300, east = 340, width = 3, top = 140, height = 80;
static cw_action left, right;

static void init(void *user) {
  (void)user;
  cw_project_load_input();
  left = cw_action_find("move_left");
  right = cw_action_find("move_right");
#define FIELD(f) cw_debug_i32("game." #f, &f)
  FIELD(x); FIELD(y); FIELD(speed); FIELD(hits); FIELD(wall); FIELD(step_us);
  FIELD(west); FIELD(east); FIELD(width); FIELD(top); FIELD(height);
#undef FIELD
}

static void fixed_update(void *user, double dt) {
  (void)user;
  if (!step_us) {
    if (cw_action_pressed(0, left)) speed = -speed;
    x = speed > 0 ? 64 : 576;
    y = cw_action_pressed(0, right) ? 139 : 180;
  }
  step_us = (int32_t)(dt * 1000000 + 0.5);
  if (hits) return;
  x += speed;
  if (y < top || y > top + height) return;
  for (int id = 1; id <= 2; id++) {
    int start = id == 1 ? west : east;
    if (x >= start && x <= start + width) {
      wall = id;
      hits++;
      return;
    }
  }
}

static void render(void *user, double alpha) {
  (void)user, (void)alpha;
  cw_r2d_begin(NULL);
  cw_r2d_rect(cw_rect_make(0, 0, 1920, 1080), cw_hex(0x102038ff));
  cw_r2d_rect(cw_rect_make(3*west, 3*top, 3*width, 3*height), cw_hex(0xffcd36ff));
  cw_r2d_rect(cw_rect_make(3*east, 3*top, 3*width, 3*height), cw_hex(0xff705aff));
  cw_r2d_rect(cw_rect_make(3*x, 3*y, 3, 3), cw_hex(0x27ecd5ff));
  cw_r2d_end();
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width = 1920, .height = 1080, .debug = true,
    .init = init, .fixed_update = fixed_update, .render = render };
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene", &app);
}
