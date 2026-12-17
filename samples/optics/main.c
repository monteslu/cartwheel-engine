/* Three film thicknesses over three panes of amber glass. The white
 * lightbox and dark stripe show absorption and refraction separately. */
#include <stdlib.h>
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/surface.h"

static int32_t ticks;
static void init(void *user) {
  (void)user;
  cw_debug_i32("optics.tick", &ticks);
}

static void fixed(void *user, double dt) {
  (void)user;
  (void)dt;
  if (++ticks != 3) return;
  cw_node root = cw_tree_root(cw_scene_app_tree());
  cw_node film = cw_node_get(root, "Bench/Film1"), glass = cw_node_get(root, "Bench/Glass1");
  const char *nm = cw_test_env("OPTICS_FILM"), *depth = cw_test_env("OPTICS_DEPTH"), *distance = cw_test_env("OPTICS_DISTANCE");
  const char *map = cw_test_env("OPTICS_MAP");
  if (map) {
    /* A thin half and a full-depth half. Mask alpha carries data, not opacity. */
    static const uint8_t pixels[] = { 255,128,255,128, 255,255,255,255 };
    t3_texture *tex = t3_data_texture_new(2, 1, pixels);
    cw_surface_set_global_texture("cwoptics", "mask", tex);
    t3_release(tex);
    cw_node_set(cw_node_get(root, "Bench/Film1/Coating"), "amount", cw_val_float((float)atof(map)));
    cw_node_set(cw_node_get(root, "Bench/Glass1/Volume"), "amount", cw_val_float((float)atof(map)));
  }
  if (nm) cw_node_set(film, "iridescence_thickness", cw_val_float((float)atof(nm)));
  if (depth) cw_node_set(glass, "thickness", cw_val_float((float)atof(depth)));
  if (distance) cw_node_set(glass, "attenuation_distance", cw_val_float((float)atof(distance)));
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  static cw_app_desc app = { .title = "optics", .width = 960, .height = 540, .debug = true,
                             .init = init, .fixed_update = fixed };
  return cw_scene_app("main.cwscene", &app);
}
