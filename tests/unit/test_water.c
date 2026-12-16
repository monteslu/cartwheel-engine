/* Water's CPU side (cartwheel/water.h): Gerstner displacement, the
 * height query that inverts the sideways motion, and the phase reduction.
 * Every result folds into unit.checksum, compared across hosts (the waves
 * feed buoyancy, so they must be the same bits everywhere). */
#include <math.h>
#include <time.h>

#include "cartwheel/water.h"
#include "cartwheel/scene_file.h"
#include "test.h"
#include "../../src/water/water_internal.h"

static cw_waves sea(void) {
  return (cw_waves){ .count = 3, .speed = 1,
                     .wave = { { 20, 12, 0.35f, 0.5f }, { 75, 7, 0.18f, 0.5f }, { -40, 3.5f, 0.06f, 0.4f } } };
}

/* the height over a displaced point is that point's height */
static void test_inverse(void) {
  cw_waves w = sea();
  float worst = 0;
  for (int i = 0; i < 40; i++) {
    float x0 = -30 + (float)i * 1.53f, z0 = 12 - (float)i * 0.71f;
    double t = 3.25 + i * 0.4;
    float p[3], n[3];
    cw_waves_displace(&w, x0, z0, t, p, n);
    float h = cw_waves_height(&w, p[0], p[2], t);
    float e = fabsf(h - p[1]);
    worst = e > worst ? e : worst;
    FOLD(h);
    FOLD(p);
    CHECK(n[1] > 0.5f && fabsf(n[0] * n[0] + n[1] * n[1] + n[2] * n[2] - 1) < 1e-4f);
  }
  cw_info("water: height query vs displaced point, worst %.6f m", worst);
  CHECK(worst < 2e-4f);
}

/* still water, one wave: the analytic form */
static void test_single(void) {
  cw_waves w = { .count = 1, .speed = 1, .wave = { { 0, 10, 0.5f, 0 } } };
  float p[3];
  /* steepness 0: a sine swell, no sideways motion */
  cw_waves_displace(&w, 2.5f, 0, 0, p, NULL);
  CHECK(fabsf(p[0] - 2.5f) < 1e-6f && fabsf(p[1] - 0.5f) < 1e-5f); /* sin(2 pi / 10 * 2.5) = 1 */
  /* the crest moves at sqrt(g / k) */
  double c = sqrt(9.81 / (6.283185307179586 / 10));
  float h0 = cw_waves_height(&w, 2.5f, 0, 0), h1 = cw_waves_height(&w, 2.5f + (float)c, 0, 1);
  CHECK(fabsf(h0 - h1) < 1e-4f);
  /* no waves: flat */
  cw_waves none = { .count = 0, .speed = 1 };
  CHECK(cw_waves_height(&none, 3, 4, 10) == 0);
  /* far into the run the phases stay exact: an hour in, the same as the time a period later */
  double period = 10 / c;
  float a = cw_waves_height(&w, 1, 0, 3600), b = cw_waves_height(&w, 1, 0, 3600 + period * 100);
  CHECK(fabsf(a - b) < 1e-3f);
  FOLD(a);
}

/* a grid of heights over a minute of time, hashed */
static void test_grid(void) {
  cw_waves w = sea();
  w.count = 4;
  w.wave[3] = (cw_water_wave){ 140, 2, 0.03f, 0.3f };
  for (int k = 0; k < 6; k++)
    for (int j = 0; j < 16; j++)
      for (int i = 0; i < 16; i++) {
        float h = cw_waves_height(&w, (float)i * 2.1f - 15, (float)j * 1.7f - 12, k * 10.25);
        FOLD(h);
      }
  CHECK(1);
}

