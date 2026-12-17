/* The scene runner: an app that runs a tree with a main scene. */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "scene_internal.h"
#include "cartwheel/debug.h"
#include "cartwheel/gi.h"
#include "cartwheel/gl.h"
#include "cartwheel/ik.h"
#include "cartwheel/look.h"
#include "cartwheel/net.h"
#include "cartwheel/profile.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "render/pipeline_internal.h"
#include "cartwheel/scene2d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/vfs.h"

extern void (*cw__debug_status_hook)(cw_reply *r); /* src/debug/channel.c */

static struct {
  cw_app_desc base;
  const char *main_scene;
  cw_tree *tree;
  int32_t node_count;
  uint32_t tick;
  int32_t draw_calls;
  cw_node current;         /* the main scene's instance (what change_scene replaces) */
  const char *scene_path;  /* interned */
} run;

static double warm_ms = 12;
static int warm_limit;
static struct {
  int32_t frames, slices, programs, peak_programs, limit_yields, time_yields;
  double peak_ms, total_ms;
} warm_stats;

void cw_scene_warmup_budget(double ms, int programs) {
  warm_ms = ms > 0 && ms <= 60000 ? ms : 12;
  warm_limit = programs > 0 ? programs : 0;
}

static void cmd_warmup(int argc, const char **argv, cw_reply *r) {
  (void)argc; (void)argv;
  cw_reply_printf(r, "{\"budget_ms\":%.4f,\"program_limit\":%d,\"frames\":%d,\"slices\":%d,"
                  "\"programs\":%d,\"peak_programs\":%d,\"limit_yields\":%d,\"time_yields\":%d,"
                  "\"peak_ms\":%.4f,\"total_ms\":%.4f}", warm_ms, warm_limit, warm_stats.frames, warm_stats.slices,
                  warm_stats.programs, warm_stats.peak_programs, warm_stats.limit_yields, warm_stats.time_yields,
                  warm_stats.peak_ms, warm_stats.total_ms);
}

cw_tree *cw_scene_app_tree(void) { return run.tree; }
const char *cw_scene_app_current_scene(void) { return run.scene_path; }

/* the scene's text: the project layer (cartwheel/vfs.h: an editor's unsaved
 * or in-cart edits) first, then the assets */
static cw_packed_scene *load_scene(const char *path, bool fresh) {
  if (!fresh && !cw_vfs_exists(path)) return cw_scene_load(path);
  size_t len;
  char *text = cw_vfs_read(path, &len);
  if (!text) {
    cw_error("scene '%s' is in neither the project layer nor the assets", path);
    return NULL;
  }
  cw_packed_scene *ps = cw_scene_parse(text, path);
  free(text);
  if (ps) cw__scene_cache_put(path, ps); /* later instances (ext_scene, spawn) see the new text */
  return ps;
}

bool cw_scene_app_change_scene(const char *path, bool reread) {
  if (!run.tree || !path || !*path) return false;
  cw_packed_scene *ps = load_scene(path, reread);
  if (!ps) return false;
  cw_node s = cw_scene_instance(ps);
  if (CW_HANDLE_IS_NULL(s)) return false;
  cw_node root = cw_tree_root(run.tree);
  if (cw_node_valid(run.current)) {
    cw_node_free(run.current);
  } else { /* no main scene (built in init): everything under the root goes */
    while (cw_node_child_count(root)) cw_node_free(cw_node_child(root, cw_node_child_count(root) - 1));
  }
  cw_node_add_child(root, s);
  run.current = s;
  run.scene_path = cw_intern(path);
  run.node_count = cw_tree_node_count(run.tree);
  return true;
}

