/* volume_surface: a surface that reads a 3D texture (cartwheel/surface.h,
 * CW_SURFACE_TEXTURE3D; three.c t3_data3d_texture_new, r187's
 * Data3DTexture sampled with TSL texture3D). No atlas: the box's colour is
 * looked up in a volume by the box's own position.
 *
 * The volume is 8 x 8 x 8 texels holding a ramp on each axis (red along u,
 * green along v, blue along w, each texel its centre's coordinate), so the
 * box's faces show the volume's three gradients. The modules are
 * shaders/volume.mjs (the volume) and shaders/volref.mjs (the same ramp
 * computed without a texture: the test's reference); the program table
 * programs/volume_surface.txt names them.
 *
 * Test switches (cw_test_env, read at tick 2):
 *   VS_MODE=volume|ref|plain   the volume surface (default), the computed reference, or no surface
 *   VS_TYPE=byte|half|float    the volume's texel type (default byte: RGBA8)
 *   VS_LATE=1    the volume starts black and gets its ramp at tick 12 (pixels written, version bumped): the upload
 *                of a changed volume
 *   VS_SHIFT=1   at tick 12 the slices are shifted by half the volume along w (pixels written, version bumped):
 *                tests/volume-surface.mjs's control, which must no longer match the reference
 *
 * Debug state: vs.tick, vs.mode (0 volume, 1 ref, 2 plain), vs.type (0 byte, 1 half, 2 float), vs.skipped (draws
 * three.c skipped), vs.api_ok (the texture calls answer as documented: a 2D texture refused for the volume
 * parameter and a volume for a 2D one), vs.updates (volume uploads asked for after the first). */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/surface.h"

enum { N = 8 };
enum { MODE_VOLUME, MODE_REF, MODE_PLAIN };
static int32_t tick, mode, type, skipped, api_ok, updates;
static bool late, shift;
static t3_texture *volume;

static cw_node node(const char *p) { return cw_node_get(cw_tree_root(cw_scene_app_tree()), p); }

/* IEEE half from a float in [0, 1] (no infinities, NaNs or denormals to care about here) */
static uint16_t to_half(float f) {
  union { float f; uint32_t u; } v = { f };
  uint32_t e = (v.u >> 23) & 0xff, m = v.u & 0x7fffff;
  if (f <= 0) return 0;
  int he = (int)e - 127 + 15;
  if (he <= 0) return 0;
  uint32_t hm = (m + 0x1000) >> 13; /* rounded */
  if (hm == 0x400) hm = 0, he++;
  return (uint16_t)((uint32_t)he << 10 | hm);
}

/* the ramp into the volume's pixels: texel (i, j, k) is ((i + 0.5) / N, (j + 0.5) / N, (k + 0.5) / N, 1), slice k
 * read from slice (k + by) % N; black = all zero */
static void fill(t3_texture *t, int by, bool black) {
  for (int k = 0; k < N; k++)
    for (int j = 0; j < N; j++)
      for (int i = 0; i < N; i++) {
        int ks = (k + by) % N;
        float c[4] = { (i + 0.5f) / N, (j + 0.5f) / N, (ks + 0.5f) / N, 1 };
        size_t at = (size_t)((k * N + j) * N + i);
        for (int q = 0; q < 4; q++) {
          float v = black ? 0 : c[q];
          if (t->type == T3_FLOAT_TYPE) ((float *)(void *)t->pixels)[at * 4 + q] = v;
          else if (t->type == T3_HALF_FLOAT_TYPE) ((uint16_t *)(void *)t->pixels)[at * 4 + q] = to_half(v);
          else t->pixels[at * 4 + q] = (uint8_t)(v * 255 + 0.5f);
        }
      }
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("vs.tick", &tick);
  cw_debug_i32("vs.mode", &mode);
  cw_debug_i32("vs.type", &type);
  cw_debug_i32("vs.skipped", &skipped);
  cw_debug_i32("vs.api_ok", &api_ok);
  cw_debug_i32("vs.updates", &updates);
}