static double wall_s(void) { /* a real clock (reported, never compared) */
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

static void test_cost(void) {
  cw_waves w = sea();
  w.count = 4;
  w.wave[3] = (cw_water_wave){ 140, 2, 0.03f, 0.3f };
  volatile float sink = 0;
  double t0 = wall_s();
  for (int i = 0; i < 100000; i++) sink += cw_waves_height(&w, (float)(i % 300) * 0.3f, (float)(i / 300) * 0.2f, 12.5);
  double t1 = wall_s();
  cw_info("water cost: cw_waves_height with 4 waves %.2f us a query (one thread)", (t1 - t0) * 1e6 / 100000);
  (void)sink;
  CHECK(1);
}

static void test_river(void) {
  cw_scene_register_builtin_types();
  cw_tree *t = cw_tree_new();
  cw_node n = cw_node_new("Water3D", "Reach");
  cw_node_add_child(cw_tree_root(t), n);
  cw_node_set(n, "size", cw_val_vec2(12, 32));
  cw_node_set(n, "wave_count", cw_val_int(0));
  float depth[32*12];
  for (int j = 0; j < 32; ++j)
    for (int i = 0; i < 12; ++i)
      depth[j*12+i] = (j == 22 && i == 6) || (j >= 12 && j < 16 && i < 6) ? 0 : 2;
  cw_river_desc desc = { .nx=12, .nz=32, .depth=depth, .discharge=24 };
  CHECK(cw_water_set_river(n, &desc));
  cw_river_sample a, b;
  CHECK(cw_water_river_at(n, 0.5f, -15.5f, &a));
  CHECK(cw_water_river_at(n, 2.5f, -2.5f, &b));
  CHECK(fabsf(a.current.z - 1) < 1e-5f && fabsf(b.current.z - 2) < 1e-5f);
  CHECK(!cw_water_river_at(n, 0.5f, 6.5f, &a));
  CHECK(cw_water_river_at(n, 0.5f, 7.5f, &a) && a.current.z < 0);
  CHECK(!cw_water_river_at(n, 100, 0, &a));
  CHECK(!cw_water_set_discharge(n, -1));
  CHECK(!cw_water_set_discharge(n, NAN));
  CHECK(cw_water_set_discharge(n, 48));
  cw_water_sample s;
  CHECK(cw_water_sample_at(n, 2.5f, -2.5f, 0, &s));
  CHECK(fabsf(s.velocity.z - 4) < 1e-5f);
  t3_vec3 swim = {0, 3, 0};
  CHECK(!cw_water_swim_velocity(n, 0.5f, 6.5f, (t3_vec3){0}, 0.2f, 1, &swim));
  CHECK(swim.z == 0);
  CHECK(cw_water_swim_velocity(n, 2.5f, -2.5f, (t3_vec3){0}, 0.2f, 1, &swim));
  CHECK(swim.z > 3.9f && swim.z < 4 && swim.y == 3);
  CHECK(cw_water_swim_velocity(n, 2.5f, -2.5f, (t3_vec3){0,0,-5}, 0.2f, 1, &swim));
  CHECK(swim.z < 0 && swim.y == 3);
  cw_river_stats start, end, replay;
  CHECK(cw_water_river_stats(n, &start));
  CHECK(start.max_flux_error < 1e-4f);
  for (int i = 0; i < 60; ++i) cw_tree_fixed_update(t, 1.0/60);
  CHECK(cw_water_river_stats(n, &end));
  CHECK(end.steps == 8 && start.hash == end.hash);
  desc.erosion = 10;
  desc.discharge = 48;
  desc.wind = 9;
  desc.fetch = 900;
  CHECK(cw_water_set_river(n, &desc));
  for (int i = 0; i < 240; ++i) cw_tree_fixed_update(t, 1.0/60);
  CHECK(cw_water_river_stats(n, &end));
  CHECK(end.steps == 32 && end.hash != start.hash && end.turbidity > 0);
  for (int k = 0; k < 3; ++k) {
    CHECK(end.exported[k] > 0);
    CHECK(end.bed[k] >= 0 && end.suspended[k] >= 0);
    CHECK(fabs(end.bed[k] + end.suspended[k] + end.exported[k] - start.bed[k]) < 1e-7);
  }
  CHECK(cw_water_set_river(n, &desc));
  for (int i = 0; i < 480; ++i) cw_tree_fixed_update(t, 1.0/120);
  CHECK(cw_water_river_stats(n, &replay));
  CHECK(replay.hash == end.hash);
  CHECK(cw_water_set_discharge(n, 0));
  for (int i = 0; i < 60; ++i) cw_tree_fixed_update(t, 1.0/60);
  CHECK(cw_water_river_stats(n, &replay));
  CHECK(replay.max_speed == 0 && replay.bed[1] > end.bed[1]);
  cw_waves wind;
  CHECK(cw_water_get_waves(n, &wind) && wind.count == 4);
  CHECK(wind.wave[0].wavelength > wind.wave[3].wavelength);
  CHECK(cw_water_wind_spectrum(0,0,900).count == 0);
  CHECK(cw_water_wind_spectrum(9,0,400).wave[0].amplitude < wind.wave[0].amplitude);
  /* A coarse surface drops sub-grid chop without moving the probes. */
  water3d *d = cw__water_data(n);
  d->built_size[0] = 12;
  d->built_size[1] = 32;
  d->built_sub = 96;
  cw__waves_prepare(&wind, 1, &d->ev);
  cw__river_filter_surface(d);
  CHECK(d->ev.a[0] == wind.wave[0].amplitude);
  CHECK(d->ev.a[1] > 0 && d->ev.a[1] < wind.wave[1].amplitude);
  CHECK(d->ev.a[3] == 0);
  cw_waves original;
  CHECK(cw_water_get_waves(n, &original) && original.wave[3].amplitude == wind.wave[3].amplitude);
  d->built_sub = 1024;
  cw__waves_prepare(&wind, 1, &d->ev);
  cw__river_filter_surface(d);
  CHECK(d->ev.a[3] == wind.wave[3].amplitude);
  depth[0] = NAN;
  CHECK(!cw_water_set_river(n, &desc));
  CHECK(cw_water_river_stats(n, &replay) && replay.steps == 40);
  CHECK(cw_water_set_river(n, NULL));
  CHECK(!cw_water_river_at(n, 0, 0, &a));
  CHECK(cw_water_get_waves(n, &wind) && wind.count == 0);
  cw_tree_free(t);
}

static void test_ocean(void) {
  cw_scene_register_builtin_types();
  cw_tree *t = cw_tree_new();
  cw_node n = cw_node_new("Water3D", "Sea");
  cw_node_add_child(cw_tree_root(t), n);
  cw_node_set(n, "wave_count", cw_val_int(0));
  CHECK(cw_water_height_at(n, 3, -11, 5) == 0);
  cw_node_set(n, "ocean_height", cw_val_float(2));
  cw_node_set(n, "ocean_heading", cw_val_float(26));
  cw_node_set(n, "ocean_seed", cw_val_int(19));
  cw_water_sample a, b;
  CHECK(cw_water_sample_at(n, 3, -11, 5, &a));
  double sum=0, sq=0, corr[3]={0}, den[3]={0};
  /* A single tiled field would correlate perfectly at its wrap vector.
   * Check each lattice against the combined surface over a wide area. */
  const float angle[]={0.19f,-0.58f,1.03f}, span[]={10.73f,5.13f,2.21f};
  for (int i=0;i<4096;i++) {
    float x=(i%64-32)*8.17f, z=(i/64-32)*9.53f;
    float h=cw_water_height_at(n,x,z,5);
    sum+=h;
    sq+=h*h;
    for (int j=0;j<3;j++) {
      float dx=24*span[j]*cosf(angle[j]), dz=24*span[j]*sinf(angle[j]);
      float g=cw_water_height_at(n,x+dx,z+dz,5);
      corr[j]+=h*g;
      den[j]+=g*g;
    }
  }
  cw_info("ocean: mean %.4f, significant height %.3f, wrap correlations %.3f %.3f %.3f",
          sum/4096,4*sqrt(sq/4096),corr[0]/sqrt(sq*den[0]),corr[1]/sqrt(sq*den[1]),corr[2]/sqrt(sq*den[2]));
  CHECK(fabs(sum/4096)<0.05 && 4*sqrt(sq/4096)>1.9 && 4*sqrt(sq/4096)<2.1);
  for (int j=0;j<3;j++) CHECK(fabs(corr[j]/sqrt(sq*den[j]))<0.62);
  float h0=cw_water_height_at(n,3,-11,4.99), h1=cw_water_height_at(n,3,-11,5.01);
  CHECK(fabsf((h1-h0)/0.02f-a.velocity.y)<0.001f);
  CHECK(fabsf(t3_vec3_length(a.normal)-1)<1e-5f && a.normal.y>0.5f);
  CHECK(isfinite(cw_water_height_at(n,-3,47,86400.5)));
  cw_water_sample_at(n,3,-11,5,&b);
  CHECK(a.height==b.height && a.velocity.y==b.velocity.y && a.normal.x==b.normal.x);
  FOLD(a.height);
  FOLD(a.velocity.y);
  FOLD(a.normal);
  cw_node_set(n,"ocean_seed",cw_val_int(20));
  CHECK(fabsf(cw_water_height_at(n,3,-11,5)-a.height)>1e-4f);
  cw_node_set(n,"ocean_seed",cw_val_int(19));
  CHECK(cw_water_height_at(n,3,-11,5)==a.height);
  float shelter[4]={0};
  cw_water_set_wave_mask(n,shelter,2,2);
  cw_water_sample_at(n,3,-11,5,&b);
  CHECK(b.height==0 && b.velocity.y==0 && b.normal.y==1);
  cw_tree_free(t);
}

CW_TEST_SUITE("water", { "ocean", test_ocean }, { "river", test_river }, { "inverse", test_inverse }, { "single", test_single }, { "grid", test_grid }, { "cost", test_cost })
