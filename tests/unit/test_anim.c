/* Animation: interpolation, key firing at loop edges, speed/seek, cross-fades,
 * queues, scene-format round trips, tweens, AnimationTree blends and state
 * machines, root motion, and glTF skeletal sampling checked against
 * three.c's own AnimationMixer. Sampled values fold into unit.checksum, so
 * every host must produce them bit for bit. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#include "cartwheel/anim.h"
#include "cartwheel/ragdoll.h"
#include "cartwheel/math.h"
#include "cartwheel/vfs.h"
#include "cartwheel/scene_file.h"
#include "test.h"
#include "../../src/anim/anim_internal.h"

#define NEAR(a, b, eps) CHECK(fabs((double)(a) - (double)(b)) <= (eps))

static void fold_value(const cw_value *v) {
  switch (v->type) {
  case CW_T_FLOAT: { float f = (float)v->f; FOLD(f); break; }
  case CW_T_INT: case CW_T_ENUM: FOLD(v->i); break;
  case CW_T_BOOL: { int b = v->b; FOLD(b); break; }
  case CW_T_STRING: cw_test_checksum = cw_hash32(v->s, strlen(v->s), cw_test_checksum); break;
  default: FOLD(v->v); break;
  }
}

static cw_value sample(cw_anim a, int track, float t) {
  cw_value v = { 0 };
  CHECK(cw_anim_sample(a, track, t, &v));
  fold_value(&v);
  return v;
}

/* ── interpolation ─────────────────────────────────────────────────── */

/* a sampler's key hint (cw__track_sample_hint, what a mixer keeps per track) gives the binary search's answer to the
 * bit: forward in small and large steps, back, onto keys, before the first and after the last, on every kind of key */
static void test_track_hint(void) {
  cw_anim a = cw_anim_new("hint", 4, CW_LOOP_NONE);
  int tr[4];
  cw_interp kinds[4] = { CW_INTERP_LINEAR, CW_INTERP_NEAREST, CW_INTERP_CUBIC, CW_INTERP_LINEAR };
  for (int k = 0; k < 4; k++) {
    tr[k] = cw_anim_add_value_track(a, k == 3 ? "B:q" : k == 2 ? "B:c" : k == 1 ? "B:n" : "B:v", kinds[k]);
    for (int i = 0; i < 37; i++) {
      float tk = (float)i * 0.1f + (i % 3) * 0.013f;
      /* The sampled inputs feed a cross-host checksum, including every bit of the keys. */
      float sn, cs;
      cw_sincos((float)i, &sn, &cs);
      cw_value v = k == 3 ? (cw_value){ .type = CW_T_QUAT, .v = { sn, cs, 0.3f, 0.8f } } :
                            cw_val_vec3((float)i, sn, (float)(i * i) * 0.01f);
      if (k == 3) { float l = sqrtf(v.v[0] * v.v[0] + v.v[1] * v.v[1] + v.v[2] * v.v[2] + v.v[3] * v.v[3]); for (int c = 0; c < 4; c++) v.v[c] /= l; }
      cw_anim_add_key(a, tr[k], tk, v);
    }
  }
  anim_rec *rec = cw__anim(a);
  int same = 0, total = 0;
  for (int k = 0; k < 4; k++) {
    const anim_track *t = &rec->tracks.data[tr[k]];
    int hint = 0;
    float times[] = { -1, 0, 0.05f, 0.1f, 0.113f, 0.2f, 0.21f, 0.5f, 0.51f, 0.52f, 2.0f, 1.0f, 1.01f, 3.6f, 3.7f, 9, 0.3f, 0.3f, 0.31f, 0.4f };
    for (int s = 0; s < (int)(sizeof times / sizeof times[0]); s++)
      for (float d = 0; d < 0.2f; d += 0.0167f) {
        float at = times[s] + d;
        cw_value x = { 0 }, y = { 0 };
        bool ox = cw__track_sample_hint(t, at, CW_T_NONE, &x, &hint), oy = cw__track_sample(t, at, CW_T_NONE, &y);
        same += ox == oy && !memcmp(&x, &y, sizeof x);
        total++;
        fold_value(&x);
      }
  }
  CHECK_EQ_INT(same, total);
}

static void test_interpolation(void) {
  cw_anim a = cw_anim_new("interp", 3, CW_LOOP_NONE);
  int lin = cw_anim_add_value_track(a, "A:f", CW_INTERP_LINEAR);
  cw_anim_add_key(a, lin, 1, cw_val_float(10));
  cw_anim_add_key(a, lin, 0, cw_val_float(0)); /* out of order: kept sorted */
  NEAR(sample(a, lin, 0.25f).f, 2.5, 1e-6);
  NEAR(sample(a, lin, -1).f, 0, 0);
  NEAR(sample(a, lin, 5).f, 10, 0);
  cw_anim_add_key(a, lin, 1, cw_val_float(20)); /* same time replaces */
  CHECK_EQ_INT(cw_anim_key_count(a, lin), 2);
  NEAR(sample(a, lin, 0.5f).f, 10, 1e-6);

  int near = cw_anim_add_value_track(a, "A:n", CW_INTERP_NEAREST);
  cw_anim_add_key(a, near, 0, cw_val_float(0));
  cw_anim_add_key(a, near, 1, cw_val_float(10));
  NEAR(sample(a, near, 0.99f).f, 0, 0);
  NEAR(sample(a, near, 1).f, 10, 0);

  /* Catmull-Rom through x^2 at integers is exact at the midpoint */
  int cub = cw_anim_add_value_track(a, "A:c", CW_INTERP_CUBIC);
  for (int i = 0; i < 4; i++) cw_anim_add_key(a, cub, (float)i, cw_val_float(i * i));
  NEAR(sample(a, cub, 1.5f).f, 2.25, 1e-6);
  NEAR(sample(a, cub, 1).f, 1, 0);

  /* Hermite with unit tangents is the straight line */
  int her = cw_anim_add_value_track(a, "A:h", CW_INTERP_HERMITE);
  cw_anim_add_key_hermite(a, her, 0, cw_val_float(0), cw_val_float(1), cw_val_float(1));
  cw_anim_add_key_hermite(a, her, 1, cw_val_float(1), cw_val_float(1), cw_val_float(1));
  NEAR(sample(a, her, 0.5f).f, 0.5, 1e-6);
  NEAR(sample(a, her, 0.25f).f, 0.25, 1e-6);

  /* ints round half up; bools step */
  int it = cw_anim_add_value_track(a, "A:i", CW_INTERP_LINEAR);
  cw_anim_add_key(a, it, 0, cw_val_int(0));
  cw_anim_add_key(a, it, 1, cw_val_int(3));
  CHECK_EQ_INT(sample(a, it, 0.5f).i, 2);
  CHECK_EQ_INT(sample(a, it, 0.4f).i, 1);
  int bt = cw_anim_add_value_track(a, "A:b", CW_INTERP_LINEAR);
  cw_anim_add_key(a, bt, 0, cw_val_bool(false));
  cw_anim_add_key(a, bt, 1, cw_val_bool(true));
  CHECK(!sample(a, bt, 0.9f).b);
  CHECK(sample(a, bt, 1).b);

  /* colours per component */
  int ct = cw_anim_add_value_track(a, "A:col", CW_INTERP_LINEAR);
  cw_anim_add_key(a, ct, 0, cw_val_color(1, 0, 0, 1));
  cw_anim_add_key(a, ct, 2, cw_val_color(0, 0, 1, 0));
  cw_value c = sample(a, ct, 1);
  CHECK(c.type == CW_T_COLOR);
  NEAR(c.v[0], 0.5, 1e-6);
  NEAR(c.v[2], 0.5, 1e-6);
  NEAR(c.v[3], 0.5, 1e-6);

  /* quaternions: slerp and nlerp, 90 degrees about y, halfway */
  float s45 = 0.70710678f;
  cw_value q0 = { CW_T_QUAT }, q1 = { CW_T_QUAT };
  q0.v[3] = 1;
  q1.v[1] = s45;
  q1.v[3] = s45;
  int qs = cw_anim_add_value_track(a, "A:q", CW_INTERP_LINEAR);
  cw_anim_add_key(a, qs, 0, q0);
  cw_anim_add_key(a, qs, 1, q1);
  cw_value q = sample(a, qs, 0.5f);
  NEAR(q.v[1], 0.38268343, 2e-6);
  NEAR(q.v[3], 0.92387953, 2e-6);
  q = sample(a, qs, 0.25f); /* slerp keeps constant angular speed: 11.25 deg */
  NEAR(q.v[1], 0.19509032, 2e-6);
  cw_anim_track_set_rot_mode(a, qs, CW_ROT_NLERP);
  q = sample(a, qs, 0.5f);
  NEAR(q.v[1], 0.38268343, 2e-6);
  q = sample(a, qs, 0.25f); /* nlerp does not: a smaller angle at 1/4 */
  CHECK(q.v[1] > 0.18f && q.v[1] < 0.1950f);
  NEAR(q.v[0] * q.v[0] + q.v[1] * q.v[1] + q.v[2] * q.v[2] + q.v[3] * q.v[3], 1, 1e-6);
  /* the opposite-sign key takes the short way */
  cw_value q2 = q1;
  for (int k = 0; k < 4; k++) q2.v[k] = -q2.v[k];
  float o[4];
  cw_quat_slerp_det(o, q0.v, q2.v, 0.5f);
  NEAR(fabs(o[1]), 0.38268343, 2e-6);
  FOLD(o);

  int st = cw_anim_add_value_track(a, "A:s", CW_INTERP_LINEAR);
  cw_anim_add_key(a, st, 0, cw_val_string("one"));
  cw_anim_add_key(a, st, 1, cw_val_string("two"));
  CHECK(!strcmp(sample(a, st, 0.7f).s, "one"));
  CHECK(!strcmp(sample(a, st, 1.2f).s, "two"));
  CHECK_EQ_INT(cw_anim_track_find(a, "A:q"), qs);
  cw_anim_release(a);
  CHECK(!cw_anim_valid(a));
}

/* ── key firing ─────────────────────────────────────────────────────── */

static char fired[512];
static void count_fn(cw_node target, const cw_value *args, int argc, void *user) {
  (void)target;
  (void)user;
  char tmp[64];
  snprintf(tmp, sizeof tmp, "%s%s", argc ? args[0].s : "?", " ");
  strncat(fired, tmp, sizeof fired - strlen(fired) - 1);
}
static int finished_count, changed_count, started_count, looped_count, event_count;
static char last_changed[64];
static void on_finished(cw_node e, const cw_value *a, int n, void *u) { (void)e; (void)a; (void)n; (void)u; finished_count++; }
static void on_changed(cw_node e, const cw_value *a, int n, void *u) {
  (void)e; (void)u;
  changed_count++;
  if (n == 2) snprintf(last_changed, sizeof last_changed, "%s>%s", a[0].s, a[1].s);
}
static void on_started(cw_node e, const cw_value *a, int n, void *u) { (void)e; (void)a; (void)n; (void)u; started_count++; }
static void on_looped(cw_node e, const cw_value *a, int n, void *u) { (void)e; (void)a; (void)n; (void)u; looped_count++; }
static void on_event(cw_node e, const cw_value *a, int n, void *u) {
  (void)e; (void)u;
  event_count++;
  if (n == 2) {
    strncat(fired, a[0].s, sizeof fired - strlen(fired) - 1);
    strncat(fired, "! ", sizeof fired - strlen(fired) - 1);
  }
}

/* a scene: Root(Node3D) > Box(MeshInstance3D), Anim(AnimationPlayer) */
static cw_tree *tree;
static cw_node root, box, anim;

extern bool cw__animtree_advance_ignores_divisor_test; /* src/anim/tree.c: the old advance (the control) */

static void make_scene(void) {
  cw_scene_register_builtin_types();
  tree = cw_tree_new();
  root = cw_node_new("Node3D", "Root");
  box = cw_node_new("MeshInstance3D", "Box");
  anim = cw_node_new("AnimationPlayer", "Anim");
  cw_node_add_child(root, box);
  cw_node_add_child(root, anim);
  cw_node_add_child(cw_tree_root(tree), root);
  cw_connect(anim, "animation_finished", (cw_node){ 0 }, NULL, on_finished, NULL, 0);
  cw_connect(anim, "animation_changed", (cw_node){ 0 }, NULL, on_changed, NULL, 0);
  cw_connect(anim, "animation_started", (cw_node){ 0 }, NULL, on_started, NULL, 0);
  cw_connect(anim, "animation_looped", (cw_node){ 0 }, NULL, on_looped, NULL, 0);
  cw_connect(anim, "animation_event", (cw_node){ 0 }, NULL, on_event, NULL, 0);
  finished_count = changed_count = started_count = looped_count = event_count = 0;
  fired[0] = 0;
}

