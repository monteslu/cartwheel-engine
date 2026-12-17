/* cartwheel/terrain.h unit suite:
 *   height-exact     cw_terrain_height_at equals a downward cw_world3d ray
 *                    cast against the terrain's height fields at 10 000
 *                    random points, bit for bit, and the triangles' own
 *                    height to a millimetre;
 *   cdlod            from several cameras, neighbouring patches differ by
 *                    one level at most, a finer patch is fully morphed
 *                    where it meets a coarser one and the coarser one is
 *                    not morphing there (the shader's formula, run here):
 *                    no cracks; the selection covers the terrain exactly
 *                    once;
 *   physics          balls rolling down generated terrain give the same
 *                    bits with one step worker and with all of them;
 *   vehicle          a cw_vehicle3d car on the terrain settles on four
 *                    wheels and drives up a slope; a cw_mover3d walks on it;
 *   scatter          placement is the same for the same seed, differs for
 *                    another, respects density, slope and layers;
 *   import / control Terrain3D control words round trip; a 16-bit PNG and the
 *                    same heights as .r16 import exactly; a splat image picks
 *                    the two heaviest layers; a control PNG gives its words;
 *   scene file       a Terrain3D with a TerrainScatter3D child from .cwscene
 *                    text: imported heights, physics in the tree's world,
 *                    the scatter layer, the properties saved back, and the
 *                    layer gone with its node;
 *   density map late a density_map the game writes in its init (after the
 *                    scene is ready) and one set from code the same tick:
 *                    cw_terrain_of applies them at once, so the instances
 *                    read that tick follow the map (none on its black half);
 *                    the control (the old lazy sync) must still read the
 *                    layer without the map.
 * Every result folds into unit.checksum, compared across hosts. */
#include <math.h>
#include <string.h>

#include "cartwheel/physics_nodes.h"
#include "cartwheel/resource.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/terrain.h"
#include "cartwheel/vehicle3d.h"
#include "cartwheel/vfs.h"
#include "terrain/terrain_internal.h"
#include "test.h"

static cw_terrain *make(int size, uint32_t seed) {
  cw_terrain_def d = cw_terrain_default_def();
  d.size_x = d.size_z = size;
  d.region_size = 128;
  d.vertex_spacing = 1;
  d.min_height = -10;
  d.max_height = 70;
  d.origin = (t3_vec3){ -(float)size / 2, 0, -(float)size / 2 };
  cw_terrain *t = cw_terrain_create(&d);
  cw_terrain_generate(t, seed, 120, 6, 0.9f);
  return t;
}

static cw_world3d world(int workers) {
  cw_world3d_def wd = cw_world3d_default_def();
  wd.workers = workers;
  wd.sleep = false;
  return cw_world3d_create(&wd);
}

static uint32_t rnd_state = 12345;
static float frand(void) {
  rnd_state = rnd_state * 1664525u + 1013904223u;
  return (float)(rnd_state >> 8) / 16777216.0f;
}

static void test_height_exact(void) {
  cw_terrain *t = make(256, 7);
  cw_world3d w = world(0);
  cw_terrain_attach_physics(t, w, NULL);
  const cw_terrain_def *d = cw_terrain_get_def(t);
  float top = d->origin.y + d->max_height + 1.0f, len = d->max_height - d->min_height + 2.0f;
  int exact = 0, near = 0, hits = 0;
  float worst = 0;
  rnd_state = 99;
  for (int i = 0; i < 10000; i++) {
    float x = d->origin.x + frand() * 256, z = d->origin.z + frand() * 256;
    float h = cw_terrain_height_at(t, x, z);
    cw_ray_hit3d hit;
    if (cw_world3d_raycast(w, (t3_vec3){ x, top, z }, (t3_vec3){ 0, -len, 0 }, NULL, &hit)) {
      hits++;
      exact += memcmp(&hit.point.y, &h, sizeof h) == 0;
    }
    float tri = cw__terrain_height_fast(t, x - d->origin.x, z - d->origin.z);
    float e = fabsf(tri - h);
    worst = e > worst ? e : worst;
    near += e < 1e-3f;
    FOLD(h);
  }
  CHECK_EQ_INT(hits, 10000);
  CHECK_EQ_INT(exact, 10000);
  CHECK_EQ_INT(near, 10000);
  if (exact != 10000 || near != 10000) cw_info("terrain height: %d exact, %d near, worst %g m", exact, near, worst);
  /* a ray from the side and one straight down agree */
  cw_terrain_hit th;
  CHECK(cw_terrain_raycast(t, (t3_vec3){ 3.3f, 100, -7.7f }, (t3_vec3){ 0, -1, 0 }, 200, &th));
  CHECK(fabsf(th.point.y - cw_terrain_height_at(t, 3.3f, -7.7f)) < 1e-4f);
  FOLD(th.point);
  /* a hole lets rays through */
  uint32_t c = cw_terrain_control(1, 0, 0, 0, 0, true);
  uint32_t holes[9];
  for (int i = 0; i < 9; i++) holes[i] = c;
  cw_terrain_set_control(t, 127, 127, 3, 3, holes);
  cw_terrain_sync_physics(t);
  cw_ray_hit3d hit;
  bool through = !cw_world3d_raycast(w, (t3_vec3){ 0.5f, top, 0.5f }, (t3_vec3){ 0, -len, 0 }, NULL, &hit);
  CHECK(through);
  CHECK(cw_terrain_is_hole(t, 0.5f, 0.5f));
  cw_terrain_destroy(t);
  cw_world3d_destroy(w);
}

/* the vertex stage's morph (terrain_shading.mjs), on the CPU */
static float morph_k(const cw_terrain *t, int lod, int tx, int tz, t3_vec3 cam) {
  const cw_terrain_def *d = &t->def;
  float wx = d->origin.x + (float)tx * d->vertex_spacing, wz = d->origin.z + (float)tz * d->vertex_spacing;
  float y = tr_height_m(t, t->h[tr_idx(t, tx, tz)]);
  float dx = wx - cam.x, dy = y - cam.y, dz = wz - cam.z;
  float dist = sqrtf(dx * dx + dy * dy + dz * dz);
  float range = t->range[0] * exp2f((float)lod * log2f(d->lod_ratio));
  float prev = lod > 0 ? range / d->lod_ratio : 0;
  float end = range * 0.985f, start = prev + (end - prev) * d->morph_start;
  float k = (dist - start) / (end - start);
  return k < 0 ? 0 : k > 1 ? 1 : k;
}

/* the crack audit over the selections from four cameras; shrink < 1 scales the ranges past the
 * crack-free bound (the control: the audit must then find cracks) */
