/* gpu_read_now: cw_gpu_read_rt reads a target as it is at the call, the pass that just drew into it included
 * (tests/gpu-read-now.mjs). Each frame a POST pass of the sample draws a colour that frame's own (its red the frame
 * index, its green the frame index * 7, both mod 256) into a 1 x 1 RGBA8 target, then reads the target back at once
 * and waits for it (natively; a cart cannot wait, so the sample counts nothing there).
 * The same pass also draws values of each frame's own, some under 0 and over 1, into an RGBA16F and an R16F target and
 * reads them back: as RGBA8 on both APIs, the way GL converts a float target (each channel clamped to 0..1, times
 * 255, rounded to nearest even; an R16F target's green and blue 0, alpha 255).
 * Debug fields: read.now (reads that held this frame's colour), read.stale (reads that held another frame's),
 * read.failed (reads that did not arrive), read.last (the last read's red and green, 256 x green + red); read.half_ok / read.half_bad and read.r16_ok /
 * read.r16_bad (the float targets' reads that held / did not hold the expected bytes), read.half_last (the last
 * RGBA16F read, its four bytes). */
#include <math.h>
#include <stdint.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"

static int32_t n_now, n_stale, n_failed, last, half_ok, half_bad, r16_ok, r16_bad, half_last;
static unsigned prog;

static const char *FILL_GLSL = "uniform vec4 u_v;\nout vec4 o;\nvoid main() { o = u_v; }\n";
static const char *FILL_WGSL =
    "struct U { u_v: vec4f };\n"
    "@group(0) @binding(0) var<uniform> u: U;\n"
    "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f { return u.u_v; }\n";

/* a float as a half float holds it (round to nearest even; the values here are normal halves or zero) */
static float as_half(float v) {
  if (v == 0) return 0;
  int e;
  float m = frexpf(fabsf(v), &e); /* |v| = m * 2^e, m in [0.5, 1) */
  float q = ldexpf(rintf(ldexpf(m, 11)), e - 11); /* 11 significant bits */
  return v < 0 ? -q : q;
}
static uint8_t unorm8(float v) { return v > 0 ? (uint8_t)(v >= 1 ? 255 : rintf(v * 255.0f)) : 0; }

/* draw v into a float target, read it back at once and check the bytes */
static void float_check(cw_pass_ctx *ctx, const char *key, cw_rt_format fmt, const float v[4], int32_t *ok, int32_t *bad, int32_t *lastv) {
  const cw_rt *t = cw_pipeline_rt_persistent(ctx->pipeline, key, 1, 1, fmt, NULL);
  if (!t) return;
  cw_pass_bind_target(ctx, t);
  cw_pass_use(prog);
  cw_pass_uniform4f(prog, "u_v", v[0], v[1], v[2], v[3]);
  cw_pass_fullscreen();
  uint8_t want[4] = { unorm8(as_half(v[0])), unorm8(as_half(v[1])), unorm8(as_half(v[2])), unorm8(as_half(v[3])) };
  if (fmt == CW_RT_R16F) want[1] = want[2] = 0, want[3] = 255;
  uint32_t tk = cw_gpu_read_rt(t, 0, 0, 1, 1);
  uint8_t px[4] = { 0 };
  if (!tk || cw_gpu_read_wait(tk, px) != 1) {
    (*bad)++;
    return;
  }
  if (lastv) *lastv = (int32_t)((uint32_t)px[3] << 24 | (uint32_t)px[2] << 16 | (uint32_t)px[1] << 8 | px[0]);
  if (!memcmp(px, want, 4)) (*ok)++;
  else (*bad)++;
}

static void fill_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (!prog) prog = wg ? cw_pass_program_wgsl("read_now.fill", FILL_WGSL) : cw_pass_program("read_now.fill", FILL_GLSL);
  if (!prog) return;
  const cw_rt *t = cw_pipeline_rt_persistent(ctx->pipeline, "read_now.texel", 1, 1, CW_RT_RGBA8, NULL);
  if (!t) return;
  unsigned f = (unsigned)cw_frame_index(), r = f % 256, g = (f * 7) % 256;
  cw_pass_bind_target(ctx, t);
  cw_pass_use(prog);
  cw_pass_uniform4f(prog, "u_v", (float)r / 255.0f, (float)g / 255.0f, 0, 1);
  cw_pass_fullscreen();
  uint32_t tk = cw_gpu_read_rt(t, 0, 0, 1, 1);
  uint8_t px[4] = { 0 };
  if (!tk || cw_gpu_read_wait(tk, px) != 1) {
    n_failed++;
    return;
  }
  last = px[1] * 256 + px[0];
  if (px[0] == r && px[1] == g) n_now++;
  else n_stale++;
  /* (multiples of 1/1024, which a half float holds exactly: red from under 0 to over 1, green a fraction, blue over 1,
   * alpha a fraction) */
  const float v[4] = { (float)((int)((f * 37) % 1400) - 100) / 1024.0f, (float)((f * 13) % 1024) / 1024.0f, 2.0f + (float)f, (float)(300 + f * 10) / 1024.0f };
  float_check(ctx, "read_now.half", CW_RT_RGBA16F, v, &half_ok, &half_bad, &half_last);
  float_check(ctx, "read_now.r16", CW_RT_R16F, v, &r16_ok, &r16_bad, NULL);
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("read.now", &n_now);
  cw_debug_i32("read.stale", &n_stale);
  cw_debug_i32("read.failed", &n_failed);
  cw_debug_i32("read.last", &last);
  cw_debug_i32("read.half_ok", &half_ok);
  cw_debug_i32("read.half_bad", &half_bad);
  cw_debug_i32("read.r16_ok", &r16_ok);
  cw_debug_i32("read.r16_bad", &r16_bad);
  cw_debug_i32("read.half_last", &half_last);
  cw_pipeline_add_pass(cw_pipeline_of(cw_scene_app_tree()), &(cw_pass_desc){ .name = "read_now.fill", .phase = CW_PHASE_POST, .order = 285,
                                                                             .execute = fill_exec, .webgpu = true });
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "gpu_read_now", .width = 320, .height = 180, .debug = true, .init = init };
  return cw_scene_app("main.cwscene", &base);
}
