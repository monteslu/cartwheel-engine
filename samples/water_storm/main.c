/* water_storm: a chase camera low over a storm sea. Four steep Gerstner waves summing to 5.1 m (78, 51, 19 and 8 m
 * long), an overcast sky painted on a dome around the camera (the ProceduralSky lights the scene but draws no
 * background, so whatever the planar reflection does not draw is the dark clear colour), and a camera 2.6 m over the
 * water 7 m behind a point running 36 m/s across the swell, looking 40 m ahead at the water there: it climbs and
 * drops with the crests, and the view's axis meets crests and troughs in turn.
 *
 * Test switches: STORM_SPEED (m/s), STORM_OVER (the camera's height over the water, m), STORM_AHEAD (how far ahead it
 * looks, m). The gate's run is the default: of the settings tried, the one whose old reflection strobes the most (6
 * flashes in a second over a sixth of the picture, on GL and WebGPU) while the fixed one stays at 2.
 *
 * The planar reflection is mirrored about the drawn surface where the view looks (water.c refl_h), and each pixel
 * reads it moved by its own height over that. On this sea a trough far under that height (or a crest seen over the
 * horizon) once read over the target's horizon, into what lies under the mirror plane: clipped, the clear colour, and
 * patches of the far water went dark and back from frame to frame (the tests/water-storm-flash.mjs gate; its control
 * CW_TEST_WATER_REFL_HORIZON=0 is that read).
 *
 * WATER_STORM_SCENE=calm: a calm day on a swell of the same size instead (66, 43, 15 and 7 m waves summing to 3.4 m,
 * glassy: swell_reflect 0.35, little distortion, the dome dimmed to 0.6), the camera 1.8 m over the water at 20 m/s,
 * and 24 bright yellow boards 12 x 8 m standing on the water every 15 m from 40 m ahead, 12 to 30 m to either side:
 * their reflections (STORM_BOARDS_AT, _SIDE, _N, _GAP, STORM_DOME, STORM_SWELL_REFLECT tune it). As the mirror height jumped from frame to frame there, the boards'
 * reflections came and went as streaks over the water (the same gate, its calm run).
 *
 * Debug state: storm.tick, storm.refl (the reflection target's width and height: 0 0 when none is drawn), storm.cam
 * (the camera's height over the water under it, m). */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/water.h"

static uint32_t tick;
static int32_t refl[2];
static float cam_over;
static cw_node water, camera, dome_n;
static t3_mesh *dome_mesh;
static float speed = 36, over = 2.6f, ahead = 40;
static int scene_set; /* the scene's mode applied (from the environment, on the first frame) */

/* WATER_STORM_SCENE=calm: the calm sea and its boards */
static void calm_scene(void) {
  cw_node root = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Root");
  static const float wv[4][4] = { { 12, 66, 1.9f, 0.72f }, { 340, 43, 1.15f, 0.7f }, { 40, 15, 0.26f, 0.7f }, { 300, 7, 0.07f, 0.5f } };
  static const char *const names[4] = { "wave0", "wave1", "wave2", "wave3" };
  for (int i = 0; i < 4; i++) cw_node_set(water, names[i], (cw_value){ .type = CW_T_VEC4, .v = { wv[i][0], wv[i][1], wv[i][2], wv[i][3] } });
  cw_node_set(water, "color", cw_val_color(0.93f, 0.99f, 0.98f, 1));
  cw_node_set(water, "distortion", cw_val_float(0.0125f));
  { const char *sr = getenv("STORM_SWELL_REFLECT"); cw_node_set(water, "swell_reflect", cw_val_float(sr ? atof(sr) : 0.35)); }
  cw_node_set(water, "detail", cw_val_float(0.4f));
  cw_node_set(water, "crest_foam", cw_val_float(0.3f));
  speed = 20;
  if (!getenv("STORM_OVER")) over = 1.8f;
  {
    const char *dk = getenv("STORM_DOME");
    float k = dk ? (float)atof(dk) : 0.6f;
    t3_material *dm = dome_mesh ? dome_mesh->materials[0] : NULL;
    if (dm) dm->color = (t3_color){ k, k, k * 1.05f }, dm->version++;
  }
  const float hx = cosf(0.35f), hz = -sinf(0.35f);
  const char *bn = getenv("STORM_BOARDS_N"), *bg = getenv("STORM_BOARDS_GAP");
  int nb = bn ? atoi(bn) : 24;
  float gap = bg ? (float)atof(bg) : 15.0f;
  if (nb > 32) nb = 32;
  for (int i = 0; i < nb; i++) {
    char nm[16];
    snprintf(nm, sizeof nm, "Board%d", i);
    cw_node b = cw_node_new("MeshInstance3D", nm);
    cw_node_add_child(root, b);
    cw_node_set(b, "size", cw_val_vec3(12, 8, 1));
    cw_node_set(b, "color", cw_val_color(1.0f, 0.86f, 0.25f, 1));
    const char *ba = getenv("STORM_BOARDS_AT"), *bs = getenv("STORM_BOARDS_SIDE");
    float along = (ba ? (float)atof(ba) : 40.0f) + gap * (float)i, side = (i & 1 ? 1.0f : -1.0f) * ((bs ? (float)atof(bs) : 12.0f) + 9.0f * (float)(i % 3));
    float x = hx * along - hz * side, z = hz * along + hx * side;
    cw_node3d_set_position(b, (t3_vec3){ x, 3.0f, z });
    cw_node3d_look_at(b, (t3_vec3){ x - hx, 3.0f, z - hz }, (t3_vec3){ 0, 1, 0 });
  }
}