static void audit(cw_terrain *t, float shrink, int *bad_levels_out, int *bad_fine_out, int *bad_coarse_out,
                  int *bad_cover_out, int *checked_out) {
  const t3_vec3 cams[] = { { 0, 60, 0 }, { -300, 45, 210 }, { 480, 120, -470 }, { 10, 5, 400 } };
  int bad_levels = 0, bad_fine = 0, bad_coarse = 0, bad_cover = 0, checked = 0;
  uint8_t *cover = cw_alloc((size_t)1024 * 1024, CW_MEM_GAME);
  for (int ci = 0; ci < (int)CW_ARRAY_LEN(cams); ci++) {
    t3_vec3 cam = cams[ci];
    cw_terrain_update(t, cam, NULL);
    if (shrink < 1) {
      /* the control: levels reaching less far than the bound, the selection redone */
      t->range[0] *= shrink;
      for (int l = 1; l < t->lods; l++) t->range[l] = t->range[l - 1] * t->def.lod_ratio;
      t->def.lod0_range = t->range[0];
      cw__terrain_select(t, cam, NULL);
    }
    cw_terrain_stats st;
    cw_terrain_get_stats(t, &st);
    FOLD(st.selection_hash);
    int n = t->patches.count;
    const tr_patch *p = t->patches.data;
    /* every quad covered exactly once */
    memset(cover, 0, (size_t)1024 * 1024);
    for (int i = 0; i < n; i++)
      for (int z = p[i].z; z < p[i].z + p[i].size; z++)
        for (int x = p[i].x; x < p[i].x + p[i].size; x++) cover[z * 1024 + x]++;
    for (int i = 0; i < 1024 * 1024; i++) bad_cover += cover[i] != 1;
    for (int i = 0; i < n; i++)
      for (int j = 0; j < n; j++) {
        const tr_patch *a = &p[i], *b = &p[j];
        if (a->lod >= b->lod) continue; /* a finer */
        /* a shared edge segment */
        int x0 = CW_MAX(a->x, b->x), x1 = CW_MIN(a->x + a->size, b->x + b->size);
        int z0 = CW_MAX(a->z, b->z), z1 = CW_MIN(a->z + a->size, b->z + b->size);
        bool vert = (a->x + a->size == b->x || b->x + b->size == a->x) && z1 > z0;
        bool horz = (a->z + a->size == b->z || b->z + b->size == a->z) && x1 > x0;
        if (!vert && !horz) continue;
        if (b->lod - a->lod > 1) bad_levels++;
        int ex = vert ? (a->x + a->size == b->x ? b->x : a->x) : 0, ez = horz ? (a->z + a->size == b->z ? b->z : a->z) : 0;
        int fs = 1 << a->lod, cs = 1 << b->lod;
        for (int s = vert ? z0 : x0; s <= (vert ? z1 : x1); s += fs) {
          int tx = vert ? ex : s, tz = vert ? s : ez;
          checked++;
          if (morph_k(t, a->lod, tx, tz, cam) < 1) bad_fine++;
          if ((s / cs) * cs == s) continue; /* even at the coarse level: it does not move */
          (void)cs;
        }
        for (int s = vert ? z0 : x0; s <= (vert ? z1 : x1); s += cs) {
          int tx = vert ? ex : s, tz = vert ? s : ez;
          if (morph_k(t, b->lod, tx, tz, cam) > 0) bad_coarse++;
        }
      }
  }
  cw_free(cover);
  *bad_levels_out = bad_levels, *bad_fine_out = bad_fine, *bad_coarse_out = bad_coarse;
  *bad_cover_out = bad_cover, *checked_out = checked;
}

static void test_cdlod(void) {
  cw_terrain *t = make(1024, 3);
  int bad_levels, bad_fine, bad_coarse, bad_cover, checked;
  audit(t, 1, &bad_levels, &bad_fine, &bad_coarse, &bad_cover, &checked);
  CHECK_EQ_INT(bad_cover, 0);
  CHECK_EQ_INT(bad_levels, 0);
  CHECK_EQ_INT(bad_fine, 0);
  CHECK_EQ_INT(bad_coarse, 0);
  CHECK(checked > 100);
  /* the control: ranges a third of the bound must show cracks to the same audit */
  {
    cw_terrain *u = make(1024, 3);
    int cl, cf, cc, cv, ck;
    audit(u, 0.33f, &cl, &cf, &cc, &cv, &ck);
    CHECK(cl + cf + cc > 0);
    CHECK_EQ_INT(cv, 0); /* (still covered once: the cracks are between levels) */
    cw_terrain_destroy(u);
  }
  /* culling: the frustum keeps fewer patches */
  t3_camera *c = t3_perspective_camera_new(60, 16.0f / 9, 0.1f, 5000);
  c->base.position = (t3_vec3){ 0, 60, 0 };
  t3_object_look_at(c, 100, 20, 100);
  t3_object_update_matrix_world(c, true);
  t3_camera_update_projection_matrix(c);
  t3_mat4 vp;
  t3_mat4_multiply(&vp, &c->projection_matrix, &c->matrix_world_inverse);
  cw_terrain_update(t, (t3_vec3){ 0, 60, 0 }, NULL);
  int all = t->patches.count;
  cw_terrain_update(t, (t3_vec3){ 0, 60, 0 }, &vp);
  CHECK(t->patches.count < all && t->patches.count > 0);
  t3_release(c);
  cw_terrain_destroy(t);
}

static uint32_t roll(int workers) {
  cw_terrain *t = make(256, 11);
  cw_world3d w = world(workers);
  cw_terrain_attach_physics(t, w, NULL);
  cw_body3d balls[24];
  for (int i = 0; i < 24; i++) {
    cw_body3d_def bd = cw_body3d_default_def();
    float x = -90 + (float)(i % 6) * 36, z = -90 + (float)(i / 6) * 50;
    bd.position = (t3_vec3){ x, cw_terrain_height_at(t, x, z) + 2, z };
    bd.sleep = false;
    balls[i] = cw_body3d_create(w, &bd);
    cw_shape3d_def sd = cw_shape3d_default_def();
    sd.material.rolling_resistance = 0.02f;
    cw_shape3d_sphere(balls[i], &sd, (t3_vec3){ 0, 0, 0 }, 0.5f + 0.05f * (float)(i % 5));
  }
  for (int s = 0; s < 300; s++) cw_world3d_step(w, 1.0f / 60);
  uint32_t h = CW_HASH32_INIT;
  int below = 0;
  for (int i = 0; i < 24; i++) {
    cw_xform3 x = cw_body3d_transform(balls[i]);
    h = cw_hash32(&x, sizeof x, h);
    below += x.p.y < cw_terrain_height_at(t, x.p.x, x.p.z) - 0.1f;
  }
  CHECK_EQ_INT(below, 0);
  cw_terrain_destroy(t);
  cw_world3d_destroy(w);
  return h;
}

static void test_physics(void) {
  uint32_t a = roll(1), b = roll(0);
  CHECK_EQ_INT(a, b);
  FOLD(a);
}

