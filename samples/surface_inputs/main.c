/* surface_inputs: what a surface of the game's own (cartwheel/surface.h) can read besides its parameters, on a
 * Lambert material that carries its own baked light (vertex colours and a light map, as a baked world does):
 *
 *   attribute('heat', 'float')   a geometry attribute of the game's own, by name (t3_geometry_set_named_attribute):
 *                                no data smuggled through uv, uv1 or a light map
 *   cameraPosition               the camera's place in the world, as Standard and Physical programs have it
 *
 * The ground is a 6 x 6 metre grid whose 'heat' runs 0 at its left edge to 1 at its right; the "heatmix" surface
 * (shaders/heatmix.mjs) makes it glow blue to red by heat while the camera is on the +x side of the world, and green
 * where it is not. No light: the glow (the surface's emissive) is the picture.
 *
 * Test switches (cw_test_env, read when first seen, from frame 2): SI_CAMERA_X=<x> moves the camera to that x (the
 * test's control: -2 turns the ground green), SI_ATTR=<name> names the geometry's attribute otherwise (the control:
 * the program finds no 'heat' and its draw is skipped).
 *
 * Debug state: si.ready (the ground is in the scene), si.skipped (draws the renderer refused), si.draws. */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/surface.h"
#include "cartwheel/skin_shading.h"

#define N 16 /* grid cells a side */
static int32_t ready, skipped, draws;

static cw_node node(const char *p) { return cw_node_get(cw_tree_root(cw_scene_app_tree()), p); }

/* SI_LAYER=0 leaves the blue base visible, 1 paints the right half red, 2 adds a slope. */
static t3_material *layered(int mode) {
  t3_light *sun = t3_directional_light_new(0xffffff, 3.0f);
  t3_object_set_position(sun, -5, 4, 1);
  t3_object_add(cw_node3d_object(node("World")), sun);
  t3_release(sun);
  t3_material *m = t3_mesh_standard_material_new(0x2040ee);
  cw_surface_apply(m, "cwlayers");
  cw_surface_set_float(m, "cwlayers", "amount", mode ? 1 : 0);
  cw_surface_set_float(m, "cwlayers", "strength", mode >= 2 ? 1 : 0);
  cw_surface_set(m, "cwlayers", "tint", (float[]){ 0.9f, 0.04f, 0.02f, 1 }, 4);
  if (mode >= 9) {
    /* Ten repeats across a top-down view. Isolate albedo and detail so
     * the repeat test catches a missing offset on either sampler. */
    static uint8_t pixels[16 * 16 * 4];
    unsigned seed = 71;
    bool detail_only = mode >= 11;
    for (int i = 0; i < 16 * 16; i++) {
      seed = seed * 1664525u + 1013904223u;
      uint8_t v = (uint8_t)(seed >> 24);
      pixels[4*i] = detail_only ? 48 + (v >> 1) : v;
      pixels[4*i+1] = detail_only ? 128 : v;
      pixels[4*i+2] = pixels[4*i+3] = 255;
    }
    t3_texture *tile = t3_data_texture_new(16, 16, pixels);
    tile->wrap_s = tile->wrap_t = T3_REPEAT;
    tile->mag_filter = T3_LINEAR;
    tile->min_filter = T3_LINEAR_MIPMAP_LINEAR;
    tile->generate_mipmaps = true;
    if (!detail_only) tile->color_space = T3_SRGB_COLOR_SPACE;
    cw_surface_set_texture(m, "cwlayers", detail_only ? "detail" : "albedo", tile);
    cw_surface_set(m, "cwlayers", "tint", (float[]){ 0.68f, 0.35f, 0.14f, 1 }, 4);
    cw_surface_set(m, "cwlayers", detail_only ? "detailScale" : "scale", (float[]){ 10, 10 }, 2);
    if (mode == 10 || mode == 12) cw_surface_set_float(m, "cwlayers", "variation", 12);
    t3_release(tile);
    return m;
  }
  if (mode >= 4) {
    /* A red square recessed behind a raised lip on its +X side. At +X
     * only the nearer wall should be seen. From -X the square is visible. */
    static uint8_t pixels[128 * 128 * 4];
    for (int y = 0; y < 128; y++) for (int x = 0; x < 128; x++) {
      uint8_t *pixel = &pixels[(y * 128 + x) * 4];
      pixel[0] = x >= 60 && x < 68 && y >= 60 && y < 68 ? 255 : 0;
      pixel[1] = pixel[2] = 255;
      pixel[3] = mode == 8 ? 128 : mode == 6 && x >= 70 && x < 76 ? 255 : 0;
    }
    t3_texture *height = t3_data_texture_new(128, 128, pixels);
    cw_surface_set_texture(m, "cwlayers", "mask", height);
    cw_surface_set_float(m, "cwlayers", "depth", mode == 4 ? 0 : 0.8f);
    if (mode == 8) cw_surface_set_float(m, "cwlayers", "steps", 1);
    if (mode == 7) cw_surface_set_float(m, "cwlayers", "fadeDistance", 2);
    t3_release(height);
    return m;
  }
  static const uint8_t ramp[] = { 0,255,255,255, 0,255,255,255, 255,255,255,255, 255,255,255,255 };
  static const uint8_t slope[] = { 185,128,241,255 };
  t3_texture *mask = t3_data_texture_new(4, 1, ramp), *detail = t3_data_texture_new(1, 1, slope);
  cw_surface_set_texture(m, "cwlayers", "mask", mask);
  if (mode != 3) cw_surface_set_texture(m, "cwlayers", "detail", detail);
  t3_release(mask);
  t3_release(detail);
  return m;
}

