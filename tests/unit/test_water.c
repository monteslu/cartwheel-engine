/* Water's CPU side (cartwheel/water.h): Gerstner displacement, the
 * height query that inverts the sideways motion, and the phase reduction.
 * Every result folds into unit.checksum, compared across hosts (the waves
 * feed buoyancy, so they must be the same bits everywhere). */
#include <math.h>
#include <time.h>

#include "cartwheel/water.h"
#include "cartwheel/physics_nodes.h"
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

static void test_shallows(void) {
  cw_scene_register_builtin_types();
  cw_tree *t = cw_tree_new();
  cw_node n = cw_node_new("Water3D", "Shallows");
  cw_node_add_child(cw_tree_root(t), n);
  cw_node_set(n, "size", cw_val_vec2(12, 8));
  cw_node_set(n, "ripple_cells", cw_val_int(96));
  cw_node_set(n, "shallow_ripples", cw_val_bool(true));
  cw_node_set(n, "breaker_foam", cw_val_float(1));
  cw_node_set(n, "ripple_speed", cw_val_float(10));
  float h[8*12];
  for (int i = 0; i < 96; i++) h[i] = i%12 == 6 ? 0 : i%12 < 6 ? 0.25f : 2;
  cw_node_set(n, "floor_map_size", cw_val_int(12));
  h[0] = 4;
  CHECK(cw_water_set_floor_depth(n, h, 12, 8));
  h[0] = NAN;
  CHECK(!cw_water_set_floor_depth(n, h, 12, 8));
  CHECK(cw_water_floor_depth_at(n, -5.5f, -3.5f) == 4);
  CHECK(cw_water_floor_depth_at(n, 0.5f, 0) == 0);
  CHECK(cw_water_floor_depth_at(n, 5.5f, 3.5f) == 2);
  h[0] = -1;
  CHECK(!cw_water_set_floor_depth(n, h, 12, 8));
  h[0] = 0.25f;
  CHECK(!cw_water_set_floor_depth(n, h, 8, 12));
  CHECK(cw_water_set_floor_depth(n, h, 12, 8));
  CHECK(cw_water_floor_depth_at(n, -5.5f, -3.5f) == 0.25f);
  cw_river_desc river = {.nx=12,.nz=8,.depth=h};
  CHECK(cw_water_set_river(n, &river));
  CHECK(!cw_water_set_floor_depth(n, h, 12, 8));
  cw_tree_fixed_update(t, 1.0/60);
  water3d *d = cw__water_data(n);
  CHECK(d && d->rip_h);
  if (d && d->rip_h) {
    int nx = d->rip_nx, nz = d->rip_nz;
    int k = nx*(nz/2)+nx/3;
    d->rip_h[k] = 0.5f;
    d->rip_awake = true;
    cw_tree_fixed_update(t, 1.0/60);
    CHECK(d->rip_depth && d->rip_depth[k] == 0.25f);
    CHECK(d->rip_h[k] <= 0.098f && d->rip_f[k] > 0.5f);
    float peak = 0;
    for (int i = 0; i < 120; i++) {
      cw_tree_fixed_update(t, 1.0/60);
      for (int z = 0; z < nz; z++) for (int x = nx/2; x < nx; x++)
        peak = fmaxf(peak, fabsf(d->rip_h[z*nx+x]) + d->rip_f[z*nx+x]);
    }
    CHECK(peak == 0);
    cw_node_set(n, "shallow_ripples", cw_val_bool(false));
    cw_water_splash(n,0,0,0.4f,0.03f,0);
    cw_tree_fixed_update(t, 1.0/60);
    CHECK(!d->rip_depth);
    CHECK(fabsf(cw_water_ripple_at(n,0,0)) > 0.001f);
    uint32_t bits = cw_water_ripple_hash(n);
    FOLD(bits);
  }
  cw_tree_free(t);
}