static void cmd_change_scene(int argc, const char **argv, cw_reply *r) {
  if (argc < 2) { cw_reply_error(r, "usage: change_scene <scene.cwscene>   e.g. change_scene levels/level2.cwscene"); return; }
  if (!cw_scene_app_change_scene(argv[1], false)) {
    cw_reply_error(r, "change_scene %s failed (the log says why; vfs ls lists the project layer, res lists loaded assets)", argv[1]);
    return;
  }
  cw_reply_raw(r, "{\"scene\":");
  cw_reply_str(r, run.scene_path);
  cw_reply_printf(r, ",\"uid\":%llu,\"nodes\":%d}", (unsigned long long)cw_node_uid(run.current), cw_tree_node_count(run.tree));
}

static void cmd_reload_scene(int argc, const char **argv, cw_reply *r) {
  const char *path = argc > 1 ? argv[1] : run.scene_path;
  if (!path) { cw_reply_error(r, "this app has no main scene to reload: name one (reload_scene <scene.cwscene>)"); return; }
  if (!cw_scene_app_change_scene(path, true)) {
    cw_reply_error(r, "reload_scene %s failed: the text did not parse (the log has the line number)", path);
    return;
  }
  cw_reply_raw(r, "{\"scene\":");
  cw_reply_str(r, run.scene_path);
  cw_reply_printf(r, ",\"uid\":%llu,\"nodes\":%d,\"reread\":true}", (unsigned long long)cw_node_uid(run.current),
                  cw_tree_node_count(run.tree));
}

/* status: the tree's side of the debugger's picture */
static void status_hook(cw_reply *r) {
  if (!run.tree) return;
  cw_reply_printf(r, ",\"tree_paused\":%s,\"tree_tick\":%llu,\"nodes\":%d", cw_tree_paused(run.tree) ? "true" : "false",
                  (unsigned long long)cw_tree_tick(run.tree), cw_tree_node_count(run.tree));
  if (run.tree->changes) cw_reply_printf(r, ",\"revision\":%llu", (unsigned long long)(run.tree->changes->rev - 1));
  if (run.scene_path) {
    cw_reply_raw(r, ",\"scene\":");
    cw_reply_str(r, run.scene_path);
  }
}

/* the tree and its main scene, before the app's init: in a frame of their own when the warm-up is spread (the
 * platform's pre-init hook), else at the start of the init's */
static bool preinited;
static void r_preinit(void) {
  if (preinited) return;
  preinited = true;
  cw_scene_register_builtin_types();
  run.tree = cw_tree_new();
  cw_set_current_tree(run.tree);
  cw_tree_seed(run.tree, cw_host_seed() ? cw_host_seed() : 0x5eed);
  if (run.base.debug) {
    cw_debug_i32("cw.gpu.warm_frames", &warm_stats.frames);
    cw_debug_i32("cw.gpu.warm_slices", &warm_stats.slices);
    cw_debug_i32("cw.gpu.warm_programs", &warm_stats.programs);
    cw_debug_i32("cw.gpu.warm_limit_yields", &warm_stats.limit_yields);
    cw_debug_i32("cw.gpu.warm_time_yields", &warm_stats.time_yields);
    cw_debug_i32("tree.nodes", &run.node_count);
    cw_debug_u32("tree.tick", &run.tick);
    cw_debug_i32("render.draw_calls", &run.draw_calls);
  }
  if (run.main_scene) {
    CW_PROFILE_SCOPE("scene.main");
    cw_node s = cw_scene_instance_path(run.main_scene);
    if (CW_HANDLE_IS_NULL(s)) cw_error("main scene '%s' failed to load", run.main_scene);
    else cw_node_add_child(cw_tree_root(run.tree), s);
    run.current = s;
    run.scene_path = cw_intern(run.main_scene);
  }
}
/* A debugger slot holds a reflected tree snapshot, including physics and
 * registered state hooks. External game globals require a full replay. */
