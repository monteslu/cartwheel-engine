/* Frame timing for perf measurement (tools/perf-frame.mjs): the CPU time each
 * frame spends in its phases, on every host, measured with the host's
 * monotonic clock (a cart's is the host's performance.now()).
 *
 *   input    frame start to the end of input polling (resource hook, debug
 *            channel, SDL events, warm-up checks)
 *   sim      the fixed ticks (fixed_update, physics)
 *   update   the app's update
 *   render   the app's render: scene walk, culling, three.c submission and
 *            every GPU API call it makes (wasm and, in a cart, its imports)
 *   present  native: swap / WebGPU present; a WebGPU cart: frame end hand-back;
 *            a GL cart: 0 (the host presents after wc_render returns)
 *   audio    a cart's audio hand-off: waiting for the frame's mix job (it
 *            runs on the job pool during the render) and moving the ring's
 *            write cursor; the whole mix when the frame had no update
 *   frame    start of one frame to the start of the next (wall time)
 *
 * Natively the same phases are also timed on the main thread's own CPU
 * clock ("thread_cpu" in the reply: averages, frame included): wall time in
 * the render phase counts waits on the GPU and the driver (back-pressure when
 * the GPU is behind) and other processes' turns on the core, thread CPU time
 * does not. That is the number to compare when the question is the CPU cost
 * of submitting a frame (splitscreen against one view, say).
 *
 * Read with the debug channel: "perf" (averages, p50, p95, p99, max since the last
 * reset, plus the 3D renderer's draw counters) and "perf reset". Nothing here
 * feeds back into the simulation. */
#include <errno.h>
#include <math.h>
#include "perf_internal.h"
#include "../resource/resource_internal.h"
#include "cartwheel/platform.h"
#include "cartwheel/visibility.h"
#include "cartwheel/lighting.h"
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "cartwheel/debug.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene.h"

enum { PH_INPUT, PH_SIM, PH_UPDATE, PH_RENDER, PH_PRESENT, PH_AUDIO, PH_FRAME, PH_COUNT };
static const char *const ph_names[PH_COUNT] = { "input", "sim", "update", "render", "present", "audio", "frame" };
#define RING 2048

static struct {
  double mark[PH_COUNT];
  double cur[PH_COUNT];
  double last_start;
  float ring[PH_COUNT][RING];
  /* the same phases in the main thread's CPU time (waits on the GPU or the
   * driver, and other processes' turns on the core, left out); -1 = the
   * host has no thread CPU clock */
  double cmark[PH_COUNT], clast_start;
  float cring[PH_COUNT][RING];
  unsigned n; /* frames recorded since the reset */
  bool registered;
} P;

/* Snapshot work at submission, before the tree can change or be freed.
 * The timing ring closes one frame later. Peaks also cover the final render
 * and survive ring eviction in long replays. */
enum { CALLS, TRIS, VISIBLE, FRUSTUM, OCCLUSION, CAPTURES, UPDATES, DEFERRED, LOD,
       CLUSTERED, LIGHT_DROPS, LIGHT_REFS, CELL_MAX, CELL_DROPS, ATLAS_FACES, CASCADES, TARGET_BYTES, TARGET_EXCESS, TARGET_TRIM,
       TEXTURE_BYTES, GEOMETRY_BYTES, ASSET_BYTES, METRICS };
static const char *const metrics[METRICS] = {
  "draw_calls", "triangles", "visible", "frustum_culled", "occlusion_culled",
  "reflection_captures", "grid_updates", "grid_deferred", "lod_peak_px",
  "clustered_lights", "lights_dropped", "cluster_references", "cluster_peak", "cluster_dropped",
  "shadow_faces", "shadow_cascades", "target_bytes", "target_excess_bytes", "target_trim_bytes",
  "texture_bytes", "geometry_bytes", "asset_bytes"
};
typedef struct {
  unsigned long long frame, tick, mesh;
  int chunk, level;
  bool rendered;
  double values[METRICS];
  cw_asset_owners owners;
} render_work;

static render_work live, history[RING], peaks[METRICS];
static unsigned long long rendered_frames, last_frame;

/* A backdrop or subviewport can submit the same pipeline more than
 * once. Report the largest resident set and overage, and sum evictions. */
void cw__perf_targets(double bytes, double excess, double reclaimed) {
  if (bytes > live.values[TARGET_BYTES]) live.values[TARGET_BYTES] = bytes;
  if (excess > live.values[TARGET_EXCESS]) live.values[TARGET_EXCESS] = excess;
  live.values[TARGET_TRIM] += reclaimed;
}

