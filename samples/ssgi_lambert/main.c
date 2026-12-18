/* ssgi_lambert: screen-space bounce light and AO (cw_post_settings.ssgi) on a world of Lambert materials that carry
 * their own baked light, below the Ultra preset. A room open at the front, no real-time light at all: the floor, the
 * back wall, the ceiling and a block on the floor are grey MeshLambertMaterials lit by a light map; the left wall is
 * red by its vertex colours and glows red by its emissive; the right wall is green by its vertex colours and glows
 * green through a surface of the game's own (shaders/bakedlight.mjs) that writes its baked light as emissive. A
 * Standard ball stands beside the block. The PostProcess turns SSGI on and keeps it down to the Medium preset
 * (ssgi_presets = FROM_MEDIUM), so on Medium the ball grounds itself in AO on the Lambert floor, the crease along the
 * back wall darkens, and the ceiling turns red by the red wall and green by the green one (tests/ssgi-lambert.mjs).
 *
 * SSGI_STANDARD=1 builds the same room of MeshStandardMaterials (roughness 1, metalness 0; their light map the same)
 * for the check that Standard materials draw the same G-buffer as before.
 *
 * Debug state: ssgi.tick, ssgi.ran (the ssgi pass ran in the last frame), ssgi.ms (its GPU ms, 16-frame average,
 * natively with CW_GPU_TIMERS=1; reported, never compared), ssgi.frame_ms (every pass). */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/surface.h"
#include "three.h"

static int32_t tick, ran;
static float ms_ssgi = -1, ms_frame = -1;
static bool standard;

static cw_node node(const char *p) { return cw_node_get(cw_tree_root(cw_scene_app_tree()), p); }

static t3_texture *light_map(void) {
  static t3_texture *t;
  if (!t) {
    /* a soft gradient, brighter at one corner: baked light is rarely flat */
    uint8_t px[4 * 4 * 4];
    for (int y = 0; y < 4; y++)
      for (int x = 0; x < 4; x++) {
        uint8_t v = (uint8_t)(150 + 25 * (x + y) / 2);
        uint8_t *p = px + (y * 4 + x) * 4;
        p[0] = p[1] = p[2] = v, p[3] = 255;
      }
    t = t3_data_texture_new(4, 4, px);
    t->color_space = T3_SRGB_COLOR_SPACE;
    t->version++;
  }
  return t;
}

static t3_material *material(uint32_t colour) {
  t3_material *m = standard ? t3_mesh_standard_material_new(colour) : t3_mesh_lambert_material_new(colour);
  if (standard) m->roughness = 1, m->metalness = 0;
  return m;
}

/* a box with every vertex one colour (vertex colours, the material white) */
static t3_mesh *box(float w, float h, float d, float x, float y, float z, t3_material *m, const float *vcol) {
  t3_geometry *g = t3_box_geometry_new(w, h, d, 1, 1, 1);
  if (vcol) {
    int n = g->attributes[T3_ATTR_POSITION]->count;
    float *c = malloc(sizeof(float) * 3 * (size_t)n);
    for (int i = 0; i < n; i++) memcpy(c + 3 * i, vcol, sizeof(float) * 3);
    t3_geometry_set_attribute(g, T3_ATTR_COLOR, t3_attribute_new(T3_FLOAT32, c, n, 3));
    free(c);
    m->vertex_colors = true;
  }
  t3_mesh *mesh = t3_mesh_new(g, m);
  t3_object_set_position(mesh, x, y, z);
  return mesh;
}

static t3_material *baked(uint32_t colour) {
  t3_material *m = material(colour);
  t3_material_set_texture(m, T3_LIGHT_MAP, light_map());
  m->light_map_intensity = 3;
  return m;
}