static void test_vehicle(void) {
  /* rolling country: 6 m of relief over 120 m features */
  cw_terrain *t = make(256, 5);
  cw_terrain_generate(t, 5, 120, 5, 0.075f);
  cw_world3d w = world(0);
  cw_terrain_attach_physics(t, w, NULL);
  cw_body3d_def bd = cw_body3d_default_def();
  bd.position = (t3_vec3){ 0, cw_terrain_height_at(t, 0, 0) + 1.5f, 0 };
  bd.sleep = false;
  cw_body3d chassis = cw_body3d_create(w, &bd);
  cw_shape3d_def sd = cw_shape3d_default_def();
  sd.density = 1200.0f / (1.8f * 0.7f * 4.4f);
  cw_shape3d_box(chassis, &sd, (t3_vec3){ 0.9f, 0.35f, 2.2f }, cw_xform3_identity());
  cw_vehicle3d_def vd = cw_vehicle3d_default_def();
  cw_vehicle3d_def_add_wheel(&vd, (t3_vec3){ -0.85f, -0.2f, 1.4f }, 0);
  cw_vehicle3d_def_add_wheel(&vd, (t3_vec3){ 0.85f, -0.2f, 1.4f }, 0);
  cw_vehicle3d_def_add_wheel(&vd, (t3_vec3){ -0.85f, -0.2f, -1.4f }, 1);
  cw_vehicle3d_def_add_wheel(&vd, (t3_vec3){ 0.85f, -0.2f, -1.4f }, 1);
  cw_vehicle3d car;
  cw_vehicle3d_init(&car, chassis, &vd);
  for (int s = 0; s < 120; s++) {
    cw_vehicle3d_update(&car, 1.0f / 60);
    cw_world3d_step(w, 1.0f / 60);
  }
  CHECK_EQ_INT(car.contacts, 4);
  t3_vec3 p0 = cw_body3d_transform(chassis).p;
  cw_vehicle3d_set_axle(&car, 1, 0, 6000, 0);
  for (int s = 0; s < 180; s++) {
    cw_vehicle3d_update(&car, 1.0f / 60);
    cw_world3d_step(w, 1.0f / 60);
  }
  t3_vec3 p1 = cw_body3d_transform(chassis).p;
  float moved = sqrtf((p1.x - p0.x) * (p1.x - p0.x) + (p1.z - p0.z) * (p1.z - p0.z));
  CHECK(moved > 5);
  CHECK(p1.y > cw_terrain_height_at(t, p1.x, p1.z));
  FOLD(p1);
  /* a character walks over it and stays on the ground */
  cw_mover3d m;
  cw_mover3d_init(&m, w, NULL, (t3_vec3){ 20, cw_terrain_height_at(t, 20, 20) + 0.05f, 20 });
  int floor = 0;
  for (int s = 0; s < 240; s++) {
    m.velocity = (t3_vec3){ 3, m.velocity.y - 9.8f / 60, 0 };
    cw_mover3d_move(&m, 1.0f / 60);
    floor += m.on_floor;
  }
  CHECK(floor > 200);
  CHECK(fabsf(m.position.y - cw_terrain_height_at(t, m.position.x, m.position.z)) < 0.35f);
  FOLD(m.position);
  cw_terrain_destroy(t);
  cw_world3d_destroy(w);
}

static void test_branches(void) {
  cw_branch_def d[] = {
    { -1, 0, { 0, 4, 0 }, 0.7f, 0.7f, 0.6f, 0.2f },
    { 0, 0.75f, { 1, 1, 0 }, 2, 0.55f, 2, 0.4f },
    { 1, 1, { 0, 0.2f, 0.2f }, 40, 0.5f, 1, 0.3f },
    { 0, 1, { 0, 1, 0 }, 0, 0, 0, 0 },
  };
  cw_branch_pose p[4] = { 0 }, saved[4];
  t3_vec3 root = { 8, 0, 2 };
  cw_wind wind = cw_wind_default();
  CHECK(cw_wind_branches(NULL, root, d, p, 4, 0, 0));
  CHECK(p[1].base.y == 3 && p[2].base.x == 9 && p[3].tip.y == 5);
  memcpy(saved, p, sizeof p);
  d[2].parent = 2;
  CHECK(!cw_wind_branches(&wind, root, d, p, 4, 1, 0.1f));
  CHECK(!memcmp(p, saved, sizeof p));
  d[2].parent = 1;
  p[1].velocity.z = 200;
  CHECK(cw_wind_branches(NULL, root, d, p, 4, 0, 0.016f));
  CHECK(fabsf(p[1].angle.z - 0.4f) < 1e-5f && p[1].velocity.z == 0);
  CHECK(p[0].tip.x == 8 && p[2].base.x == p[1].tip.x);
  for (int k = 0; k < 240; k++) {
    CHECK(cw_wind_branches(&wind, root, d, p, 4, k / 60.0f, 1.0f / 60));
    for (int j = 0; j < 4; j++) {
      CHECK(fabsf(t3_vec3_distance_sq(p[j].tip, p[j].base) - t3_vec3_length_sq(d[j].offset)) < 0.0001f);
      CHECK(t3_vec3_length(p[j].angle) <= d[j].max_angle + 1e-6f);
      FOLD(p[j].tip);
    }
    CHECK(p[2].base.y == p[1].tip.y && p[3].base.x == p[0].tip.x);
  }
  CHECK(p[0].tip.x > 8 && p[3].tip.x > p[0].tip.x && t3_vec3_length(p[1].angle) > 0.001f);
  for (int k = 0; k < 360; k++) CHECK(cw_wind_branches(NULL, root, d, p, 4, 0, 1.0f / 60));
  for (int j = 0; j < 4; j++) CHECK(t3_vec3_distance_sq(p[j].tip, saved[j].tip) < 1e-7f);
}

static int forest_sites(cw_terrain *t, int layer) {
  static float sites[8192 * 5];
  int count = 0;
  for (int z = 0; z < 2; z++)
    for (int x = 0; x < 2; x++) {
      int n = cw_terrain_scatter_cell(t, layer, x, z, sites, 8192);
      count += n;
      for (int i = 0; i < n; i++) {
        FOLD(sites[5 * i]);
        FOLD(sites[5 * i + 2]);
      }
    }
  return count;
}