static void free_scene(void) {
  cw_tree_free(tree);
  tree = NULL;
}

static cw_anim keyed(const char *name, cw_loop_mode loop) {
  cw_anim a = cw_anim_new(name, 1, loop);
  int m = cw_anim_add_method_track(a, "Box");
  cw_value k0 = cw_val_string("k0"), k5 = cw_val_string("k5"), k1 = cw_val_string("k1");
  cw_anim_add_method_key(a, m, 0, "count", &k0, 1);
  cw_anim_add_method_key(a, m, 1, "count", &k1, 1);
  cw_anim_add_method_key(a, m, 0.5f, "count", &k5, 1);
  return a;
}

static void steps(int n, double dt) {
  for (int i = 0; i < n; i++) cw_anim_player_advance(anim, dt);
}

static void test_loop_edges(void) {
  cw_anim_register_method("count", count_fn, NULL);
  make_scene();
  cw_anim l = keyed("loop", CW_LOOP_LINEAR), pp = keyed("pp", CW_LOOP_PING_PONG), one = keyed("once", CW_LOOP_NONE);
  cw_anim_player_add(anim, NULL, l);
  cw_anim_player_add(anim, NULL, pp);
  cw_anim_player_add(anim, NULL, one);
  cw_anim_release(l);
  cw_anim_release(pp);
  cw_anim_release(one);
  CHECK_EQ_INT(cw_anim_player_count(anim), 3);
  cw_node_set(anim, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));

  /* LOOP, quarter steps: time exactly at the end wraps to 0 and fires the
   * keys at 1 and at 0 in that instant */
  cw_anim_player_play(anim, "loop", 0);
  steps(4, 0.25);
  CHECK(!strcmp(fired, "k0 k5 k1 k0 "));
  NEAR(cw_anim_player_position(anim), 0, 0);
  CHECK_EQ_INT(looped_count, 1);
  steps(1, 0.25);
  CHECK(!strcmp(fired, "k0 k5 k1 k0 ")); /* the 0 key does not fire twice */
  /* a step over two whole cycles */
  fired[0] = 0;
  steps(1, 2.5);
  CHECK(!strcmp(fired, "k5 k1 k0 k5 k1 k0 k5 "));
  NEAR(cw_anim_player_position(anim), 0.75, 1e-9);
  CHECK_EQ_INT(looped_count, 3);

  /* seek never fires; the key at the seek point does not fire after it */
  fired[0] = 0;
  cw_anim_player_seek(anim, 0.5f, false);
  steps(1, 0.25);
  CHECK(!strcmp(fired, ""));

  /* backwards: from the end, wrapping to the end */
  fired[0] = 0;
  cw_anim_player_stop(anim, false);
  cw_anim_player_play_ex(anim, "loop", 0, -1, true);
  steps(4, 0.25);
  CHECK(!strcmp(fired, "k1 k5 k0 k1 "));
  NEAR(cw_anim_player_position(anim), 1, 0);
  /* speed_scale < 0 reverses again: forwards from the end (whose key
   * already fired) through the wrap */
  cw_node_set(anim, "speed_scale", cw_val_float(-2));
  fired[0] = 0;
  steps(1, 0.25);
  CHECK(!strcmp(fired, "k0 k5 "));
  NEAR(cw_anim_player_position(anim), 0.5, 0);
  cw_node_set(anim, "speed_scale", cw_val_float(1));

  /* PING_PONG: each turning-point key fires once per turn */
  fired[0] = 0;
  cw_anim_player_play(anim, "pp", 0);
  double pos[8];
  for (int i = 0; i < 8; i++) {
    steps(1, 0.25);
    pos[i] = cw_anim_player_position(anim);
  }
  CHECK(!strcmp(fired, "k0 k5 k1 k5 k0 "));
  CHECK(pos[3] == 1 && pos[4] == 0.75 && pos[7] == 0);
  steps(1, 0.25);
  CHECK(!strcmp(fired, "k0 k5 k1 k5 k0 "));
  NEAR(cw_anim_player_position(anim), 0.25, 0);

  /* NONE: stops exactly at the end, fires the end key, finishes once */
  fired[0] = 0;
  finished_count = 0;
  cw_anim_player_play(anim, "once", 0);
  steps(5, 0.3);
  CHECK(!strcmp(fired, "k0 k5 k1 "));
  CHECK_EQ_INT(finished_count, 1);
  CHECK(!cw_anim_player_is_playing(anim));
  NEAR(cw_anim_player_position(anim), 1, 0);
  /* playing a finished animation again restarts it */
  cw_anim_player_play(anim, "once", 0);
  steps(1, 0.1);
  CHECK(!strcmp(fired, "k0 k5 k1 k0 "));
  FOLD(looped_count);
  FOLD(finished_count);
  free_scene();
}

/* ── values on nodes, cross-fade, queue, events ─────────────────────── */

static cw_anim const_x(const char *name, float x, float len, cw_loop_mode loop) {
  cw_anim a = cw_anim_new(name, len, loop);
  int t = cw_anim_add_value_track(a, "Box:position.x", CW_INTERP_LINEAR);
  cw_anim_add_key(a, t, 0, cw_val_float(x));
  return a;
}

static float box_x(void) { return cw_node3d_position(box).x; }

static void test_player_values(void) {
  make_scene();
  cw_anim a = cw_anim_new("show", 2, CW_LOOP_LINEAR);
  int pos = cw_anim_add_value_track(a, "Box:position", CW_INTERP_LINEAR);
  cw_anim_add_key(a, pos, 0, cw_val_vec3(0, 0, 0));
  cw_anim_add_key(a, pos, 1, cw_val_vec3(2, 4, 6));
  int col = cw_anim_add_value_track(a, "Box:color", CW_INTERP_LINEAR);
  cw_anim_add_key(a, col, 0, cw_val_color(0, 0, 0, 1));
  cw_anim_add_key(a, col, 2, cw_val_color(1, 0.5f, 0, 1));
  int prim = cw_anim_add_value_track(a, "Box:primitive", CW_INTERP_NEAREST); /* an enum */
  cw_anim_add_key(a, prim, 0, cw_val_int(1));
  int vis = cw_anim_add_value_track(a, "Box:visible", CW_INTERP_NEAREST);
  cw_anim_add_key(a, vis, 0, cw_val_bool(true));
  cw_anim_add_key(a, vis, 1.5f, cw_val_bool(false));
  int ev = cw_anim_add_event_track(a);
  cw_anim_add_event_key(a, ev, 0.5f, "step");
  cw_anim_player_add(anim, "show", a);
  cw_anim_release(a);
  cw_node_set(anim, "autoplay", cw_val_string("show"));
  cw_node_set(anim, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));
  cw_anim_player_play(anim, "show", 0);
  CHECK_EQ_INT(started_count, 1);
  steps(1, 0.5);
  t3_vec3 p = cw_node3d_position(box);
  NEAR(p.x, 1, 1e-6);
  NEAR(p.z, 3, 1e-6);
  cw_value v;
  cw_node_get_prop(box, "color", &v);
  NEAR(v.v[0], 0.25, 1e-6);
  cw_node_get_prop(box, "primitive", &v);
  CHECK_EQ_INT(v.i, 1);
  CHECK(!strcmp(fired, "step! "));
  CHECK_EQ_INT(event_count, 1);
  steps(2, 0.5);
  cw_node_get_prop(box, "visible", &v);
  CHECK(!v.b);
  /* the current_animation property and the hash */
  cw_node_get_prop(anim, "current_animation", &v);
  CHECK(!strcmp(v.s, "show"));
  uint32_t h = cw_anim_player_hash(anim);
  FOLD(h);
  CHECK(h != CW_HASH32_INIT);

  /* cross-fade: half way through a 1 s blend the value is the average */
  cw_anim ax = const_x("ax", 0, 1, CW_LOOP_LINEAR), bx = const_x("bx", 10, 1, CW_LOOP_LINEAR);
  cw_anim_player_add(anim, NULL, ax);
  cw_anim_player_add(anim, NULL, bx);
  cw_anim_release(ax);
  cw_anim_release(bx);
  changed_count = 0;
  cw_anim_player_play(anim, "ax", 0);
  steps(1, 0.1);
  NEAR(box_x(), 0, 0);
  cw_anim_player_set_blend(anim, "ax", "bx", 1.0f);
  cw_anim_player_play(anim, "bx", -1);
  steps(1, 0.5);
  NEAR(box_x(), 5, 1e-6);
  steps(1, 0.25);
  NEAR(box_x(), 7.5, 1e-6);
  steps(1, 0.25);
  NEAR(box_x(), 10, 0);
  CHECK_EQ_INT(changed_count, 2);
  CHECK(!strcmp(last_changed, "ax>bx"));

  /* queue: a one-shot then the next */
  cw_anim once = const_x("once", 3, 0.5f, CW_LOOP_NONE);
  cw_anim_player_add(anim, NULL, once);
  cw_anim_release(once);
  finished_count = 0;
  cw_anim_player_play(anim, "once", 0);
  cw_anim_player_queue(anim, "ax");
  steps(1, 0.25);
  NEAR(box_x(), 3, 0);
  steps(1, 0.3);
  CHECK_EQ_INT(finished_count, 1);
  CHECK(!strcmp(cw_anim_player_current(anim), "ax"));
  steps(1, 0.1);
  NEAR(box_x(), 0, 0);
  /* a track to a missing node or property is skipped, the rest plays */
  cw_anim bad = cw_anim_new("bad", 1, CW_LOOP_LINEAR);
  int t1 = cw_anim_add_value_track(bad, "Nope:position", CW_INTERP_LINEAR);
  cw_anim_add_key(bad, t1, 0, cw_val_vec3(1, 1, 1));
  int t2 = cw_anim_add_value_track(bad, "Box:nonexistent", CW_INTERP_LINEAR);
  cw_anim_add_key(bad, t2, 0, cw_val_float(1));
  int t3 = cw_anim_add_value_track(bad, "Box:position.y", CW_INTERP_LINEAR);
  cw_anim_add_key(bad, t3, 0, cw_val_float(7));
  cw_anim_player_add(anim, NULL, bad);
  cw_anim_release(bad);
  cw_anim_player_play(anim, "bad", 0);
  steps(1, 0.1);
  NEAR(cw_node3d_position(box).y, 7, 0);
  FOLD(changed_count);
  free_scene();
}

/* ── the scene format ───────────────────────────────────────────────── */

static const char *scene_text =
  "[scene format=1]\n"
  "\n"
  "[node name=\"Root\" type=\"Node3D\"]\n"
  "\n"
  "[node name=\"Box\" parent=\".\" type=\"MeshInstance3D\"]\n"
  "position = vec3(0, 1, 0)\n"
  "\n"
  "[node name=\"Anim\" parent=\".\" type=\"AnimationPlayer\"]\n"
  "autoplay = \"spin\"\n"
  "speed_scale = 1.5\n"
  "process = UPDATE\n"
  "\n"
  "[animation name=\"spin\" player=\"Anim\" length=2 loop=LOOP]\n"
  "[track type=value path=\"Box:rotation\"]\n"
  "0 = vec3(0, 0, 0)\n"
  "2 = vec3(0, 6.28318, 0)\n"
  "[track type=value path=\"Box:color\" interp=NEAREST]\n"
  "0 = color(1, 0, 0, 1)\n"
  "1 = color(0, 0, 1, 1)\n"
  "[track type=value path=\"Box:quaternion\" interp=CUBIC rot=NLERP enabled=false]\n"
  "0 = quat(0, 0, 0, 1)\n"
  "[track type=value path=\"Box:scale\" interp=HERMITE]\n"
  "0 = vec3(1, 1, 1) in=vec3(0, 0, 0) out=vec3(1, 1, 1)\n"
  "1.5 = vec3(2, 2, 2) in=vec3(0, 0, 0) out=vec3(0, 0, 0)\n"
  "[track type=method path=\"Box\"]\n"
  "0.5 = count(1, \"a b\", vec2(1, 2))\n"
  "1 = count()\n"
  "[track type=event]\n"
  "0.25 = \"step\"\n"
  "\n"
  "[animation name=\"bob\" player=\"Anim\" length=0.5 loop=PING_PONG]\n"
  "[track type=value path=\"Box:position.y\" interp=CUBIC]\n"
  "0 = 0\n"
  "0.5 = 1.5\n"
  "\n"
  "[animation name=\"flags\" player=\"Anim\" length=1]\n"
  "[track type=value path=\"Box:visible\" interp=NEAREST]\n"
  "0 = true\n"
  "0.1 = false\n";