static void test_waterfall(void) {
  cw_waterfall f={.lip={-3,4.905f,0},.vx=3,.width=4,.discharge=3,.wind_x=-2,.wind_z=4,.seed=717};
  cw_waterfall_impact a,b;
  CHECK(cw_waterfall_evaluate(&f,&a));
  CHECK(fabsf(a.flight-1)<1e-6f && fabsf(a.center.x)<1e-6f && a.center.y==0);
  CHECK(fabsf(a.velocity.y+9.81f)<1e-5f && a.velocity.x==3);
  CHECK(fabsf(a.thickness*f.width*t3_vec3_length(a.velocity)-3)<1e-5f);
  f.discharge=1;
  CHECK(cw_waterfall_evaluate(&f,&b));
  CHECK(b.mist_speed<a.mist_speed && b.spray_speed<a.spray_speed);
  f.discharge=3;
  f.pool_y=5;
  CHECK(!cw_waterfall_evaluate(&f,&b) && b.mist_speed<a.mist_speed);
  f.pool_y=0;
  CHECK(!cw_waterfall_evaluate(NULL,&b) && !cw_waterfall_evaluate(&f,NULL));
  FOLD(a.spray_speed);
  cw_scene_register_builtin_types();
  cw_tree *tree=cw_tree_new();
  cw_node n=cw_node_new("Water3D","Pool");
  cw_node spray=cw_node_new("GPUParticles3D","Spray"), mist=cw_node_new("GPUParticles3D","Mist");
  cw_node_add_child(cw_tree_root(tree),n);
  cw_node_add_child(cw_tree_root(tree),spray);
  cw_node_add_child(cw_tree_root(tree),mist);
  cw_node_set(n,"size",cw_val_vec2(16,16));
  cw_node_set(n,"ripple_cells",cw_val_int(96));
  cw_tree_fixed_update(tree,1.0/60);
  water3d *d=cw__water_data(n);
  CHECK(d && d->rip_h);
  if (d && d->rip_h) {
    uint32_t start=cw_water_ripple_hash(n);
    cw_waterfall_step(n,&f,spray,mist);
    uint32_t changed=cw_water_ripple_hash(n);
    CHECK(changed!=start);
    FOLD(changed);
    cw_value prop;
    CHECK(cw_node_get_prop(mist,"gravity",&prop) && prop.v[0]==-1 && prop.v[2]==2);
    CHECK(cw_node_get_prop(spray,"speed_max",&prop) && prop.f==a.spray_speed);
    t3_vec3 p=cw_node3d_position(spray);
    CHECK(fabsf(p.z)<=2 && fabsf(p.x)<1e-6f && p.y==0);
    CHECK(cw_node3d_position(mist).z==0);
    double net=0,mass=0;
    int bubbles=0;
    for (int i=0;i<d->rip_nx*d->rip_nz;i++) {
      net+=d->rip_h[i];
      mass+=fabs(d->rip_h[i]);
      bubbles+=d->rip_f[i]>0;
    }
    CHECK(bubbles>10 && fabs(net)<1e-6 && mass>0.01);
    f.wind_x=NAN;
    cw_waterfall_step(n,&f,spray,mist);
    CHECK(cw_water_ripple_hash(n)==changed && cw_node_get_prop(spray,"emitting",&prop) && prop.b);
    f.wind_x=0;
    f.discharge=0;
    cw_waterfall_step(n,&f,spray,mist);
    CHECK(cw_water_ripple_hash(n)==changed && cw_node_get_prop(spray,"emitting",&prop) && !prop.b);
    CHECK(cw_node_get_prop(mist,"emitting",&prop) && !prop.b);
    f.discharge=3;
    f.lip.z=100;
    cw_waterfall_step(n,&f,(cw_node){0},(cw_node){0});
    CHECK(cw_water_ripple_hash(n)==changed);
    f.lip.z=7.75f;
    f.lip.x=0;
    f.vx=0;
    f.vz=0.1f;
    cw_waterfall_step(n,&f,(cw_node){0},(cw_node){0});
    CHECK(cw_water_ripple_hash(n)!=changed);
    net=0;
    for (int i=0;i<d->rip_nx*d->rip_nz;i++) net+=d->rip_h[i];
    CHECK(fabs(net)<1e-6);
  }
  cw_tree_free(tree);
}