static void test_forest(void) {
  cw_terrain *t = make(64, 91);
  cw_forest_def d = cw_forest_default_def();
  cw_forest f = { -1, -1, -1, 0 };
  d.coverage = 1;
  d.trees.min_slope_cos = d.grass.min_slope_cos = d.litter.min_slope_cos = 0;
  uint8_t mask[] = { 255, 0 };
  d.trees.density_map = mask;
  d.trees.dm_w = 2;
  d.trees.dm_h = 1;
  CHECK(cw_terrain_forest_add(t, &d, &f));
  int trees = forest_sites(t, f.trees), grass = forest_sites(t, f.grass), litter = forest_sites(t, f.litter);
  CHECK(trees == f.tree_count && trees > 60 && litter > 100);
  float p[5];
  CHECK(!cw_terrain_scatter_cell(t, f.trees, 1, 0, p, 1));
  CHECK(!cw_terrain_scatter_cell(t, f.trees, 1, 1, p, 1));
  CHECK(cw_terrain_scatter_cell(t, f.litter, 1, 0, p, 1) == 1); /* crowns span the cell boundary */
  cw_terrain_forest_remove(t, &f);
  CHECK(f.trees == -1 && !t->scatter[0] && !t->scatter[1] && !t->scatter[2]);
  d.transmission = 1;
  CHECK(cw_terrain_forest_add(t, &d, &f));
  CHECK(f.tree_count == trees && forest_sites(t, f.grass) > grass && forest_sites(t, f.litter) == 0);
  cw_terrain_forest_remove(t, &f);
  d.coverage = 0;
  CHECK(cw_terrain_forest_add(t, &d, &f));
  CHECK(f.tree_count == 0 && forest_sites(t, f.litter) == 0);
  cw_terrain_forest_remove(t, &f);
  /* A custom tree with a retained mesh must survive releasing the caller's
   * references. Too few free layers must leave existing layers untouched. */
  d.coverage = 1;
  cw_scatter_def_builtin(&d.trees, CW_SCATTER_TREE, 1, 1, 1);
  int ids[TR_MAX_SCATTER - 2];
  for (int i = 0; i < TR_MAX_SCATTER - 2; i++) ids[i] = cw_terrain_scatter_add(t, &d.trees);
  CHECK(!cw_terrain_forest_add(t, &d, &f) && f.trees == -1 && !t->scatter[TR_MAX_SCATTER - 2]);
  for (int i = 0; i < TR_MAX_SCATTER - 2; i++) cw_terrain_scatter_remove(t, ids[i]);
  CHECK(cw_terrain_forest_add(t, &d, &f));
  cw_scatter_def_release(&d.trees);
  CHECK(forest_sites(t, f.trees) == trees);
  cw_terrain_forest_remove(t, &f);
  d.grass.dm_w = 0;
  d.grass.density_map = mask;
  CHECK(!cw_terrain_forest_add(t, &d, &f) && f.trees == -1 && !t->scatter[0]);
  cw_terrain_destroy(t);
}

static void test_scatter(void) {
  cw_wind w = cw_wind_default();
  w.direction[0] = 3;
  w.direction[1] = 4;
  w.gust_scale = 20;
  w.frequency = 1;
  float variation = 0;
  for (int i = -32; i <= 32; i++) {
    float a = cw_wind_gust(&w, i, 3, 0);
    CHECK(a >= 0 && a <= 1);
    CHECK(fabsf(a - cw_wind_gust(&w, i + 3, 7, 1)) < 0.00001f);
    variation += fabsf(a - cw_wind_gust(&w, i, 3, 4));
  }
  CHECK(variation > 1); /* no exact repeat after travelling one scale */
  w.frequency = 0;
  CHECK(cw_wind_gust(&w, 2, 3, 0) == cw_wind_gust(&w, 2, 3, 85));
  cw_terrain *t = make(256, 9);
  /* layer 1 on the eastern half */
  uint32_t *ctl = cw_alloc(sizeof(uint32_t) * 257 * 257, CW_MEM_GAME);
  for (int z = 0; z <= 256; z++)
    for (int x = 0; x <= 256; x++) ctl[z * 257 + x] = cw_terrain_control(x >= 128 ? 1 : 0, 0, 0, 0, 0, false);
  cw_terrain_set_control(t, 0, 0, 257, 257, ctl);
  cw_free(ctl);
  t3_geometry *g = t3_box_geometry_new(1, 1, 1, 1, 1, 1);
  t3_material *m = t3_mesh_standard_material_new(0x808080);
  cw_scatter_def d = cw_scatter_default_def();
  d.geometry[0][0] = g;
  d.material[0][0] = m;
  d.density = 1;
  d.seed = 42;
  int a = cw_terrain_scatter_add(t, &d);
  d.seed = 43;
  int b = cw_terrain_scatter_add(t, &d);
  d.seed = 42;
  d.layers = 1u << 1;
  d.min_slope_cos = 0.95f;
  int c = cw_terrain_scatter_add(t, &d);
  static float pa[5 * 8192], pb[5 * 8192], pc[5 * 8192];
  CHECK(!cw_terrain_scatter_season(t, a, 0.5f));
  d.layers = 0;
  d.seasonal = true;
  d.season = 0.25f;
  int seasonal = cw_terrain_scatter_add(t, &d);
  int nsites = cw_terrain_scatter_cell(t, seasonal, 0, 0, pa, 8192);
  CHECK(nsites > 1 && cw_terrain_scatter_cell_colors(t, seasonal, 0, 0, pb, 8192) == nsites);
  CHECK(cw_terrain_scatter_season(t, seasonal, -0.5f));
  CHECK(cw_terrain_scatter_cell_colors(t, seasonal, 0, 0, pc, 8192) == nsites);
  CHECK(pc[0] > 3 * pb[0] && pc[1] < pb[1] && pc[0] != pc[3]);
  CHECK(cw_terrain_scatter_season(t, seasonal, 1.25f));
  CHECK(cw_terrain_scatter_cell_colors(t, seasonal, 0, 0, pc, 8192) == nsites);
  CHECK(!memcmp(pb, pc, 3 * nsites * sizeof(float)));
  CHECK(cw_terrain_scatter_cell(t, seasonal, 0, 0, pc, 8192) == nsites);
  CHECK(!memcmp(pa, pc, 5 * nsites * sizeof(float)));
  cw_terrain_scatter_remove(t, seasonal);
  int total = 0, same = 0, diff = 0, wrong_layer = 0, steep = 0;
  for (int cz = 0; cz < 8; cz++)
    for (int cx = 0; cx < 8; cx++) {
      int na = cw_terrain_scatter_cell(t, a, cx, cz, pa, 8192);
      int na2 = cw_terrain_scatter_cell(t, a, cx, cz, pb, 8192);
      same += na == na2 && !memcmp(pa, pb, sizeof(float) * 5 * (size_t)na);
      int nb = cw_terrain_scatter_cell(t, b, cx, cz, pb, 8192);
      diff += nb != na || memcmp(pa, pb, sizeof(float) * 5 * (size_t)CW_MIN(na, nb)) != 0;
      total += na;
      FOLD(na);
      if (na) cw_test_checksum = cw_hash32(pa, sizeof(float) * 5 * (size_t)na, cw_test_checksum);
      int nc = cw_terrain_scatter_cell(t, c, cx, cz, pc, 8192);
      for (int i = 0; i < nc; i++) {
        wrong_layer += pc[5 * i] - t->def.origin.x < 127.5f;
        steep += cw_terrain_normal_at(t, pc[5 * i], pc[5 * i + 2]).y < 0.95f - 1e-4f;
      }
    }
  CHECK_EQ_INT(same, 64);
  CHECK_EQ_INT(diff, 64);
  /* 1 per square metre over 256^2 m, give or take the strata's chance */
  CHECK(total > 256 * 256 * 9 / 10 && total < 256 * 256 * 11 / 10);
  CHECK_EQ_INT(wrong_layer, 0);
  CHECK_EQ_INT(steep, 0);
  t3_release(g);
  t3_release(m);
  cw_terrain_destroy(t);
}