static void build(void) {
  t3_object *world = cw_node3d_object(node("Room/World"));
  static const cw_surface_param light[] = { { "light", CW_SURFACE_COLOR, .value = { 0, 0, 0, 1 } } };
  cw_surface_register(&(cw_surface_desc){ .name = "bakedlight", .params = light, .param_count = 1 });
  t3_object_add(world, box(8.4f, 0.2f, 8.4f, 0, -0.1f, 0, baked(0xb4b4b4), NULL));    /* floor */
  t3_object_add(world, box(8.4f, 0.2f, 8.4f, 0, 4.1f, 0, baked(0xb4b4b4), NULL));     /* ceiling */
  t3_object_add(world, box(8.4f, 4, 0.2f, 0, 2, -4.1f, baked(0xa0a0a0), NULL));       /* back wall */
  t3_object_add(world, box(1.4f, 1.4f, 1.4f, -0.6f, 0.7f, -1.2f, baked(0xa8a8a8), NULL)); /* the block */
  /* the red wall: red by its vertex colours, its baked light the emissive */
  t3_material *red = material(0xffffff);
  red->emissive = (t3_color){ 0.55f, 0.04f, 0.03f };
  t3_object_add(world, box(0.2f, 4, 8.4f, -4.1f, 2, 0, red, (const float[3]){ 0.85f, 0.08f, 0.06f }));
  /* the green wall: green by its vertex colours, its baked light written as emissive by the game's surface */
  t3_material *green = material(0xffffff);
  cw_surface_apply(green, "bakedlight");
  cw_surface_set(green, "bakedlight", "light", (const float[4]){ 0.04f, 0.5f, 0.05f, 1 }, 4);
  t3_object_add(world, box(0.2f, 4, 8.4f, 4.1f, 2, 0, green, (const float[3]){ 0.08f, 0.8f, 0.1f }));
  /* a Standard ball, lit by its light map too */
  t3_material *ball = t3_mesh_standard_material_new(0xc8c8c8);
  ball->roughness = 0.7f, ball->metalness = 0;
  t3_material_set_texture(ball, T3_LIGHT_MAP, light_map());
  ball->light_map_intensity = 3;
  t3_mesh *b = t3_mesh_new(t3_sphere_geometry_new(0.6f, 32, 16), ball);
  t3_object_set_position(b, 1.6f, 0.6f, -0.6f);
  t3_object_add(world, b);
}

static void init(void *u) {
  (void)u;
  const char *e = getenv("SSGI_STANDARD"); /* (natively: the scene is built in init, before any cart host's env) */
  standard = e && atoi(e);
  build();
  cw_debug_i32("ssgi.tick", &tick);
  cw_debug_i32("ssgi.ran", &ran);
  cw_debug_f32("ssgi.ms", &ms_ssgi);
  cw_debug_f32("ssgi.frame_ms", &ms_frame);
}

static void fixed_update(void *u, double dt) {
  (void)u;
  (void)dt;
  tick++;
  /* One pixel of foreground between the half-resolution depth taps.
   * At 1080p and 70 degrees, one pixel at unit depth spans 0.001297. */
  if (tick == 2 && cw_test_env("SSGI_THIN")) {
    t3_object *world = cw_node3d_object(node("Room/World"));
    t3_object_add(world, box(0.001f, 1, 0.001f, 0.001945f, 2, 2.9f, baked(0x5050ff), NULL));
  }
}

static void render(void *u, double alpha) {
  (void)u;
  (void)alpha;
  cw_pipeline *p = cw_pipeline_of(cw_scene_app_tree());
  const cw_pass_stat *st;
  int n = cw_pipeline_pass_stats(p, &st);
  float total = 0;
  bool timed = false;
  ran = 0;
  for (int i = 0; i < n; i++) {
    if (!strcmp(st[i].name, "ssgi")) ran = st[i].ran, ms_ssgi = st[i].ran ? st[i].gpu_ms_avg : 0;
    if (st[i].ran && st[i].gpu_ms_avg >= 0) total += st[i].gpu_ms_avg, timed = true;
  }
  ms_frame = timed ? total : -1;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  static cw_app_desc base = { .title = "ssgi_lambert", .width = 640, .height = 360, .debug = true, .init = init,
                              .fixed_update = fixed_update, .render = render };
  return cw_scene_app("main.cwscene", &base);
}
