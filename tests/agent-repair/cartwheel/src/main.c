#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/project.h"
#include "cartwheel/render2d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/ui.h"
#include <stdio.h>
#include <stdlib.h>

static int32_t x = 64, score, remaining = 600;
static const int pickups[] = {192, 448};
static cw_action left, right;

static void init(void *user) {
  (void)user;
  cw_project_load_input();
  left = cw_action_find("move_left");
  right = cw_action_find("move_right");
  cw_debug_i32("game.x", &x);
  cw_debug_i32("game.score", &score);
  cw_debug_i32("game.remaining", &remaining);
}

static void fixed_update(void *user, double dt) {
  (void)user, (void)dt;
  if (!remaining) return;
  x += 4 * (cw_action_pressed(0, right) - cw_action_pressed(0, left));
  if (x < 16) x = 16;
  if (x > 624) x = 624;
  for (int i = 0; i < 2; i++) {
    if (abs(x - pickups[i]) <= 24) score++;
  }
  remaining--;
}

static void render(void *user, double alpha) {
  (void)user, (void)alpha;
  cw_r2d_begin(NULL);
  cw_r2d_rect(cw_rect_make(0, 0, 640, 360), cw_hex(0x102038ff));
  cw_r2d_rect(cw_rect_make(0, 196, 640, 3), cw_hex(0x57758fff));
  for (int i = 0; i < 2; i++)
    cw_r2d_circle(cw_v2(pickups[i], 180), 8, 32, cw_hex(0xffcd36ff));
  cw_r2d_rect(cw_rect_make(x - 16, 164, 32, 32), cw_hex(0x27ecd5ff));
  char text[96];
  snprintf(text, sizeof text, "Score %d     Time %d", score, (remaining + 59) / 60);
  cw_text_style style = { .size = 24 };
  cw_r2d_text(cw_ui_font_sans(), text, cw_v2(24, 32), &style);
  cw_r2d_text(cw_ui_font_sans(), "Left / Right    Collect both lights", cw_v2(24, 290), &style);
  cw_r2d_end();
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width = 640, .height = 360, .debug = true,
    .init = init, .fixed_update = fixed_update, .render = render };
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene", &app);
}