/* a part with fewer LODs than part 0 keeps drawing its coarsest LOD (a tree's leaf cards get one level where its
 * trunk gets three): the same draws as a layer that names that LOD for every level; the crown used to vanish past
 * the first switch, so layer A drew fewer */
static int part_lod_draws(cw_terrain *t, t3_geometry *g, t3_geometry *g2, t3_material *m, bool explicit_lods) {
  cw_scatter_def d = cw_scatter_default_def();
  d.geometry[0][0] = g, d.geometry[0][1] = g2;
  d.geometry[1][0] = g;
  if (explicit_lods) d.geometry[1][1] = g2;
  for (int l = 0; l < 2; l++)
    for (int p = 0; p < 2; p++) d.material[l][p] = m;
  d.lod_distance[0] = 4;
  d.density = 0.05f;
  d.visible_range = 120;
  d.fade = 1;
  d.seed = 7;
  int layer = cw_terrain_scatter_add(t, &d);
  /* cells are generated on the job pool as the camera comes in range: update until they are all in */
  cw_terrain_stats st;
  int last = -1;
  /* (the main thread never waits for that pool: nothing drawn yet says nothing, on a host whose workers start late) */
  for (int i = 0; i < 200000; i++) {
    cw_terrain_update(t, (t3_vec3){ 0, 110, 0 }, NULL);
    cw_terrain_get_stats(t, &st);
    if (i > 10 && st.scatter_draws > 0 && st.scatter_draws == last) break;
    last = st.scatter_draws;
  }
  cw_terrain_scatter_remove(t, layer);
  return st.scatter_draws;
}
static void test_scatter_part_lods(void) {
  cw_terrain *t = make(256, 9);
  t3_geometry *g = t3_box_geometry_new(1, 1, 1, 1, 1, 1), *g2 = t3_box_geometry_new(0.5f, 0.5f, 0.5f, 1, 1, 1);
  t3_material *m = t3_mesh_standard_material_new(0x808080);
  int a = part_lod_draws(t, g, g2, m, false), b = part_lod_draws(t, g, g2, m, true);
  CHECK(b > 0);
  CHECK_EQ_INT(a, b);
  t3_release(g), t3_release(g2), t3_release(m);
  cw_terrain_destroy(t);
}

static void test_control(void) {
  uint32_t c = cw_terrain_control(5, 17, 200, 9, 3, true);
  CHECK_EQ_INT(c >> 27, 5);
  CHECK_EQ_INT((c >> 22) & 31, 17);
  CHECK_EQ_INT((c >> 14) & 255, 200);
  CHECK_EQ_INT((c >> 10) & 15, 9);
  CHECK_EQ_INT((c >> 7) & 7, 3);
  CHECK_EQ_INT((c >> 2) & 1, 1);
  FOLD(c);
  /* quantization: metres to steps as Box3D does */
  cw_terrain *t = make(64, 1);
  float m[4] = { -10, 70, 30, 1000 };
  cw_terrain_set_heights_m(t, 0, 0, 4, 1, m);
  const uint16_t *h = cw_terrain_heights(t);
  CHECK_EQ_INT(h[0], 0);
  CHECK_EQ_INT(h[1], 65535);
  CHECK_EQ_INT(h[3], 65535);
  CHECK(fabsf(tr_height_m(t, h[2]) - 30) < 0.002f);
  FOLD(h[2]);
  cw_terrain_destroy(t);
}


/* the fixtures (terrain_assets/, written by a script: see its README) are 65 x 65 */
static uint16_t fixture_h(int x, int y) { return (uint16_t)((x * 1009 + y * 523 + ((x * y) % 97) * 13) % 65536); }

static void test_import(void) {
  cw_terrain_def d = cw_terrain_default_def();
  d.size_x = d.size_z = 64;
  d.grid_quads = 32;
  d.region_size = 64;
  int bad = 0;
  for (int k = 0; k < 2; k++) {
    cw_terrain *t = cw_terrain_create(&d);
    CHECK(cw_terrain_import_heightmap(t, k ? "heights.r16" : "heights.png"));
    const uint16_t *h = cw_terrain_heights(t);
    for (int y = 0; y < 65; y++)
      for (int x = 0; x < 65; x++) bad += h[y * 65 + x] != fixture_h(x, y);
    cw_terrain_destroy(t);
  }
  CHECK_EQ_INT(bad, 0);
  cw_terrain *t = cw_terrain_create(&d);
  /* splat: R = 3x (layer 0), G = 3y (layer 1), B = 250 within 4 of x = 32 (layer 2), A = 0 */
  CHECK(cw_terrain_import_splat(t, "splat.png", 0));
  const uint32_t *c = cw_terrain_controls(t);
  uint32_t a = c[10 * 65 + 60], b = c[50 * 65 + 5], m = c[20 * 65 + 32];
  CHECK_EQ_INT(a >> 27, 0);           /* x 60 (R 180) over y 10 (G 30) */
  CHECK_EQ_INT((a >> 22) & 31, 1);
  CHECK_EQ_INT(b >> 27, 1);           /* y 50 (G 150) over x 5 (R 15) */
  CHECK_EQ_INT(m >> 27, 2);           /* the band */
  CHECK_EQ_INT((m >> 14) & 255, 96 * 255 / (250 + 96)); /* blend = the second's share (R 96 at x 32) */
  FOLD(a), FOLD(b), FOLD(m);
  /* control: (x & 7) << 27 | (y & 7) << 22 | 100 << 14 */
  CHECK(cw_terrain_import_control(t, "control.png"));
  c = cw_terrain_controls(t);
  int badc = 0;
  for (int y = 0; y < 65; y++)
    for (int x = 0; x < 65; x++) badc += c[y * 65 + x] != (((uint32_t)(x & 7) << 27) | ((uint32_t)(y & 7) << 22) | (100u << 14));
  CHECK_EQ_INT(badc, 0);
  cw_terrain_destroy(t);
}

static const char scene_text[] =
  "[scene format=1]\n\n"
  "[node name=\"Root\" type=\"Node3D\"]\n\n"
  "[node name=\"Ground\" parent=\".\" type=\"Terrain3D\"]\n"
  "position = vec3(100, 5, -50)\n"
  "size_x = 64\nsize_z = 64\nregion_size = 32\n"
  "min_height = 0\nmax_height = 40\n"
  "heightmap = \"heights.r16\"\ncontrol = \"control.png\"\n"
  "layer1_uv_scale = 0.5\n\n"
  "[node name=\"Stones\" parent=\"Ground\" type=\"TerrainScatter3D\"]\n"
  "shape = ROCK\ndensity = 0.05\nseed = 7\n";