static cw_state *checkpoint;
static uint64_t saved_tick;
static void cmd_checkpoint(int argc, const char **argv, cw_reply *r) {
  const char *op = argc > 1 ? argv[1] : "status";
  if (!strcmp(op, "save")) {
    if (!checkpoint) checkpoint = cw_state_new();
    cw_state_save(checkpoint, run.tree);
    saved_tick = cw_tree_tick(run.tree);
  } else if (!strcmp(op, "restore")) {
    if (!checkpoint) { cw_reply_error(r, "no checkpoint saved"); return; }
    if (!cw_debug_paused() || cw_debug_steps_left()) {
      cw_reply_error(r, "pause before restoring a tree checkpoint");
      return;
    }
    cw_state_load(checkpoint, run.tree);
    run.tick = (uint32_t)cw_tree_tick(run.tree);
    run.node_count = cw_tree_node_count(run.tree);
  } else if (!strcmp(op, "clear")) {
    cw_state_free(checkpoint);
    checkpoint = NULL;
  } else if (strcmp(op, "status")) {
    cw_reply_error(r, "checkpoint save|status|restore|clear");
    return;
  }
  if (!checkpoint) { cw_reply_raw(r, "{\"saved\":false}"); return; }
  cw_reply_printf(r, "{\"saved\":true,\"scope\":\"tree\",\"tick\":%llu,\"hash\":%u,\"bytes\":%llu}",
                  (unsigned long long)saved_tick, cw_state_hash(checkpoint), (unsigned long long)cw_state_bytes(checkpoint));
}

static void r_init(void *u) {
  (void)u;
  r_preinit();
  cw__debug_status_hook = status_hook;
  cw_debug_command("warmup", "warmup: loading-screen shader slices, program counts, elapsed time and budget yields", cmd_warmup);
  cw_debug_command("checkpoint", "checkpoint save|status|restore|clear: reflected tree state only, restore while paused", cmd_checkpoint);
  cw_debug_command("change_scene", "change_scene <scene.cwscene>: replace the main scene (the project layer's copy wins over the asset)", cmd_change_scene);
  cw_debug_command("reload_scene", "reload_scene [scene.cwscene]: re-read the scene's text (project layer, then assets) and "
                                   "restart it; default the current scene", cmd_reload_scene);
  if (run.base.init) run.base.init(run.base.user);
  run.node_count = cw_tree_node_count(run.tree);
}

static void r_fixed(void *u, double dt) {
  (void)u;
  cw_tree_fixed_update(run.tree, dt);
  /* the app callback is game simulation too: it pauses with the tree */
  if (run.base.fixed_update && !cw_tree_paused(run.tree)) {
    run.base.fixed_update(run.base.user, dt);
    /* bones the app wrote (a MANUAL AnimationTree advanced here): the skeleton modifiers solve them this tick */
    cw_skeleton_modifiers_refresh(run.tree);
  }
  run.tick = (uint32_t)cw_tree_tick(run.tree);
}

static void r_update(void *u, double dt) {
  (void)u;
  cw_tree_update(run.tree, dt);
  if (run.base.update) run.base.update(run.base.user, dt);
  run.node_count = cw_tree_node_count(run.tree);
}

static void warm_render(int w, int h, double alpha);

/* ── the prewarm of what the scene shows later ───────────────────────
 * Backdrops at opacity 0 (or with their world hidden) and looks not set yet are drawn by no render of the warm-up, so
 * their programs, pipelines, targets, particle buffers, fog grids and glyph atlases would be built on the frame they
 * first appear: a frame of 10 to 60 ms in a style change. At the end of the warm-up (its last slice, under the loading
 * screen; or, when no warm-up rendered (a deterministic run, a test), the first frame) every Backdrop of the tree and
 * every look made so far are prewarmed (cw_backdrop_prewarm, cw_look_prewarm): drawn once in that render, nothing of
 * them on screen. A loading phase (cw_loading_begin) prewarms again at its end. CW_TEST_NO_PREWARM=1 leaves it out
 * (the control of gate backdrop-look-prewarm); it is read when it acts, in the first frame of a test, where
 * cw_test_env answers nothing yet: the host's env request is answered at the start of that frame, before the init. */