static void test_scene_format(void) {
  cw_scene_register_builtin_types();
  cw_packed_scene *ps = cw_scene_parse(scene_text, "anim_test.cwscene");
  CHECK(ps != NULL);
  cw_node r = cw_scene_instance(ps);
  cw_node a = cw_node_get(r, "Anim");
  CHECK_EQ_INT(cw_anim_player_count(a), 3);
  cw_anim spin = cw_anim_player_get(a, "spin");
  CHECK(cw_anim_loop(spin) == CW_LOOP_LINEAR);
  CHECK_EQ_INT(cw_anim_track_count(spin), 6);
  CHECK_EQ_INT(cw_anim_key_count(spin, 4), 2);
  cw_value v = sample(spin, 3, 0.75f); /* hermite */
  CHECK(v.type == CW_T_VEC3 && v.v[0] > 1 && v.v[0] < 2);
  char *out = cw_scene_save(r);
  CHECK(out && !strcmp(out, scene_text));
  if (out && strcmp(out, scene_text)) cw_error("round trip differs:\n%s", out);
  /* save -> parse -> save is stable too, and the hash of the text is fixed */
  uint32_t h = cw_hash32(out, strlen(out), CW_HASH32_INIT);
  FOLD(h);
  cw_free(out);
  cw_node_free(r);

  /* an animation built in code saves, loads and saves to the same text */
  cw_scene_register_builtin_types();
  cw_node r2 = cw_node_new("Node3D", "R");
  cw_node b2 = cw_node_new("Node3D", "B");
  cw_node p2 = cw_node_new("AnimationPlayer", "P");
  cw_node_add_child(r2, b2);
  cw_node_add_child(r2, p2);
  cw_node_set(p2, "root_node", cw_val_string("../B"));
  cw_anim x = cw_anim_new("x", 0.3f, CW_LOOP_PING_PONG);
  int t = cw_anim_add_value_track(x, ":position", CW_INTERP_CUBIC);
  cw_anim_add_key(x, t, 0.1f, cw_val_vec3(0.1f, 1.0f / 3.0f, -2));
  cw_anim_add_key(x, t, 0.3f, cw_val_vec3(1e-7f, 123456.78f, 0));
  int m = cw_anim_add_method_track(x, "");
  cw_value args[2] = { cw_val_float(0.1), cw_val_bool(true) };
  cw_anim_add_method_key(x, m, 0.2f, "hit", args, 2);
  cw_anim_player_add(p2, NULL, x);
  cw_anim_release(x);
  char *s1 = cw_scene_save(r2);
  cw_node r3 = cw_scene_instance(cw_scene_parse(s1, "built.cwscene"));
  char *s2 = cw_scene_save(r3);
  CHECK(s1 && s2 && !strcmp(s1, s2));
  if (s1 && s2 && strcmp(s1, s2)) cw_error("built round trip:\n%s\n---\n%s", s1, s2);
  CHECK(strstr(s1, "[animation name=\"x\" player=\"P\" length=0.3 loop=PING_PONG]") != NULL);
  CHECK(strstr(s1, "0.2 = hit(0.1, true)") != NULL);
  cw_value v1, v2;
  cw_anim_sample(cw_anim_player_get(r3 .id ? cw_node_get(r3, "P") : p2, "x"), 0, 0.2f, &v1);
  cw_anim_sample(cw_anim_player_get(p2, "x"), 0, 0.2f, &v2);
  CHECK(!memcmp(v1.v, v2.v, 12));
  cw_free(s1);
  cw_free(s2);
  cw_node_free(r2);
  cw_node_free(r3);

  /* errors name the line */
  CHECK(cw_scene_parse("[scene format=1]\n[node name=\"A\" type=\"Node\"]\n[animation name=\"a\"]\n", "bad.cwscene") == NULL);
  CHECK(cw_scene_parse("[scene format=1]\n[node name=\"A\" type=\"Node\"]\n[animation name=\"a\" length=1]\n0 = 1\n", "bad2.cwscene") == NULL);
}

/* ── tweens ─────────────────────────────────────────────────────────── */

static int tween_cb, tween_done;
static void tw_cb(cw_tween tw, void *u) { (void)tw; (void)u; tween_cb++; }
static void tw_fin(cw_tween tw, void *u) { (void)tw; (void)u; tween_done++; }

static void test_tweens(void) {
  make_scene();
  tween_cb = tween_done = 0;
  /* a sequence: x to 10 in 1 s, then y to 10 in 0.5 s */
  cw_tween tw = cw_tween_new(tree);
  cw_tween_add_property(tw, box, "position", cw_val_vec3(10, 0, 0), 1, CW_EASE_LINEAR);
  cw_tween_add_property(tw, box, "position", cw_val_vec3(10, 10, 0), 0.5f, CW_EASE_LINEAR);
  cw_tween_add_callback(tw, tw_cb, NULL);
  cw_tween_on_finished(tw, tw_fin, NULL);
  for (int i = 0; i < 4; i++) cw_tween_step(tw, 0.25);
  t3_vec3 p = cw_node3d_position(box);
  CHECK(p.x == 10 && p.y == 0);
  cw_tween_step(tw, 0.25);
  NEAR(cw_node3d_position(box).y, 5, 1e-6);
  CHECK(cw_tween_running(tw));
  cw_tween_step(tw, 0.25);
  CHECK(cw_node3d_position(box).y == 10);
  CHECK_EQ_INT(tween_cb, 1);
  CHECK_EQ_INT(tween_done, 1);
  CHECK(!cw_tween_running(tw)); /* finished tweens free themselves */

  /* leftover time carries into the next step */
  cw_node3d_set_position(box, (t3_vec3){ 0, 0, 0 });
  tw = cw_tween_new(tree);
  cw_tween_add_property(tw, box, "position", cw_val_vec3(10, 0, 0), 0.5f, CW_EASE_LINEAR);
  cw_tween_add_property(tw, box, "position", cw_val_vec3(20, 0, 0), 0.5f, CW_EASE_LINEAR);
  cw_tween_step(tw, 0.3);
  cw_tween_step(tw, 0.3);
  NEAR(cw_node3d_position(box).x, 12, 1e-4);
  FOLD(p);
  cw_tween_kill(tw);

  /* parallel with a delay, easing, relative */
  cw_node3d_set_position(box, (t3_vec3){ 0, 0, 0 });
  tw = cw_tween_new(tree);
  cw_tween_add_property(tw, box, "position", cw_val_vec3(1, 0, 0), 1, CW_EASE_LINEAR);
  cw_tween_relative(tw);
  cw_tween_parallel(tw);
  cw_tween_add_property(tw, box, "scale", cw_val_vec3(3, 3, 3), 0.5f, CW_EASE_OUT_QUAD);
  cw_tween_delay(tw, 0.25f);
  cw_tween_step(tw, 0.5);
  NEAR(cw_node3d_position(box).x, 0.5, 1e-6);
  t3_vec3 s;
  {
    cw_value sv;
    cw_node_get_prop(box, "scale", &sv);
    s = (t3_vec3){ sv.v[0], sv.v[1], sv.v[2] };
  }
  NEAR(s.x, 1 + 2 * 0.75, 1e-6); /* out-quad at t = 0.5 is 0.75 */
  cw_tween_step(tw, 0.5);
  NEAR(cw_node3d_position(box).x, 1, 0);
  CHECK(!cw_tween_running(tw));

  /* loops with an explicit start value; the interval and callback per pass */
  tween_cb = 0;
  tw = cw_tween_new(tree);
  cw_tween_add_property(tw, anim, "speed_scale", cw_val_float(2), 0.5f, CW_EASE_IN_OUT_SINE);
  cw_tween_from(tw, cw_val_float(0));
  cw_tween_add_interval(tw, 0.25f);
  cw_tween_add_callback(tw, tw_cb, NULL);
  cw_tween_set_loops(tw, 3);
  for (int i = 0; i < 8; i++) cw_tween_step(tw, 0.25);
  CHECK_EQ_INT(tween_cb, 2);
  CHECK_EQ_INT(cw_tween_loops_done(tw), 2);
  cw_value sp;
  cw_node_get_prop(anim, "speed_scale", &sp);
  NEAR(sp.f, 2, 0); /* the third pass is at the end of its property step */
  for (int i = 0; i < 4; i++) cw_tween_step(tw, 0.25);
  CHECK_EQ_INT(tween_cb, 3);
  CHECK(!cw_tween_running(tw));

  /* the tree runs tweens in fixed_update; bound tweens die with their node */
  cw_node3d_set_position(box, (t3_vec3){ 0, 0, 0 });
  tw = cw_tween_property(box, "position", cw_val_vec3(0, 0, 6), 0.5f, CW_EASE_LINEAR);
  CHECK_EQ_INT(cw_tween_count(tree), 1);
  for (int i = 0; i < 15; i++) cw_tree_fixed_update(tree, 1.0 / 60);
  NEAR(cw_node3d_position(box).z, 3, 1e-5);
  for (int i = 0; i < 16; i++) cw_tree_fixed_update(tree, 1.0 / 60);
  CHECK(cw_node3d_position(box).z == 6);
  CHECK(!cw_tween_running(tw));
  tw = cw_tween_property(box, "position", cw_val_vec3(0, 9, 0), 1, CW_EASE_LINEAR);
  cw_tween pause_tw = cw_tween_property(box, "scale", cw_val_vec3(1, 1, 1), 1, CW_EASE_LINEAR);
  cw_tween_pause(pause_tw);
  cw_tree_fixed_update(tree, 1.0 / 60);
  CHECK(cw_tween_running(tw) && !cw_tween_running(pause_tw));
  /* a paused tree holds tweens, except ones bound to a node that processes
   * while paused (a pause menu) */
  cw_tween_kill(pause_tw);
  cw_node menu = cw_node_new("Node3D", "Menu");
  cw_node_add_child(root, menu);
  cw_node_set_pause_mode(menu, CW_PAUSE_ALWAYS);
  cw_tween menu_tw = cw_tween_property(menu, "position", cw_val_vec3(6, 0, 0), 0.1f, CW_EASE_LINEAR);
  float box_y = cw_node3d_position(box).y;
  cw_tree_set_paused(tree, true);
  CHECK(cw_node_can_process(menu) && !cw_node_can_process(box));
  for (int i = 0; i < 3; i++) cw_tree_fixed_update(tree, 1.0 / 60);
  CHECK(cw_node3d_position(box).y == box_y); /* unbound to a paused-processing node: held */
  NEAR(cw_node3d_position(menu).x, 3, 1e-5);
  cw_tree_set_paused(tree, false);
  CHECK(cw_tween_running(menu_tw));
  cw_node_free(menu);
  cw_node_free(box);
  cw_tree_fixed_update(tree, 1.0 / 60);
  CHECK(!cw_tween_running(tw));
  CHECK_EQ_INT(cw_tween_count(tree), 0);
  free_scene();
}

/* ── AnimationTree ──────────────────────────────────────────────────── */

static int state_changes;
static char states_seen[256];
static void on_state(cw_node e, const cw_value *a, int n, void *u) {
  (void)e; (void)u;
  state_changes++;
  if (n) {
    strncat(states_seen, a[0].s, sizeof states_seen - strlen(states_seen) - 1);
    strncat(states_seen, " ", sizeof states_seen - strlen(states_seen) - 1);
  }
}