void cw__perf_draw(unsigned calls, unsigned triangles) {
  live.values[CALLS] += calls;
  live.values[TRIS] += triangles;
}

void cw__perf_gi(int captures, int updates, int deferred) {
  live.values[CAPTURES] += captures;
  live.values[UPDATES] += updates;
  live.values[DEFERRED] += deferred;
}

void cw__perf_lighting(const cw_lighting_stats *s) {
  live.values[CLUSTERED] += s->clustered;
  live.values[LIGHT_DROPS] += s->dropped;
  live.values[LIGHT_REFS] += s->grid.references;
  if (s->grid.max_in_froxel > live.values[CELL_MAX]) live.values[CELL_MAX] = s->grid.max_in_froxel;
  live.values[CELL_DROPS] += s->grid.dropped;
  live.values[ATLAS_FACES] += s->shadow_faces_rendered;
  live.values[CASCADES] += s->cascades_rendered;
}

void cw__perf_visibility(const cw_visibility_stats *s) {
  live.values[VISIBLE] += s->visible;
  live.values[FRUSTUM] += s->frustum_culled;
  live.values[OCCLUSION] += s->occlusion_culled;
  if (s->lod_peak_px > live.values[LOD]) {
    live.values[LOD] = s->lod_peak_px;
    live.mesh = s->lod_peak_mesh.id;
    live.chunk = s->lod_peak_chunk;
    live.level = s->lod_peak_level;
  }
}

void cw__perf_render_end(bool rendered) {
  live.frame = cw_frame_index() + 1;
  live.tick = cw_tick_index();
  live.rendered = rendered;
  if (!rendered) return;
  cw_asset_footprint assets = cw__res_asset_footprint();
  live.owners = *cw__res_asset_owners();
  live.values[TEXTURE_BYTES] = (double)assets.textures;
  live.values[GEOMETRY_BYTES] = (double)assets.geometry;
  live.values[ASSET_BYTES] = (double)(assets.textures + assets.geometry);
  for (int i = 0; i < METRICS; i++)
    if (!rendered_frames || live.values[i] > peaks[i].values[i]) peaks[i] = live;
  rendered_frames++;
  last_frame = live.frame;
}

static void lod_source(cw_reply *r, const render_work *w) {
  if (w->mesh) cw_reply_printf(r, ",\"mesh\":\"%llu\",\"chunk\":%d,\"level\":%d", w->mesh, w->chunk, w->level);
}

static void reply_metric(cw_reply *r, double value) {
  if (isfinite(value)) cw_reply_printf(r, "%.17g", value);
  else cw_reply_raw(r, "null");
}

static void reply_owners(cw_reply *r, const render_work *w) {
  cw_reply_printf(r, ",\"ownerCount\":%d,\"largest\":[", w->owners.count);
  for (int i = 0; i < CW_ASSET_LEADERS && i < w->owners.count; i++) {
    const cw_asset_owner *item = &w->owners.top[i];
    cw_reply_raw(r, i ? ",{\"path\":" : "{\"path\":");
    cw_reply_str(r, item->path);
    cw_reply_printf(r, ",\"bytes\":%lld,\"textures\":%lld,\"geometry\":%lld}", (long long)item->bytes,
                    (long long)item->textures, (long long)(item->bytes - item->textures));
  }
  cw_reply_raw(r, "]");
}

static void reply_work(cw_reply *r, const render_work *w) {
  if (!w->frame) { cw_reply_raw(r, "null"); return; }
  cw_reply_printf(r, "{\"frame\":%llu,\"tick\":%llu,\"rendered\":%s", w->frame, w->tick, w->rendered ? "true" : "false");
  if (w->rendered) {
    for (int i = 0; i < METRICS; i++) {
      cw_reply_printf(r, ",\"%s\":", metrics[i]);
      reply_metric(r, w->values[i]);
    }
    lod_source(r, w);
  }
  cw_reply_raw(r, "}");
}

/* The phase rings and work snapshot close together at the next frame start. */
static void reply_detail(cw_reply *r, unsigned index) {
  cw_reply_printf(r, "{\"frame_ms\":%.9g,\"phases\":{", P.ring[PH_FRAME][index]);
  for (int k = 0; k < PH_FRAME; k++) {
    cw_reply_printf(r, "%s\"%s\":{\"ms\":%.9g", k ? "," : "", ph_names[k], P.ring[k][index]);
    if (P.cring[k][index] >= 0)
      cw_reply_printf(r, ",\"main_thread_ms\":%.9g", P.cring[k][index]);
    cw_reply_raw(r, "}");
  }
  cw_reply_raw(r, "},\"work\":");
  reply_work(r, &history[index]);
  if (history[index].rendered) reply_owners(r, &history[index]);
  cw_reply_raw(r, "}");
}