static void test_scene_file(void) {
  cw_packed_scene *ps = cw_scene_parse(scene_text, "terrain_test.cwscene");
  CHECK(ps != NULL);
  if (!ps) return;
  cw_tree *tree = cw_tree_new();
  cw_node root = cw_scene_instance(ps);
  cw_node_add_child(cw_tree_root(tree), root);
  cw_tree_fixed_update(tree, 1.0 / 60);
  cw_node ground = cw_node_get(root, "Ground");
  cw_terrain *t = cw_terrain_of(ground);
  CHECK(t != NULL);
  if (t) {
    const cw_terrain_def *d = cw_terrain_get_def(t);
    /* centred on the node */
    CHECK(d->origin.x == 100 - 32 && d->origin.z == -50 - 32 && d->origin.y == 5);
    CHECK_EQ_INT(cw_terrain_heights(t)[3 * 65 + 7], fixture_h(7, 3));
    CHECK_EQ_INT(cw_terrain_controls(t)[2 * 65 + 9], ((9u & 7) << 27) | ((2u & 7) << 22) | (100u << 14));
    /* physics in the tree's world: a ray straight down hits the sample's height */
    float x = d->origin.x + 7, z = d->origin.z + 3;
    cw_ray_hit3d hit;
    CHECK(cw_world3d_raycast(cw_physics3d_world(tree), (t3_vec3){ x, 100, z }, (t3_vec3){ 0, -200, 0 }, NULL, &hit));
    CHECK(fabsf(hit.point.y - cw_terrain_height_at(t, x, z)) < 1e-4f);
    CHECK(t->scatter[0] != NULL); /* the Stones layer */
    FOLD(hit.point.y);
    /* the node owns the origin: moving the terrain itself is undone at the next tick, moving the node moves it */
    cw_terrain_set_origin(t, (t3_vec3){ 0, 0, 0 });
    cw_tree_fixed_update(tree, 1.0 / 60);
    CHECK(d->origin.x == 100 - 32 && d->origin.z == -50 - 32 && d->origin.y == 5);
    cw_node3d_set_position(ground, (t3_vec3){ 120, 5, -50 });
    cw_tree_fixed_update(tree, 1.0 / 60);
    CHECK(d->origin.x == 120 - 32 && d->origin.z == -50 - 32);
    /* hidden with its node or any Node3D above it (the group holding its meshes), shown again with them */
    t3_object *group = ((tr_gpu *)t->gpu)->root;
    CHECK(group && group->visible);
    cw_node_set(ground, "visible", cw_val_bool(false));
    cw_tree_fixed_update(tree, 1.0 / 60);
    CHECK(group && !group->visible);
    cw_node_set(ground, "visible", cw_val_bool(true));
    cw_node_set(root, "visible", cw_val_bool(false));
    cw_tree_fixed_update(tree, 1.0 / 60);
    CHECK(group && !group->visible);
    cw_node_set(root, "visible", cw_val_bool(true));
    cw_tree_fixed_update(tree, 1.0 / 60);
    CHECK(group && group->visible);
    /* every patch mesh and scatter cell is in that group */
    for (int f = 0; f < 2; f++)
      for (int h = 0; h < 2; h++) CHECK(((tr_gpu *)t->gpu)->im[f][h]->mesh.base.parent == group);
  }
  char *text = cw_scene_save(root);
  CHECK(text && strstr(text, "heightmap = \"heights.r16\"") && strstr(text, "type=\"TerrainScatter3D\"") &&
        strstr(text, "layer1_uv_scale = 0.5"));
  cw_free(text);
  /* a scatter node that leaves takes its layer with it */
  cw_node_free(cw_node_get(root, "Ground/Stones"));
  cw_tree_fixed_update(tree, 1.0 / 60);
  CHECK(t && t->scatter[0] == NULL);
  cw_tree_free(tree);
}

/* ── density map written late ── */
extern bool cw__terrain_lazy_scatter_test; /* src/terrain/terrain_node.c: the old lazy sync (the control) */
extern bool cw__terrain_keep_meshes_test; /* src/terrain/terrain_node.c: the old mesh cache (the mesh swap's control) */

/* a grey 8-bit PNG (stored deflate blocks): the test writes its own density map */
static uint32_t png_crc(const uint8_t *p, size_t n, uint32_t c) {
  c = ~c;
  for (size_t i = 0; i < n; i++) {
    c ^= p[i];
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1)));
  }
  return ~c;
}
static void be32(uint8_t *p, uint32_t v) { p[0] = (uint8_t)(v >> 24), p[1] = (uint8_t)(v >> 16), p[2] = (uint8_t)(v >> 8), p[3] = (uint8_t)v; }
static size_t png_chunk(uint8_t *o, const char *type, const uint8_t *data, uint32_t n) {
  be32(o, n);
  memcpy(o + 4, type, 4);
  if (n) memcpy(o + 8, data, n);
  be32(o + 8 + n, png_crc(o + 4, n + 4, 0));
  return 12 + n;
}
static size_t grey_png(uint8_t *o, const uint8_t *px, int w, int h) {
  static const uint8_t sig[8] = { 137, 80, 78, 71, 13, 10, 26, 10 };
  size_t k = 0;
  memcpy(o, sig, 8), k = 8;
  uint8_t ihdr[13] = { 0 };
  be32(ihdr, (uint32_t)w), be32(ihdr + 4, (uint32_t)h), ihdr[8] = 8, ihdr[9] = 0;
  k += png_chunk(o + k, "IHDR", ihdr, 13);
  /* raw rows (filter 0) in one stored block, zlib wrapped */
  uint32_t raw = (uint32_t)(h * (w + 1));
  uint8_t z[2 + 5 + 4096 + 4];
  size_t zn = 0;
  z[zn++] = 0x78, z[zn++] = 0x01;
  z[zn++] = 1, z[zn++] = (uint8_t)raw, z[zn++] = (uint8_t)(raw >> 8), z[zn++] = (uint8_t)~raw, z[zn++] = (uint8_t)(~raw >> 8);
  uint32_t a = 1, b = 0;
  for (int y = 0; y < h; y++)
    for (int x = -1; x < w; x++) {
      uint8_t v = x < 0 ? 0 : px[y * w + x];
      z[zn++] = v;
      a = (a + v) % 65521u, b = (b + a) % 65521u;
    }
  be32(z + zn, (b << 16) | a), zn += 4;
  k += png_chunk(o + k, "IDAT", z, (uint32_t)zn);
  k += png_chunk(o + k, "IEND", NULL, 0);
  return k;
}

