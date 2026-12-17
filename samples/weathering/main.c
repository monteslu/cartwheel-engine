/* A single painted slab. Rubbed edges, dirt in a crack and a shallow
 * depression use separate channels of one linear texture. */
#include <math.h>
#include <stdlib.h>
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/surface.h"

static int32_t ticks;
static void init(void *user) {
  (void)user;
  cw_debug_i32("weather.tick", &ticks);
}

static void paint(void) {
  static uint8_t mask[128][256][4], grain[64][64][4];
  uint32_t seed = 17;
  for (int y = 0; y < 128; y++) for (int x = 0; x < 256; x++) {
    seed = seed * 1664525u + 1013904223u;
    float noise = (seed >> 24) / 255.f;
    float u = (x - 128) / 128.f, v = (y - 64) / 64.f;
    float edge = fmaxf(fabsf(u), fabsf(v));
    float crack = fabsf(u + 0.48f + 0.06f * sinf(7 * v) + v * 0.19f);
    uint8_t *p = mask[y][x];
    p[0] = edge > 0.86f + noise * 0.11f ? 255 : 0;
    p[1] = crack < 0.035f + noise * 0.08f ? 255 : 0;
    p[2] = (uint8_t)fminf(255, 30 + 450 * u*u + 190 * v*v + 24 * sinf(9*u+v) + noise*15);
    p[3] = 210;
    if (x < 64 && y < 64) {
      uint8_t *g = grain[y][x];
      g[0] = g[1] = g[2] = (uint8_t)(120 + 132 * noise);
      g[3] = 255;
    }
  }
  t3_texture *a = t3_data_texture_new(256, 128, &mask[0][0][0]);
  t3_texture *b = t3_data_texture_new(64, 64, &grain[0][0][0]);
  a->mag_filter = a->min_filter = T3_LINEAR;
  b->wrap_s = b->wrap_t = T3_REPEAT;
  b->color_space = T3_SRGB_COLOR_SPACE;
  b->mag_filter = T3_LINEAR;
  b->min_filter = T3_LINEAR_MIPMAP_LINEAR;
  b->generate_mipmaps = true;
  cw_surface_set_global_texture("cwweather", "mask", a);
  cw_surface_set_global_texture("cwweather", "grain", b);
  t3_release(a);
  t3_release(b);
}

static void fixed(void *user, double dt) {
  (void)user;
  (void)dt;
  if (++ticks < 3) return;
  cw_node root = cw_tree_root(cw_scene_app_tree());
  cw_node finish = cw_node_get(root, "Bench/Slab/Finish");
  if (ticks == 3) {
    paint();
    const char *keys[] = { "variation", "scatter", "wear", "dirt", "pools" };
    const char *vars[] = { "WE_VARIATION", "WE_SCATTER", "WE_WEAR", "WE_DIRT", "WE_POOLS" };
    for (int i = 0; i < 5; i++) {
      const char *v = cw_test_env(vars[i]);
      if (v) cw_node_set(finish, keys[i], cw_val_float((float)atof(v)));
    }
    const char *zoom = cw_test_env("WE_HEIGHT");
    if (zoom) cw_node_set(cw_node_get(root, "Bench/Camera"), "position", cw_val_vec3(0, (float)atof(zoom), 0));
  }
  const char *rain = cw_test_env("WE_RAIN");
  cw_node_set(finish, "rain", cw_val_float(rain ? (float)atof(rain) : 0.5f - 0.5f * cosf(ticks * 0.035f)));
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  static cw_app_desc app = { .title = "weathering", .width = 960, .height = 540, .debug = true,
                             .init = init, .fixed_update = fixed };
  return cw_scene_app("main.cwscene", &app);
}
