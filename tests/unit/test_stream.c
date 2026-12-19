/* World streaming suite (cartwheel/stream.h): cells load, activate,
 * deactivate and unload around a moving source; activation is a pure
 * function of the source's path (the same with slow, reordered IO: the
 * activation hash folds into unit.checksum, which the gate compares across
 * hosts); hysteresis stops thrashing on a border; the floating origin moves
 * in whole cells and shifts physics bodies. Cell files are
 * tests/unit/stream_assets/cells/c_<x>_<z>.cell.zst (zstd, decompressed on
 * the job pool). */
#include <math.h>
#include <stdatomic.h>
#include <stdlib.h>

#include "cartwheel/jobs.h"
#include "cartwheel/math.h"
#include "cartwheel/physics3d.h"
#include "cartwheel/resource.h"
#include "cartwheel/stream.h"
#include "test.h"

/* ── a cell type: "cell <x> <z> <sum>" parsed on a worker, optionally slowly ── */
static cw_res_type cell_type;
static atomic_int slow_decodes; /* > 0: every decode spins a varying while (an IO delay stand-in) */
static atomic_uint spin_seed;

typedef struct cell_rec { int x, z, sum; } cell_rec;

static void *cell_decode(const cw_res_decode_args *a, size_t *cost) {
  if (atomic_load(&slow_decodes)) {
    /* how long depends on the order the workers got here: timing, not content */
    uint32_t s = atomic_fetch_add(&spin_seed, 2654435761u) * 1664525u + 1013904223u; /* int-math-ok: C, wraps by design */
    volatile uint32_t x = s;
    for (uint32_t i = 0; i < (s >> 12) % 200000u; i++) x = x * 1664525u + 1013904223u;
  }
  cell_rec *r = cw_alloc(sizeof *r, CW_MEM_GAME);
  if (sscanf((const char *)a->bytes, "cell %d %d %d", &r->x, &r->z, &r->sum) != 3) { cw_free(r); return NULL; }
  *cost = 1;
  return r;
}
static void *cell_finish(void *d, cw_res self, const cw_res *deps, int n, void *u) { return d; }
static void cell_unload(void *p, void *u) { cw_free(p); }

/* ── what the callbacks saw ───────────────────────────────────────────── */
static int loaded_now, active_now, bad_files, act_events, rebase_events;
static uint32_t cb_hash;

static void *on_load(cw_stream *s, const cw_stream_cell *c, void *u) {
  const cell_rec *r = cw_res_get(c->res);
  if (!r || r->x != c->cx || r->z != c->cz || r->sum != (c->cx * 131 + c->cz * 977 + 17) % 65521) bad_files++;
  loaded_now++;
  return (void *)(intptr_t)(c->id + 1);
}
static void on_unload(cw_stream *s, const cw_stream_cell *c, void *u) {
  if (c->data != (void *)(intptr_t)(c->id + 1)) bad_files++;
  loaded_now--;
}
static void on_activate(cw_stream *s, const cw_stream_cell *c, void *u) {
  active_now++;
  act_events++;
  int v[2] = { c->id, 1 };
  cb_hash = cw_hash32(v, sizeof v, cb_hash);
}
static void on_deactivate(cw_stream *s, const cw_stream_cell *c, void *u) {
  active_now--;
  int v[2] = { c->id, 0 };
  cb_hash = cw_hash32(v, sizeof v, cb_hash);
}

static int ready_polls;
static bool slow_ready; /* cell_ready says "not yet" two polls in three: on_load work finishing late */
static bool cell_ready(cw_stream *s, const cw_stream_cell *c, bool wait, void *u) {
  return wait || !slow_ready || ++ready_polls % 3 == 0;
}

#define CELL 96.0
static cw_stream_desc world_desc(float hysteresis) {
  cw_stream_desc d = cw_stream_default_desc();
  d.cells_x = d.cells_z = 8;
  d.cell_size = CELL;
  d.origin = (cw_dvec3){ -4 * CELL, 0, -4 * CELL };
  d.path_format = "cells/c_%d_%d.cell.zst";
  d.cell_type = cell_type;
  d.load_radius = 200;
  d.active_radius = 90;
  d.hysteresis = hysteresis;
  d.max_requests_per_tick = 3;
  d.prepare_per_frame = 2;
  d.on_load = on_load;
  d.on_unload = on_unload;
  d.on_activate = on_activate;
  d.on_deactivate = on_deactivate;
  d.cell_ready = cell_ready;
  return d;
}

/* the scripted path: a lumpy loop over most of the world, speed varying */
static cw_dvec3 path_at(int tick) {
  float t = (float)tick * (CW_TAU / 900.0f), s1, c1, s2, c2;
  cw_sincos(t, &s1, &c1);
  cw_sincos(2 * t + 0.4f, &s2, &c2);
  return (cw_dvec3){ 300.0 * c1 + 40.0 * c2, 0, 260.0 * s2 };
}

typedef struct run_result { uint64_t hash; uint32_t cb; int stalls, acts, max_loaded, violations; } run_result;