static void test_propeller(void) {
  cw_propeller_jet j = {0,0,0.2f,0.5f,0,8,0.75f,123};
  t3_vec3 v = cw_water_jet_velocity(&j, 0, 0, 0.2f);
  CHECK(v.x == 0 && v.y == 0 && v.z == 8);
  CHECK(cw_water_jet_velocity(&j, 0, -1, 0.2f).z == 0);
  CHECK(cw_water_jet_velocity(&j, 0, 12, 0.2f).z == 0);
  CHECK(cw_water_jet_velocity(&j, 0, 2, 0.2f).z > cw_water_jet_velocity(&j, 0, 4, 0.2f).z);
  t3_vec3 a = cw_water_jet_velocity(&j, 0.25f, 1, 0.2f);
  t3_vec3 b = cw_water_jet_velocity(&j, -0.25f, 1, 0.2f);
  CHECK(a.y == -b.y && a.y < 0 && a.z == b.z);
  FOLD(a.y);
  cw_scene_register_builtin_types();
  cw_tree *t = cw_tree_new();
  cw_node n = cw_node_new("Water3D", "Wash");
  cw_node_add_child(cw_tree_root(t), n);
  cw_node_set(n, "size", cw_val_vec2(16, 16));
  cw_node_set(n, "ripple_cells", cw_val_int(96));
  cw_tree_fixed_update(t, 1.0/60);
  water3d *d = cw__water_data(n);
  CHECK(d && d->rip_h);
  if (d && d->rip_h) {
    uint32_t start = cw_water_ripple_hash(n);
    j.depth = 10;
    cw_water_propeller(n, &j, 1);
    CHECK(cw_water_ripple_hash(n) == start);
    j.depth = 0.2f;
    cw_water_propeller(n, &j, 1);
    uint32_t changed = cw_water_ripple_hash(n);
    CHECK(changed != start);
    FOLD(changed);
    double net = 0, mass = 0;
    for (int i = 0; i < d->rip_nx*d->rip_nz; i++) {
      net += d->rip_h[i];
      mass += fabs(d->rip_h[i]);
    }
    CHECK(fabs(net) < 1e-6 && mass > 0.01);
    j.vx = NAN;
    cw_water_propeller(n, &j, 1);
    CHECK(cw_water_ripple_hash(n) == changed);
  }
  cw_tree_free(t);
}

/* One physics step with a 1000 kg cube. Compare identical projected areas
 * across orientations, probe counts and velocities relative to the river. */
static t3_vec3 tow(float yaw, float y, t3_vec3 v, t3_vec3 area, const char *probes, bool river, float *spin) {
  cw_tree *t = cw_tree_new();
  cw_node n = cw_node_new("Water3D", "Stream");
  cw_node_set(n, "wave_count", cw_val_int(0));
  cw_node_set(n, "size", cw_val_vec2(12, 32));
  cw_node_add_child(cw_tree_root(t), n);
  if (river) {
    float depth[32*12];
    for (int i = 0; i < 32*12; i++) depth[i] = 2;
    cw_river_desc desc = { .nx=12, .nz=32, .depth=depth, .discharge=48 };
    CHECK(cw_water_set_river(n, &desc));
  }
  cw_node hull = cw_node_new("RigidBody3D", "Hull");
  cw_node3d_set_position(hull, (t3_vec3){0,y,0});
  cw_node3d_set_rotation(hull, (t3_vec3){0,yaw,0});
  cw_node_set(hull, "density", cw_val_float(1000));
  cw_node shape = cw_node_new("CollisionShape3D", "Shape");
  cw_node_set(shape, "size", cw_val_vec3(1,1,1));
  cw_node_add_child(hull, shape);
  cw_node b = cw_node_new("Buoyancy3D", "Float");
  CHECK(cw_node_set(b, "drag_area", cw_val_vec3(area.x,area.y,area.z)));
  cw_node_set(b, "linear_drag", cw_val_float(0));
  cw_node_set(b, "probes", cw_val_string(probes));
  cw_node_add_child(hull, b);
  cw_node_add_child(cw_tree_root(t), hull);
  cw_body3d body = cw_collision_object3d_body(hull);
  CHECK(fabsf(cw_body3d_mass(body) - 1000) < 0.1f);
  if (spin) {
    cw_node_set(b, "angular_drag", cw_val_float(0));
    cw_body3d_set_angular_velocity(body, (t3_vec3){0,*spin,0});
  }
  cw_body3d_set_velocity(body, v);
  cw_tree_fixed_update(t, 1.0/60);
  t3_vec3 out = cw_body3d_velocity(body);
  if (spin) *spin = cw_body3d_angular_velocity(body).y;
  cw_tree_free(t);
  return out;
}

