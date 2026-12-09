/* unit_quality_auto: a game that never names a quality (no cw_quality_* call, no cw_quality_auto_measure) gets Auto,
 * measured by the engine; and the graphics page opened from a fixed tick never reads the press that opened it.
 * tests/quality-auto-default.mjs runs it once per case and reads its "quality_auto:" lines. Switches:
 *   QA_OPT_OUT=1   the game picks its own preset in init (cw_quality_set(CW_QUALITY_HIGH, false)): Auto off
 *   QA_MENU=1      a menu as a game's: on a fresh South press, a fixed tick opens the graphics page; while it is open
 *                  every tick drives it (cw_quality_menu_update). At CW_FRAME_HZ=30 each frame runs two ticks.
 * Each line: the frame, the label, the preset, Auto or not, the page open or not, the quality command's reply. */
#include <stdlib.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/platform.h"
#include "cartwheel/quality.h"
#include "cartwheel/quality_menu.h"

static bool menu_mode, was_down;

static void report(const char *when) {
  char *q = cw_debug_run("quality");
  cw_info("quality_auto: %s frame=%d label=%s preset=%d auto=%d menu=%d reply=%s", when, (int)cw_frame_index(), cw_quality_label(),
          (int)cw_quality_get(), cw_quality_is_auto() ? 1 : 0, cw_quality_menu_is_open() ? 1 : 0, q ? q : "null");
  cw_free(q);
}

static void init(void *u) {
  (void)u;
  menu_mode = getenv("QA_MENU") != NULL;
  if (getenv("QA_OPT_OUT")) cw_quality_set(CW_QUALITY_HIGH, false);
  report("start");
}

static void fixed_update(void *u, double dt) {
  (void)u, (void)dt;
  if (!menu_mode) return;
  if (cw_quality_menu_is_open()) {
    cw_quality_menu_update();
    return;
  }
  const cw_raw_input *in = cw_input_raw();
  bool down = in && (in->pads[0].buttons & (1u << CW_PAD_SOUTH));
  if (down && !was_down) {
    cw_quality_menu_open();
    report("opened");
  }
  was_down = down;
}

static void render(void *u, double a) {
  (void)u, (void)a;
  if (cw_frame_index() % 50 == 49) report("frame");
  cw_gpu_clear_window(0.1f, 0.1f, 0.15f, 1);
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  return (cw_app_desc){ .title = "quality auto", .width = 64, .height = 64, .debug = true, .init = init, .fixed_update = fixed_update,
                        .render = render };
}