/* one tick per frame, cw_res_frame and cw_stream_frame each frame: what an app does */
static run_result run_path(float hysteresis, int ticks) {
  loaded_now = active_now = 0;
  cb_hash = CW_HASH32_INIT;
  cw_stream_desc d = world_desc(hysteresis);
  cw_stream *s = cw_stream_create(&d);
  int src = cw_stream_source_add(s, path_at(0), 0);
  run_result r = { 0 };
  for (int k = 0; k < ticks; k++) {
    cw_dvec3 p = path_at(k);
    cw_stream_source_move(s, src, p);
    cw_stream_tick(s);
    /* invariants: every cell within the active radius is ACTIVE; nothing ACTIVE beyond radius + hysteresis */
    for (int cz = 0; cz < 8; cz++)
      for (int cx = 0; cx < 8; cx++) {
        double x0 = d.origin.x + cx * CELL, z0 = d.origin.z + cz * CELL;
        double dx = p.x < x0 ? x0 - p.x : p.x > x0 + CELL ? p.x - x0 - CELL : 0;
        double dz = p.z < z0 ? z0 - p.z : p.z > z0 + CELL ? p.z - z0 - CELL : 0;
        double dist = sqrt(dx * dx + dz * dz);
        cw_cell_state st = cw_stream_cell_state(s, cx, cz);
        if (dist <= d.active_radius && st != CW_CELL_ACTIVE) r.violations++;
        if (st == CW_CELL_ACTIVE && dist > d.active_radius + cw_stream_get_desc(s)->hysteresis) r.violations++;
        if (st != CW_CELL_NONE && dist > d.load_radius + cw_stream_get_desc(s)->hysteresis) r.violations++;
      }
    cw_res_frame();
    cw_stream_frame(s);
    if (loaded_now > r.max_loaded) r.max_loaded = loaded_now;
  }
  cw_stream_stats st;
  cw_stream_get_stats(s, &st);
  r.hash = st.activation_hash;
  r.stalls = st.stalls;
  r.acts = (int)st.activations;
  if (active_now != st.active) r.violations++;
  cw_stream_destroy(s);
  if (loaded_now != 0 || active_now != 0) r.violations++; /* destroy unloads everything */
  r.cb = cb_hash;
  return r;
}

static void test_path(void) {
  bad_files = 0;
  run_result a = run_path(0, 1800);
  CHECK_EQ_INT(a.violations, 0);
  CHECK_EQ_INT(bad_files, 0);
  CHECK(a.acts > 20);
  CHECK(a.max_loaded < 40); /* the load radius, not the world */
  cw_info("stream path: %d activations, %d stalls, %d loaded at most, hash %016llx", a.acts, a.stalls, a.max_loaded,
          (unsigned long long)a.hash);
  FOLD(a.hash);
  FOLD(a.cb);
  FOLD(a.acts);
  /* the same path with slow decodes that finish in a different order, one at a time: same history */
  cw_res_set_max_in_flight(1);
  atomic_store(&slow_decodes, 1);
  slow_ready = true;
  run_result b = run_path(0, 1800);
  slow_ready = false;
  atomic_store(&slow_decodes, 0);
  cw_res_set_max_in_flight(0);
  CHECK(b.hash == a.hash);
  CHECK(b.cb == a.cb);
  CHECK_EQ_INT(b.violations, 0);
  cw_info("stream path, slow IO: %d stalls (activation unchanged)", b.stalls);
  /* control: a different hysteresis must change the history (the hash sees it) */
  run_result c = run_path(1, 1800);
  CHECK(c.hash != a.hash);
}

/* a source hovering across a border by less than the hysteresis activates once */
static void test_hysteresis(void) {
  loaded_now = active_now = 0;
  int acts[2];
  for (int k = 0; k < 2; k++) {
    cw_stream_desc d = world_desc(k == 0 ? 20 : 0.01f);
    d.load_radius = d.active_radius = 30;
    cw_stream *s = cw_stream_create(&d);
    int src = cw_stream_source_add(s, (cw_dvec3){ 0, 0, 0 }, 0);
    for (int t = 0; t < 400; t++) {
      float sn, cs;
      cw_sincos((float)t * 0.3f, &sn, &cs);
      cw_stream_source_move(s, src, (cw_dvec3){ CELL * 0 + 31.0 + 8.0 * sn, 0, 0 }); /* around x = 31: 1 m past the radius of cell x=-1's edge */
      cw_stream_tick(s);
      cw_res_frame();
      cw_stream_frame(s);
    }
    cw_stream_stats st;
    cw_stream_get_stats(s, &st);
    acts[k] = (int)st.activations;
    cw_stream_destroy(s);
  }
  cw_info("stream hysteresis: %d activations with it, %d without", acts[0], acts[1]);
  CHECK(acts[0] <= 6);          /* the cells around once */
  CHECK(acts[1] > acts[0] * 5); /* control: without it they thrash */
  FOLD(acts);
}

/* the floating origin: whole cells, the source stays near local zero, round trips exact */
static int rec_shifts;
static double rec_x, rec_z;
static bool rec_whole = true;
static void origin_rebase(cw_stream *s, t3_vec3 shift, void *u) {
  rec_shifts++;
  rec_x += shift.x, rec_z += shift.z;
  if (fmodf(shift.x, 256) != 0 || fmodf(shift.z, 256) != 0 || shift.y != 0) rec_whole = false;
}

