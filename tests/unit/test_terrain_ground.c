/* cartwheel/terrain.h: props on the ground as it is drawn.
 *   drawn-height  cw_terrain_drawn_height_from equals the drawn mesh: the
 *                 selection's own patches (t->patches), each vertex placed
 *                 as the vertex stage places it (terrain_shading.mjs, run
 *                 here independently of the engine's copy), the triangle
 *                 under each point, at 20 000 points from 10 to 200 m, from
 *                 three cameras at High and at Very Low;
 *   follow        2 000 rocks set on steep faces (over 37 degrees) from 10
 *                 to 200 m on cw_terrain_height_at's ground, followed
 *                 (cw_terrain_follow): every base within 1 cm of the drawn
 *                 mesh under it, from every camera and preset, as the
 *                 camera moves (the levels change under them); the control
 *                 is the same rocks not followed (the float it fixes: some
 *                 over 1 m above the drawn face; CW_TEST_TERRAIN_NO_FOLLOW=1
 *                 makes the followed ones the control, which the gate's
 *                 control run must fail on). A rock placed again by its
 *                 owner takes its new height, a mesh (not instanced) follows
 *                 too, and unfollow puts both back where they were placed. */
#include <math.h>
#include <string.h>

#include "cartwheel/quality.h"
#include "cartwheel/terrain.h"
#include "terrain/terrain_internal.h"
#include "test.h"

static cw_terrain *make(void) {
  cw_terrain_def d = cw_terrain_default_def();
  d.size_x = d.size_z = 640;
  d.region_size = 64;
  d.vertex_spacing = 1;
  d.min_height = -4;
  d.max_height = 90;
  d.grid_quads = 32;
  d.lod0_range = 48; /* (raised to the crack-free least: 144 m) */
  d.origin = (t3_vec3){ -320, 0, -320 };
  cw_terrain *t = cw_terrain_create(&d);
  cw_terrain_generate(t, 5, 60, 6, 1.0f); /* rough hills with steep faces */
  return t;
}

/* ── the drawn mesh, from the patches (the shader's formula; not the engine's code) ── */
static float q_at(const cw_terrain *t, int x, int z) {
  x = CW_CLAMP(x, 0, t->nx - 1), z = CW_CLAMP(z, 0, t->nz - 1);
  return (float)t->h[z * t->nx + x];
}
/* terrain_shading.mjs positionNode: odd vertices morph toward the coarser level's edge or diagonal midpoint */
static float vtx(const cw_terrain *t, int lod, int tx, int tz, t3_vec3 cam) {
  const cw_terrain_def *d = &t->def;
  float step = exp2f((float)lod);
  float ox = fmodf((float)tx / (2 * step), 1) * 2, oz = fmodf((float)tz / (2 * step), 1) * 2;
  float h0 = q_at(t, tx, tz);
  float ha = q_at(t, (int)((float)tx - ox * step), (int)((float)tz + oz * step));
  float hb = q_at(t, (int)((float)tx + ox * step), (int)((float)tz - oz * step));
  float wx = d->origin.x + (float)tx * d->vertex_spacing, wz = d->origin.z + (float)tz * d->vertex_spacing;
  float y0 = d->origin.y + d->min_height + h0 * t->sy;
  float dx = wx - cam.x, dy = y0 - cam.y, dz = wz - cam.z, dist = sqrtf(dx * dx + dy * dy + dz * dz);
  float range = t->range[0] * exp2f((float)lod * log2f(d->lod_ratio));
  float prev = lod > 0 ? range * exp2f(-log2f(d->lod_ratio)) : 0, end = range * 0.985f;
  float start = prev + (end - prev) * d->morph_start;
  float k = CW_CLAMP((dist - start) / CW_MAX(end - start, 1e-3f), 0, 1);
  return h0 * (1 - k) + (ha + hb) * 0.5f * k;
}
static float drawn_mesh(const cw_terrain *t, float x, float z, t3_vec3 cam, int *lod) {
  const cw_terrain_def *d = &t->def;
  float fx = (x - d->origin.x) / d->vertex_spacing, fz = (z - d->origin.z) / d->vertex_spacing;
  for (int i = 0; i < t->patches.count; i++) {
    const tr_patch *p = &t->patches.data[i];
    if (fx < (float)p->x || fz < (float)p->z || fx >= (float)(p->x + p->size) || fz >= (float)(p->z + p->size)) continue;
    int step = 1 << p->lod;
    int cx = p->x + (int)floorf((fx - (float)p->x) / (float)step) * step, cz = p->z + (int)floorf((fz - (float)p->z) / (float)step) * step;
    float u = (fx - (float)cx) / (float)step, v = (fz - (float)cz) / (float)step;
    float h00 = vtx(t, p->lod, cx, cz, cam), h10 = vtx(t, p->lod, cx + step, cz, cam);
    float h01 = vtx(t, p->lod, cx, cz + step, cam), h11 = vtx(t, p->lod, cx + step, cz + step, cam);
    /* Box3D's split: the diagonal from (x, z + 1) to (x + 1, z) */
    float h = u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
    if (lod) *lod = p->lod;
    return d->origin.y + d->min_height + h * t->sy;
  }
  return NAN;
}

