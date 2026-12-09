/* The view camera's culling tests made on a worker while the main thread draws the shadow maps.
 *
 * Before the lights draw their shadow maps (the "cull_ahead" SHADOW pass, right after "occlusion_apply"), three.c takes
 * the view camera's frustum and occlusion depth (t3_renderer_cull_ahead) and a worker makes the tests the scene render
 * will make of the objects it reaches: each plain mesh's bounding sphere against the frustum and the occlusion depth,
 * and the occlusion tests of the blocks of instances an InstancedMesh draws in runs (t3_renderer_cull_ahead_run). The
 * main thread meanwhile draws the cascades and the shadow atlas; the scene render then reads the answers in place of
 * making the tests. Each answer is the same arithmetic on the same values as the render's own test, so the same
 * objects and instances are drawn: the picture is the same to the bit, and nothing is a frame late (the tests are this
 * frame's, made after the simulation and before the render reads them).
 *
 * three.c waits for the worker (cw_job_wait) before anything reads what it writes or changes what it reads (a render
 * that builds lists, the scene graph changed, the flattened scene refreshed, the occlusion depth set again); the
 * occlusion pass waits too before it takes a new depth grid in place. With no worker thread nothing is done ahead.
 * CW_TEST_CULL_AHEAD=0 (read once): off, the render makes every test (the reference); CW_TEST_CULL_AHEAD_WAIT=1: the pass
 * waits for the run (every answer made, none of the overlap). Debug fields render.cull_ahead.*:
 * spheres answered and read, instance blocks answered and read, whether the last run ran to its end, its microseconds,
 * and the runs a render stopped early. */
#include <stdlib.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/jobs.h"
#include "cartwheel/pipeline.h"
#include "pipeline_internal.h"

#ifdef T3_CULL_AHEAD

static cw_job *job;
static t3_renderer *job_r;
static uint32_t st_answered, st_used, st_blocks, st_blocks_used, st_drops, st_finished, st_run_us, st_cancels;

static bool off(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_CULL_AHEAD"); v = e && *e == '0'; }
  return v;
}

static void run(void *u) { t3_renderer_cull_ahead_run(u); }
/* the run's tests in parts on the job pool (a parallel for from the worker that runs it) */
struct pfor_ctx { t3_cull_part_fn part; void *ctx; };
static void pfor_chunk(int begin, int end, int worker, void *c) {
  (void)worker;
  struct pfor_ctx *p = c;
  p->part(begin, end, p->ctx);
}
static void pfor(int count, int min, t3_cull_part_fn part, void *ctx, void *user) {
  (void)user;
  struct pfor_ctx p = { part, ctx };
  cw_parallel_for(count, min, pfor_chunk, &p);
}
static void wait_fn(void *u) {
  (void)u;
  if (job) cw_job_wait(job);
  job = NULL;
}

/* the last run's counts, kept for the debug fields (three.c keeps them until the next run starts) */
static void take_stats(void) {
  if (!job_r) return;
  unsigned s[8];
  t3_renderer_cull_ahead_stats(job_r, s);
  st_answered = s[0], st_used = s[1], st_blocks = s[2], st_blocks_used = s[3], st_drops = s[4];
  st_finished = s[5], st_run_us = s[6], st_cancels = s[7];
}

void cw__cull_ahead_finish(t3_renderer *r);
void cw__cull_ahead_finish(t3_renderer *r) {
  if (r) t3_renderer_cull_ahead_finish(r);
}

/* only with an occlusion depth applied (WebGPU's occlusion_cull): the frustum tests alone are too cheap to pay for a
 * worker taken from the frame, which on a loaded machine costs the main thread more than it saves (CW_TEST_CULL_AHEAD=2:
 * frustum tests alone too) */
bool cw__occlusion_applied(const t3_renderer *r); /* occlusion.c */
static bool active(const cw_pass_ctx *ctx, void *u) {
  (void)u;
  static int all = -1;
  if (all < 0) { const char *e = getenv("CW_TEST_CULL_AHEAD"); all = e && *e == '2'; }
  return !off() && ctx->renderer && ctx->scene3d && ctx->camera && ctx->view_count == 0 && cw_jobs_thread_count() > 1 &&
         (all || cw__occlusion_applied(ctx->renderer));
}