static void test_origin(void) {
  cw_stream_desc d = cw_stream_default_desc();
  d.cells_x = d.cells_z = 64;
  d.cell_size = 256; /* a 16 km world, no files */
  d.origin = (cw_dvec3){ -8192, 0, -8192 };
  d.load_radius = 600;
  d.active_radius = 300;
  d.rebase_distance = 1024;
  d.on_rebase = origin_rebase;
  cw_stream *s = cw_stream_create(&d);
  int src = cw_stream_source_add(s, (cw_dvec3){ -7900, 0, -7900 }, 0);
  double far_local = 0;
  bool exact = true;
  for (int t = 0; t <= 2000; t++) {
    double k = t / 2000.0;
    cw_dvec3 p = { -7900 + 15800 * k, 12.5, -7900 + 15000 * k * k };
    cw_stream_source_move(s, src, p);
    cw_stream_tick(s);
    t3_vec3 l = cw_stream_to_local(s, p);
    double r = sqrt((double)l.x * l.x + (double)l.z * l.z);
    if (r > far_local) far_local = r;
    t3_vec3 l2 = cw_stream_to_local(s, cw_stream_to_world(s, l)); /* local -> world -> local is exact */
    if (l2.x != l.x || l2.z != l.z) exact = false;
  }
  cw_stream_stats st;
  cw_stream_get_stats(s, &st);
  cw_dvec3 o = cw_stream_origin(s);
  cw_info("stream origin: %d rebases, the source at most %.1f m from the local origin, origin now %.0f %.0f", st.rebases,
          far_local, o.x, o.z);
  CHECK(st.rebases >= 10);
  CHECK_EQ_INT(st.rebases, rec_shifts);
  CHECK(far_local < 1024 + 256);
  CHECK(exact);
  CHECK(rec_whole);
  CHECK(o.x - d.origin.x == rec_x && o.z - d.origin.z == rec_z); /* the shifts add up to the origin's travel */
  CHECK(st.active > 0);
  FOLD(o);
  FOLD(st.activation_hash);
  cw_stream_destroy(s);
}

/* cw_world3d_shift_origin: bodies move by -shift, keep their velocity and sleep */
static void test_physics_shift(void) {
  cw_world3d_def wd = cw_world3d_default_def();
  uint32_t hashes[2];
  float vy[2], dx[2];
  for (int k = 0; k < 2; k++) {
    cw_world3d w = cw_world3d_create(&wd);
    cw_body3d_def gd = cw_body3d_default_def();
    gd.type = CW_BODY_STATIC;
    gd.position = (t3_vec3){ 4000, 0, 0 };
    cw_body3d ground = cw_body3d_create(w, &gd);
    cw_shape3d_def sd = cw_shape3d_default_def();
    cw_shape3d_box(ground, &sd, (t3_vec3){ 50, 0.5f, 50 }, cw_xform3_identity());
    cw_body3d_def bd = cw_body3d_default_def();
    bd.position = (t3_vec3){ 4000, 5, 0 };
    bd.linear_velocity = (t3_vec3){ 3, 0, 0 };
    cw_body3d box = cw_body3d_create(w, &bd);
    cw_shape3d_box(box, &sd, (t3_vec3){ 0.5f, 0.5f, 0.5f }, cw_xform3_identity());
    for (int i = 0; i < 120; i++) {
      if (k == 1 && i == 30) cw_world3d_shift_origin(w, (t3_vec3){ 4096, 0, 0 }); /* back near zero */
      cw_world3d_step(w, 1.0f / 60);
    }
    cw_xform3 x = cw_body3d_transform(box), g = cw_body3d_transform(ground);
    dx[k] = x.p.x - g.p.x; /* where the box is on the ground: the same story either way */
    vy[k] = cw_body3d_velocity(box).y;
    hashes[k] = cw_world3d_stats(w).hash;
    cw_world3d_destroy(w);
  }
  cw_info("physics shift: box at %.4f / %.4f from the ground's centre", (double)dx[0], (double)dx[1]);
  CHECK(fabsf(dx[0] - dx[1]) < 0.01f); /* float rounding at 4 km vs near 0 differs a little, no more */
  CHECK(fabsf(vy[1]) < 0.1f);          /* resting, not knocked by the shift */
  FOLD(hashes[1]);
}

static void setup(void) {
  cw_res_type_desc d = { .name = "cell", .extensions = ".cell", .decode = cell_decode, .finish = cell_finish, .unload = cell_unload };
  cell_type = cw_res_register_type(&d);
  cw_res_set_residency_budget(64 * 1024); /* file bytes in deterministic runs: these cells stay cached */
}