static uint32_t rs = 777;
static float rnd(void) {
  rs = rs * 1664525u + 1013904223u;
  return (float)(rs >> 8) / 16777216.0f;
}

static const t3_vec3 CAMS[] = { { 0, 0, 0 }, { -120, 0, 60 }, { 90, 0, -150 } };
#define NCAM ((int)CW_ARRAY_LEN(CAMS))

static t3_vec3 cam_at(cw_terrain *t, int i, float dx) {
  t3_vec3 c = CAMS[i];
  c.x += dx;
  c.y = cw_terrain_height_at(t, c.x, c.z) + 2.5f;
  return c;
}

static void test_drawn_height(void) {
  cw_terrain *t = make();
  int bad = 0, n = 0, coarse = 0;
  float worst = 0;
  for (int q = 0; q < 2; q++) {
    cw_terrain_set_quality(t, q ? CW_QUALITY_VERY_LOW : CW_QUALITY_HIGH);
    for (int ci = 0; ci < NCAM; ci++) {
      t3_vec3 cam = cam_at(t, ci, 0);
      cw_terrain_update(t, cam, NULL);
      for (int i = 0; i < 20000 / (2 * NCAM); i++) {
        float a = rnd() * CW_TAU, r = 10 + 190 * rnd();
        float x = cam.x + cw_cos(a) * r, z = cam.z + cw_sin(a) * r;
        int lod = 0;
        float m = drawn_mesh(t, x, z, cam, &lod);
        if (m != m) continue; /* (off the terrain) */
        float e = fabsf(cw_terrain_drawn_height_from(t, cam, x, z) - m);
        float e2 = fabsf(cw_terrain_drawn_height_at(t, x, z) - m);
        worst = CW_MAX(worst, CW_MAX(e, e2));
        bad += e > 0.002f || e2 > 0.002f;
        coarse += lod > 0;
        n++;
      }
    }
  }
  cw_info("drawn_height: %d points (%d on coarser levels), worst %.5f m off the drawn mesh", n, coarse, worst);
  CHECK_EQ_INT(bad, 0);
  CHECK(n > 15000 && coarse > n / 4);
  cw_terrain_destroy(t);
}

/* the rocks' bases against the drawn mesh: worst gap of the followed and the unfollowed set (+ above) */
static void gaps(cw_terrain *t, t3_instanced_mesh *im, t3_vec3 cam, float *worst_abs, float *worst_up) {
  const float *m = t3_attribute_f32(im->instance_matrix);
  for (int i = 0; i < im->count; i++) {
    float x = m[16 * i + 12], y = m[16 * i + 13], z = m[16 * i + 14];
    float g = y - drawn_mesh(t, x, z, cam, NULL);
    if (g != g) continue;
    *worst_abs = CW_MAX(*worst_abs, fabsf(g));
    *worst_up = CW_MAX(*worst_up, g);
  }
}