static void test_drag_area(void) {
  cw_scene_register_builtin_types();
  t3_vec3 side = {3,0,0}, v = {4,0,2};
  t3_vec3 a = tow(0,-1,v,side,"0 0 0",false,NULL);
  t3_vec3 b = tow(0,-1,v,side,"0 0 -0.4, 0 0 0.4",false,NULL);
  t3_vec3 c = tow(1.5707963f,-1,v,side,"0 0 0",false,NULL);
  t3_vec3 dry = tow(0,1,v,side,"0 0 0",false,NULL);
  t3_vec3 drift = tow(0,-1,v,(t3_vec3){0,0,3},"0 0 0",true,NULL);
  t3_vec3 pull = tow(1.5707963f,-1,(t3_vec3){0},side,"0 0 0",true,NULL);
  t3_vec3 half = tow(0,-0.125f,v,side,"0 0 0",false,NULL);
  t3_vec3 sink = tow(0,-1,(t3_vec3){0,-4,0},(t3_vec3){0,3,0},"0 0 0",false,NULL);
  t3_vec3 stiff = tow(0,-1,v,(t3_vec3){3000,0,0},"0 0 0",false,NULL);
  CHECK(fabsf(half.x - 4/1.05f) < 0.001f);
  CHECK(fabsf(sink.y + 4/1.1f) < 0.001f);
  CHECK(stiff.x > 0 && stiff.x < 0.05f);
  CHECK(fabsf(a.x - 4/1.1f) < 0.001f && fabsf(a.z - 2) < 0.001f);
  CHECK(fabsf(a.x - b.x) < 1e-5f);
  CHECK(fabsf(c.x - 4) < 0.001f && fabsf(c.z - 2/1.05f) < 0.001f);
  CHECK(fabsf(dry.x - 4) < 0.001f);
  CHECK(fabsf(drift.z - 2) < 0.001f);
  CHECK(fabsf(pull.z - (2 - 2/1.05f)) < 0.001f);
  /* The ends move in opposite directions. Drag should brake yaw without
   * accelerating the centre of mass, even with angular_drag disabled. */
  float spin = 4;
  t3_vec3 turning = tow(0,-1,(t3_vec3){0},side,"0 0 -0.4, 0 0 0.4",false,&spin);
  CHECK(spin > 3.8f && spin < 3.9f);
  CHECK(fabsf(turning.x) < 1e-5f && fabsf(turning.z) < 1e-5f);
  FOLD(spin);
  FOLD(a.x);
  FOLD(c.z);
  FOLD(pull.z);
}

static void test_hull(void) {
  cw_scene_register_builtin_types();
  cw_tree *t = cw_tree_new();
  cw_node n = cw_node_new("Water3D", "Stream");
  cw_node ref = cw_node_new("Water3D", "Reference");
  cw_node_add_child(cw_tree_root(t), ref);
  cw_node_set(ref, "size", cw_val_vec2(12, 32));
  cw_node_set(ref, "ripple_cells", cw_val_int(96));
  cw_node_add_child(cw_tree_root(t), n);
  cw_node_set(n, "size", cw_val_vec2(12, 32));
  cw_node_set(n, "ripple_cells", cw_val_int(96));
  cw_tree_fixed_update(t, 1.0/60);
  float depth[32*12];
  for (int i = 0; i < 32*12; i++) depth[i] = 2;
  cw_river_desc desc = { .nx=12, .nz=32, .depth=depth, .discharge=96 };
  CHECK(cw_water_set_river(n, &desc));
  cw_river_sample flow;
  CHECK(cw_water_river_at(n, 0, 0, &flow) && flow.current.z > 3);
  t3_vec3 zero = {0};
  uint32_t start = cw_water_ripple_hash(n);
  cw__hull_ripples(n, zero, flow.current, 1, 0, 1, 1, 1);
  CHECK(cw_water_ripple_hash(n) == start);
  cw__hull_ripples(n, zero, zero, 1, 1, 1, 0, 1);
  uint32_t moored = cw_water_ripple_hash(n);
  CHECK(moored != start);
  /* A moored hull stamps twice in place. The current changes only its strength. */
  float radius = 0.8f * 0.9f + 0.2f;
  cw_water_wake(ref, 0, 0, 0, 0, radius, 0.012f * flow.current.z, 0.8f);
  CHECK(moored == cw_water_ripple_hash(ref));
  cw__hull_ripples(ref, zero, zero, 1, 0, 1, 1, 1);
  CHECK(moored == cw_water_ripple_hash(ref));
  cw__hull_ripples(n, zero, zero, 1, 0, 1, 1, 0);
  CHECK(cw_water_ripple_hash(n) != moored);
  cw_tree_free(t);
}