static void test_geometry_pages(void) {
  t3_material *m = t3_mesh_standard_material_new(0xffffff);
  t3_camera *cam = t3_perspective_camera_new(60, 2, 0.1f, 100);
  t3_object_set_position(cam,0,0,14);
  t3_object *parent = t3_group_new();
  CHECK(!cw_geometry_stream_open("bad.bin",m,6000,1));
  CHECK(!cw_geometry_stream_open("geometry.bin",m,6000,0));
  cw_geometry_stream *s = cw_geometry_stream_open("geometry.bin",m,2960,1);
  CHECK(s);
  if (s) {
    t3_object *group = cw_geometry_stream_group(s);
    t3_object_add(parent,group);
    CHECK(group->child_count == 4);
    cw_geometry_stream_stats st = cw_geometry_stream_update(s,cam,720,0);
    CHECK(st.regions==4 && st.visible==4 && st.limited==2 && st.pending==1 && st.pending_bytes==1480);
    t3_object_set_position(group,0,0,50);
    st = cw_geometry_stream_update(s,cam,720,0);
    CHECK(st.visible==0 && st.cancelled==1 && st.pending==0);
    t3_object_set_position(group,0,0,0);
    for (int i=0; i<3; i++) {
      st = cw_geometry_stream_update(s,cam,720,0);
      CHECK(st.pending<=1 && st.detail_bytes+st.pending_bytes<=2960);
      cw_res_wait_all();
    }
    CHECK(st.refined==2 && st.detail_bytes==2960 && !st.pending && st.installs==2);
    uint32_t bytes = (uint32_t)st.detail_bytes;
    FOLD(bytes);
    st = cw_geometry_stream_update(s,cam,720,100000);
    CHECK(!st.refined && !st.detail_bytes && st.evictions==2 && !st.pending);
    cw_geometry_stream_close(s);
    CHECK(parent->child_count==0);
  }
  /* Conservative blocks across two disjoint cameras, a transformed
   * parent and the one-region tail. Moving back must rediscover demand. */
  s = cw_geometry_stream_open("blocks.bin",m,0,1);
  CHECK(s);
  if (s) {
    t3_camera *right=t3_perspective_camera_new(60,2,0.1f,100);
    t3_object_set_position(right,100,0,14);
    cw_geometry_view views[]={{cam,720,false},{right,720,false}};
    cw_geometry_stream_stats st=cw_geometry_stream_update_views(s,views,2,0);
    CHECK(st.regions==33 && st.visible==32 && st.placement_tests==34);
    t3_object *group=cw_geometry_stream_group(s);
    t3_object_add(parent,group);
    t3_object_set_position(parent,-200,0,0);
    st=cw_geometry_stream_update(s,cam,720,0);
    CHECK(st.visible==1 && st.placement_tests==1);
    t3_object_set_position(parent,0,0,0);
    st=cw_geometry_stream_update(s,cam,720,0);
    CHECK(st.visible==16 && st.placement_tests==17);
    t3_release(right);
    cw_geometry_stream_close(s);
  }
  /* Oscillate around the largest projected root error. The narrow side
   * starts a read. The wide side should allow it to finish and stay put. */
  CHECK(!cw_geometry_stream_set_hysteresis(NULL,0));
  s = cw_geometry_stream_open("geometry.bin",m,1480,1);
  CHECK(s);
  if (s) {
    cw_geometry_stream_stats st = cw_geometry_stream_update(s,cam,720,100000);
    float edge = st.peak_error_px;
    CHECK(edge > 0 && isfinite(edge));
    CHECK(cw_geometry_stream_set_hysteresis(s,0.15f));
    CHECK(!cw_geometry_stream_set_hysteresis(s,-0.1f));
    CHECK(!cw_geometry_stream_set_hysteresis(s,1));
    CHECK(!cw_geometry_stream_set_hysteresis(s,NAN));
    st = cw_geometry_stream_update(s,cam,720,edge*0.99f);
    CHECK(st.pending==1 && st.requests==1);
    cw_res_wait_all();
    for (int i=0; i<20; i++) {
      st = cw_geometry_stream_update(s,cam,720,edge*(i%2 ? 0.99f : 1.05f));
      CHECK(st.refined==1 && st.detail_bytes+st.pending_bytes<=1480);
      CHECK(st.requests==1 && !st.evictions && !st.cancelled);
    }
    st = cw_geometry_stream_update(s,cam,720,edge*1.20f);
    CHECK(!st.refined && st.evictions==1);
    CHECK(cw_geometry_stream_set_hysteresis(s,0));
    st = cw_geometry_stream_update(s,cam,720,edge*0.99f);
    CHECK(st.pending==1 && st.requests==2);
    cw_res_wait_all();
    st = cw_geometry_stream_update(s,cam,720,edge*1.05f);
    CHECK(!st.refined && st.cancelled==1);
    cw_geometry_stream_close(s);
  }
  /* Disjoint views, an overlapping higher resolution view, and a live
   * request when the camera order changes. One queue for all players. */
  s = cw_geometry_stream_open("geometry.bin",m,5920,1);
  CHECK(s);
  if (s) {
    t3_camera *left = t3_orthographic_camera_new(-2,2,3,-3,0.1f,100);
    t3_camera *right = t3_orthographic_camera_new(-2,2,3,-3,0.1f,100);
    t3_object_set_position(left,-6,0,14);
    t3_object_set_position(right,6,0,14);
    cw_geometry_view views[] = {{left,360,false},{right,360,false},{left,1080,false}};
    cw_geometry_stream_stats st = cw_geometry_stream_update_views(s,views,1,100000);
    CHECK(st.visible==2 && st.peak_error_px>0);
    float edge = st.peak_error_px;
    st = cw_geometry_stream_update_views(s,views,3,100000);
    CHECK(st.visible==4 && fabsf(st.peak_error_px-3*edge)<0.001f);
    st = cw_geometry_stream_update_views(s,views,3,0);
    CHECK(st.visible==4 && st.pending==1 && st.requests==1);
    CHECK(!cw_geometry_stream_update_views(s,NULL,1,0).regions);
    CHECK(!cw_geometry_stream_update_views(s,views,0,0).regions);
    CHECK(!cw_geometry_stream_update_views(s,views,3,NAN).regions);
    views[2].viewport_height = 0;
    CHECK(!cw_geometry_stream_update_views(s,views,3,0).regions);
    views[2] = (cw_geometry_view){NULL,1080,false};
    CHECK(!cw_geometry_stream_update_views(s,views,3,0).regions);
    views[2] = views[0];
    views[0] = (cw_geometry_view){left,1080,false};
    for (int i=0; i<4; i++) {
      cw_res_wait_all();
      st = cw_geometry_stream_update_views(s,views,3,0);
      CHECK(st.pending<=1 && st.detail_bytes+st.pending_bytes<=5920 && !st.cancelled);
    }
    CHECK(st.refined==4 && st.requests==4 && st.installs==4 && !st.pending);
    st = cw_geometry_stream_update_views(s,views+1,1,0);
    CHECK(st.visible==2 && st.refined==2 && st.evictions==2 && st.detail_bytes==2960);
    cw_geometry_stream_close(s);
    s = cw_geometry_stream_open("geometry.bin",m,4440,1);
    CHECK(s);
    if (s) {
      views[0].prefetch = true;
      views[2].prefetch = true;
      st = cw_geometry_stream_update_views(s,views,3,0);
      CHECK(st.visible==2 && st.pending==1 && !st.pending_ahead);
      for (int i=0; i<3; i++) {
        cw_res_wait_all();
        st = cw_geometry_stream_update_views(s,views,3,0);
        CHECK(st.detail_bytes+st.pending_bytes<=4440 && st.pending<=1);
        if (i==1) CHECK(st.pending_ahead==1 && st.refined==2);
      }
      CHECK(st.ahead==1 && st.refined==2 && !st.limited && !st.pending);
      views[2].prefetch = false;
      st = cw_geometry_stream_update_views(s,views,3,100000);
      CHECK(st.visible==4 && !st.ahead && st.peak_error_px < 2*edge);
      views[0].prefetch = false;
      views[2].prefetch = true;
      st = cw_geometry_stream_update_views(s,views,3,100000);
      CHECK(st.visible==4 && fabsf(st.peak_error_px-3*edge)<0.001f);
      cw_geometry_stream_close(s);
    }
    t3_release(right);
    t3_release(left);
  }
  /* The same two primitives appear twice. Only the right placement is
   * in the frustum. Both placements must share the replacements. */
  t3_material *blue=t3_mesh_standard_material_new(0x1689df);
  t3_material *slots[]={m,blue};
  CHECK(!cw_geometry_stream_open_scene("placed.bin",slots,1,NULL,5648,2));
  CHECK(!cw_geometry_stream_open_scene("placed.bin",NULL,2,m,5648,2));
  s=cw_geometry_stream_open_scene("placed.bin",slots,2,NULL,5648,2);
  CHECK(s);
  if (s) {
    t3_object *group=cw_geometry_stream_group(s);
    CHECK(group->child_count==4);
    t3_mesh *a=(t3_mesh *)group->children[0], *b=(t3_mesh *)group->children[1];
    CHECK(a->geometry==b->geometry && a->materials[0]==m);
    CHECK(((t3_mesh *)group->children[2])->materials[0]==blue);
    CHECK(a->base.matrix.e[12]==-3.75f && b->base.matrix.e[12]==3.75f);
    t3_camera *right=t3_orthographic_camera_new(-1,1,3,-3,0.1f,100);
    t3_object_set_position(right,5,0,14);
    cw_geometry_stream_stats st=cw_geometry_stream_update(s,right,720,0);
    CHECK(st.regions==2 && st.placements==4 && st.visible==2 && st.pending==2);
    t3_geometry *coarse=a->geometry;
    cw_res_wait_all();
    st=cw_geometry_stream_update(s,right,720,0);
    CHECK(st.refined==2 && st.detail_bytes==5648 && st.requests==2);
    CHECK(a->geometry==b->geometry && a->geometry!=coarse);
    t3_object_set_position(right,-5,0,14);
    st=cw_geometry_stream_update(s,right,720,0);
    CHECK(st.visible==2 && st.refined==2 && st.requests==2);
    t3_object_set_position(group,0,0,30);
    st=cw_geometry_stream_update(s,right,720,0);
    CHECK(!st.visible && st.evictions==2 && a->geometry==coarse && b->geometry==coarse);
    t3_release(right);
    cw_geometry_stream_close(s);
  }
  CHECK(!cw_geometry_stream_open_batched("field.bin",slots,2,NULL,5648,2,1));
  CHECK(!cw_geometry_stream_open_batched("field.bin",slots,2,NULL,5648,2,1025));
  s=cw_geometry_stream_open_batched("field.bin",slots,2,NULL,5648,2,16);
  cw_geometry_stream *plain=cw_geometry_stream_open_scene("field.bin",slots,2,NULL,5648,2);
  CHECK(s && plain);
  if (s && plain) {
    t3_object *group=cw_geometry_stream_group(s);
    CHECK(group->child_count==32);
    for (int i=0;i<group->child_count;i++) {
      CHECK(group->children[i]->type==T3_INSTANCED_MESH);
      CHECK(((t3_instanced_mesh *)group->children[i])->count==16);
    }
    t3_camera *eye=t3_orthographic_camera_new(-2,2,3,-3,0.1f,100);
    t3_camera *ahead=t3_perspective_camera_new(50,1,0.1f,100);
    cw_geometry_view views[]={{eye,720,false},{ahead,1080,true}};
    for (int k=-130;k<=130;k++) {
      t3_object_set_position(eye,24.0f*k,0,14);
      t3_object_set_position(ahead,24.0f*(k+3),0,10);
      cw_geometry_stream_stats a=cw_geometry_stream_update_views(s,views,2,0);
      cw_geometry_stream_stats b=cw_geometry_stream_update_views(plain,views,2,0);
      CHECK(a.placements==512 && a.batches==32 && a.batch_tests==64);
      CHECK(a.placement_tests<=128 && b.placement_tests==1024 && !b.batch_tests);
      CHECK(a.visible==b.visible && a.peak_error_px==b.peak_error_px);
      CHECK(a.pending==b.pending && a.requests==b.requests && a.refined==b.refined);
      CHECK(a.detail_bytes==b.detail_bytes && a.pending_bytes==b.pending_bytes);
      cw_res_wait_all();
    }
    t3_release(eye);
    t3_release(ahead);
  }
  cw_geometry_stream_close(s);
  cw_geometry_stream_close(plain);
  blue->transparent=true;
  s=cw_geometry_stream_open_batched("placed.bin",slots,2,NULL,0,1,2);
  CHECK(s && cw_geometry_stream_group(s)->child_count==3);
  cw_geometry_stream_close(s);
  t3_release(blue);
  s = cw_geometry_stream_open("corrupt.bin",m,6000,4);
  CHECK(s);
  if (s) {
    cw_geometry_stream_stats st = cw_geometry_stream_update(s,cam,720,0);
    CHECK(st.pending==4);
    cw_res_wait_all();
    st = cw_geometry_stream_update(s,cam,720,0);
    CHECK(st.failures==4 && st.refined==0 && st.detail_bytes==0);
    st = cw_geometry_stream_update(s,cam,720,0);
    CHECK(st.limited==4 && st.requests==4 && !st.pending);
    cw_geometry_stream_close(s);
  }
  t3_release(parent);
  t3_release(m);
  t3_release(cam);
}