static void test_follow(void) {
  cw_terrain *t = make();
  bool control = cw_test_env("CW_TEST_TERRAIN_NO_FOLLOW") != NULL;
  t3_geometry *g = t3_box_geometry_new(1, 1, 1, 1, 1, 1);
  t3_material *mat = t3_mesh_basic_material_new(0x808080);
  enum { N = 2000 };
  t3_instanced_mesh *fol = t3_instanced_mesh_new(g, mat, N), *raw = t3_instanced_mesh_new(g, mat, N);
  t3_vec3 c0 = cam_at(t, 0, 0);
  int placed = 0;
  while (placed < N) {
    float a = rnd() * CW_TAU, r = 10 + 190 * rnd();
    float x = c0.x + cw_cos(a) * r, z = c0.z + cw_sin(a) * r;
    if (cw_terrain_normal_at(t, x, z).y > 0.8f) continue; /* steep faces only */
    t3_mat4 mm = { { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, cw_terrain_height_at(t, x, z), z, 1 } };
    t3_instanced_mesh_set_matrix_at(fol, placed, &mm);
    t3_instanced_mesh_set_matrix_at(raw, placed, &mm);
    placed++;
  }
  /* a plain mesh followed too: one rock as its own object */
  t3_mesh *one = t3_mesh_new(g, mat);
  const float *f0 = t3_attribute_f32(fol->instance_matrix);
  one->base.position = (t3_vec3){ f0[12], f0[13], f0[14] };
  float one_placed = f0[13];
  cw_terrain_update(t, c0, NULL);

  if (!control) {
    cw_terrain_follow(t, &fol->mesh.base);
    cw_terrain_follow(t, &one->base);
    /* Pick a point the camera sees on a coarser slope. Registering a
     * new follower must not consume a pending move of the first. */
    float *m = t3_attribute_f32(fol->instance_matrix);
    const float *original = t3_attribute_f32(raw->instance_matrix);
    int i = 0;
    while (i < N && fabsf(m[16 * i + 13] - original[16 * i + 13]) < 0.5f) i++;
    CHECK(i < N);
    if (i < N) {
      float *p = m + 16 * i + 12;
      float drawn = p[1], placed_y = original[16 * i + 13];
      p[1] = placed_y + 3;
      t3_mesh *extra = t3_mesh_new(g, mat);
      extra->base.position = (t3_vec3){ p[0], placed_y, p[2] };
      cw_terrain_follow(t, &extra->base);
      CHECK(fabsf(extra->base.position.y - drawn) < 0.001f);
      CHECK(p[1] == placed_y + 3);
      cw_terrain_unfollow(t, &extra->base);
      t3_release(extra);
      p[1] = drawn;
    }
  }
  float fa = 0, fu = 0, ra = 0, ru = 0, one_gap = 0;
  int frames = 0;
  for (int q = 0; q < 2; q++) {
    cw_terrain_set_quality(t, q ? CW_QUALITY_VERY_LOW : CW_QUALITY_HIGH);
    for (int ci = 0; ci < NCAM; ci++)
      for (int s = 0; s < 6; s++) { /* the camera walks: levels and morphs change under the rocks */
        t3_vec3 cam = cam_at(t, ci, (float)s * 9);
        cw_terrain_update(t, cam, NULL);
        gaps(t, fol, cam, &fa, &fu);
        gaps(t, raw, cam, &ra, &ru);
        float og = one->base.position.y - drawn_mesh(t, one->base.position.x, one->base.position.z, cam, NULL);
        if (og == og) one_gap = CW_MAX(one_gap, fabsf(og));
        frames++;
      }
  }
  cw_info("follow: %d rocks on steep faces over %d frames: followed worst %.4f m (%.4f above), not followed worst %.3f m "
          "(%.3f above), the mesh %.4f m",
          N, frames, fa, fu, ra, ru, one_gap);
  CHECK(fa < 0.01f);    /* every base on the drawn face, within 1 cm */
  CHECK(one_gap < 0.01f);
  CHECK(ru > 1.0f);     /* the control: placed on the samples' ground, some float over 1 m at a distance */
  /* placed again by its owner: the new height is the placement, the offset taken from there */
  float *fm = t3_attribute_f32(fol->instance_matrix);
  t3_vec3 cam = cam_at(t, 0, 0);
  int far_i = -1;
  for (int i = 0; i < N && far_i < 0; i++) {
    float dx = fm[16 * i + 12] - cam.x, dz = fm[16 * i + 14] - cam.z;
    if (dx * dx + dz * dz > 150 * 150) far_i = i;
  }
  CHECK(far_i >= 0);
  if (far_i >= 0 && !control) {
    float x = fm[16 * far_i + 12], z = fm[16 * far_i + 14];
    fm[16 * far_i + 13] = cw_terrain_height_at(t, x, z) + 3; /* the owner lifts it 3 m */
    cw_terrain_update(t, cam, NULL);
    CHECK(fabsf(fm[16 * far_i + 13] - (cw_terrain_drawn_height_from(t, cam, x, z) + 3)) < 0.01f);
    /* unfollow: back on the samples' ground (where it was placed) */
    cw_terrain_unfollow(t, &fol->mesh.base);
    cw_terrain_unfollow(t, &one->base);
    CHECK(fabsf(fm[16 * far_i + 13] - (cw_terrain_height_at(t, x, z) + 3)) < 0.001f);
    CHECK(fabsf(one->base.position.y - one_placed) < 0.001f);
    float before = fm[16 * far_i + 13];
    cw_terrain_update(t, cam_at(t, 1, 0), NULL);
    CHECK_EQ_INT(fm[16 * far_i + 13] == before, 1); /* no longer moved */
  }
  FOLD(fa), FOLD(ra);
  t3_release(fol), t3_release(raw), t3_release(one), t3_release(g), t3_release(mat);
  cw_terrain_destroy(t);
}