static void test_obstacles(void) {
  cw_scene_register_builtin_types();
  cw_tree *t = cw_tree_new();
  cw_node n = cw_node_new("Water3D", "Moving");
  cw_node_add_child(cw_tree_root(t), n);
  cw_node_set(n, "size", cw_val_vec2(12, 32));
  float depth[32*12];
  for (int i = 0; i < 32*12; i++) depth[i] = 2;
  cw_river_desc desc = { .nx=12, .nz=32, .depth=depth, .discharge=24, .erosion=2 };
  CHECK(cw_water_set_river(n, &desc));
  cw_river_stats start, blocked, end;
  cw_river_sample p;
  CHECK(cw_water_river_stats(n, &start));
  /* Each ellipse covers exactly two of the four sample columns. */
  cw_river_obstacle left = {0.25f, 0.5f, 0.22f, 0.5f, 0, 1};
  cw_river_obstacle right = {0.75f, 0.5f, 0.22f, 0.5f, 0, 0.5f};
  cw_river_obstacle shallow = left;
  shallow.blockage = 0.25f;
  CHECK(cw_water_river_obstacles(n, &left, 1));
  CHECK(cw_water_river_at(n, 0.5f, 0.5f, &p) && p.blockage == 0.5f);
  CHECK(cw_water_river_obstacles(n, (cw_river_obstacle[]){left,right,shallow}, 3));
  CHECK(cw_water_river_at(n, 0.5f, 0.5f, &p) && p.blockage == 0.75f);
  CHECK(cw_water_river_stats(n, &blocked) && blocked.max_flux_error < 1e-4f);
  cw_water_set_wave_mask(n, (float[]){1,0,0,1}, 2, 2);
  CHECK(cw_water_river_obstacles(n, (cw_river_obstacle[]){right,right,shallow,left}, 4));
  cw_water_set_wave_mask(n, NULL, 0, 0);
  CHECK(cw_water_river_stats(n, &end) && end.hash == blocked.hash);
  cw_river_obstacle wall[24];
  for (int i = 0; i < 24; i++) {
    wall[i] = left;
    wall[i].x += i*0.5f - 6;
  }
  CHECK(!cw_water_river_obstacles(n, wall, 24));
  CHECK(cw_water_river_stats(n, &end) && end.hash == blocked.hash);
  CHECK(cw_water_river_obstacles(n, wall, 23));
  CHECK(cw_water_river_at(n, 5.5f, 0.5f, &p) && p.blockage == 0.5f);
  CHECK(cw_water_river_stats(n, &end) && end.max_flux_error < 1e-4f);
  CHECK(cw_water_river_obstacles(n, NULL, 0));
  CHECK(cw_water_river_stats(n, &end) && end.hash == start.hash);
  cw_river_obstacle a = { 0.5f, 0.5f, 0.59f, 0.59f, 0, 1 };
  cw_river_obstacle b = { -3.5f, 0.5f, 0.59f, 0.59f, 0, 0.5f };
  CHECK(cw_water_river_obstacles(n, (cw_river_obstacle[]){a,b}, 2));
  CHECK(!cw_water_river_at(n, 0.5f, 0.5f, &p));
  CHECK(cw_water_river_at(n, 0.5f, 1.5f, &p) && p.current.z < 0);
  CHECK(cw_water_river_at(n, -3.5f, 0.5f, &p) && p.blockage == 0.5f && p.depth == 2 && p.bed_change == 0);
  CHECK(p.current.z < 1 && p.current.z > 0);
  CHECK(cw_water_river_at(n, 2.5f, 0.5f, &p) && p.current.z > 1);
  CHECK(cw_water_river_stats(n, &blocked));
  CHECK(blocked.max_flux_error < 1e-4f && blocked.hash != start.hash);
  FOLD(blocked.hash);
  CHECK(cw_water_river_obstacles(n, (cw_river_obstacle[]){b,a,b}, 3));
  cw_river_obstacle dam = {0,0,100,100,0,1};
  CHECK(!cw_water_river_obstacles(n, &dam, 1));
  dam.half_x = NAN;
  CHECK(!cw_water_river_obstacles(n, &dam, 1));
  CHECK(!cw_water_river_obstacles(n, NULL, 1));
  CHECK(cw_water_river_stats(n, &end) && end.hash == blocked.hash);
  CHECK(cw_water_river_obstacles(n, NULL, 0));
  CHECK(cw_water_river_stats(n, &end) && end.hash == start.hash);
  for (int i = 0; i < 120; i++) {
    cw_river_obstacle hull = { cw_sin(i*0.15f)*4, i*0.2f-12, 1.4f, 0.72f, i*0.06f, 1 };
    CHECK(cw_water_river_obstacles(n, &hull, 1));
    cw_tree_fixed_update(t, 0.125);
    CHECK(cw_water_river_stats(n, &end) && end.max_flux_error < 1e-4f);
    FOLD(end.hash);
  }
  CHECK(end.steps == 120);
  for (int k = 0; k < 3; k++)
    CHECK(fabs(end.bed[k] + end.suspended[k] + end.exported[k] - start.bed[k]) < 1e-7);
  cw_tree_free(t);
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

CW_TEST_SUITE("water", { "waterfall", test_waterfall }, { "shallows", test_shallows }, { "propeller", test_propeller }, { "drag_area", test_drag_area }, { "hull", test_hull }, { "obstacles", test_obstacles }, { "ocean", test_ocean }, { "river", test_river }, { "inverse", test_inverse }, { "single", test_single }, { "grid", test_grid }, { "cost", test_cost })