typedef struct partition {
  int blocked, activated, deactivated, unloaded;
} partition;

static bool district(int x,int z,void *user) {
  partition *p=user;
  return x!=p->blocked && z>=0;
}
static void enter_district(cw_stream *s,const cw_stream_cell *c,void *user) {
  partition *p=user;
  p->activated++;
}
static void leave_district(cw_stream *s,const cw_stream_cell *c,void *user) {
  partition *p=user;
  p->deactivated++;
}
static void unload_district(cw_stream *s,const cw_stream_cell *c,void *user) {
  partition *p=user;
  p->unloaded++;
}

static void test_partitions(void) {
  partition p={.blocked=-1};
  cw_stream_desc d=cw_stream_default_desc();
  d.cells_x=1000000; d.cells_z=2100; d.cell_size=64;
  d.load_radius=20; d.active_radius=12; d.rebase_distance=128;
  d.user=&p; d.cell_enabled=district;
  d.on_activate=enter_district; d.on_deactivate=leave_district; d.on_unload=unload_district;
  cw_stream *s=cw_stream_create(&d);
  CHECK(s);
  if (!s) return;
  cw_dvec3 corner={999999.5*64,0,2099.5*64}, home={32,0,32};
  int a=cw_stream_source_add(s,corner,0), b=cw_stream_source_add(s,corner,1);
  cw_stream_tick(s);
  CHECK(p.activated==1 && cw_stream_cell_state(s,999999,2099)==CW_CELL_ACTIVE);
  CHECK(!cw_stream_cell_data(s,5,0));
  cw_stream_source_move(s,b,home);
  cw_stream_tick(s);
  CHECK(p.activated==2 && !p.deactivated);
  p.blocked=999999;
  cw_stream_tick(s);
  CHECK(p.deactivated==1 && p.unloaded==1 && cw_stream_cell_state(s,999999,2099)==CW_CELL_NONE);
  p.blocked=-1;
  cw_stream_tick(s);
  CHECK(p.activated==3);
  CHECK(cw_stream_source_remove(s,a));
  CHECK(!cw_stream_source_remove(s,a));
  CHECK_EQ_INT(cw_stream_source_add(s,corner,2),a);
  cw_stream_tick(s);
  CHECK(cw_stream_origin(s).x<128); /* b is older than the new source in slot a */
  CHECK(cw_stream_source_remove(s,a));
  for (int i=0;i<4096;i++) {
    cw_stream_source_move(s,b,(cw_dvec3){32+128.0*i,0,32});
    cw_stream_tick(s);
    cw_stream_frame(s);
  }
  CHECK(cw_stream_source_remove(s,b));
  cw_stream_tick(s);
  cw_stream_stats st;
  cw_stream_get_stats(s,&st);
  CHECK(st.peak_cells==2 && !st.loading && !st.loaded && !st.active);
  CHECK(p.activated==4098 && p.deactivated==p.activated && p.unloaded==p.activated);
  FOLD(st.activation_hash);
  cw_stream_destroy(s);
}