static void reply_peaks(cw_reply *r) {
  cw_reply_printf(r, "{\"rendered_frames\":%llu,\"last_frame\":%llu,\"metrics\":{", rendered_frames, last_frame);
  for (int i = 0; rendered_frames && i < METRICS; i++) {
    const render_work *w = &peaks[i];
    cw_reply_printf(r, "%s\"%s\":{\"value\":", i ? "," : "", metrics[i]);
    reply_metric(r, w->values[i]);
    cw_reply_printf(r, ",\"frame\":%llu,\"tick\":%llu", w->frame, w->tick);
    if (i == LOD) lod_source(r, w);
    if (i == ASSET_BYTES) reply_owners(r, w);
    cw_reply_raw(r, "}");
  }
  cw_reply_raw(r, "}}");
}

static double thread_cpu_ms(void) {
#if defined(CLOCK_THREAD_CPUTIME_ID) && !defined(__wasi__) /* (wasi-libc emulates process clocks only on request) */
  struct timespec ts;
  if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts) == 0) return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec * 1e-6;
#endif
  return -1;
}

double cw__perf_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec * 1e-6;
}

static int cmp_f(const void *a, const void *b) {
  float x = *(const float *)a, y = *(const float *)b;
  return x < y ? -1 : x > y;
}