static void test_tree(void) {
  make_scene();
  cw_node3d_set_position(box, (t3_vec3){ 3, 0, 0 });
  cw_anim xs[3] = { const_x("a", 0, 1, CW_LOOP_LINEAR), const_x("b", 10, 1, CW_LOOP_LINEAR), const_x("c", 20, 0.5f, CW_LOOP_NONE) };
  for (int i = 0; i < 3; i++) { cw_anim_player_add(anim, NULL, xs[i]); cw_anim_release(xs[i]); }
  cw_node tr = cw_node_new("AnimationTree", "Tree");
  cw_node_add_child(root, tr);
  cw_node_set(tr, "player", cw_val_string("../Anim"));
  cw_node_set(tr, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));
  cw_connect(tr, "state_changed", (cw_node){ 0 }, NULL, on_state, NULL, 0);

  /* 1D blend space */
  cw_blend_id bs = cw_animtree_blend1d(tr, "s");
  cw_blend_id ca = cw_animtree_clip(tr, "a"), cb = cw_animtree_clip(tr, "b"), cc = cw_animtree_clip(tr, "c");
  cw_animtree_blend1d_add(tr, bs, cb, 1);
  cw_animtree_blend1d_add(tr, bs, ca, 0);
  cw_animtree_blend1d_add(tr, bs, cc, 2);
  float in[4] = { 0.5f, 1.5f, -1, 3 }, want[4] = { 5, 15, 0, 20 };
  for (int i = 0; i < 4; i++) {
    cw_animtree_set_param(tr, "s", in[i]);
    cw_animtree_advance(tr, 0.01);
    NEAR(box_x(), want[i], 1e-5);
  }
  NEAR(cw_animtree_clip_weight(tr, cc), 1, 0);

  /* 2D blend space (gradient band) */
  cw_node tr2 = cw_node_new("AnimationTree", "Tree2");
  cw_node_add_child(root, tr2);
  cw_node_set(tr2, "player", cw_val_string("../Anim"));
  cw_node_set(tr2, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));
  cw_blend_id b2 = cw_animtree_blend2d(tr2, "x", "y");
  cw_blend_id k[3] = { cw_animtree_clip(tr2, "a"), cw_animtree_clip(tr2, "b"), cw_animtree_clip(tr2, "c") };
  cw_animtree_blend2d_add(tr2, b2, k[0], 0, 0);
  cw_animtree_blend2d_add(tr2, b2, k[1], 1, 0);
  cw_animtree_blend2d_add(tr2, b2, k[2], 0, 1);
  float pts[4][3] = { { 0, 0, 0 }, { 1, 0, 10 }, { 0, 1, 20 }, { 0.5f, 0, 5 } };
  for (int i = 0; i < 4; i++) {
    cw_animtree_set_param(tr2, "x", pts[i][0]);
    cw_animtree_set_param(tr2, "y", pts[i][1]);
    cw_animtree_advance(tr2, 0.01);
    NEAR(box_x(), pts[i][2], 1e-5);
  }
  cw_animtree_set_param(tr2, "x", 0.3f);
  cw_animtree_set_param(tr2, "y", 0.4f);
  cw_animtree_advance(tr2, 0.01);
  float wsum = cw_animtree_clip_weight(tr2, k[0]) + cw_animtree_clip_weight(tr2, k[1]) + cw_animtree_clip_weight(tr2, k[2]);
  NEAR(wsum, 1, 1e-6);
  float bx2 = box_x();
  FOLD(bx2);
  cw_node_set(tr2, "active", cw_val_bool(false));

  /* state machine: idle <-> walk on a condition with fades; jump by travel,
   * back at its end */
  cw_node tr3 = cw_node_new("AnimationTree", "Tree3");
  cw_node_add_child(root, tr3);
  cw_node_set(tr3, "player", cw_val_string("../Anim"));
  cw_node_set(tr3, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));
  cw_connect(tr3, "state_changed", (cw_node){ 0 }, NULL, on_state, NULL, 0);
  cw_blend_id sm = cw_animtree_state_machine(tr3);
  cw_animtree_sm_add_state(tr3, sm, "idle", cw_animtree_clip(tr3, "a"));
  cw_animtree_sm_add_state(tr3, sm, "walk", cw_animtree_clip(tr3, "b"));
  cw_animtree_sm_add_state(tr3, sm, "jump", cw_animtree_clip(tr3, "c"));
  cw_animtree_sm_add_transition(tr3, sm, "idle", "walk", &(cw_transition){ .xfade = 0.2f, .condition = "speed > 0.5" });
  cw_animtree_sm_add_transition(tr3, sm, "walk", "idle", &(cw_transition){ .xfade = 0.2f, .condition = "speed <= 0.5" });
  cw_animtree_sm_add_transition(tr3, sm, "walk", "jump", &(cw_transition){ .advance = CW_ADVANCE_ENABLED });
  cw_animtree_sm_add_transition(tr3, sm, "jump", "walk", &(cw_transition){ .switch_mode = CW_SWITCH_AT_END });
  cw_animtree_sm_add_transition(tr3, sm, "idle", "jump", &(cw_transition){ .advance = CW_ADVANCE_DISABLED });
  state_changes = 0;
  states_seen[0] = 0;
  cw_animtree_advance(tr3, 0.1);
  CHECK(!strcmp(cw_animtree_sm_current(tr3, sm), "idle"));
  NEAR(box_x(), 0, 0);
  cw_animtree_set_param(tr3, "speed", 1);
  cw_animtree_advance(tr3, 0.1); /* the fade starts */
  CHECK(!strcmp(cw_animtree_sm_next(tr3, sm), "walk"));
  NEAR(box_x(), 0, 1e-6);
  cw_animtree_advance(tr3, 0.1);
  NEAR(box_x(), 5, 1e-5);
  cw_animtree_advance(tr3, 0.1);
  CHECK(!strcmp(cw_animtree_sm_current(tr3, sm), "walk"));
  CHECK(cw_animtree_sm_next(tr3, sm) == NULL);
  NEAR(box_x(), 10, 0);
  cw_animtree_sm_travel(tr3, sm, "jump");
  cw_animtree_advance(tr3, 0.25);
  CHECK(!strcmp(cw_animtree_sm_current(tr3, sm), "jump"));
  NEAR(box_x(), 20, 0);
  cw_animtree_advance(tr3, 0.25); /* jump reaches its end */
  CHECK(!strcmp(cw_animtree_sm_current(tr3, sm), "jump"));
  cw_animtree_advance(tr3, 0.1); /* AT_END: back to walk */
  CHECK(!strcmp(cw_animtree_sm_current(tr3, sm), "walk"));
  /* travel idle -> jump goes through walk (idle -> jump is DISABLED) */
  cw_animtree_set_param(tr3, "speed", 0);
  cw_animtree_sm_start(tr3, sm, "idle");
  cw_animtree_sm_travel(tr3, sm, "jump");
  cw_animtree_advance(tr3, 0.1); /* idle -> walk (fade 0.2) */
  CHECK(!strcmp(cw_animtree_sm_next(tr3, sm), "walk"));
  cw_animtree_advance(tr3, 0.1);
  cw_animtree_advance(tr3, 0.1); /* walk reached; travel continues */
  CHECK(!strcmp(cw_animtree_sm_current(tr3, sm), "jump"));
  CHECK(!strcmp(states_seen, "walk jump walk idle walk jump "));
  if (strcmp(states_seen, "walk jump walk idle walk jump ")) cw_error("states: %s", states_seen);
  FOLD(state_changes);
  cw_node_set(tr3, "active", cw_val_bool(false));

  /* additive: base + (sample - rest) * amount; the rest is the value when
   * first bound (3) */
  cw_node tr4 = cw_node_new("AnimationTree", "Tree4");
  cw_node_add_child(root, tr4);
  cw_node_set(tr4, "player", cw_val_string("../Anim"));
  cw_node_set(tr4, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));
  cw_node3d_set_position(box, (t3_vec3){ 3, 0, 0 });
  cw_blend_id add = cw_animtree_add(tr4, cw_animtree_clip(tr4, "a"), cw_animtree_clip(tr4, "b"), "amount");
  cw_animtree_set_param(tr4, "amount", 0.5f);
  cw_animtree_advance(tr4, 0.1);
  NEAR(box_x(), 3.5, 1e-6);
  /* a filter that excludes Box leaves only the base */
  const char *only[] = { "Other" };
  cw_animtree_set_filter(tr4, add, only, 1);
  cw_animtree_advance(tr4, 0.1);
  NEAR(box_x(), 3.5, 1e-6); /* nothing passes the filter: untouched */
  uint32_t h = cw_animtree_hash(tr4);
  FOLD(h);
  free_scene();
}

/* ── AnimationTree graphs as text and in scene files ─────────────────── */

static const char *graph_text =
  "param name=\"speed\" value=0\n"
  "param name=\"aiming\" value=0.25\n"
  "clip name=\"idle\" anim=\"a\"\n"
  "clip name=\"walk\" anim=\"b\" speed=1.5\n"
  "blend1d name=\"move\" param=\"speed\" sync=true\n"
  "point of=\"move\" node=\"idle\" x=0\n"
  "point of=\"move\" node=\"walk\" x=2.5\n"
  "clip name=\"jump\" anim=\"c\"\n"
  "machine name=\"body\"\n"
  "state of=\"body\" name=\"ground\" node=\"move\"\n"
  "state of=\"body\" name=\"jump\" node=\"jump\"\n"
  "transition of=\"body\" from=\"ground\" to=\"jump\" xfade=0.06 if=\"jumping\"\n"
  "transition of=\"body\" from=\"jump\" to=\"ground\" xfade=0.1 advance=ENABLED switch=AT_END sync=true\n"
  "clip name=\"l\" anim=\"a\"\n"
  "clip name=\"r\" anim=\"b\"\n"
  "clip name=\"u\" anim=\"c\"\n"
  "blend2d name=\"look\" param=\"lx\" param_y=\"ly\"\n"
  "point of=\"look\" node=\"l\" x=-1 y=0\n"
  "point of=\"look\" node=\"r\" x=1 y=0\n"
  "point of=\"look\" node=\"u\" x=0 y=1\n"
  "filter node=\"look\" bones=\"Head|Neck\"\n"
  "add name=\"looked\" base=\"body\" add=\"look\" param=\"look_amount\"\n"
  "clip name=\"aim\" anim=\"b\"\n"
  "layer name=\"upper\" base=\"looked\" over=\"aim\" param=\"aiming\" bones=\"Spine+|Other\"\n"
  "clip name=\"swing\" anim=\"c\"\n"
  "oneshot name=\"hit\" base=\"upper\" shot=\"swing\" param=\"attack\" fadein=0.08 fadeout=0.15 bones=\"Box\"\n"
  "clip name=\"alt\" anim=\"a\"\n"
  "blend2 name=\"mix\" a=\"hit\" b=\"alt\" param=\"alt_amount\"\n"
  "timescale name=\"top\" node=\"mix\" param=\"rate\"\n"
  "root node=\"top\"\n";

/* a scene whose tree carries a graph, and one that instances it twice: once as it is, once with its own graph */
static const char *tree_scene_text =
  "[scene format=1]\n"
  "\n"
  "[node name=\"Root\" type=\"Node3D\"]\n"
  "\n"
  "[node name=\"Box\" parent=\".\" type=\"MeshInstance3D\"]\n"
  "\n"
  "[node name=\"Anim\" parent=\".\" type=\"AnimationPlayer\"]\n"
  "\n"
  "[node name=\"Tree\" parent=\".\" type=\"AnimationTree\"]\n"
  "player = \"../Anim\"\n"
  "process = MANUAL\n"
  "\n"
  "[animation name=\"a\" player=\"Anim\" length=1 loop=LOOP]\n"
  "[track type=value path=\"Box:position.x\"]\n"
  "0 = 0\n"
  "\n"
  "[animation name=\"b\" player=\"Anim\" length=2 loop=LOOP]\n"
  "[track type=value path=\"Box:position.x\"]\n"
  "0 = 10\n"
  "\n"
  "[animtree tree=\"Tree\"]\n"
  "param name=\"s\" value=0.5\n"
  "clip name=\"a\" anim=\"a\"\n"
  "clip name=\"b\" anim=\"b\"\n"
  "blend1d name=\"mix\" param=\"s\"\n"
  "point of=\"mix\" node=\"a\" x=0\n"
  "point of=\"mix\" node=\"b\" x=1\n"
  "root node=\"mix\"\n";

static const char *outer_scene_text =
  "[scene format=1]\n"
  "[ext_scene id=1 path=\"tree_inner.cwscene\"]\n"
  "\n"
  "[node name=\"World\" type=\"Node3D\"]\n"
  "\n"
  "[node name=\"Plain\" parent=\".\" instance=1]\n"
  "\n"
  "[node name=\"Changed\" parent=\".\" instance=1]\n"
  "\n"
  "[animtree tree=\"Changed/Tree\"]\n"
  "clip name=\"only\" anim=\"b\"\n"
  "root node=\"only\"\n";