static void fixed(void *u, double dt) {
  (void)u;
  (void)dt;
  tick++;
  if (tick == 12 && volume && (late || shift)) {
    fill(volume, shift ? N / 2 : 0, false);
    volume->version++; /* the next draw uploads it again */
    updates++;
  }
  if (tick != 2) return;
  const char *e = cw_test_env("VS_MODE");
  mode = e && !strcmp(e, "ref") ? MODE_REF : e && !strcmp(e, "plain") ? MODE_PLAIN : MODE_VOLUME;
  e = cw_test_env("VS_TYPE");
  type = e && !strcmp(e, "half") ? 1 : e && !strcmp(e, "float") ? 2 : 0;
  e = cw_test_env("VS_LATE");
  late = e && *e == '1';
  e = cw_test_env("VS_SHIFT");
  shift = e && *e == '1';
  if (mode == MODE_PLAIN) return;
  t3_object *box = cw_node3d_object(node("World/Box"));
  if (mode == MODE_REF) {
    cw_surface_apply_tree(box, "volref");
    float edge = 0.5f / N;
    cw_surface_set_global("volref", "edge", &edge, 1);
    return;
  }
  static const t3_texture_type types[3] = { T3_UNSIGNED_BYTE_TYPE, T3_HALF_FLOAT_TYPE, T3_FLOAT_TYPE };
  volume = t3_data3d_texture_new(N, N, N, NULL, T3_RGBA_FORMAT, types[type]);
  volume->mag_filter = volume->min_filter = T3_LINEAR; /* as the module declares it: filter 'linear', wrap 'clamp' */
  fill(volume, 0, late);
  cw_surface_apply_tree(box, "volume");
  float one = 1;
  cw_surface_set_global("volume", "amount", &one, 1);
  { /* the texture calls: a 2D texture is refused where the module reads a volume, and the other way round */
    t3_texture *flat = t3_texture_new(2, 2, NULL);
    t3_material *m = t3_mesh_standard_material_new(0xffffff);
    bool ok = cw_surface_apply(m, "volume") && !cw_surface_set_texture(m, "volume", "noise", flat) &&
              !cw_surface_set_global_texture("volume", "noise", flat) && cw_surface_set_texture(m, "volume", "noise", volume);
    static const cw_surface_param two_d[] = { { "albedo", CW_SURFACE_TEXTURE } };
    ok = ok && cw_surface_register(&(cw_surface_desc){ .name = "vsflat", .params = two_d, .param_count = 1 }) &&
         cw_surface_apply(m, "vsflat") && !cw_surface_set_texture(m, "vsflat", "albedo", volume) &&
         cw_surface_set_texture(m, "vsflat", "albedo", flat);
    cw_surface_remove(m, "vsflat");
    cw_surface_remove(m, "volume");
    api_ok = ok && m->_refs == 1;
    t3_release(m);
    t3_release(flat);
  }
  cw_surface_set_global_texture("volume", "noise", volume);
}

static void render(void *u, double a) {
  (void)u;
  (void)a;
  cw_render3d_stats rs;
  cw_render3d_get_stats(cw_scene_app_tree(), &rs);
  skipped = rs.skipped;
}

static void shutdown(void *u) {
  (void)u;
  if (volume) t3_release(volume);
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  /* the surfaces: the same names and parameter lists as shaders/<name>.mjs */
  static const cw_surface_param volume_params[] = {
    { "noise", CW_SURFACE_TEXTURE3D },
    { "amount", CW_SURFACE_FLOAT, .value = { 1 } },
  };
  static const cw_surface_param volref_params[] = {
    { "edge", CW_SURFACE_FLOAT },
  };
  cw_surface_register(&(cw_surface_desc){ .name = "volume", .params = volume_params, .param_count = 2 });
  cw_surface_register(&(cw_surface_desc){ .name = "volref", .params = volref_params, .param_count = 1 });
  static cw_app_desc base = { .title = "volume_surface", .width = 640, .height = 480, .debug = true, .init = init,
                              .fixed_update = fixed, .render = render, .shutdown = shutdown };
  return cw_scene_app("main.cwscene", &base);
}