int cw__backdrops_prewarm_tree(cw_tree *t);
static bool prewarm_done;
static void prewarm_queue(void) {
  prewarm_done = true;
  const char *off = getenv("CW_TEST_NO_PREWARM");
  /* the post prewarm (cw_post_prewarm): the settings the app gave, run in this render too, the scene whole */
  cw__post_prewarm_again(cw_pipeline_of(run.tree), !(off && atoi(off)));
  if (off && atoi(off)) return;
  cw__backdrops_prewarm_tree(run.tree);
  cw_look_prewarm_all(cw_pipeline_of(run.tree));
}

static void r_render(void *u, double alpha) {
  /* A paused scene holds still: its tick is frozen but the platform's accumulator keeps cycling, and an alpha that
   * changes frame to frame would move everything interpolated between its last two ticks. Show the frozen tick. */
  if (cw_tree_paused(run.tree)) alpha = 1;
  (void)u;
  cw_tree_pre_render(run.tree, alpha);
  int w, h;
  cw_drawable_size(&w, &h);
  if (cw_gpu_backend() != CW_GPU_WEBGPU) glViewport(0, 0, w, h);
  if (cw_loading_active()) { /* the warm-up's shader phase (below) */
    warm_render(w, h, alpha);
    return;
  }
  /* the tree's render pipeline (pipeline.h): 3D (only when a Camera3D
   * exists: a 2D-only tree never makes a three.c renderer) and any post
   * chain, then the overlay phase: the "canvas" pass (the tree's 2D pass and
   * its UI overlay passes, cartwheel/scene2d.h), then the app's render as
   * the "app" pass, so HUDs land on top of everything */
  if (!prewarm_done) prewarm_queue(); /* (no warm-up render did it) */
  cw_pipeline_set_app_render(cw_pipeline_of(run.tree), run.base.render, run.base.user);
  cw_pipeline_render(run.tree, w, h, alpha);
  cw_render3d_stats st;
  cw_render3d_get_stats(run.tree, &st);
  run.draw_calls = st.draw_calls;
}

/* ── the warm-up's shader phase ─────────────────────────────────────
 * After the app's own warm-up (textures, scenes), the tree's 3D scene is
 * rendered under the loading screen a slice at a time, so its programs
 * compile a few per frame instead of all in one long first frame. The first
 * slice draws no objects (the pipeline's own programs: sky, shadows, post);
 * then objects are revealed in drawing order, one a slice while each slice
 * still builds new programs (one heavy lit program can take 100 ms on a
 * slow phone), doubling up to 16 a slice while none appear, and once the first
 * object of each kind (materials, object type, vertex layout, shadow passes)
 * has shown, the rest in doubling bites; a frame renders
 * slices until its time budget is spent (warm_render). The last
 * frame adds the app's own render (its HUD: fonts bake, 2D programs). */
enum { WARM_MAX_FRAMES = 240 }; /* a backstop: the rest goes in one frame */
static struct {
  bool app_done, done, all_shown, final, started;
  bool mid; /* a loading phase in play (cw_loading_begin): its step runs where the app's warm-up ran */
  bool whole_bar; /* a loading phase with no step: the shader phase has the whole bar, not its second half */
  double last_ms; /* the last slice's time: a slow one (a big program, several at once) starts the bites small again */
  int frame;
  int shown, step, programs, reps;
  int put[3]; /* the bar last written for the app's part (warm_app_share) */
  /* the probe bake (r_warmup): whole frames after the last slice while the tree owes captures (cw_gi_pending); bake_bar:
   * the tree owed some when the shader phase began, so the shader phase fills three quarters of its part of the bar and
   * the bake the rest */
  bool bake_bar, bake_over;
  int bake_frames, bake_total, bake_best, bake_stall;
  t3_object **objs;
  int n, cap;
} warm;