static void test_tree_text(void) {
  make_scene();
  cw_node other = cw_node_new("Node3D", "Other");
  cw_node_add_child(root, other);
  cw_anim xs[3] = { const_x("a", 0, 1, CW_LOOP_LINEAR), const_x("b", 10, 2, CW_LOOP_LINEAR), const_x("c", 20, 0.5f, CW_LOOP_NONE) };
  /* b also moves Other, so a mask can tell the two apart */
  int ot = cw_anim_add_value_track(xs[1], "Other:position.x", CW_INTERP_LINEAR);
  cw_anim_add_key(xs[1], ot, 0, cw_val_float(7));
  int ot0 = cw_anim_add_value_track(xs[0], "Other:position.x", CW_INTERP_LINEAR);
  cw_anim_add_key(xs[0], ot0, 0, cw_val_float(1));
  for (int i = 0; i < 3; i++) { cw_anim_player_add(anim, NULL, xs[i]); cw_anim_release(xs[i]); }
#define NEW_TREE(var, name) \
  cw_node var = cw_node_new("AnimationTree", name); \
  cw_node_add_child(root, var); \
  cw_node_set(var, "player", cw_val_string("../Anim")); \
  cw_node_set(var, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL))

  /* every statement loads, and the graph writes back byte for byte */
  NEW_TREE(tr, "T1");
  CHECK(cw_animtree_load_text(tr, graph_text));
  char *out = cw_animtree_to_text(tr);
  CHECK(out && !strcmp(out, graph_text));
  if (out && strcmp(out, graph_text)) cw_error("graph round trip differs:\n%s", out);
  { uint32_t hh = cw_hash32(out, strlen(out), CW_HASH32_INIT); FOLD(hh); }
  cw_free(out);
  CHECK_EQ_INT(cw_animtree_node_count(tr), 17);
  CHECK_EQ_INT(cw_animtree_root(tr), cw_animtree_find(tr, "top"));
  CHECK(cw_animtree_find(tr, "nope") == -1);
  NEAR(cw_animtree_get_param(tr, "aiming"), 0.25, 0);
  cw_blend_id body = cw_animtree_find(tr, "body");
  CHECK(!strcmp(cw_animtree_sm_current(tr, body), "ground"));
  /* forward references: the same graph with its lines reversed (root first) loads to the same evaluation order
   * of names, and a graph written top down is accepted */
  NEW_TREE(fw, "T1b");
  CHECK(cw_animtree_load_text(fw, "root node=\"m\"\nmachine name=\"m\"\nstate of=\"m\" name=\"s\" node=\"c\"\nclip name=\"c\" anim=\"a\"\n"));
  CHECK_EQ_INT(cw_animtree_root(fw), cw_animtree_find(fw, "m"));
  cw_animtree_advance(fw, 0.1);
  NEAR(box_x(), 0, 0);

  /* mistakes are errors, not silence: each leaves the graph empty */
  static const char *const bad[] = {
    "clip name=\"x\" anim=\"a\" sped=2\n",                         /* a mistyped attribute */
    "clip name=\"x\"\n",                                            /* no anim */
    "blend1d name=\"m\" param=\"s\"\npoint of=\"m\" node=\"zz\" x=0\n", /* an undefined node */
    "clip name=\"x\" anim=\"a\"\nclip name=\"x\" anim=\"b\"\n",     /* a name twice */
    "clip name=\"x\" anim=\"a\"\nblend2 name=\"m\" a=\"x\" b=\"x\" param=\"p\"\n", /* a node with two parents */
    "machine name=\"m\"\n",                                         /* no states */
    "wobble name=\"x\"\n",                                          /* an unknown statement */
    "clip name=\"x\" anim=\"a\"\nmachine name=\"m\"\nstate of=\"m\" name=\"s\" node=\"x\"\ntransition of=\"m\" from=\"s\" to=\"s\" if=\"a >\"\n",
    "clip name=\"x\" anim=\"a\" speed=fast\n",
  };
  for (size_t i = 0; i < CW_ARRAY_LEN(bad); i++) {
    CHECK(!cw_animtree_load_text(fw, bad[i]));
    CHECK_EQ_INT(cw_animtree_node_count(fw), 0);
  }
  /* the worked examples of docs/guides/animation.md and AGENTS.md load as written */
  static const char *const doc_graphs[] = {
    "param name=\"speed\" value=0\n"
    "clip name=\"idle\" anim=\"idle\"\n"
    "clip name=\"walk\" anim=\"walk\"\n"
    "clip name=\"run\" anim=\"run\"\n"
    "blend1d name=\"move\" param=\"speed\" sync=true\n"
    "point of=\"move\" node=\"idle\" x=0\n"
    "point of=\"move\" node=\"walk\" x=1.6\n"
    "point of=\"move\" node=\"run\" x=5\n"
    "clip name=\"aim\" anim=\"aim\"\n"
    "layer name=\"upper\" base=\"move\" over=\"aim\" param=\"aiming\" bones=\"Spine+\"\n"
    "clip name=\"swing\" anim=\"attack\"\n"
    "oneshot name=\"top\" base=\"upper\" shot=\"swing\" param=\"attack\" fadein=0.08 fadeout=0.15 bones=\"Spine+\"\n"
    "root node=\"top\"\n",
    "clip name=\"idle\" anim=\"idle\"\n"
    "clip name=\"run\" anim=\"run\"\n"
    "blend1d name=\"move\" param=\"speed\" sync=true\n"
    "point of=\"move\" node=\"idle\" x=0\n"
    "point of=\"move\" node=\"run\" x=6\n"
    "clip name=\"jump\" anim=\"jump\"\n"
    "machine name=\"body\"\n"
    "state of=\"body\" name=\"ground\" node=\"move\"\n"
    "state of=\"body\" name=\"jump\" node=\"jump\"\n"
    "transition of=\"body\" from=\"ground\" to=\"jump\" xfade=0.06 if=\"!floor\"\n"
    "transition of=\"body\" from=\"jump\" to=\"ground\" xfade=0.1 if=\"floor\"\n"
    "clip name=\"swing\" anim=\"attack\"\n"
    "oneshot name=\"top\" base=\"body\" shot=\"swing\" param=\"attack\" fadein=0.08 fadeout=0.15 bones=\"Spine+\"\n"
    "root node=\"top\"\n",
  };
  for (size_t i = 0; i < CW_ARRAY_LEN(doc_graphs); i++) {
    CHECK(cw_animtree_load_text(fw, doc_graphs[i]));
    char *back = cw_animtree_to_text(fw);
    CHECK(back && !strcmp(back, doc_graphs[i]));
    cw_free(back);
  }
  cw_animtree_clear(fw);
  cw_node_set(fw, "active", cw_val_bool(false));
  cw_node_set(tr, "active", cw_val_bool(false));

  /* a layer: the overlay replaces the base only where it writes (and its mask lets it). Box is masked out, so
   * Box keeps the base's value exactly while Other takes the overlay's */
  NEW_TREE(ly, "T2");
  CHECK(cw_animtree_load_text(ly, "clip name=\"base\" anim=\"a\"\nclip name=\"over\" anim=\"b\"\n"
                                  "layer name=\"top\" base=\"base\" over=\"over\" param=\"amount\" bones=\"Other\"\n"));
  cw_animtree_set_param(ly, "amount", 1);
  cw_animtree_advance(ly, 0.1);
  CHECK(box_x() == 0);
  CHECK(cw_node3d_position(other).x == 7);
  cw_animtree_set_param(ly, "amount", 0.5f);
  cw_animtree_advance(ly, 0.1);
  CHECK(box_x() == 0);
  NEAR(cw_node3d_position(other).x, 4, 1e-6);
  cw_animtree_set_param(ly, "amount", 0);
  cw_animtree_advance(ly, 0.1);
  CHECK(cw_node3d_position(other).x == 1);
  { uint32_t hh = cw_animtree_hash(ly); FOLD(hh); }
  /* the control for the layer: blend2 with the same mask drags the unmasked Box toward its rest value */
  cw_node_set(ly, "active", cw_val_bool(false));
  cw_node3d_set_position(box, (t3_vec3){ 3, 0, 0 });
  NEW_TREE(b2, "T2b");
  CHECK(cw_animtree_load_text(b2, "clip name=\"base\" anim=\"a\"\nclip name=\"over\" anim=\"b\"\nfilter node=\"over\" bones=\"Other\"\n"
                                  "blend2 name=\"top\" a=\"base\" b=\"over\" param=\"amount\"\n"));
  cw_animtree_set_param(b2, "amount", 0.5f);
  cw_animtree_advance(b2, 0.1);
  CHECK(box_x() != 0); /* half the base, half the rest value */
  cw_node_set(b2, "active", cw_val_bool(false));

  /* a one-shot: one set of the parameter is one shot; it fades in, plays the clip once, fades out, and is gone */
  NEW_TREE(os, "T3");
  CHECK(cw_animtree_load_text(os, "clip name=\"base\" anim=\"a\"\nclip name=\"shot\" anim=\"c\"\n"
                                  "oneshot name=\"top\" base=\"base\" shot=\"shot\" param=\"fire\" fadein=0.1 fadeout=0.2\n"));
  cw_blend_id top = cw_animtree_find(os, "top");
  cw_animtree_advance(os, 0.05);
  CHECK(!cw_animtree_oneshot_active(os, top));
  CHECK(box_x() == 0);
  cw_animtree_set_param(os, "fire", 1);
  cw_animtree_advance(os, 0.05); /* fired this tick: amount 0 at its first instant */
  CHECK(cw_animtree_oneshot_active(os, top));
  CHECK(cw_animtree_get_param(os, "fire") == 0);
  NEAR(box_x(), 0, 1e-6);
  cw_animtree_advance(os, 0.05); /* 0.05 s in: half way up the fade in */
  NEAR(box_x(), 10, 1e-4);
  cw_animtree_advance(os, 0.05);
  cw_animtree_advance(os, 0.05);
  NEAR(box_x(), 20, 1e-4); /* full */
  float seen[8];
  for (int i = 0; i < 8; i++) { cw_animtree_advance(os, 0.05); seen[i] = box_x(); FOLD(seen[i]); }
  CHECK(seen[2] == 20); /* then down over the clip's last 0.2 s */
  NEAR(seen[3], 15, 1e-4);
  NEAR(seen[5], 5, 1e-4);
  NEAR(seen[6], 0, 1e-3);
  CHECK(seen[7] == 0);
  CHECK(!cw_animtree_oneshot_active(os, top));
  CHECK(box_x() == 0);
  cw_node_set(os, "active", cw_val_bool(false));

  /* time scale and a synced blend space: a (1 s) and b (2 s) at equal weight share a 1.5 s cycle */
  NEW_TREE(sy, "T4");
  CHECK(cw_animtree_load_text(sy, "clip name=\"a\" anim=\"a\"\nclip name=\"b\" anim=\"b\"\nblend1d name=\"m\" param=\"s\" sync=true\n"
                                  "point of=\"m\" node=\"a\" x=0\npoint of=\"m\" node=\"b\" x=1\ntimescale name=\"top\" node=\"m\" param=\"rate\"\n"));
  cw_animtree_set_param(sy, "s", 0.5f);
  cw_animtree_set_param(sy, "rate", 2);
  cw_animtree_advance(sy, 0.15); /* 0.3 s of tree time: a fifth of the cycle */
  NEAR(cw_animtree_clip_weight(sy, cw_animtree_find(sy, "a")), 0.5, 1e-6);
  NEAR(box_x(), 5, 1e-5);
  cw_node_set(sy, "active", cw_val_bool(false));
  /* two ramps whose value is their place in the cycle: ra takes 1 s, rb 2 s */
  for (int i = 0; i < 2; i++) {
    cw_anim ramp = cw_anim_new(i ? "rb" : "ra", i ? 2 : 1, CW_LOOP_LINEAR);
    int rt = cw_anim_add_value_track(ramp, "Box:position.x", CW_INTERP_LINEAR);
    cw_anim_add_key(ramp, rt, 0, cw_val_float(0));
    cw_anim_add_key(ramp, rt, i ? 2 : 1, cw_val_float(1));
    cw_anim_player_add(anim, NULL, ramp);
    cw_anim_release(ramp);
  }
  static const char ramps[] = "clip name=\"a\" anim=\"ra\"\nclip name=\"b\" anim=\"rb\"\nblend1d name=\"m\" param=\"s\"%s\n"
                              "point of=\"m\" node=\"a\" x=0\npoint of=\"m\" node=\"b\" x=1\n";
  char gtext[512];
  NEW_TREE(s1, "T5");
  snprintf(gtext, sizeof gtext, ramps, " sync=true");
  CHECK(cw_animtree_load_text(s1, gtext));
  cw_animtree_set_param(s1, "s", 0.5f);
  for (int i = 0; i < 3; i++) cw_animtree_advance(s1, 0.1);
  NEAR(box_x(), 0.2, 1e-5); /* both a fifth of the way through the shared 1.5 s cycle */
  cw_node_set(s1, "active", cw_val_bool(false));
  /* the control: without sync each runs at its own length (0.3 and 0.15 of the way) */
  NEW_TREE(s2, "T5b");
  snprintf(gtext, sizeof gtext, ramps, "");
  CHECK(cw_animtree_load_text(s2, gtext));
  cw_animtree_set_param(s2, "s", 0.5f);
  for (int i = 0; i < 3; i++) cw_animtree_advance(s2, 0.1);
  NEAR(box_x(), 0.225, 1e-5);
  cw_node_set(s2, "active", cw_val_bool(false));
  /* a synced transition: the new state starts where the old one was in its cycle */
  static const char machine[] = "clip name=\"a\" anim=\"ra\"\nclip name=\"b\" anim=\"rb\"\nmachine name=\"m\"\n"
                                "state of=\"m\" name=\"a\" node=\"a\"\nstate of=\"m\" name=\"b\" node=\"b\"\n"
                                "transition of=\"m\" from=\"a\" to=\"b\" if=\"go\"%s\n";
  for (int pass = 0; pass < 2; pass++) {
    NEW_TREE(m1, pass ? "T6b" : "T6");
    snprintf(gtext, sizeof gtext, machine, pass ? "" : " sync=true");
    CHECK(cw_animtree_load_text(m1, gtext));
    for (int i = 0; i < 4; i++) cw_animtree_advance(m1, 0.1);
    NEAR(box_x(), 0.4, 1e-5);
    cw_animtree_set_param(m1, "go", 1);
    cw_animtree_advance(m1, 0.1); /* b from 0.4 of its cycle, plus this tick's 0.05; without sync from 0 */
    NEAR(box_x(), pass ? 0.05 : 0.45, 1e-5);
    cw_node_set(m1, "active", cw_val_bool(false));
  }