/* Two points in a patch share a level but not a height. Distant patches
 * can land in the same slot. Compare both, including the sample exactly
 * on each boundary, against a fresh tree walk. */
static void test_level_cache(void) {
  cw_terrain *t = make();
  int grid = t->def.grid_quads;
  int count = t->lnx[0] * t->lnz[0];
  int mismatches = 0, different = 0;
  for (int ci = 0; ci < NCAM; ci++) {
    t3_vec3 cam = cam_at(t, ci, 0);
    cw_terrain_update(t, cam, NULL);
    tr_level_cache cache = { 0 };
    int stride = (int)CW_ARRAY_LEN(cache.slots);
    for (int i = 0; i < count; i++) {
      float first = 0;
      for (int j = i; j < count; j += stride) {
        float x = (float)(j % t->lnx[0] * grid), z = (float)(j / t->lnx[0] * grid);
        float samples[][2] = { { x, z }, { x + 1.75f, z + 0.5f }, { x + (float)grid - 0.01f, z + 3 }, { x + (float)grid, z } };
        for (int k = 0; k < 4; k++) {
          float fx = samples[k][0], fz = samples[k][1];
          float ref = cw__terrain_lod_offset(t, cam, fx, fz, NULL);
          if (cw__terrain_lod_offset(t, cam, fx, fz, &cache) != ref) mismatches++;
          if (k == 1) {
            if (i == j) first = ref;
            else if (first != ref) different++;
          }
        }
      }
    }
  }
  CHECK(different > 0);
  CHECK_EQ_INT(mismatches, 0);
  cw_terrain_destroy(t);
}

static void test_cases(void) {
  test_drawn_height();
  test_follow();
  test_level_cache();
}

/* (late: the control's switch, CW_TEST_TERRAIN_NO_FOLLOW, reaches a cart at frame 2) */
static void test_none(void) {}
void cw_test_late(void) { test_cases(); }

CW_TEST_SUITE("terrain_ground", { "setup", test_none })