/* the platform's side of a loading phase in play (src/platform/sdl_common.c) */
bool cw__loading_mid_step(void);
bool cw__loading_mid_has_step(void);
extern bool cw__loading_renders; /* (src/platform/sdl_common.c: the bake's frames render under the loading screen) */
void cw__loading_set_restart_hook(void (*fn)(void));
void cw__set_preinit_hook(void (*fn)(void));
/* cw_loading_begin: the phase starts over (the step, then the new scene's programs) */
static void warm_restart(void) {
  prewarm_done = false; /* the new content: prewarmed at the phase's end */
  free(warm.objs);
  memset(&warm, 0, sizeof warm);
  memset(&warm_stats, 0, sizeof warm_stats);
  warm.mid = true;
  warm.whole_bar = !cw__loading_mid_has_step();
}

/* The bar: the app's part (its warm-up, or a loading phase's step) is the first half, the shader phase the second, so
 * it never steps back when the shader phase takes over (an app that reached 100% of its own steps used to drop to
 * about half). The app's numbers are rescaled as it writes them; one that writes nothing new is left as it is. */
enum { WARM_BAR = 100 }; /* parts of each half */
static void warm_app_share(void) {
  /* CW_TEST_LOADING_NO_SHARE=1: the app's numbers as it wrote them (the control of gate loading-phase: the bar steps back) */
  if (cw_test_env("CW_TEST_LOADING_NO_SHARE")) return;
  int d, t;
  cw_load_stage st;
  cw_loading_get(&d, &t, &st);
  if (t <= 0 || (d == warm.put[0] && t == warm.put[1] && (int)st == warm.put[2])) return;
  warm.put[0] = (int)((long long)WARM_BAR * (d > t ? t : d) / t), warm.put[1] = 2 * WARM_BAR, warm.put[2] = (int)st;
  cw_loading_set(warm.put[0], warm.put[1], st);
}

static void warm_collect(t3_object *o, void *ctx) {
  (void)ctx;
  switch (o->type) {
  case T3_MESH: case T3_INSTANCED_MESH: case T3_SKINNED_MESH: case T3_LINE: case T3_LINE_SEGMENTS:
  case T3_LINE_LOOP: case T3_SPRITE: case T3_POINTS:
    if (warm.n == warm.cap) {
      warm.cap = warm.cap ? warm.cap * 2 : 256;
      warm.objs = realloc(warm.objs, sizeof *warm.objs * (size_t)warm.cap);
    }
    warm.objs[warm.n++] = o;
    break;
  default:
    break;
  }
}

/* A program comes from a material on a kind of object with a set of
 * geometry attributes, not from a mesh: a scene of a thousand meshes over
 * thirty materials (a game that builds every bike and rider once, so their
 * programs compile under the loading screen) needs thirty reveals, not a
 * thousand. The objects are reordered so the first of each (materials,
 * type, attributes, morphs) key comes first, in drawing order; once those
 * are shown the rest come all at once. Returns the count of those firsts. */