#undef NEW_TREE
  free_scene();

  /* the update divisor: the graph runs every 4th fixed tick with the time of all four, so the clip is where
   * a full-rate tree's is after the same ticks */
  make_scene();
  {
    cw_anim ramp = cw_anim_new("ra", 1, CW_LOOP_LINEAR);
    int rt = cw_anim_add_value_track(ramp, "Box:position.x", CW_INTERP_LINEAR);
    cw_anim_add_key(ramp, rt, 0, cw_val_float(0));
    cw_anim_add_key(ramp, rt, 1, cw_val_float(1));
    cw_anim_player_add(anim, NULL, ramp);
    cw_anim_release(ramp);
    cw_node dv = cw_node_new("AnimationTree", "Div");
    cw_node_add_child(root, dv);
    cw_node_set(dv, "player", cw_val_string("../Anim"));
    CHECK(cw_animtree_load_text(dv, "clip name=\"a\" anim=\"ra\"\n"));
    cw_animtree_set_update_divisor(dv, 4);
    CHECK_EQ_INT(cw_animtree_update_divisor(dv), 4);
    int writes = 0;
    float last = -1;
    for (int i = 0; i < 24; i++) {
      cw_tree_fixed_update(tree, 1.0 / 60);
      if (box_x() != last) { writes++; last = box_x(); }
    }
    CHECK(writes == 6 || writes == 7); /* 24 ticks, every 4th, from wherever its slot starts */
    CHECK(box_x() > 0.33f && box_x() <= 0.4f + 1e-5f); /* 21 to 24 ticks of a 1 s ramp, by where its slot falls */
    FOLD(last);
    /* cw_animtree_advance honours the divisor too (a game that steps its trees itself): every 4th call runs, with
     * the time of all four; at divisor 1 every call writes. CONTROL (pass 2): the old advance, which ignored the
     * divisor, writes on all 24 calls at divisor 4 (the bug) */
    cw_node_set(dv, "active", cw_val_bool(false));
    for (int pass = 0; pass < 3; pass++) {
      cw__animtree_advance_ignores_divisor_test = pass == 2;
      cw_node mv = cw_node_new("AnimationTree", pass == 1 ? "Div1" : pass ? "DivOld" : "Div4");
      cw_node_add_child(root, mv);
      cw_node_set(mv, "player", cw_val_string("../Anim"));
      cw_node_set(mv, "process", cw_val_enum("MANUAL"));
      CHECK(cw_animtree_load_text(mv, "clip name=\"a\" anim=\"ra\"\n"));
      cw_animtree_set_update_divisor(mv, pass == 1 ? 1 : 4);
      int runs = 0;
      float at = box_x();
      for (int i = 0; i < 24; i++) {
        cw_animtree_advance(mv, 1.0 / 60);
        if (box_x() != at) { runs++; at = box_x(); }
      }
      if (pass) CHECK_EQ_INT(runs, 24); /* pass 2: the control must show the bug */
      else {
        CHECK_EQ_INT(runs, 6); /* 24 calls, every 4th */
        CHECK(box_x() > 0.33f && box_x() <= 0.4f + 1e-5f);
      }
      FOLD(at);
      cw_node_set(mv, "active", cw_val_bool(false));
    }
    cw__animtree_advance_ignores_divisor_test = false;
  }
  free_scene();

  /* scene files: the graph loads with its scene, saves byte for byte, and an enclosing scene can replace it */
  cw_packed_scene *inner = cw_scene_parse(tree_scene_text, "tree_inner.cwscene");
  CHECK(inner != NULL);
  cw_node r = cw_scene_instance(inner);
  cw_node t1 = cw_node_get(r, "Tree");
  CHECK_EQ_INT(cw_animtree_node_count(t1), 3);
  NEAR(cw_animtree_get_param(t1, "s"), 0.5, 0);
  cw_animtree_set_param(t1, "s", 1); /* a parameter's current value is play state, not content */
  char *saved = cw_scene_save(r);
  CHECK(saved && !strcmp(saved, tree_scene_text));
  if (saved && strcmp(saved, tree_scene_text)) cw_error("tree scene round trip differs:\n%s", saved);
  { uint32_t hh = cw_hash32(saved, strlen(saved), CW_HASH32_INIT); FOLD(hh); }
  cw_free(saved);
  cw_animtree_set_param(t1, "s", 0.5f);
  cw_animtree_advance(t1, 0.1);
  NEAR(cw_node3d_position(cw_node_get(r, "Box")).x, 5, 1e-6);
  cw_node_free(r);

  CHECK(cw_vfs_write("tree_inner.cwscene", tree_scene_text, strlen(tree_scene_text)));
  cw_scene_cache_forget("tree_inner.cwscene");
  cw_packed_scene *outer = cw_scene_parse(outer_scene_text, "tree_outer.cwscene");
  CHECK(outer != NULL);
  cw_node w = cw_scene_instance(outer);
  cw_node plain = cw_node_get(w, "Plain/Tree"), changed = cw_node_get(w, "Changed/Tree");
  CHECK_EQ_INT(cw_animtree_node_count(plain), 3);
  CHECK_EQ_INT(cw_animtree_node_count(changed), 1);
  saved = cw_scene_save(w);
  /* the instance's own graph is not copied into the outer file; the override is */
  CHECK(saved && !strcmp(saved, outer_scene_text));
  if (saved && strcmp(saved, outer_scene_text)) cw_error("override round trip differs:\n%s", saved);
  cw_free(saved);
  /* a graph edited on the plain instance becomes an override of its own */
  CHECK(cw_animtree_load_text(plain, "clip name=\"x\" anim=\"a\"\n"));
  saved = cw_scene_save(w);
  CHECK(saved && strstr(saved, "[animtree tree=\"Plain/Tree\"]\nclip name=\"x\" anim=\"a\"\nroot node=\"x\"\n") != NULL);
  cw_free(saved);
  cw_animtree_advance(changed, 0.1);
  NEAR(cw_node3d_position(cw_node_get(w, "Changed/Box")).x, 10, 0);
  cw_node_free(w);
  /* a section that names no tree, and a statement the format does not have, fail the parse or the instance */
  CHECK(cw_scene_parse("[scene format=1]\n[node name=\"A\" type=\"Node\"]\n[animtree]\n", "bad3.cwscene") == NULL);
  CHECK(cw_scene_parse("[scene format=1]\n[node name=\"A\" type=\"AnimationTree\"]\n[animtree tree=\".\"]\nwobble name=\"x\"\n", "bad4.cwscene") == NULL);
}

/* ── retargeting ────────────────────────────────────────────────────── */

#include "cartwheel/retarget.h"

/* a free pose from a list: name, parent index, model-space rest position (bones unrotated unless turned) */
typedef struct { const char *name; int parent; float x, y, z; } rbone;
static void rig(cw_pose *p, const rbone *b, int n, t3_quat frame) {
  cw_pose_init(p, n);
  t3_quat inv = { -frame.x, -frame.y, -frame.z, frame.w };
  for (int i = 0; i < n; i++) {
    p->parent[i] = b[i].parent;
    p->name[i] = b[i].name;
    t3_vec3 d = { b[i].x, b[i].y, b[i].z };
    if (b[i].parent >= 0) { d.x -= b[b[i].parent].x; d.y -= b[b[i].parent].y; d.z -= b[b[i].parent].z; }
    /* every bone's frame is turned by frame: the root carries it, children are unrotated in it */
    if (b[i].parent < 0) { p->pos[i] = d; p->rot[i] = frame; }
    else {
      /* d in the parent's (turned) frame: inv * d */
      float tx = 2 * (inv.y * d.z - inv.z * d.y), ty = 2 * (inv.z * d.x - inv.x * d.z), tz = 2 * (inv.x * d.y - inv.y * d.x);
      p->pos[i] = (t3_vec3){ d.x + inv.w * tx + inv.y * tz - inv.z * ty, d.y + inv.w * ty + inv.z * tx - inv.x * tz, d.z + inv.w * tz + inv.x * ty - inv.y * tx };
    }
  }
  cw_pose_set_rest(p);
  cw_pose_update_model(p);
}
static void to_rest(cw_pose *p) {
  for (int i = 0; i < p->count; i++) { p->pos[i] = p->rest_pos[i]; p->rot[i] = p->rest_rot[i]; }
  cw_pose_update_model(p);
}
static t3_vec3 dir_between(const cw_pose *p, int a, int b) {
  t3_vec3 x = cw_pose_model_position(p, a), y = cw_pose_model_position(p, b);
  t3_vec3 d = { y.x - x.x, y.y - x.y, y.z - x.z };
  float l = sqrtf(d.x * d.x + d.y * d.y + d.z * d.z);
  return (t3_vec3){ d.x / l, d.y / l, d.z / l };
}
static void check_map(const char *const *names, int n, const int *slots) {
  cw_pose p;
  cw_pose_init(&p, n);
  for (int i = 0; i < n; i++) p.name[i] = names[i];
  cw_bone_map m;
  cw_bone_map_auto(&m, &p);
  for (int i = 0; i < n; i++) {
    bool ok = slots[i] < 0 ? true : m.bone[slots[i]] == i;
    if (slots[i] < 0)
      for (int s = 0; s < CW_HB_COUNT; s++) ok &= m.bone[s] != i;
    CHECK(ok);
    if (!ok) cw_error("bone map: '%s' did not land in %s", names[i], slots[i] < 0 ? "no slot" : cw_humanoid_bone_name((cw_humanoid_bone)slots[i]));
  }
  cw_pose_free(&p);
}