static void cmd_perf(int argc, const char **argv, cw_reply *r) {
  if (argc > 1 && !strcmp(argv[1], "reset")) {
    P.n = 0;
    rendered_frames = last_frame = 0;
    if (live.frame) P.last_start = 0;
    live = (render_work){0};
    cw_reply_printf(r, "{\"reset\":true}");
    return;
  }
  if (argc == 2 && !strcmp(argv[1], "peaks")) { reply_peaks(r); return; }
  bool detail = argc > 1 && !strcmp(argv[1], "frame");
  if (detail || (argc > 1 && !strcmp(argv[1], "render"))) {
    unsigned long long frame = 0;
    if (argc > 2) {
      char *end;
      errno = 0;
      frame = strtoull(argv[2], &end, 10);
      if (argc != 3 || !frame || errno || *end || strspn(argv[2], "0123456789") != strlen(argv[2])) {
        cw_reply_error(r, detail ? "expected perf frame [positive frame]" : "expected perf render [positive frame]");
        return;
      }
    }
    if (!detail && live.frame && (!frame || live.frame == frame)) { reply_work(r, &live); return; }
    for (unsigned i = 0; i < P.n && i < RING; i++) {
      const render_work *w = &history[(P.n - 1 - i) % RING];
      if (w->frame && (!frame || w->frame == frame)) {
        if (detail) reply_detail(r, (P.n - 1 - i) % RING);
        else reply_work(r, w);
        return;
      }
    }
    cw_reply_error(r, "frame unavailable");
    return;
  }
  if (argc > 1 && !strcmp(argv[1], "samples")) {
    char *end;
    unsigned long count = argc == 3 ? strtoul(argv[2], &end, 10) : 0;
    if (!count || count > RING || *end || strspn(argv[2], "0123456789") != strlen(argv[2])) {
      cw_reply_error(r, "expected perf samples N (1..2048)");
      return;
    }
    if (count > P.n) { cw_reply_error(r, "not enough completed frames"); return; }
    unsigned first = P.n - (unsigned)count;
    cw_reply_printf(r, "{\"first\":%llu,\"last\":%llu,\"ms\":[",
                    history[first % RING].frame, history[(P.n - 1) % RING].frame);
    for (unsigned i = 0; i < count; i++)
      cw_reply_printf(r, "%s%.9g", i ? "," : "", P.ring[PH_FRAME][(first + i) % RING]);
    cw_reply_raw(r, "]}");
    return;
  }
  /* "perf N": the last N frames only (default: all since the reset, up to the ring) */
  unsigned n = P.n < RING ? P.n : RING;
  if (argc > 1 && atoi(argv[1]) > 0 && (unsigned)atoi(argv[1]) < n) n = (unsigned)atoi(argv[1]);
  /* The biggest measured contributor, with its thread time to distinguish
   * CPU work from waits. Exclude the inclusive total from the ranking. */
  if (argc > 1 && !strcmp(argv[1], "slow")) {
    if (argc > 2 && atoi(argv[2]) > 0 && (unsigned)atoi(argv[2]) < n) n = (unsigned)atoi(argv[2]);
    if (!n) { cw_reply_error(r, "no completed frames"); return; }
    int top = 0;
    unsigned worst = (P.n - 1) % RING, ago = 0;
    double sums[PH_FRAME] = { 0 }, cpu = 0, total = 0;
    for (unsigned i = 0; i < n; i++) {
      unsigned index = (P.n - 1 - i) % RING;
      if (P.ring[PH_FRAME][index] > P.ring[PH_FRAME][worst]) { worst = index; ago = i; }
      total += P.ring[PH_FRAME][index];
      for (int k = 0; k < PH_FRAME; k++) sums[k] += P.ring[k][index];
    }
    for (int k = 1; k < PH_FRAME; k++) if (sums[k] > sums[top]) top = k;
    for (unsigned i = 0; i < n; i++) cpu += P.cring[top][(P.n - 1 - i) % RING];
    cw_reply_printf(r, "{\"frames\":%u,\"phase\":\"%s\",\"phase_ms\":%.4f,\"frame_ms\":%.4f", n, ph_names[top], sums[top]/n, total/n);
    if (cpu >= 0) cw_reply_printf(r, ",\"main_thread_ms\":%.4f", cpu/n);
    int spike = 0;
    for (int k = 1; k < PH_FRAME; k++) if (P.ring[k][worst] > P.ring[spike][worst]) spike = k;
    cw_reply_printf(r, ",\"slowest\":{\"frames_ago\":%u,\"frame_ms\":%.4f,\"phase\":\"%s\",\"phase_ms\":%.4f",
                    ago, P.ring[PH_FRAME][worst], ph_names[spike], P.ring[spike][worst]);
    if (P.cring[spike][worst] >= 0) cw_reply_printf(r, ",\"main_thread_ms\":%.4f", P.cring[spike][worst]);
    cw_reply_raw(r, ",\"work\":");
    reply_work(r, &history[worst]);
    cw_reply_raw(r, "}}");
    return;
  }
  /* The web host can select its own slowest interval by offset. */
  bool inspect = argc > 2 && !strcmp(argv[2], "detail");
  unsigned offset = 0;
  if (inspect) {
    if (argc != 4 || !n || strspn(argv[1], "0123456789") != strlen(argv[1]) ||
        strtoul(argv[1], NULL, 10) != n) {
      cw_reply_error(r, "expected perf N detail worst|offset for N completed frames");
      return;
    }
    if (!strcmp(argv[3], "worst")) {
      for (unsigned i = 1; i < n; i++)
        if (P.ring[PH_FRAME][(P.n - n + i) % RING] > P.ring[PH_FRAME][(P.n - n + offset) % RING])
          offset = i;
    } else {
      unsigned long requested = strtoul(argv[3], NULL, 10);
      if (!*argv[3] || strspn(argv[3], "0123456789") != strlen(argv[3]) || requested >= n) {
        cw_reply_error(r, "expected offset in 0..N-1");
        return;
      }
      offset = (unsigned)requested;
    }
  }
  cw_reply_printf(r, "{\"frames\":%u", n);
  if (inspect) {
    cw_reply_raw(r, ",\"detail\":");
    reply_detail(r, (P.n - n + offset) % RING);
  }
  static float tmp[RING];
  for (int k = 0; k < PH_COUNT; k++) {
    double sum = 0;
    for (unsigned i = 0; i < n; i++) sum += tmp[i] = P.ring[k][(P.n - 1 - i) % RING];
    float p50 = 0, p95 = 0, p99 = 0, mx = 0;
    if (n) {
      qsort(tmp, n, sizeof tmp[0], cmp_f);
      p50 = tmp[n / 2];
      p95 = tmp[(n * 95) / 100 < n ? (n * 95) / 100 : n - 1];
      p99 = tmp[n * 99 / 100];
      mx = tmp[n - 1];
    }
    cw_reply_printf(r, ",\"%s\":{\"avg\":%.4f,\"p50\":%.4f,\"p95\":%.4f,\"p99\":%.4f,\"max\":%.4f}", ph_names[k], n ? sum / n : 0.0, p50, p95, p99, mx);
  }
  /* the main thread's CPU time per phase (averages) */
  /* Use the same completed frames as the timing percentiles. Lifetime
   * peaks can belong to warmup, and the live frame is still open. */
  if (n) {
    unsigned rendered = 0;
    const render_work *peak = NULL, *assets = NULL;
    for (unsigned i = 0; i < n; i++) {
      const render_work *w = &history[(P.n - n + i) % RING];
      if (!w->rendered) continue;
      rendered++;
      if (!assets || w->values[ASSET_BYTES] > assets->values[ASSET_BYTES]) assets = w;
      if (!peak || w->values[TARGET_BYTES] > peak->values[TARGET_BYTES]) peak = w;
    }
    cw_reply_printf(r, ",\"rendered_frames\":%u,\"first\":%llu,\"last\":%llu", rendered,
                    history[(P.n - n) % RING].frame, history[(P.n - 1) % RING].frame);
    if (assets) {
      long long textures = (long long)assets->values[TEXTURE_BYTES], geometry = (long long)assets->values[GEOMETRY_BYTES];
      cw_reply_printf(r, ",\"asset_peak\":{\"frame\":%llu,\"bytes\":%lld,\"textures\":%lld,\"geometry\":%lld",
                      assets->frame, textures + geometry, textures, geometry);
      reply_owners(r, assets);
      cw_reply_raw(r, "}");
    }
    if (peak) {
      cw_reply_printf(r, ",\"target_peak\":{\"frame\":%llu,\"bytes\":", peak->frame);
      reply_metric(r, peak->values[TARGET_BYTES]);
      cw_reply_raw(r, "}");
    }
  }
  if (n && P.cring[PH_FRAME][(P.n - 1) % RING] >= 0) {
    cw_reply_raw(r, ",\"thread_cpu\":{");
    for (int k = 0; k < PH_COUNT; k++) {
      double sum = 0;
      for (unsigned i = 0; i < n; i++) sum += P.cring[k][(P.n - 1 - i) % RING];
      cw_reply_printf(r, "%s\"%s\":%.4f", k ? "," : "", ph_names[k], sum / n);
    }
    cw_reply_raw(r, "}");
  }
  cw_tree *t = cw_current_tree();
  if (t) {
    cw_render3d_stats s;
    cw_render3d_get_stats(t, &s);
    cw_reply_printf(r, ",\"draw_calls\":%d,\"triangles\":%d,\"programs\":%d,\"r3d_cpu_ms\":%.4f", s.draw_calls, s.triangles, s.programs, s.cpu_ms);
  }
  cw_reply_raw(r, "}");
}