static bool trace(void) {
  static int v = -1;
  if (v < 0) v = getenv("CW_CULL_AHEAD_TRACE") != NULL;
  return v;
}
/* A machine too loaded to give the run a thread in time (its runs stopped by the render, frame after frame) pays for runs
 * it cannot use: after 4 such runs in a row none is started for 120 frames, then one is tried again */
#define REST_AFTER 4
#define REST_FRAMES 120
static int misses, rest;
static bool launched;
static uint32_t st_rests;
static void exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  t3_renderer_cull_ahead_finish(ctx->renderer); /* (the last frame's, if no render read it) */
  take_stats();
  if (launched) misses = st_finished ? 0 : misses + 1;
  launched = false;
  if (rest > 0) { rest--; return; }
  if (misses >= REST_AFTER) { misses = 0; rest = REST_FRAMES; st_rests++; return; }
  bool ok = t3_renderer_cull_ahead(ctx->renderer, ctx->scene3d, ctx->camera, wait_fn, pfor, NULL);
  if (trace())
    cw_info("cull_ahead: frame %llu begun %d; last run: answered %u read %u blocks %u/%u drops %u finished %u %u us", (unsigned long long)ctx->frame,
            ok, st_answered, st_used, st_blocks_used, st_blocks, st_drops, st_finished, st_run_us);
  if (!ok) return;
  job_r = ctx->renderer;
  launched = true;
  /* a background job: the main thread never picks it up while it helps with the frame's other jobs (the froxel
   * binning), only when three.c waits for it */
  job = cw_job_background(run, ctx->renderer);
  /* CW_TEST_CULL_AHEAD_WAIT=1: the run waited for here, so it always runs to its end (a test of the answers alone) */
  static int wait_now = -1;
  if (wait_now < 0) { const char *e = getenv("CW_TEST_CULL_AHEAD_WAIT"); wait_now = e && *e == '1'; }
  if (wait_now) wait_fn(NULL);
}

/* the frame's run joined before the post chain (a run the scene render went on without, its thread kept off the CPU,
 * ends before anything of the next frame can change what it reads) */
static bool end_active(const cw_pass_ctx *ctx, void *u) {
  (void)u;
  return job_r && ctx->renderer == job_r;
}
static void end_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  t3_renderer_cull_ahead_finish(ctx->renderer);
}
static void destroy(void *u) {
  (void)u;
  if (job_r) t3_renderer_cull_ahead_finish(job_r);
  job_r = NULL;
}

void cw__cull_ahead_add_passes(cw_pipeline *p);
void cw__cull_ahead_add_passes(cw_pipeline *p) {
  static bool once;
  if (!once) {
    once = true;
    cw_debug_u32("render.cull_ahead.answered", &st_answered);
    cw_debug_u32("render.cull_ahead.used", &st_used);
    cw_debug_u32("render.cull_ahead.blocks", &st_blocks);
    cw_debug_u32("render.cull_ahead.blocks_used", &st_blocks_used);
    cw_debug_u32("render.cull_ahead.drops", &st_drops);
    cw_debug_u32("render.cull_ahead.finished", &st_finished);
    cw_debug_u32("render.cull_ahead.run_us", &st_run_us);
    cw_debug_u32("render.cull_ahead.cancels", &st_cancels);
    cw_debug_u32("render.cull_ahead.rests", &st_rests);
  }
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "cull_ahead", .phase = CW_PHASE_SHADOW, .order = -99999, .active = active,
                                           .execute = exec, .destroy = destroy, .webgpu = true });
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "cull_ahead_end", .phase = CW_PHASE_POST, .order = -200000, .active = end_active,
                                           .execute = end_exec, .webgpu = true });
}
#else
void cw__cull_ahead_finish(t3_renderer *r);
void cw__cull_ahead_finish(t3_renderer *r) { (void)r; }
void cw__cull_ahead_add_passes(cw_pipeline *p);
void cw__cull_ahead_add_passes(cw_pipeline *p) { (void)p; }
#endif