static void test_retarget(void) {
  /* names of the common rigs land in their slots; twist bones and extras in none */
  static const char *const mixamo[] = { "mixamorigHips", "mixamorigSpine", "mixamorigSpine1", "mixamorigSpine2", "mixamorigNeck", "mixamorigHead",
    "mixamorigLeftShoulder", "mixamorigLeftArm", "mixamorigLeftForeArm", "mixamorigLeftHand", "mixamorigLeftHandIndex1", "mixamorigLeftHandThumb2",
    "mixamorigRightUpLeg", "mixamorigRightLeg", "mixamorigRightFoot", "mixamorigRightToeBase", "mixamorigHeadTop_End" };
  static const int mixamo_s[] = { CW_HB_HIPS, CW_HB_SPINE, CW_HB_CHEST, CW_HB_UPPER_CHEST, CW_HB_NECK, CW_HB_HEAD,
    CW_HB_LEFT_SHOULDER, CW_HB_LEFT_UPPER_ARM, CW_HB_LEFT_LOWER_ARM, CW_HB_LEFT_HAND, CW_HB_LEFT_INDEX_1, CW_HB_LEFT_THUMB_2,
    CW_HB_RIGHT_UPPER_LEG, CW_HB_RIGHT_LOWER_LEG, CW_HB_RIGHT_FOOT, CW_HB_RIGHT_TOES, -1 };
  check_map(mixamo, 17, mixamo_s);
  static const char *const vrm[] = { "hips", "spine", "chest", "upperChest", "neck", "head", "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
    "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes", "leftThumbMetacarpal", "leftIndexProximal", "leftLittleDistal", "J_Bip_L_UpperLeg", "J_Bip_C_Head" };
  static const int vrm_s[] = { CW_HB_HIPS, CW_HB_SPINE, CW_HB_CHEST, CW_HB_UPPER_CHEST, CW_HB_NECK, CW_HB_HEAD, CW_HB_LEFT_SHOULDER, CW_HB_LEFT_UPPER_ARM,
    CW_HB_LEFT_LOWER_ARM, CW_HB_LEFT_HAND, CW_HB_RIGHT_UPPER_LEG, CW_HB_RIGHT_LOWER_LEG, CW_HB_RIGHT_FOOT, CW_HB_RIGHT_TOES,
    CW_HB_LEFT_THUMB_1, CW_HB_LEFT_INDEX_1, CW_HB_LEFT_LITTLE_3, CW_HB_LEFT_UPPER_LEG, -1 /* head is taken by "head" */ };
  check_map(vrm, 19, vrm_s);
  static const char *const unreal[] = { "root", "pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head", "clavicle_l", "upperarm_l", "lowerarm_l",
    "hand_l", "upperarm_twist_01_l", "thigh_r", "calf_r", "foot_r", "ball_r", "thigh_twist_01_r", "index_01_l", "pinky_03_r", "ik_foot_root" };
  static const int unreal_s[] = { -1, CW_HB_HIPS, CW_HB_SPINE, CW_HB_CHEST, CW_HB_UPPER_CHEST, CW_HB_NECK, CW_HB_HEAD, CW_HB_LEFT_SHOULDER,
    CW_HB_LEFT_UPPER_ARM, CW_HB_LEFT_LOWER_ARM, CW_HB_LEFT_HAND, -1, CW_HB_RIGHT_UPPER_LEG, CW_HB_RIGHT_LOWER_LEG, CW_HB_RIGHT_FOOT, CW_HB_RIGHT_TOES, -1,
    CW_HB_LEFT_INDEX_1, CW_HB_RIGHT_LITTLE_3, -1 };
  check_map(unreal, 20, unreal_s);
  static const char *const rigify[] = { "spine", "spine001", "spine002", "shoulderL", "upper_armL", "forearmL", "handL", "thighR", "shinR", "footR", "toeR",
    "Bip001_L_Thigh", "Bip001_L_Calf", "Bip001_L_Foot", "UpperLegL", "Upper_Arm_R", "RightForeArm" };
  static const int rigify_s[] = { CW_HB_SPINE, CW_HB_CHEST, CW_HB_UPPER_CHEST, CW_HB_LEFT_SHOULDER, CW_HB_LEFT_UPPER_ARM, CW_HB_LEFT_LOWER_ARM, CW_HB_LEFT_HAND,
    CW_HB_RIGHT_UPPER_LEG, CW_HB_RIGHT_LOWER_LEG, CW_HB_RIGHT_FOOT, CW_HB_RIGHT_TOES, CW_HB_LEFT_UPPER_LEG, CW_HB_LEFT_LOWER_LEG, CW_HB_LEFT_FOOT,
    -1 /* the Biped thigh came first */, CW_HB_RIGHT_UPPER_ARM, CW_HB_RIGHT_LOWER_ARM };
  check_map(rigify, 17, rigify_s);

  /* two skeletons: A is 1 unit of leg with equal thigh and shin, arms out (T); B has 0.6 of leg with a short
   * shin, arms down 45 degrees (A-pose), other names, and every bone frame turned a quarter turn */
  static const rbone A[] = {
    { "Hips", -1, 0, 1.0f, 0 }, { "Spine", 0, 0, 1.2f, 0 }, { "Chest", 1, 0, 1.4f, 0 }, { "Head", 2, 0, 1.7f, 0 },
    { "UpperLegL", 0, 0.1f, 1.0f, 0 }, { "LowerLegL", 4, 0.1f, 0.5f, 0 }, { "FootL", 5, 0.1f, 0.0f, 0 },
    { "UpperLegR", 0, -0.1f, 1.0f, 0 }, { "LowerLegR", 7, -0.1f, 0.5f, 0 }, { "FootR", 8, -0.1f, 0.0f, 0 },
    { "UpperArmL", 2, 0.2f, 1.4f, 0 }, { "LowerArmL", 10, 0.5f, 1.4f, 0 }, { "Grip", 11, 0.8f, 1.4f, 0 },
  };
  static const rbone Bs[] = {
    { "pelvis", -1, 0, 0.62f, 0 }, { "spine_01", 0, 0, 0.75f, 0 }, { "spine_02", 1, 0, 0.9f, 0 }, { "head", 2, 0, 1.1f, 0 },
    { "thigh_l", 0, 0.08f, 0.6f, 0 }, { "calf_l", 4, 0.08f, 0.2f, 0 }, { "foot_l", 5, 0.08f, 0.0f, 0 },
    { "thigh_r", 0, -0.08f, 0.6f, 0 }, { "calf_r", 7, -0.08f, 0.2f, 0 }, { "foot_r", 8, -0.08f, 0.0f, 0 },
    { "upperarm_l", 2, 0.15f, 0.9f, 0 }, { "lowerarm_l", 10, 0.15f + 0.1414f, 0.9f - 0.1414f, 0 }, { "hand_l", 11, 0.15f + 0.2828f, 0.9f - 0.2828f, 0 },
  };
  cw_pose a, b;
  rig(&a, A, 13, (t3_quat){ 0, 0, 0, 1 });
  rig(&b, Bs, 13, (t3_quat){ 0.5f, 0.5f, 0.5f, 0.5f });
  cw_bone_map ma, mb;
  CHECK_EQ_INT(cw_bone_map_auto(&ma, &a), 12); /* everything but Grip */
  CHECK_EQ_INT(cw_bone_map_auto(&mb, &b), 13);
  CHECK(ma.bone[CW_HB_LEFT_HAND] < 0);
  /* the text override, its errors, and the text back */
  CHECK(cw_bone_map_apply_text(&ma, &a, "# the wrist\nleft_hand = Grip\n\nright_toes =\n"));
  CHECK(ma.bone[CW_HB_LEFT_HAND] == 12);
  CHECK(!cw_bone_map_apply_text(&ma, &a, "left_elbow = Grip\n"));
  CHECK(!cw_bone_map_apply_text(&ma, &a, "left_hand = Wrist\n"));
  char *mt = cw_bone_map_to_text(&ma, &a);
  CHECK(strstr(mt, "hips = Hips\n") && strstr(mt, "left_hand = Grip\n"));
  cw_bone_map again;
  for (int i = 0; i < CW_HB_COUNT; i++) again.bone[i] = -1;
  CHECK(cw_bone_map_apply_text(&again, &a, mt) && !memcmp(&again, &ma, sizeof ma));
  cw_free(mt);
  cw_bone_map broken = ma;
  broken.bone[CW_HB_LEFT_FOOT] = -1;
  char miss[64];
  CHECK(!cw_bone_map_usable(&broken, miss, sizeof miss) && !strcmp(miss, "left_foot"));
  CHECK(cw_retarget_new(&a, &broken, &b, &mb, NULL) == NULL);

  cw_retarget *rt = cw_retarget_new(&a, &ma, &b, &mb, NULL);
  CHECK(rt != NULL);
  NEAR(cw_retarget_scale(rt), 0.6, 1e-5);
  /* the source at rest: the target's legs are at rest, and its arm takes the source's direction (straight
   * out), not its own rest (45 degrees down) */
  to_rest(&a);
  cw_retarget_apply(rt, &a, &b);
  t3_vec3 arm = dir_between(&b, 10, 11);
  NEAR(arm.x, 1, 1e-5);
  NEAR(arm.y, 0, 1e-5);
  NEAR(cw_pose_model_position(&b, 6).y, 0, 1e-5);
  /* a step: the left thigh swings forward, the knee bends, the hips drop and move forward */
  float s25, c25, s50, c50;
  cw_sincos(-0.35f, &s25, &c25);
  cw_sincos(0.5f, &s50, &c50);
  a.rot[4] = (t3_quat){ s25, 0, 0, c25 };
  a.rot[5] = (t3_quat){ s50, 0, 0, c50 };
  a.pos[0] = (t3_vec3){ 0, 0.95f, 0.1f };
  cw_pose_update_model(&a);
  cw_retarget_apply(rt, &a, &b);
  /* the hips moved by the source's move times the leg ratio, and no higher than that: the shorter shin
   * cannot reach its foot from there, so the hips come down until it can */
  t3_vec3 hb = cw_pose_model_position(&b, 0);
  CHECK(hb.y < 0.62 - 0.05 * 0.6 && hb.y > 0.5);
  NEAR(hb.z, 0.1 * 0.6, 1e-5);
  /* each foot is where the source's is, scaled about the ground, although the shin is shorter */
  for (int side = 0; side < 2; side++) {
    t3_vec3 fa = cw_pose_model_position(&a, side ? 9 : 6), fb = cw_pose_model_position(&b, side ? 9 : 6);
    NEAR(fb.x, side ? -0.08 : 0.08, 1e-4); /* its own stance width */
    NEAR(fb.y, fa.y * 0.6, 1e-4);
    NEAR(fb.z, fa.z * 0.6, 1e-4);
    NEAR(cw_retarget_foot_error(rt, side), 0, 1e-4);
    FOLD(fb);
  }
  for (int i = 0; i < b.count; i++) FOLD(b.rot[i]);
  /* the control: without the foot pass the same step leaves the left foot centimetres away */
  cw_retarget_opts no_ik = CW_RETARGET_OPTS_DEFAULT;
  no_ik.foot_ik = false;
  cw_retarget *rt2 = cw_retarget_new(&a, &ma, &b, &mb, &no_ik);
  cw_retarget_apply(rt2, &a, &b);
  CHECK(cw_retarget_foot_error(rt2, 0) > 0.02f);
  NEAR(cw_pose_model_position(&b, 0).y, 0.62 - 0.05 * 0.6, 1e-5); /* the hips exactly at the scaled height */
  /* rotations alone still carry the directions over: the thigh points where the source's does */
  t3_vec3 ta = dir_between(&a, 4, 5), tb = dir_between(&b, 4, 5);
  NEAR(ta.y, tb.y, 1e-5);
  NEAR(ta.z, tb.z, 1e-5);
  cw_retarget_free(rt2);
  /* the control for rest alignment: without it the target's arm stays in its own rest direction */
  cw_retarget_opts no_align = CW_RETARGET_OPTS_DEFAULT;
  no_align.align_rest = false;
  cw_retarget *rt3 = cw_retarget_new(&a, &ma, &b, &mb, &no_align);
  to_rest(&a);
  cw_retarget_apply(rt3, &a, &b);
  arm = dir_between(&b, 10, 11);
  CHECK(arm.y < -0.6f);
  cw_retarget_free(rt3);

  /* a clip: the same step keyed on the source, baked for the target */
  cw_anim step = cw_anim_new("step", 1, CW_LOOP_LINEAR);
  int t0 = cw_anim_add_value_track(step, "Src@UpperLegL:quaternion", CW_INTERP_LINEAR);
  cw_anim_add_key(step, t0, 0, (cw_value){ CW_T_QUAT, .v = { 0, 0, 0, 1 } });
  cw_anim_add_key(step, t0, 1, (cw_value){ CW_T_QUAT, .v = { s25, 0, 0, c25 } });
  int t1 = cw_anim_add_value_track(step, "Src@Hips:position", CW_INTERP_LINEAR);
  cw_anim_add_key(step, t1, 0, cw_val_vec3(0, 1, 0));
  cw_anim_add_key(step, t1, 1, cw_val_vec3(0, 0.95f, 0.1f));
  cw_anim_add_event(step, 0.5f, "footstep");
  cw_anim baked = cw_retarget_clip(step, &a, &ma, &b, &mb, "Dst", NULL);
  CHECK(cw_anim_valid(baked));
  NEAR(cw_anim_length(baked), 1, 0);
  CHECK(cw_anim_loop(baked) == CW_LOOP_LINEAR);
  CHECK(cw_anim_track_find(baked, "Dst@thigh_l:quaternion") >= 0);
  CHECK(cw_anim_track_find(baked, "Dst@pelvis:position") >= 0);
  CHECK(cw_anim_track_find(baked, "Dst@UpperLegL:quaternion") < 0);
  CHECK_EQ_INT(cw_anim_event_count(baked, "footstep"), 1);
  CHECK_EQ_INT(cw_anim_key_count(baked, cw_anim_track_find(baked, "Dst@pelvis:position")), 31);
  cw_value hv;
  cw_anim_sample(baked, cw_anim_track_find(baked, "Dst@pelvis:position"), 1, &hv);
  /* the pelvis is the root: its local position is its model position */
  NEAR(hv.v[1], hb.y, 1e-4);
  NEAR(hv.v[2], 0.06, 1e-4);
  FOLD(hv.v);
  /* a clip none of whose tracks name a source bone is refused */
  cw_anim other = cw_anim_new("other", 1, CW_LOOP_NONE);
  cw_anim_add_key(other, cw_anim_add_value_track(other, "Src@Tail:quaternion", CW_INTERP_LINEAR), 0, (cw_value){ CW_T_QUAT, .v = { 0, 0, 0, 1 } });
  CHECK(!cw_anim_valid(cw_retarget_clip(other, &a, &ma, &b, &mb, "Dst", NULL)));
  cw_anim_release(other);
  cw_anim_release(baked);
  cw_anim_release(step);
  cw_retarget_free(rt);
  cw_pose_free(&a);
  cw_pose_free(&b);
}

/* ── root motion (node tracks) ──────────────────────────────────────── */