/* instances of a layer over the whole terrain on the map's black (west) half and on its white half */
static void halves(cw_terrain *t, int layer, int *west, int *east) {
  static float p[5 * 8192];
  *west = *east = 0;
  float mid = t->def.origin.x + 0.5f * (float)(t->nx - 1) * t->def.vertex_spacing;
  /* (cells are 32 m and up: the 64 m terrain is within 4 x 4; a cell past it holds none) */
  for (int cz = 0; cz < 4; cz++)
    for (int cx = 0; cx < 4; cx++) {
      int n = cw_terrain_scatter_cell(t, layer, cx, cz, p, 8192);
      for (int i = 0; i < n; i++) {
        /* (a metre's margin either side of the map's middle) */
        if (p[5 * i] < mid - 1) (*west)++;
        else if (p[5 * i] > mid + 1) (*east)++;
      }
    }
}

static const char late_scene[] =
  "[scene format=1]\n\n"
  "[node name=\"Root\" type=\"Node3D\"]\n\n"
  "[node name=\"Ground\" parent=\".\" type=\"Terrain3D\"]\n"
  "size_x = 64\nsize_z = 64\nregion_size = 32\n"
  "min_height = 0\nmax_height = 40\n"
  "heightmap = \"heights.r16\"\n\n"
  "[node name=\"Late\" parent=\"Ground\" type=\"TerrainScatter3D\"]\n"
  "shape = ROCK\ndensity = 0.5\nmin_slope = 90\nseed = 3\ndensity_map = \"late_density.png\"\n\n"
  "[node name=\"Set\" parent=\"Ground\" type=\"TerrainScatter3D\"]\n"
  "shape = ROCK\ndensity = 0.5\nmin_slope = 90\nseed = 4\n\n"
  "[node name=\"Lazy\" parent=\"Ground\" type=\"TerrainScatter3D\"]\n"
  "shape = ROCK\ndensity = 0.5\nmin_slope = 90\nseed = 5\n";

static void test_density_map_late(void) {
  cw_vfs_remove("late_density.png");
  cw_packed_scene *ps = cw_scene_parse(late_scene, "terrain_late.cwscene");
  CHECK(ps != NULL);
  if (!ps) return;
  cw_tree *tree = cw_tree_new();
  cw_node root = cw_scene_instance(ps);
  cw_node_add_child(cw_tree_root(tree), root); /* ready: the map is not there yet */
  cw_node ground = cw_node_get(root, "Ground");
  cw_terrain *t = cw_terrain_of(ground);
  CHECK(t != NULL);
  if (!t) {
    cw_tree_free(tree);
    return;
  }
  /* layers in child order: Late 0, Set 1, Lazy 2 (the waiting layer keeps its index, with no instances) */
  CHECK(t->scatter[0] && t->scatter[1] && t->scatter[2]);
  int w = 0, e = 0;
  halves(t, 0, &w, &e);
  CHECK_EQ_INT(w + e, 0);
  /* the game's init: write the map (west half black, east half white), read the layer the same tick */
  uint8_t px[16 * 16], png[4096];
  for (int y = 0; y < 16; y++)
    for (int x = 0; x < 16; x++) px[y * 16 + x] = x < 8 ? 0 : 255;
  size_t n = grey_png(png, px, 16, 16);
  CHECK(cw_vfs_write("late_density.png", png, n));
  t = cw_terrain_of(ground);
  halves(t, 0, &w, &e);
  CHECK_EQ_INT(w, 0);
  CHECK(e > 100);
  FOLD(e);
  /* a density_map set from code: applied by cw_terrain_of the same tick */
  int sw0 = 0, se0 = 0;
  halves(t, 1, &sw0, &se0);
  CHECK(sw0 > 100 && se0 > 100);
  cw_node_set(cw_node_get(ground, "Set"), "density_map", cw_val_string("late_density.png"));
  t = cw_terrain_of(ground);
  int sw = 0, se = 0;
  halves(t, 1, &sw, &se);
  CHECK_EQ_INT(sw, 0);
  CHECK(se > 100);
  FOLD(se);
  /* CONTROL: the old lazy sync reads the layer without its map until the next tick */
  cw__terrain_lazy_scatter_test = true;
  cw_node_set(cw_node_get(ground, "Lazy"), "density_map", cw_val_string("late_density.png"));
  t = cw_terrain_of(ground);
  int lw = 0, le = 0;
  halves(t, 2, &lw, &le);
  CHECK(lw > 100); /* the control must show the bug */
  cw_tree_fixed_update(tree, 1.0 / 60);
  halves(t, 2, &lw, &le);
  CHECK_EQ_INT(lw, 0);
  cw__terrain_lazy_scatter_test = false;
  cw_tree_free(tree);
  cw_vfs_remove("late_density.png");
}

/* a one-primitive glTF of n triangles stacked up a blade (1: a flat card; 3: one that bends back as it rises), its
 * buffer a data URI */
static void blade_gltf(const char *path, int tris) {
  enum { MAXV = 32 };
  float pos[MAXV * 3], nrm[MAXV * 3];
  int nv = tris * 3;
  for (int i = 0; i < nv; i++) {
    int k = i / 3, c = i % 3;
    float y = (float)(k + (c == 2)) / (float)tris, x = c == 0 ? -0.05f : c == 1 ? 0.05f : 0;
    pos[i * 3] = x, pos[i * 3 + 1] = y, pos[i * 3 + 2] = 0.1f * y * y;
    nrm[i * 3] = 0, nrm[i * 3 + 1] = 0, nrm[i * 3 + 2] = 1;
  }
  uint8_t raw[MAXV * 6 * 4];
  size_t nb = (size_t)nv * 12;
  memcpy(raw, pos, nb);
  memcpy(raw + nb, nrm, nb);
  static const char b64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  char enc[MAXV * 6 * 4 * 2];
  size_t e = 0, len = nb * 2;
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = (uint32_t)raw[i] << 16 | (i + 1 < len ? (uint32_t)raw[i + 1] << 8 : 0) | (i + 2 < len ? raw[i + 2] : 0);
    enc[e++] = b64[v >> 18 & 63], enc[e++] = b64[v >> 12 & 63];
    enc[e++] = i + 1 < len ? b64[v >> 6 & 63] : '=', enc[e++] = i + 2 < len ? b64[v & 63] : '=';
  }
  enc[e] = 0;
  size_t cap = e + 2048;
  char *json = cw_alloc(cap, CW_MEM_GAME);
  int n = snprintf(json, cap,
    "{\"asset\":{\"version\":\"2.0\"},\"scene\":0,\"scenes\":[{\"nodes\":[0]}],\"nodes\":[{\"mesh\":0}],"
    "\"meshes\":[{\"primitives\":[{\"attributes\":{\"POSITION\":0,\"NORMAL\":1},\"material\":0}]}],"
    "\"materials\":[{\"pbrMetallicRoughness\":{\"metallicFactor\":0}}],"
    "\"buffers\":[{\"byteLength\":%zu,\"uri\":\"data:application/octet-stream;base64,%s\"}],"
    "\"bufferViews\":[{\"buffer\":0,\"byteOffset\":0,\"byteLength\":%zu},{\"buffer\":0,\"byteOffset\":%zu,\"byteLength\":%zu}],"
    "\"accessors\":[{\"bufferView\":0,\"componentType\":5126,\"count\":%d,\"type\":\"VEC3\",\"min\":[-0.05,0,0],\"max\":[0.05,1,0.1]},"
    "{\"bufferView\":1,\"componentType\":5126,\"count\":%d,\"type\":\"VEC3\"}]}",
    len, enc, nb, nb, nb, nv, nv);
  CHECK(cw_vfs_write(path, json, (size_t)n));
  cw_free(json);
}