static uint64_t warm_key(const t3_object *o) {
  const t3_mesh *m = (const t3_mesh *)o; /* lines, points and sprites share the mesh layout */
  uint64_t h = 1469598103934665603ull ^ (uint64_t)o->type;
  for (int i = 0; i < m->material_count; i++) h = (h ^ (uint64_t)(uintptr_t)m->materials[i]) * 1099511628211ull;
  if (m->geometry) {
    uint64_t attrs = 0;
    for (int a = 0; a < T3_ATTR_COUNT; a++) attrs |= (uint64_t)(m->geometry->attributes[a] != NULL) << a;
    attrs |= (uint64_t)(m->geometry->morph_position != NULL) << 40 | (uint64_t)(m->geometry->morph_normal != NULL) << 41;
    h = (h ^ attrs) * 1099511628211ull;
    /* a WebGPU pipeline is also keyed on each attribute's layout (its type and size: the vertex buffer's stride) */
    for (int a = 0; a < T3_ATTR_COUNT; a++) {
      const t3_attribute *at = m->geometry->attributes[a];
      if (at) h = (h ^ ((uint64_t)a << 32 | (uint64_t)at->type << 8 | (uint64_t)at->item_size << 1 | at->normalized)) * 1099511628211ull;
    }
  }
  /* and on the passes it is drawn in (a shadow caster has shadow pipelines) */
  h = (h ^ ((uint64_t)o->cast_shadow << 1 | (uint64_t)o->receive_shadow)) * 1099511628211ull;
  return h ? h : 1;
}
static int warm_order(void) {
  int n = warm.n;
  if (n < 2) return n;
  int cap = 1;
  while (cap < n * 2) cap *= 2;
  uint64_t *seen = calloc((size_t)cap, sizeof *seen);
  t3_object **firsts = malloc(sizeof *firsts * (size_t)n), **rest = malloc(sizeof *rest * (size_t)n);
  int nf = 0, nr = 0;
  for (int i = 0; i < n; i++) {
    uint64_t k = warm_key(warm.objs[i]);
    size_t at = (size_t)(k & (uint64_t)(cap - 1));
    bool is_new = true;
    while (seen[at]) {
      if (seen[at] == k) { is_new = false; break; }
      at = (at + 1) & (size_t)(cap - 1);
    }
    if (is_new) seen[at] = k, firsts[nf++] = warm.objs[i];
    else rest[nr++] = warm.objs[i];
  }
  memcpy(warm.objs, firsts, sizeof *firsts * (size_t)nf);
  memcpy(warm.objs + nf, rest, sizeof *rest * (size_t)nr);
  free(seen);
  free(firsts);
  free(rest);
  return nf;
}

static bool r_warmup(void *u) {
  (void)u;
  if (!warm.app_done) {
    bool done = warm.mid ? cw__loading_mid_step() : !run.base.warmup || run.base.warmup(run.base.user);
    if (!done) {
      warm_app_share();
      return false;
    }
    warm.app_done = true;
  }
  if (warm.done || !cw_node_valid(cw_render3d_camera(run.tree))) return true;
  /* the bar: the app's half, then the objects shown so far */
  const int base = warm.whole_bar ? 0 : WARM_BAR, total = base + WARM_BAR;
  if (warm.frame == 0) warm.bake_bar = cw_gi_pending(run.tree) > 0;
  const int shader_part = warm.bake_bar ? WARM_BAR * 3 / 4 : WARM_BAR;
  /* The probe bake: once the whole scene has been drawn (the last slice), whole frames go on under the loading screen
   * while the tree owes reflection probe captures or a probe grid's bake (cw_gi_pending: ONCE probes, first captures,
   * ON_DEMAND requests), so they are made before play, a capture budget a frame, with every caster in their shadow
   * maps. A backstop ends it after WARM_BAKE_MAX frames, or WARM_BAKE_STALL frames without progress. A deterministic run
   * has no slices and no bake (the captures are made in its first frames of play, as before). CW_TEST_NO_WARM_BAKE=1:
   * no bake (the control of gate shadow-hold-warm's probe check). */
  enum { WARM_BAKE_MAX = 900, WARM_BAKE_STALL = 60 };
  if (warm.final && !warm.bake_over) {
    int pend = cw_gi_pending(run.tree);
    const char *nb = cw_test_env("CW_TEST_NO_WARM_BAKE");
    if (pend > 0 && !(nb && atoi(nb)) && warm.bake_frames < WARM_BAKE_MAX && warm.bake_stall < WARM_BAKE_STALL) {
      if (!warm.bake_frames || pend < warm.bake_best) warm.bake_best = pend, warm.bake_stall = 0;
      else warm.bake_stall++;
      if (pend > warm.bake_total) warm.bake_total = pend;
      warm.bake_frames++;
      int part = WARM_BAR - shader_part;
      cw_loading_set(base + shader_part + part * (warm.bake_total - pend) / warm.bake_total, total, CW_LOAD_SCENE);
      cw__loading_renders = true;
      return false;
    }
    warm.bake_over = true;
    cw__loading_renders = false;
  }
  /* (a deterministic run calls this to the end inside one frame, with no renders between) */
  if (warm.final || warm.frame > WARM_MAX_FRAMES) {
    warm.done = true;
    free(warm.objs);
    warm.objs = NULL;
    warm.n = warm.cap = 0;
    cw_loading_set(total, total, CW_LOAD_SHADERS);
    return true;
  }
  /* frame 0 only names the stage (it shows before the first compile) */
  cw_loading_set(base + (warm.n ? shader_part * warm.shown / warm.n : 0), total, CW_LOAD_SHADERS);
  warm.frame++;
  return false;
}