static void test_visual_source(void) {
  cw_stream_desc d=cw_stream_default_desc();
  d.cells_x=64; d.cells_z=1; d.cell_size=64;
  d.load_radius=24; d.active_radius=12; d.hysteresis=4;
  d.rebase_distance=100; d.max_requests_per_tick=1;
  partition p={.blocked=-1};
  d.user=&p; d.cell_enabled=district;
  d.on_activate=enter_district; d.on_deactivate=leave_district; d.on_unload=unload_district;
  cw_stream *s=cw_stream_create(&d);
  CHECK(s);
  if (!s) return;
  cw_dvec3 far={32*64+32,0,32}, home={32,0,32};
  int eye=cw_stream_source_add(s,far,100);
  CHECK(!cw_stream_source_set_visual_only(NULL,0,true));
  CHECK(!cw_stream_source_set_visual_only(s,-1,true));
  CHECK(!cw_stream_source_set_visual_only(s,8,true));
  CHECK(cw_stream_source_set_visual_only(s,eye,true));
  int player=cw_stream_source_add(s,home,0);
  cw_stream_tick(s);
  /* The camera got the only optional slot. The player still activates. */
  CHECK(cw_stream_cell_state(s,32,0)==CW_CELL_LOADING);
  CHECK(cw_stream_cell_state(s,0,0)==CW_CELL_ACTIVE && p.activated==1);
  CHECK(cw_stream_origin(s).x==0);
  cw_stream_frame(s);
  CHECK(cw_stream_cell_state(s,32,0)==CW_CELL_LOADED);
  cw_stream_source_move(s,player,(cw_dvec3){32*64-10,0,32});
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,32,0)==CW_CELL_ACTIVE);
  CHECK(cw_stream_origin(s).x==32*64);
  cw_stream_source_move(s,player,(cw_dvec3){32*64-15,0,32});
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,32,0)==CW_CELL_ACTIVE);
  cw_stream_source_move(s,player,(cw_dvec3){32*64-17,0,32});
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,32,0)==CW_CELL_LOADED);
  CHECK(cw_stream_source_remove(s,player));
  cw_stream_source_move(s,eye,home);
  cw_stream_tick(s);
  cw_stream_frame(s);
  CHECK(cw_stream_origin(s).x==32*64);
  CHECK(cw_stream_cell_state(s,0,0)==CW_CELL_LOADED);
  CHECK(cw_stream_source_set_visual_only(s,eye,false));
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,0,0)==CW_CELL_ACTIVE);
  CHECK(cw_stream_origin(s).x<100);
  CHECK(cw_stream_source_set_visual_only(s,eye,true));
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,0,0)==CW_CELL_LOADED);
  p.blocked=0;
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,0,0)==CW_CELL_NONE);
  CHECK(cw_stream_source_remove(s,eye));
  CHECK(!cw_stream_source_set_visual_only(s,eye,false));
  p.blocked=-1;
  CHECK(cw_stream_source_add(s,home,0)==eye);
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,0,0)==CW_CELL_ACTIVE);
  cw_stream_destroy(s);
  CHECK(p.activated==p.deactivated);
}

