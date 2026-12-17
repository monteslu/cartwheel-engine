/* sky_day: the procedural sky and the day / night cycle. An outdoor
 * scene under a ProceduralSky that drives the sun (direction, colour,
 * energy) and is the background and the image-based environment (the balls
 * range from mirror chrome to rough paint). The run visits fixed times of
 * day, then lets the cycle run:
 *   seg 0   frames   1-30   noon
 *   seg 1   frames  31-60   16:30
 *   seg 2   frames  61-90   18:43, the sun just above the horizon (red light, long shadows)
 *   seg 3   frames  91-120  22:00, night (the sun light off, the night sky)
 *   seg 4   frames 121-     sunrise onward, day_speed 2 hours a second
 *
 * Debug state: sky.seg, sky.minutes (time of day x 60, rounded), sky.elev
 * (sun elevation, centidegrees), sky.light (the driven light's energy x
 * 1000), sky.updates (sky cubes rendered so far: only when the sun moved more
 * than env_update_angle). */
#include <math.h>

#include "cartwheel/debug.h"
#include "cartwheel/environment.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"

static int32_t tick, seg = -1, minutes, elev, light, updates;

static void set_time(float h, float speed) {
  cw_node sky = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Outdoor/Sky");
  cw_node_set(sky, "time_of_day", cw_val_float(h));
  cw_node_set(sky, "day_speed", cw_val_float(speed));
}

static int32_t date, phase, moonlit;
static bool observing;

static void observe(int argc, const char **argv, cw_reply *r) {
  (void)argc;
  (void)argv;
  cw_node sky = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Outdoor/Sky");
  cw_node_set(sky, "astronomical", cw_val_bool(true));
  cw_node_set(sky, "utc_day", cw_val_int(8879));
  cw_node_set(sky, "moon", cw_val_string("../Moon"));
  cw_node_set(sky, "latitude", cw_val_float(51.48));
  cw_node_set(sky, "north", cw_val_float(160));
  cw_node camera = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Outdoor/Camera");
  cw_node_set(camera, "rotation", cw_val_vec3(0.075f, 0, 0));
  cw_node_set(sky, "moon_energy", cw_val_float(0.5));
  set_time(23.8f, 1);
  observing = true;
  cw_reply_printf(r, "ok");
}

static void init(void *u) {
  (void)u;
  cw_debug_command("observe", "observe: cross midnight at Greenwich on April 23, 2024", observe);
  cw_debug_i32("sky.date", &date);
  cw_debug_i32("sky.phase", &phase);
  cw_debug_i32("sky.moonlit", &moonlit);
  cw_debug_i32("sky.seg", &seg);
  cw_debug_i32("sky.minutes", &minutes);
  cw_debug_i32("sky.elev", &elev);
  cw_debug_i32("sky.light", &light);
  cw_debug_i32("sky.updates", &updates);
}

static void fixed_update(void *u, double dt) {
  (void)u;
  (void)dt;
  if (observing) return;
  tick++;
  int s = tick <= 30 ? 0 : tick <= 60 ? 1 : tick <= 90 ? 2 : tick <= 120 ? 3 : 4;
  if (s != seg) {
    seg = s;
    static const float times[] = { 12, 16.5f, 18.72f, 22, 5.2f };
    set_time(times[s], s == 4 ? 2.0f : 0);
  }
}

static void render(void *u, double alpha) {
  (void)u;
  (void)alpha;
  cw_sky_state st;
  cw_sky_get_state(cw_scene_app_tree(), &st);
  minutes = (int32_t)lrintf(st.time_of_day * 60);
  elev = (int32_t)lrintf(st.sun_elevation * 100);
  light = (int32_t)lrintf(st.sun_energy * 1000);
  updates = st.cube_updates;
  date = st.utc_day;
  phase = (int32_t)lrintf(st.moon_illuminated * 100);
  cw_value energy;
  cw_node moon = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Outdoor/Moon");
  moonlit = cw_node_get_prop(moon, "energy", &energy) && energy.f > 0.05 && fabs(energy.f - st.moon_energy) < 1e-5;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  static cw_app_desc base = { .title = "sky_day", .width = 640, .height = 360, .debug = true, .init = init,
                              .fixed_update = fixed_update, .render = render };
  return cw_scene_app("main.cwscene", &base);
}
