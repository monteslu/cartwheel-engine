/* unit_quality_host: where the graphics settings start when the host prefers a quality preset (wasmcart's
 * wc_host_info_t.preferred_quality; natively CW_HOST_QUALITY). tests/quality-host.mjs runs it once per case and reads
 * the "quality_host:" lines; the case is set by the environment:
 *   HOSTQ_SAVE=ultra  the player picks Ultra in the Graphics menu and the shell saves it (the first run of a restart)
 *   HOSTQ_AUTO=1      the game's own default is Auto (cw_quality_auto(true, 0)), as most games' is
 *   HOSTQ_PICK=1      then the player picks High in the Graphics menu: their choice, saved
 *   HOSTQ_FORGET=1    the game forgets the saved choice (cw_quality_forget) and the shell saves again
 * Each line: the label, the preset, Auto or not, the rung, the host's preference as the quality command reports it,
 * and the save word. */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/quality.h"
#include "cartwheel/shell.h"
#include "cartwheel/core.h"
#define CW_TEST_SAVE cw_shell_save_region()
#define CW_TEST_SAVE_SIZE cw_shell_save_region_size()
#include "test.h"

static void report(const char *when) {
  char *q = cw_debug_run("quality");
  cw_info("quality_host: %s label=%s preset=%d auto=%d saved=%u reply=%s", when, cw_quality_label(), (int)cw_quality_get(),
          cw_quality_is_auto() ? 1 : 0, cw_quality_saved(), q ? q : "null");
  cw_free(q);
}

static void test_start(void) {
  cw_shell_init(&(cw_shell_desc){ .title = "t", .max_players = 1 });
  const char *save = getenv("HOSTQ_SAVE");
  if (save && !strcmp(save, "ultra")) {
    cw_quality_set(CW_QUALITY_ULTRA, true);
    cw_shell_save_commit();
    report("saved");
    CHECK(!strcmp(cw_quality_label(), "Ultra"));
    return;
  }
  report("start");
  if (getenv("HOSTQ_AUTO")) {
    cw_quality_auto(true, 0);
    report("auto");
  }
  if (getenv("HOSTQ_PICK")) {
    cw_quality_set(CW_QUALITY_HIGH, true);
    report("pick");
  }
  if (getenv("HOSTQ_FORGET")) {
    cw_quality_forget();
    cw_shell_save_commit();
    report("forget");
  }
  CHECK(1);
}

CW_TEST_SUITE("quality_host", { "start", test_start })
