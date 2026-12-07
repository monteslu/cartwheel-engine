/* gpu_read_now: cw_gpu_read_rt reads a target as it is at the call, the pass that just drew into it included
 * (tests/gpu-read-now.mjs). Each frame a POST pass of the sample draws a colour that frame's own (its red the frame
 * index, its green the frame index * 7, both mod 256) into a 1 x 1 RGBA8 target, then reads the target back at once
 * and waits for it (natively; a cart cannot wait, so the sample counts nothing there).
 * Debug fields: read.now (reads that held this frame's colour), read.stale (reads that held another frame's),
 * read.failed (reads that did not arrive), read.last (the last read's red and green, 256 x green + red). */
#include <stdint.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"

static int32_t n_now, n_stale, n_failed, last;
static unsigned prog;

static const char *FILL_GLSL = "uniform vec4 u_v;\nout vec4 o;\nvoid main() { o = u_v; }\n";
static const char *FILL_WGSL =
    "struct U { u_v: vec4f };\n"
    "@group(0) @binding(0) var<uniform> u: U;\n"
    "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f { return u.u_v; }\n";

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
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("read.now", &n_now);
  cw_debug_i32("read.stale", &n_stale);
  cw_debug_i32("read.failed", &n_failed);
  cw_debug_i32("read.last", &last);
  cw_pipeline_add_pass(cw_pipeline_of(cw_scene_app_tree()), &(cw_pass_desc){ .name = "read_now.fill", .phase = CW_PHASE_POST, .order = 285,
                                                                             .execute = fill_exec, .webgpu = true });
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "gpu_read_now", .width = 320, .height = 180, .debug = true, .init = init };
  return cw_scene_app("main.cwscene", &base);
}