static void build(void) {
  const char *attr = cw_test_env("SI_ATTR");
  const char *cx = cw_test_env("SI_CAMERA_X");
  cw_node cam = node("World/Camera");
  cw_node3d_set_position(cam, (t3_vec3){ cx ? (float)atof(cx) : 1, 4, 6 });
  cw_node3d_look_at(cam, (t3_vec3){ 0, 0, 0 }, (t3_vec3){ 0, 1, 0 });
  t3_geometry *g = t3_plane_geometry_new(6, 6, N, N);
  t3_attribute *pos = g->attributes[T3_ATTR_POSITION];
  int n = pos->count;
  float *heat = malloc(sizeof(float) * (size_t)n), *col = malloc(sizeof(float) * 3 * (size_t)n);
  for (int i = 0; i < n; i++) {
    heat[i] = (t3_attribute_f32(pos)[i * 3] + 3.0f) / 6.0f;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = 1.0f;
  }
  t3_attribute *a = t3_attribute_new(T3_FLOAT32, heat, n, 1);
  t3_geometry_set_named_attribute(g, attr ? attr : "heat", a);
  t3_release(a);
  a = t3_attribute_new(T3_FLOAT32, col, n, 3);
  t3_geometry_set_attribute(g, T3_ATTR_COLOR, a);
  t3_release(a);
  free(heat), free(col);
  const char *layer = cw_test_env("SI_LAYER");
  t3_material *m;
  const char *thickness = cw_test_env("SI_THICKNESS");
  const char *fiber = cw_test_env("SI_FIBER");
  const char *hair = cw_test_env("SI_HAIR");
  if (hair) {
    t3_light *sun = t3_directional_light_new(0xffffff, 3);
    t3_object_set_position(sun, -1, 4, -6);
    t3_object_add(cw_node3d_object(node("World")), sun);
    t3_release(sun);
    int mode = atoi(hair);
    m = t3_mesh_physical_material_new(0x87462a);
    m->roughness = 0.55f;
    cw_surface_apply(m, "cwhair");
    cw_surface_set(m, "cwhair", "width", (float[]){ 0.022f, 0.035f }, 2);
    cw_surface_set(m, "cwhair", "shift", (float[]){ -0.07f, 0.08f }, 2);
    if (mode == 0 || mode == 2) cw_surface_set(m, "cwhair", "glint", (float[4]){ 0 }, 4);
    if (mode == 0 || mode == 1) cw_surface_set(m, "cwhair", "scatter", (float[4]){ 0 }, 4);
    if (mode == 4) cw_surface_set_float(m, "cwhair", "angle", 1.5707963f);
  } else if (fiber) {
    t3_light *sun = t3_directional_light_new(0xffffff, 3);
    t3_object_set_position(sun, -4, 5, 2);
    t3_object_add(cw_node3d_object(node("World")), sun);
    t3_release(sun);
    int mode = atoi(fiber);
    m = t3_mesh_physical_material_new(0x9c1e32);
    m->roughness = 0.48f;
    if (mode == 3) {
      m->sheen = 1;
      m->sheen_color = (t3_color){ 1, 1, 1 };
      m->sheen_roughness = 1;
      m->anisotropy = 1;
    }
    cw_surface_apply(m, "cwfiber");
    cw_surface_set_float(m, "cwfiber", "nap", 1);
    cw_surface_set_float(m, "cwfiber", "angle", mode == 1 ? 3.14159265f : 0);
    if (mode == 2) {
      static const uint8_t directions[] = { 255,128,255,255, 0,128,255,255 };
      t3_texture *map = t3_data_texture_new(2, 1, directions);
      cw_surface_set_texture(m, "cwfiber", "fibers", map);
      cw_surface_set_float(m, "cwfiber", "flow", 1);
      t3_release(map);
    }
  } else if (thickness) {
    t3_light *back = t3_directional_light_new(0xffffff, 4);
    t3_object_set_position(back, -1, -4, -6);
    t3_object_add(cw_node3d_object(node("World")), back);
    t3_release(back);
    m = t3_mesh_standard_material_new(0xffffff);
    cw_skin_shading_desc d = cw_skin_shading_default();
    d.scatter = (t3_color){ 1, 1, 1 };
    d.wrap = 0;
    d.translucency = 1;
    d.thickness_mm = (float)atof(thickness);
    if (cw_test_env("SI_NEUTRAL")) d.radius_mm = (t3_color){ 1, 1, 1 };
    cw_skin_shading_apply(m, &d);
  } else if (layer) {
    if (atoi(layer) >= 9) {
      cw_node3d_set_position(cam, (t3_vec3){ cx ? (float)atof(cx) : 0, cw_test_env("SI_WIDE") ? 13.856406f : 6.928203f, 0 });
      cw_node3d_set_rotation(cam, (t3_vec3){ -1.5707963f, 0, 0 });
    }
    m = layered(atoi(layer));
  } else {
    /* Lambert with vertex colours and a light map of nothing: a baked world's material */
    m = t3_mesh_lambert_material_new(0xffffff);
    m->vertex_colors = true;
    m->emissive = (t3_color){ 1, 1, 1 };
    static const uint8_t black[4] = { 0, 0, 0, 255 };
    m->light_map = t3_data_texture_new(1, 1, black);
    cw_surface_apply(m, "heatmix");
  }
  t3_mesh *mesh = t3_mesh_new(g, m);
  t3_object_set_rotation(&mesh->base, -1.5707963f, 0, 0); /* the plane faces +y */
  t3_object_add(cw_node3d_object(node("World")), &mesh->base);
  t3_release(mesh);
  ready = 1;
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("si.ready", &ready);
  cw_debug_i32("si.skipped", &skipped);
  cw_debug_i32("si.draws", &draws);
}

static void fixed(void *u, double dt) {
  (void)u, (void)dt;
  if (!ready && cw_frame_index() >= 2) build();
  if (ready && cw_test_env("SI_PAN")) {
    float x = 0.075f * (float)(cw_frame_index() - 2);
    cw_node3d_set_position(node("World/Camera"), (t3_vec3){ x < 0.6f ? x : 0.6f, 6.928203f, 0 });
  }
}

static void render(void *u, double a) {
  (void)u, (void)a;
  cw_render3d_stats rs;
  cw_render3d_get_stats(cw_scene_app_tree(), &rs);
  skipped = rs.skipped;
  draws = rs.draw_calls;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static const cw_surface_param heatmix[] = { { "gain", CW_SURFACE_FLOAT, .value = { 1 } } };
  cw_surface_register(&(cw_surface_desc){ .name = "heatmix", .params = heatmix, .param_count = 1 });
  static cw_app_desc base = { .title = "surface_inputs", .width = 640, .height = 360, .debug = true, .init = init,
                              .fixed_update = fixed, .render = render };
  return cw_scene_app("main.cwscene", &base);
}
