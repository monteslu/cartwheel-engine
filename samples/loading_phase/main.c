/* loading_phase: a level loaded in play under the loading screen (cw_loading_begin). The debug request `load <n>` starts
 * a phase whose step adds one piece of the new level a frame (n pieces, each a few milliseconds of work), reporting
 * cw_loading_set; the scene runner's shader phase follows. While it loads no tick runs and the bar never steps back.
 * Debug state: lp.tick (ticks run), lp.steps (step calls), lp.pieces (pieces built), lp.loading (cw_loading_active),
 * lp.ticks_loading (ticks run while loading: always 0), lp.back (times the bar stepped back: always 0), lp.done
 * (phases finished: the frame path saw cw_loading_active go false after a begin), lp.frames (frames drawn while loading),
 * lp.init_frame and lp.warm_frame (the frames the init and the app's first warm-up step ran in).
 * LP_LOAD_AT=<tick> LP_LOAD_N=<n> start the load at that tick by itself (tests/loading-phase.mjs); LP_SYNC=1 builds the
 * level in that tick instead, all at once with no loading phase (the frozen frame the phase replaces: the gate's control);
 * LP_STEP_HOLD=<n> builds a piece every n frames, the bar standing still between (tests/loading-screen.mjs).
 * LP_FREE_IN_STEP=1 (tests/loading-free.mjs): the step also builds a kept row of shapes on its first call, renders the
 * tree once a call (as a game drawing every graphics rung under the loading screen does) and frees the kept row inside
 * its last call, the shader phase following in that frame. lp.kept_freed counts the frees.
 * LP_RUNGS=1 (tests/loading-free.mjs): a step that renders once a call, as a game's warm-up drawing every graphics
 * preset does, keeping a list of the scene's objects from its first render to its last (a Water3D among them, its grid
 * changed each call, so it rebuilds its surface in the render as at a preset change): lp.rung_renders (renders made), lp.listed (objects listed), lp.stale (listed objects no longer in the
 * scene after a later render: each one a freed object the game would write through; matched against the live objects by
 * address and id, never read through the list). */
#include <stdio.h>
#include <stdlib.h>

#include "cartwheel/debug.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene.h"
#include "cartwheel/scene_file.h"

static int32_t init_frame = -1, warm_frame = -1; /* lp.init_frame, lp.warm_frame: the frames the init and the app's first warm-up step ran in */
static int32_t ticks, steps, pieces, want, loading, ticks_loading, back, done, frames, last_bar = -1, first_bar = -1;
static cw_node level, kept;
static int32_t kept_freed;
static bool free_in_step, rungs;
static int32_t rung_renders, listed, stale;
static struct lobj { t3_object *o; uint32_t id; } *objs;
static int n_objs, cap_objs;
static void list_obj(t3_object *o, void *ctx) {
  (void)ctx;
  if (n_objs == cap_objs) cap_objs = cap_objs ? cap_objs * 2 : 256, objs = realloc(objs, sizeof *objs * (size_t)cap_objs);
  objs[n_objs++] = (struct lobj){ o, o->id };
}
/* how many of the listed objects the scene no longer holds: by address and id, read from the live objects only (a cart's
 * allocator hands a freed object's memory to the next object made, at the same address) */
static t3_object **now;
static int n_now, cap_now;
static void list_now(t3_object *o, void *ctx) {
  (void)ctx;
  if (n_now == cap_now) cap_now = cap_now ? cap_now * 2 : 256, now = realloc(now, sizeof *now * (size_t)cap_now);
  now[n_now++] = o;
}
static int count_stale(void) {
  n_now = 0;
  t3_object_traverse(cw_render3d_scene(cw_scene_app_tree()), list_now, NULL);
  int gone = 0;
  for (int i = 0; i < n_objs; i++) {
    bool found = false;
    for (int k = 0; k < n_now && !found; k++) found = now[k] == objs[i].o && now[k]->id == objs[i].id;
    gone += !found;
  }
  return gone;
}
/* LP_RUNGS: one render a step call, the water's grid finer or coarser each time (what a preset change does to it: a
 * test host locks the presets); the list made after the first */