static void test_precision(void) {
  cw_stream_desc d=cw_stream_default_desc();
  d.cells_x=2000000000; d.cells_z=1;
  d.cell_size=1024;
  d.origin=(cw_dvec3){0x1p66,0x1p60,-0x1p65};
  d.active_radius=0.001f; d.load_radius=0.01f; d.hysteresis=0.00001f;
  d.rebase_distance=512;
  cw_stream *s=cw_stream_create(&d);
  CHECK(s);
  if (!s) return;
  const int x=1999999997;
  cw_stream_position p={x,0,{0.000125,0.25,2}};
  int src=cw_stream_source_add_position(s,p,0);
  CHECK(src>=0);
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,x-1,0)==CW_CELL_ACTIVE);
  CHECK(cw_stream_cell_state(s,x,0)==CW_CELL_ACTIVE);
  t3_vec3 l=cw_stream_position_to_local(s,p);
  CHECK(l.x==0.000125f && l.y==0.25f && l.z==2);
  cw_stream_position q;
  CHECK(cw_stream_position_from_local(s,(t3_vec3){-0.000125f,1.25f,2},&q));
  CHECK(q.cx==x-1 && q.offset.x>1023.999 && q.offset.y==1.25);
  CHECK(cw_stream_position_to_local(s,q).x==-0.000125f);
  cw_stream_source_move_local(s,src,(t3_vec3){0.005f,1,2});
  cw_stream_tick(s);
  CHECK(cw_stream_cell_state(s,x-1,0)==CW_CELL_LOADED);
  q=(cw_stream_position){x,0,{1024.000125,0,2}};
  CHECK(cw_stream_normalize(s,&q) && q.cx==x+1 && fabs(q.offset.x-0.000125)<1e-12);
  CHECK(cw_stream_source_move_position(s,src,q));
  cw_stream_tick(s);
  CHECK(cw_stream_position_to_local(s,q).x==0.000125f);
  CHECK(cw_stream_cell_state(s,x+1,0)==CW_CELL_ACTIVE);
  CHECK(cw_stream_cell_state(s,x-1,0)==CW_CELL_NONE);
  q=(cw_stream_position){INT32_MAX,0,{1024,0,2}};
  CHECK(!cw_stream_normalize(s,&q) && q.cx==INT32_MAX && q.offset.x==1024);
  q.offset.x=NAN;
  CHECK(!cw_stream_source_move_position(s,src,q));
  cw_stream_tick(s);
  cw_stream_stats st;
  cw_stream_get_stats(s,&st);
  CHECK(st.rebases==2 && st.active==2);
  FOLD(st.activation_hash);
  cw_stream_destroy(s);
}