/* a warm-up render: the slices of the scene this frame compiles. A frame
 * keeps rendering slices while it has time left (warm_ms of wall
 * clock), so a fast machine is through the phase in a few frames while a slow
 * one still shows the bar move; at least one slice a frame either way. */
enum { WARM_SLOW_MS = 40 };
static double warm_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000.0 + ts.tv_nsec / 1.0e6;
}
static void warm_slice(int w, int h) {
  cw_render3d_stats st;
  cw_render3d_get_stats(run.tree, &st);
  if (!warm.started) warm.started = true, warm.shown = 0, warm.step = 1;
  else if (!warm.all_shown) {
    /* past the first of each kind, the rest in doubling bites: on WebGPU a pipeline is keyed on more than the program
     * (cull, blend, depth, the target's samples), and all of the rest in one slice built every pipeline left in one
     * frame (300 to 430 ms in a WebGPU cart, nothing on GL) */
    if (warm.last_ms > WARM_SLOW_MS) warm.step = warm.step > 1 ? warm.step / 2 : 1; /* a slow slice: smaller bites */
    else if (warm.reps > 0 && warm.shown >= warm.reps) warm.step *= 2;
    else warm.step = st.programs != warm.programs ? 1 : warm.step < 16 ? warm.step * 2 : 16;
    /* A mesh may need several programs. Bound the number of new mesh
     * representatives before measuring the actual builds after the draw. */
    if (warm_limit && warm.step > warm_limit && warm.shown < warm.reps) warm.step = warm_limit;
    warm.shown += warm.step;
  }
  warm.programs = st.programs;
  bool last = warm.all_shown || warm.frame >= WARM_MAX_FRAMES;
  cw_pipeline_set_app_render(cw_pipeline_of(run.tree), last ? run.base.render : NULL, run.base.user);
  t3_scene *sc = cw_render3d_scene(run.tree);
  warm.n = 0;
  if (sc) t3_object_traverse(sc, warm_collect, NULL);
  warm.reps = warm_order();
  int show = last ? warm.n : warm.shown;
  if (show >= warm.n) warm.shown = warm.n, warm.all_shown = true;
  /* (culling off: what is outside the view now still needs its program, or the first turn of the camera compiles it in play) */
  bool *was = malloc(sizeof *was * 2 * (size_t)(warm.n ? warm.n : 1));
  for (int i = 0; i < warm.n; i++) {
    was[i * 2] = warm.objs[i]->visible, was[i * 2 + 1] = warm.objs[i]->frustum_culled;
    warm.objs[i]->frustum_culled = false;
    if (i >= show) warm.objs[i]->visible = false;
  }
  /* (what a slice of the scene would capture into the probe grid or a reflection probe stays out until the full render) */
  cw__warm_partial = show < warm.n;
  /* Water builds its own meshes inside the render. Keep them out of the initial
   * empty slice, where they would otherwise compile alongside all post passes.
   * A reload may already own surfaces. Leave its capture and visibility alone. */
  cw__warm_empty = cw__warm_partial && !show && !warm.mid && !cw_test_env("CW_TEST_WARM_EAGER_WATER");
  if (last && !prewarm_done) prewarm_queue(); /* the full render: the backdrops and looks not shown yet are drawn in it too */
  cw_pipeline_render(run.tree, w, h, 0);
  cw__warm_empty = false;
  cw__warm_partial = false;
  for (int i = 0; i < warm.n; i++) warm.objs[i]->visible = was[i * 2], warm.objs[i]->frustum_culled = was[i * 2 + 1];
  free(was);
  if (last) warm.final = true;
}
static int warm_programs(void) {
  cw_render3d_stats st;
  cw_render3d_get_stats(run.tree, &st);
  return st.programs + cw_pipeline_pass_builds();
}