static cw_node water;
static void rung_render(void) {
  if (pieces == 0 && !rung_renders) {
    water = cw_node_new("Water3D", "Water");
    cw_node_set(water, "size", cw_val_vec2(20, 20));
    cw_node3d_set_position(water, (t3_vec3){ 0, 0.2f, 8 });
    cw_node_add_child(cw_tree_root(cw_scene_app_tree()), water);
  }
  static const int SUB[] = { 64, 32, 16, 8, 48 };
  cw_node_set(water, "subdivisions", cw_val_int(SUB[rung_renders % (int)(sizeof SUB / sizeof SUB[0])]));
  cw_tree_pre_render(cw_scene_app_tree(), 0);
  cw_pipeline_render(cw_scene_app_tree(), 64, 36, 0);
  rung_renders++;
  if (rung_renders == 1) {
    n_objs = 0;
    t3_object_traverse(cw_render3d_scene(cw_scene_app_tree()), list_obj, NULL);
    listed = n_objs;
  } else {
    int g = count_stale();
    if (g > stale) stale = g;
  }
}

static int hold = 1; /* LP_STEP_HOLD=<n>: a piece every n frames, the bar standing still between (gate loading-screen) */
static bool load_step(void *user) {
  (void)user;
  steps++;
  if (pieces >= want) return true;
  if (rungs) rung_render();
  if (free_in_step) {
    if (pieces == 0 && !cw_node_valid(kept)) {
      kept = cw_node_new("Node3D", "Kept");
      cw_node_add_child(cw_tree_root(cw_scene_app_tree()), kept);
      for (int i = 0; i < 6; i++) {
        char kn[16];
        snprintf(kn, sizeof kn, "K%d", i);
        cw_node m = cw_node_new("MeshInstance3D", kn);
        cw_node_set(m, "primitive", cw_val_enum(i & 1 ? "SPHERE" : "BOX"));
        cw_node3d_set_position(m, (t3_vec3){ -12.5f + 5.0f * (float)i, 2.5f, 4.0f });
        cw_node_add_child(kept, m);
      }
    }
    cw_tree_pre_render(cw_scene_app_tree(), 0);
    cw_pipeline_render(cw_scene_app_tree(), 64, 36, 0);
  }
  static int held;
  if (hold > 1 && ++held < hold) return false;
  held = 0;
  /* one piece: a row of shapes (enough work that a real level would take seconds in one frame) */
  static const char *const PRIM[3] = { "BOX", "SPHERE", "CYLINDER" };
  for (int i = 0; i < 6; i++) {
    char name[32];
    snprintf(name, sizeof name, "P%d_%d", pieces, i);
    cw_node m = cw_node_new("MeshInstance3D", name);
    cw_node_set(m, "primitive", cw_val_enum(PRIM[(pieces + i) % 3]));
    cw_node3d_set_position(m, (t3_vec3){ -12.5f + 5.0f * (float)i, 0.5f, -12.5f + 2.0f * (float)pieces });
    cw_node_add_child(level, m);
  }
  pieces++;
  cw_loading_set(pieces, want, CW_LOAD_SCENE);
  if (pieces >= want && cw_node_valid(kept)) { /* LP_FREE_IN_STEP: freed inside the step, the shader phase next */
    cw_node_free(kept);
    kept = (cw_node){ 0 };
    kept_freed++;
  }
  return pieces >= want;
}

static void start_load(int n, bool sync) {
  want = n < 1 ? 1 : n;
  pieces = steps = frames = 0;
  first_bar = -1;
  last_bar = -1;
  if (cw_node_valid(level)) cw_node_free(level);
  level = cw_node_new("Node3D", "Level");
  cw_node_add_child(cw_tree_root(cw_scene_app_tree()), level);
  if (sync)
    while (!load_step(NULL)) {}
  else cw_loading_begin(load_step, NULL);
}