static void test_root_motion(void) {
  make_scene();
  cw_node mover = cw_node_new("Node3D", "Mover"), body = cw_node_new("Node3D", "Body");
  cw_node_add_child(root, mover);
  cw_node_add_child(mover, body);
  cw_anim walk = cw_anim_new("walk", 1, CW_LOOP_LINEAR);
  int t = cw_anim_add_value_track(walk, "Mover/Body:position", CW_INTERP_LINEAR);
  cw_anim_add_key(walk, t, 0, cw_val_vec3(0, 0, 0));
  cw_anim_add_key(walk, t, 1, cw_val_vec3(2, 0.5f, 0));
  cw_anim_player_add(anim, NULL, walk);
  cw_anim_release(walk);
  cw_node_set(anim, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));
  cw_node_set(anim, "root_motion_track", cw_val_string("Mover/Body:position"));
  cw_node_set(anim, "root_motion_target", cw_val_string("../Mover"));
  cw_node_set(anim, "root_motion_lock", cw_val_int(1)); /* x moves the mover, y stays on the body */
  cw_anim_player_play(anim, "walk", 0);
  steps(10, 0.25);
  t3_vec3 m = cw_node3d_position(mover), b = cw_node3d_position(body);
  NEAR(m.x, 5, 1e-5);
  CHECK(b.x == 0);
  NEAR(b.y, 0.25, 1e-6); /* 2.5 s into 1 s cycles: half way */
  /* the motion follows the mover's facing: 90 degrees about y turns +x into -z */
  cw_node3d_set_position(mover, (t3_vec3){ 0, 0, 0 });
  cw_node3d_set_rotation(mover, (t3_vec3){ 0, CW_PI / 2, 0 });
  steps(2, 0.25);
  m = cw_node3d_position(mover);
  NEAR(m.z, -1, 1e-5);
  NEAR(m.x, 0, 1e-5);
  t3_vec3 rm = cw_anim_player_root_motion(anim);
  NEAR(rm.z, -0.5, 1e-5);
  FOLD(m);
  free_scene();
}

/* ── skeletal: glTF clip vs three.c's AnimationMixer ────────────────── */

static void test_fit(t3_object *model) {
  cw_pose pose;
  bool bound = cw_pose_bind(&pose, model);
  CHECK(bound);
  if (!bound) return;
  cw_ragdoll_part parts[CW_RAGDOLL_MAX_PARTS], reduced[8], again[8];
  CHECK(!cw_ragdoll_fit(NULL, 1, parts, 8));
  CHECK(!cw_ragdoll_fit(&pose, 0, parts, 8));
  CHECK(!cw_ragdoll_fit(&pose, 1, parts, CW_RAGDOLL_MAX_PARTS + 1));
  int n = cw_ragdoll_fit(&pose, 1, parts, CW_RAGDOLL_MAX_PARTS);
  CHECK(n >= 12 && n <= 19);
  int m = cw_ragdoll_fit(&pose, 1, reduced, 8);
  CHECK(m == 8);
  if (n && m == 8) {
    pose.pos[0].x += 5;
    cw_pose_update_model(&pose);
    CHECK(cw_ragdoll_fit(&pose, 2, again, 8) == m);
    for (int i = 0; i < m; i++) {
      CHECK(reduced[i].bone == again[i].bone);
      CHECK(reduced[i].radius > 0 && reduced[i].radius < 0.2f);
      NEAR(reduced[i].radius * 2, again[i].radius, 1e-6);
      CHECK(!memcmp(&reduced[i].tip_offset, &again[i].tip_offset, sizeof(t3_vec3)));
      FOLD(reduced[i].radius);
      FOLD(reduced[i].tip_offset);
    }
    cw_world3d world = cw_world3d_create(NULL);
    cw_ragdoll_def def = cw_ragdoll_default_def(parts, n);
    cw_ragdoll *r = cw_ragdoll_create(world, &def, &pose, NULL);
    CHECK(r && cw_ragdoll_part_count(r) == n);
    if (r) {
      for (int i = 0; i < n; i++) CHECK(cw_body3d_valid(cw_ragdoll_body(r, i)));
      for (int i = 0; i < 30; i++) cw_world3d_step(world, 1.0f / 60);
      uint32_t hash = cw_ragdoll_hash(r, 123);
      FOLD(hash);
      cw_ragdoll_destroy(r);
    }
    cw_world3d_destroy(world);
  }
  cw_pose_free(&pose);
}

static void test_skeletal(void) {
  size_t len;
  void *glb = cw_asset_load("CesiumMan.glb", &len);
  CHECK(glb != NULL);
  if (!glb) return;
  t3_gltf *g = t3_gltf_parse(glb, len, NULL, NULL);
  free(glb);
  CHECK(g && g->animation_count == 1);
  if (!g || !g->animation_count) return;
  test_fit(g->scene);
  make_scene();
  cw_node model = cw_node_new("Node3D", "Model");
  cw_node_add_child(root, model);
  cw_node3d_set_object(model, g->scene);
  cw_anim walk = cw_anim_from_t3_clip(g->animations[0], "Model");
  CHECK_EQ_INT(cw_anim_track_count(walk), 57);
  NEAR(cw_anim_length(walk), 2, 1e-6);
  cw_anim_player_add(anim, "walk", walk);
  cw_node_set(anim, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));

  /* three.c's mixer on the same bones, as the reference (tolerance: its
   * slerp is libm's) */
  t3_animation_mixer *mx = t3_animation_mixer_new(g->scene);
  t3_animation_action *act = t3_animation_mixer_clip_action(mx, g->animations[0]);
  t3_animation_action_play(act);
  float times[4] = { 0.3f, 0.77f, 1.5f, 1.99f };
  float prev = 0, maxerr = 0;
  for (int ti = 0; ti < 4; ti++) {
    t3_animation_mixer_update(mx, times[ti] - prev);
    prev = times[ti];
    for (int k = 0; k < cw_anim_track_count(walk); k++) {
      const char *path = cw_anim_track_path(walk, k);
      const char *at = strchr(path, '@'), *colon = strrchr(path, ':');
      char bone[128];
      snprintf(bone, sizeof bone, "%.*s", (int)(colon - at - 1), at + 1);
      t3_object *o = t3_object_get_by_name(g->scene, bone);
      cw_value v = sample(walk, k, times[ti]);
      const float *ref = !strcmp(colon + 1, "position") ? &o->position.x : !strcmp(colon + 1, "scale") ? &o->scale.x : &o->quaternion.x;
      int n = v.type == CW_T_QUAT ? 4 : 3;
      for (int c = 0; c < n; c++) {
        float e = fabsf(v.v[c] - ref[c]);
        if (e > maxerr) maxerr = e;
      }
    }
  }
  CHECK(maxerr < 2e-5f);
  if (maxerr >= 2e-5f) cw_error("skeletal sampling differs from three.c's mixer by %g", maxerr);
  t3_release(mx);

  /* the player writes exactly what it samples */
  cw_anim_player_play(anim, "walk", 0);
  steps(1, 0.5);
  t3_object *torso = t3_object_get_by_name(g->scene, "Skeleton_torso_joint_2");
  cw_value q;
  cw_anim_sample(walk, cw_anim_track_find(walk, "Model@Skeleton_torso_joint_2:quaternion"), 0.5f, &q);
  CHECK(!memcmp(&torso->quaternion, q.v, 16));
  uint32_t h = cw_anim_player_hash(anim);
  FOLD(h);
  cw_anim_release(walk);
  free_scene();
  t3_release(g);
}

/* gameplay event callbacks and the update divisor */
typedef struct { char names[8][16]; float times[8]; int ticks[8]; int n; int tick; } ev_log;
static void ev_cb(cw_node player, const char *event, const char *animation, float key_time, void *user) {
  ev_log *l = user;
  CHECK(player.id == anim.id);
  CHECK(!strcmp(animation, "punch"));
  if (l->n < 8) {
    snprintf(l->names[l->n], 16, "%s", event);
    l->times[l->n] = key_time;
    l->ticks[l->n] = l->tick;
    l->n++;
  }
}
static cw_anim punch_clip(void) {
  cw_anim a = cw_anim_new("punch", 1, CW_LOOP_LINEAR);
  int pos = cw_anim_add_value_track(a, "Box:position", CW_INTERP_LINEAR);
  cw_anim_add_key(a, pos, 0, cw_val_vec3(0, 0, 0));
  cw_anim_add_key(a, pos, 1, cw_val_vec3(6, 0, 0));
  CHECK_EQ_INT(cw_anim_add_event(a, 0.25f, "hit_on"), 1);
  CHECK_EQ_INT(cw_anim_add_event(a, 0.5f, "hit_off"), 1); /* the same event track */
  return a;
}
static void test_events_and_lod(void) {
  make_scene();
  cw_node_set(anim, "process", cw_val_int(CW_ANIM_PROCESS_MANUAL));
  cw_anim a = punch_clip();
  CHECK_EQ_INT(cw_anim_event_count(a, "hit_on"), 1);
  CHECK_EQ_INT(cw_anim_event_count(a, "nope"), 0);
  NEAR(cw_anim_event_time(a, "hit_on", 0), 0.25, 1e-6);
  NEAR(cw_anim_event_time(a, "hit_off", 0), 0.5, 1e-6);
  CHECK(cw_anim_event_time(a, "hit_on", 1) < 0); /* only one */
  cw_anim_player_add(anim, "punch", a);
  cw_anim_release(a);

  /* the callback gets each key in time order, with the key's time, on the tick that crosses it */
  ev_log log = { 0 };
  cw_anim_player_on_event(anim, ev_cb, &log);
  cw_anim_player_play(anim, "punch", 0);
  for (log.tick = 1; log.tick <= 48; log.tick++) cw_anim_player_advance(anim, 1.0 / 64); /* 1/64: exact in binary */
  CHECK_EQ_INT(log.n, 2);
  CHECK(!strcmp(log.names[0], "hit_on") && !strcmp(log.names[1], "hit_off"));
  NEAR(log.times[0], 0.25, 1e-6);
  NEAR(log.times[1], 0.5, 1e-6);
  CHECK_EQ_INT(log.ticks[0], 16); /* 16 ticks of 1/64 s reach 0.25 s */
  CHECK_EQ_INT(log.ticks[1], 32);
  /* control: no callback registered, nothing is delivered (and the signal path is untouched) */
  cw_anim_player_on_event(anim, NULL, NULL);
  cw_anim_player_seek(anim, 0, false);
  log.n = 0;
  for (log.tick = 1; log.tick <= 32; log.tick++) cw_anim_player_advance(anim, 1.0 / 64);
  CHECK_EQ_INT(log.n, 0);

  /* update divisor: a far player samples every 4th advance; the clip time and event count agree with full rate */
  cw_anim_player_on_event(anim, ev_cb, &log);
  cw_anim_player_stop(anim, false);
  cw_anim_player_play(anim, "punch", 0);
  log.n = 0;
  CHECK_EQ_INT(cw_anim_player_update_divisor(anim), 1);
  cw_anim_player_set_update_divisor(anim, 4);
  CHECK_EQ_INT(cw_anim_player_update_divisor(anim), 4);
  int moved = 0;
  float last_x = -1;
  for (log.tick = 1; log.tick <= 128; log.tick++) { /* two loops of the 1 s clip */
    cw_anim_player_advance(anim, 1.0 / 64);
    float x = cw_node3d_position(box).x;
    if (x != last_x) moved++;
    last_x = x;
  }
  CHECK(moved <= 33 && moved >= 31); /* about every 4th advance changed the pose */
  CHECK_EQ_INT(log.n, 4); /* hit_on and hit_off, twice: none lost */
  CHECK(log.ticks[0] >= 16 && log.ticks[0] <= 19); /* late by at most divisor - 1 */
  /* control: at divisor 1 the pose changes on every advance */
  cw_anim_player_set_update_divisor(anim, 1);
  cw_anim_player_stop(anim, false);
  cw_anim_player_play(anim, "punch", 0);
  moved = 0;
  last_x = -1;
  for (log.tick = 1; log.tick <= 128; log.tick++) {
    cw_anim_player_advance(anim, 1.0 / 64);
    float x = cw_node3d_position(box).x;
    if (x != last_x) moved++;
    last_x = x;
  }
  CHECK_EQ_INT(moved, 128);
  CHECK_EQ_INT(cw_anim_lod_divisor(5, 10), 1);
  CHECK_EQ_INT(cw_anim_lod_divisor(15, 10), 2);
  CHECK_EQ_INT(cw_anim_lod_divisor(30, 10), 4);
  CHECK_EQ_INT(cw_anim_lod_divisor(1000, 10), 8);
  uint32_t h = cw_anim_player_hash(anim);
  FOLD(h);
  free_scene();
}

CW_TEST_SUITE("anim", { "interpolation", test_interpolation }, { "track_hint", test_track_hint }, { "loop_edges", test_loop_edges },
              { "player_values", test_player_values }, { "scene_format", test_scene_format }, { "tweens", test_tweens },
              { "tree", test_tree }, { "tree_text", test_tree_text }, { "retarget", test_retarget }, { "root_motion", test_root_motion }, { "skeletal", test_skeletal },
              { "events_and_lod", test_events_and_lod })