/* phase k ends now (the frame start is cw__perf_frame_begin) */
void cw__perf_mark(int k) {
  P.mark[k] = cw__perf_now_ms();
  P.cmark[k] = thread_cpu_ms();
}

void cw__perf_frame_begin(void) {
  if (!P.registered) {
    P.registered = true;
    cw_debug_command("perf", "perf frame [FRAME] gives completed phase timings and work. perf N detail worst|offset adds one interval to the summary. perf render [FRAME] and perf peaks report render work. perf samples N returns completed frame intervals in order. perf slow [N] gives the largest phase. perf [N|reset]: CPU ms per frame phase (input, sim, update, render, present, audio, frame): avg, p50, p95, p99, max over the last N frames (default: all since the last reset); the 3D draw counters", cmd_perf);
  }
  double now = cw__perf_now_ms(), cnow = thread_cpu_ms();
  if (P.last_start > 0) {
    /* the same in thread CPU time */
    double ct = P.clast_start;
    for (int k = 0; k <= PH_PRESENT; k++) {
      double m = P.mark[k] > 0 && P.cmark[k] > ct ? P.cmark[k] : ct;
      P.cring[k][P.n % RING] = cnow < 0 ? -1 : (float)(m - ct);
      ct = m;
    }
    P.cring[PH_AUDIO][P.n % RING] = cnow < 0 ? -1 : P.mark[PH_AUDIO] > 0 && P.cmark[PH_AUDIO] > ct ? (float)(P.cmark[PH_AUDIO] - ct) : 0;
    P.cring[PH_FRAME][P.n % RING] = cnow < 0 ? -1 : (float)(cnow - P.clast_start);
    /* the previous frame's phases, from its marks (a phase that did not run lasts 0) */
    double t = P.last_start;
    for (int k = 0; k <= PH_PRESENT; k++) {
      double m = P.mark[k] > t ? P.mark[k] : t;
      P.cur[k] = m - t;
      t = m;
    }
    P.cur[PH_AUDIO] = P.mark[PH_AUDIO] > t ? P.mark[PH_AUDIO] - t : 0;
    P.cur[PH_FRAME] = now - P.last_start;
    unsigned i = P.n % RING;
    for (int k = 0; k < PH_COUNT; k++) P.ring[k][i] = (float)P.cur[k];
    history[i] = live;
    P.n++;
  }
  live = (render_work){0};
  memset(P.mark, 0, sizeof P.mark);
  memset(P.cmark, 0, sizeof P.cmark);
  P.last_start = now;
  P.clast_start = cnow;
}