static cw_stream_stats traverse(int horizon, bool reverse) {
  cw_stream_desc d=cw_stream_default_desc();
  d.cells_x=32; d.cells_z=1; d.cell_size=10;
  d.active_radius=d.load_radius=4;
  d.hysteresis=0.01f;
  d.rebase_distance=12;
  d.max_requests_per_tick=d.max_prefetch_cells=1;
  cw_stream *s=cw_stream_create(&d);
  int src=cw_stream_source_add(s,(cw_dvec3){3,0,5},0);
  CHECK(cw_stream_source_predict(s,src,horizon));
  CHECK(!cw_stream_source_predict(s,src,-1));
  cw_stream_stats st;
  bool bounded=true;
  for (int step=3;step<=94;step++) {
    int i=reverse ? 320-step : step;
    cw_stream_source_move(s,src,(cw_dvec3){i,0,5});
    cw_stream_tick(s);
    cw_stream_get_stats(s,&st);
    bounded &= st.prefetching<=1;
    if (!reverse && i==4) CHECK(cw_stream_cell_state(s,1,0)==(horizon ? CW_CELL_LOADING : CW_CELL_NONE));
    cw_stream_frame(s);
  }
  cw_stream_stats before_turn=st;
  CHECK(bounded);
  if (horizon && !reverse) {
    CHECK(st.prefetch_hits==9 && st.prefetch_ready==9 && st.prefetching==1);
    cw_stream_source_move(s,src,(cw_dvec3){93,0,5});
    cw_stream_tick(s);
    cw_stream_get_stats(s,&st);
    CHECK(st.prefetch_dropped==1 && cw_stream_cell_state(s,10,0)==CW_CELL_NONE);
    cw_stream_source_move(s,src,(cw_dvec3){304,0,5});
    cw_stream_tick(s);
    cw_stream_get_stats(s,&st);
    CHECK(st.prefetching==0); /* teleport */
    cw_stream_source_move(s,src,(cw_dvec3){305,0,5});
    cw_stream_tick(s);
    CHECK(cw_stream_source_predict(s,src,0));
    cw_stream_tick(s);
    cw_stream_get_stats(s,&st);
    CHECK(!st.prefetching && st.prefetched==st.prefetch_hits+st.prefetch_dropped);
  }
  cw_stream_destroy(s);
  return before_turn;
}

/* The preview crosses the player's route while both predict. Shared
 * cells may arrive sooner but cannot enter or leave gameplay earlier. */
static void test_spectator_route(void) {
  cw_stream_desc d=cw_stream_default_desc();
  d.cells_x=32; d.cells_z=1; d.cell_size=10;
  d.active_radius=4; d.load_radius=9; d.hysteresis=1;
  d.rebase_distance=12; d.max_requests_per_tick=2;
  d.max_prefetch_cells=2;
  cw_stream *solo=cw_stream_create(&d), *shared=cw_stream_create(&d);
  cw_dvec3 start={3,0,5};
  int eye=cw_stream_source_add(shared,start,5);
  CHECK(cw_stream_source_set_visual_only(shared,eye,true));
  CHECK(cw_stream_source_predict(shared,eye,12));
  int a=cw_stream_source_add(solo,start,0), b=cw_stream_source_add(shared,start,0);
  CHECK(cw_stream_source_predict(solo,a,12));
  CHECK(cw_stream_source_predict(shared,b,12));
  bool identical=true;
  cw_stream_stats x,y;
  for (int step=3;step<310;step++) {
    cw_dvec3 p={step,0,5};
    cw_stream_source_move(solo,a,p);
    cw_stream_source_move(shared,b,p);
    cw_stream_source_move(shared,eye,(cw_dvec3){320-step,0,5});
    cw_stream_tick(solo);
    cw_stream_tick(shared);
    cw_stream_frame(solo);
    cw_stream_frame(shared);
    cw_stream_get_stats(solo,&x);
    cw_stream_get_stats(shared,&y);
    identical &= x.activation_hash==y.activation_hash && x.active==y.active &&
                 x.rebases==y.rebases && cw_stream_origin(solo).x==cw_stream_origin(shared).x;
  }
  CHECK(identical && x.rebases>0);
  CHECK(y.loads>x.loads && y.prefetched>x.prefetched);
  cw_stream_destroy(solo);
  cw_stream_destroy(shared);
}

static void test_prediction(void) {
  cw_stream_stats off=traverse(0,false),on=traverse(20,false);
  CHECK(off.stalls==9 && on.stalls==0);
  CHECK(off.activation_hash==on.activation_hash && off.rebases==on.rebases);
  FOLD(on.activation_hash);
  off=traverse(0,true);
  on=traverse(20,true);
  CHECK(off.stalls==9 && on.stalls==0 && off.activation_hash==on.activation_hash);
  FOLD(on.activation_hash);
}

static void test_all(void) {
  setup();
  test_path();
  test_hysteresis();
  test_origin();
  test_physics_shift();
  test_geometry_pages();
  test_partitions();
  test_visual_source();
  test_spectator_route();
  test_precision();
  test_prediction();
}

CW_TEST_SUITE("stream", { "stream", test_all })