static void cmd_load(int argc, const char **argv, cw_reply *r) {
  if (argc > 1 && atoi(argv[1]) == 0) { /* load 0: the shader phase alone (no step), over the scene as it is */
    first_bar = last_bar = -1, frames = 0, want = 1;
    cw_loading_begin(NULL, NULL);
    cw_reply_printf(r, "{\"load\":0}");
    return;
  }
  start_load(argc > 1 ? atoi(argv[1]) : 8, false);
  cw_reply_printf(r, "{\"load\":%d}", (int)want);
}

static void each_frame(cw_raw_input *in, uint64_t frame, void *user);
static void init(void *user) {
  (void)user;
  init_frame = (int32_t)cw_frame_index();
  cw_debug_i32("lp.init_frame", &init_frame);
  cw_debug_i32("lp.warm_frame", &warm_frame);
  cw_debug_i32("lp.tick", &ticks);
  cw_debug_i32("lp.steps", &steps);
  cw_debug_i32("lp.pieces", &pieces);
  cw_debug_i32("lp.loading", &loading);
  cw_debug_i32("lp.ticks_loading", &ticks_loading);
  cw_debug_i32("lp.back", &back);
  cw_debug_i32("lp.done", &done);
  cw_debug_i32("lp.frames", &frames);
  cw_debug_i32("lp.kept_freed", &kept_freed);
  free_in_step = getenv("LP_FREE_IN_STEP") && atoi(getenv("LP_FREE_IN_STEP"));
  rungs = getenv("LP_RUNGS") && atoi(getenv("LP_RUNGS"));
  cw_debug_i32("lp.rung_renders", &rung_renders);
  cw_debug_i32("lp.listed", &listed);
  cw_debug_i32("lp.stale", &stale);
  cw_debug_i32("lp.first_bar", &first_bar); /* the bar (thousandths) on the first frame a phase showed */
  cw_set_raw_input_filter(each_frame, NULL);
  cw_debug_command("load", "load [n]: load a level of n pieces in play under the loading screen", cmd_load);
}

/* the app's warm-up: one step, noting its frame (a spread warm-up gives the init a frame of its own) */
static bool warmup(void *user) {
  (void)user;
  if (warm_frame < 0) warm_frame = (int32_t)cw_frame_index();
  return true;
}

static void fixed(void *user, double dt) {
  (void)user, (void)dt;
  ticks++;
  if (cw_loading_active()) ticks_loading++;
  const char *at = getenv("LP_LOAD_AT");
  if (getenv("LP_STEP_HOLD")) hold = atoi(getenv("LP_STEP_HOLD"));
  if (at && ticks == atoi(at)) start_load(getenv("LP_LOAD_N") ? atoi(getenv("LP_LOAD_N")) : 8, getenv("LP_SYNC") != NULL);
}

/* every frame (the raw input filter runs on loading frames too, where no tick or render of the app does): the bar's
 * fraction (in thousandths) must not go down while a phase loads */
static void each_frame(cw_raw_input *in, uint64_t frame, void *user) {
  (void)in, (void)frame, (void)user;
  bool was = loading;
  loading = cw_loading_active();
  if (loading) {
    int d, t;
    cw_loading_get(&d, &t, NULL);
    int bar = t > 0 ? (int)(1000LL * d / t) : 0;
    if (last_bar >= 0 && bar < last_bar) back++;
    if (first_bar < 0) first_bar = bar;
    frames++;
    last_bar = bar;
  } else if (was && want > 0) done++;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc base_app = { .title = "loading_phase", .width = 480, .height = 270, .debug = true, .init = init, .warmup = warmup, .fixed_update = fixed };
  return cw_scene_app("main.cwscene", &base_app);
}