static const char swap_scene[] =
  "[scene format=1]\n\n"
  "[node name=\"Root\" type=\"Node3D\"]\n\n"
  "[node name=\"Ground\" parent=\".\" type=\"Terrain3D\"]\n"
  "size_x = 64\nsize_z = 64\nregion_size = 32\n"
  "min_height = 0\nmax_height = 40\n"
  "heightmap = \"heights.r16\"\n\n"
  "[node name=\"Grass\" parent=\"Ground\" type=\"TerrainScatter3D\"]\n"
  "mesh = \"blade_flat.gltf#mesh/0/0\"\ndensity = 0.5\nmin_slope = 90\nseed = 6\n";

/* a live layer's mesh swapped at run time (curved blades for flat ones) draws the new mesh: before v0.85.0 the parts
 * loaded for the old one were kept and the swap did nothing. CONTROL: that old cache (cw__terrain_keep_meshes_test) */
static void test_scatter_mesh_swap(void) {
  blade_gltf("blade_flat.gltf", 1);
  blade_gltf("blade_curved.gltf", 3);
  cw_res flat = cw_res_load("blade_flat.gltf#mesh/0/0", CW_RES_MESH), curved = cw_res_load("blade_curved.gltf#mesh/0/0", CW_RES_MESH);
  const cw_mesh *fm = cw_res_mesh(flat), *cm = cw_res_mesh(curved);
  CHECK(fm && cm && fm->lod[0] && cm->lod[0] && fm->lod[0] != cm->lod[0]);
  cw_packed_scene *ps = cw_scene_parse(swap_scene, "terrain_swap.cwscene");
  CHECK(ps != NULL);
  if (!ps || !fm || !cm || !fm->lod[0] || !cm->lod[0]) {
    cw_res_release(flat), cw_res_release(curved);
    return;
  }
  cw_tree *tree = cw_tree_new();
  cw_node root = cw_scene_instance(ps);
  cw_node_add_child(cw_tree_root(tree), root);
  cw_node ground = cw_node_get(root, "Ground"), grass = cw_node_get(ground, "Grass");
  cw_terrain *t = cw_terrain_of(ground);
  CHECK(t != NULL);
  CHECK(cw__scatter_geometry(t, 0, 0, 0) == fm->lod[0]);
  static float inst[5 * 4096];
  int before = cw_terrain_scatter_cell(t, 0, 0, 0, inst, 4096);
  /* the control: the same mesh set again keeps the layer's mesh */
  cw_node_set(grass, "mesh", cw_val_string("blade_flat.gltf#mesh/0/0"));
  t = cw_terrain_of(ground);
  CHECK(cw__scatter_geometry(t, 0, 0, 0) == fm->lod[0]);
  /* the swap: applied the same tick (cw_terrain_of) */
  cw_node_set(grass, "mesh", cw_val_string("blade_curved.gltf#mesh/0/0"));
  t = cw_terrain_of(ground);
  CHECK(cw__scatter_geometry(t, 0, 0, 0) == cm->lod[0]);
  CHECK(cw__scatter_geometry(t, 0, 0, 0) != fm->lod[0]);
  CHECK(before > 0 && cw_terrain_scatter_cell(t, 0, 0, 0, inst, 4096) > 0); /* still placed */
  /* and back, by the next fixed tick */
  cw_node_set(grass, "mesh", cw_val_string("blade_flat.gltf#mesh/0/0"));
  cw_tree_fixed_update(tree, 1.0 / 60);
  CHECK(cw__scatter_geometry(cw_terrain_of(ground), 0, 0, 0) == fm->lod[0]);
  /* CONTROL: the old cache keeps the first mesh's parts, so the swap does nothing (the bug) */
  cw__terrain_keep_meshes_test = true;
  cw_node_set(grass, "mesh", cw_val_string("blade_curved.gltf#mesh/0/0"));
  t = cw_terrain_of(ground);
  CHECK(cw__scatter_geometry(t, 0, 0, 0) == fm->lod[0]); /* the control must show the bug */
  cw__terrain_keep_meshes_test = false;
  int ntri = cm->lod_triangles[0];
  FOLD(ntri);
  FOLD(before);
  cw_tree_free(tree);
  cw_res_release(flat), cw_res_release(curved);
  cw_vfs_remove("blade_flat.gltf"), cw_vfs_remove("blade_curved.gltf");
}

/* Editing one height changes neighboring surface normals. Both texture
 * uploads must be invalidated, while unrelated control data stays cached. */
static void test_height_texture_invalidation(void) {
  cw_terrain *t = make(64, 7);
  cw__terrain_gpu_update(t);
  tr_gpu *g = t->gpu;
  uint32_t hv = g->heights->version, nv = g->normals->version, cv = g->control->version;
  size_t bytes = (size_t)t->nx * t->nz * 4;
  unsigned char *before = cw_alloc(bytes, CW_MEM_RENDER);
  memcpy(before, g->normals->pixels, bytes);
  uint16_t h = cw_terrain_heights(t)[32 * t->nx + 32] > 32767 ? 0 : 65535;
  cw_terrain_set_heights(t, 32, 32, 1, 1, &h);
  cw__terrain_gpu_update(t);
  CHECK(g->heights->version > hv);
  CHECK(g->normals->version > nv);
  CHECK_EQ_INT(g->control->version, cv);
  CHECK(memcmp(before, g->normals->pixels, bytes) != 0);
  /* The adjacent sample uses the edited height in its central difference. */
  CHECK(memcmp(before + (32 * t->nx + 31) * 4,
               (unsigned char *)g->normals->pixels + (32 * t->nx + 31) * 4, 4) != 0);
  hv = g->heights->version; nv = g->normals->version;
  cw__terrain_gpu_update(t);
  CHECK_EQ_INT(g->heights->version, hv);
  CHECK_EQ_INT(g->normals->version, nv);
  cw_free(before);
  cw_terrain_destroy(t);
}

CW_TEST_SUITE("terrain", { "height_texture_invalidation", test_height_texture_invalidation }, { "height_exact", test_height_exact }, { "cdlod", test_cdlod }, { "physics", test_physics },
              { "branches", test_branches }, { "forest", test_forest }, { "vehicle", test_vehicle }, { "scatter", test_scatter }, { "scatter_part_lods", test_scatter_part_lods }, { "control", test_control },
              { "import", test_import }, { "scene_file", test_scene_file },
              { "density_map_late", test_density_map_late }, { "scatter_mesh_swap", test_scatter_mesh_swap })