/* the sky: a dome of radius 5000 around the camera, light at the horizon and darker overhead (vertex colours on an
 * unlit material), drawn first and behind everything; in the reflection too */
static t3_object *sky_dome(void) {
  t3_geometry *g = t3_sphere_geometry_new(5000, 48, 24);
  const t3_attribute *pos = g->attributes[T3_ATTR_POSITION];
  const float *pa = (const float *)pos->array;
  int n = pos->count;
  float *col = malloc((size_t)n * 12);
  for (int i = 0; i < n; i++) {
    float y = pa[i * 3 + 1] / 5000.0f;
    float up = y < 0 ? 0 : y;
    float k = 0.86f - 0.42f * sqrtf(up); /* overcast: the horizon brightest */
    col[i * 3] = k * 0.93f, col[i * 3 + 1] = k * 0.97f, col[i * 3 + 2] = k * 1.04f;
  }
  t3_attribute *a = t3_attribute_new(T3_FLOAT32, col, n, 3);
  t3_geometry_set_attribute(g, T3_ATTR_COLOR, a);
  t3_release(a);
  free(col);
  /* seen from inside: the triangles turned round, so the front side faces in (the samples' table has basic+vcol) */
  t3_attribute *ix = g->index;
  if (ix && ix->type == T3_UINT32) {
    uint32_t *t = (uint32_t *)ix->array;
    for (int i = 0; i + 2 < ix->count; i += 3) { uint32_t k = t[i + 1]; t[i + 1] = t[i + 2], t[i + 2] = k; }
  } else if (ix && ix->type == T3_UINT16) {
    uint16_t *t = (uint16_t *)ix->array;
    for (int i = 0; i + 2 < ix->count; i += 3) { uint16_t k = t[i + 1]; t[i + 1] = t[i + 2], t[i + 2] = k; }
  }
  t3_material *m = t3_mesh_basic_material_new(0xffffff);
  m->vertex_colors = true;
  m->depth_write = false;
  m->fog = false;
  t3_mesh *mesh = t3_mesh_new(g, m);
  t3_release(g), t3_release(m);
  mesh->base.frustum_culled = false;
  mesh->base.render_order = -100;
  dome_mesh = mesh;
  return &mesh->base;
}

static void init(void *u) {
  (void)u;
  cw_node root = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Root");
  water = cw_node_get(root, "Water"), camera = cw_node_get(root, "Camera");
  dome_n = cw_node_new("Node3D", "SkyDome");
  cw_node_add_child(root, dome_n);
  t3_object *d = sky_dome();
  cw_node3d_set_object(dome_n, d);
  t3_release(d);
  cw_debug_u32("storm.tick", &tick);
  cw_debug_field("storm.refl", refl, CW_DBG_I32, 2);
  cw_debug_f32("storm.cam", &cam_over);
}

static void fixed(void *u, double dt) {
  (void)u, (void)dt;
  tick++;
}

static void render(void *u, double alpha) {
  (void)u;
  /* (read here: on a cart a test's environment arrives with frame 1, after init) */
  if (getenv("STORM_SPEED")) speed = (float)atof(getenv("STORM_SPEED"));
  if (getenv("STORM_OVER")) over = (float)atof(getenv("STORM_OVER"));
  if (getenv("STORM_AHEAD")) ahead = (float)atof(getenv("STORM_AHEAD"));
  cw_tree *t = cw_scene_app_tree();
  if (!scene_set && cw_tree_tick(t) >= 1) {
    const char *sc = getenv("WATER_STORM_SCENE");
    if (sc && !strcmp(sc, "calm")) calm_scene();
    scene_set = 1;
  }
  double time = ((double)cw_tree_tick(t) - 1.0 + alpha) * cw_fixed_dt();
  if (time < 0) time = 0;
  double wt = cw_water_time(water) - (1.0 - alpha) * cw_fixed_dt();
  /* the point the camera chases, on a heading 20 degrees off the swell's */
  const float hx = cosf(0.35f), hz = -sinf(0.35f), v = speed;
  float px = hx * v * (float)time, pz = hz * v * (float)time;
  float cx = px - hx * 7, cz = pz - hz * 7;
  float ch = cw_water_height_at(water, cx, cz, wt), ph = cw_water_height_at(water, px, pz, wt);
  float cy = (ch > ph ? ch : ph) + over;
  float lx = px + hx * ahead, lz = pz + hz * ahead;
  float ly = cw_water_height_at(water, lx, lz, wt) + 0.5f;
  cw_node3d_set_position(camera, (t3_vec3){ cx, cy, cz });
  cw_node3d_look_at(camera, (t3_vec3){ lx, ly, lz }, (t3_vec3){ 0, 1, 0 });
  cw_node3d_set_position(dome_n, (t3_vec3){ cx, cy, cz });
  cam_over = cy - ch;
  cw_water_stats s;
  cw_water_get_stats(t, &s);
  refl[0] = s.reflection_w, refl[1] = s.reflection_h;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "water_storm", .width = 1280, .height = 720, .debug = true, .init = init, .fixed_update = fixed, .render = render };
  return cw_scene_app("main.cwscene", &base);
}