static void warm_render(int w, int h, double alpha) {
  if (warm.frame < 2) return;
  double t0 = warm_now_ms();
  /* each slice is a pipeline render of its own, and each render takes what the tree registers before it (the cascaded
   * sun, fog lights): a later slice of the frame without its pre-render drew the sun as a plain shadowed light, program
   * states play never draws, and a table surveyed in play (or in a deterministic run, which has no slices) lacked them */
  bool first = true;
  /* CW_TEST_WARM_SLICES=N: at least N slices a frame whatever the clock says (gate warm-states: a frame's later slices
   * are what it checks, and on a loaded machine one slice can spend the whole budget, so a frame had only its first) */
  const char *ms = cw_test_env("CW_TEST_WARM_SLICES");
  int min_slices = ms ? atoi(ms) : 1, slices = 0;
  int before = warm_programs(), builds;
  double elapsed;
  do {
    /* CW_TEST_WARM_NO_PRERENDER=1: a later slice without it, as before (the control of gate warm-states) */
    if (!first && !cw_test_env("CW_TEST_WARM_NO_PRERENDER")) cw_tree_pre_render(run.tree, alpha);
    first = false;
    double s0 = warm_now_ms();
    warm_slice(w, h);
    double now = warm_now_ms();
    warm.last_ms = now - s0;
    elapsed = now - t0;
    builds = warm_programs() - before;
    if (builds < 0) builds = 0;
    slices++;
    if (warm.final) break;
    if (slices < min_slices) continue;
    if (warm_limit && builds >= warm_limit) { warm_stats.limit_yields++; break; }
    if (elapsed >= warm_ms) { warm_stats.time_yields++; break; }
  } while (true);
  warm_stats.frames++;
  warm_stats.slices += slices;
  warm_stats.programs += builds;
  warm_stats.total_ms += elapsed;
  if (elapsed > warm_stats.peak_ms) warm_stats.peak_ms = elapsed;
  if (builds > warm_stats.peak_programs) warm_stats.peak_programs = builds;
  /* the bar: the objects shown so far */
  cw_load_stage st;
  int done, total;
  cw_loading_get(&done, &total, &st);
  if (!warm.final && warm.n) cw_loading_set((warm.whole_bar ? 0 : WARM_BAR) + (warm.bake_bar ? WARM_BAR * 3 / 4 : WARM_BAR) * warm.shown / warm.n, total, st);
}

static void r_shutdown(void *u) {
  (void)u;
  if (run.base.shutdown) run.base.shutdown(run.base.user);
  cw_state_free(checkpoint);
  checkpoint = NULL;
  cw_tree_free(run.tree);
  run.tree = NULL;
}

cw_app_desc cw_scene_app(const char *main_scene, const cw_app_desc *base) {
  if (base) run.base = *base;
  run.main_scene = main_scene;
  cw_app_desc d = run.base;
  d.init = r_init;
  d.fixed_update = r_fixed;
  d.update = r_update;
  d.render = r_render;
  d.shutdown = r_shutdown;
  d.warmup = r_warmup; /* the app's warm-up (if any), then the shader phase */
  cw__loading_set_restart_hook(warm_restart); /* a loading phase in play runs the same way (cw_loading_begin) */
  cw__set_preinit_hook(r_preinit);            /* the main scene loads in a frame before the app's init */
  d.user = NULL;
  return d;
}
