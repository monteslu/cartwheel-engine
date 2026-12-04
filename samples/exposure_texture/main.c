/* exposure_texture: a game's metered exposure read on the GPU by the engine's post passes
 * (cw_pipeline_set_scene_exposure_texture, cw_pipeline_set_scene_highlight_rolloff) against the same exposure as a POST
 * pass of the game's own before bloom (tests/post-exposure-texture.mjs, tests/exposure-texture-perf.mjs).
 *
 * The meter (POST 285, both modes): 16 x 9 points of the lit frame (the black background left out), their log average luminance and a partial grey
 * world balance, eased toward over about a second, into a 1 x 1 RGBA16F target as (EV100, gains): the state stays on
 * the GPU, two targets used in turn (each frame reads the other's last value). Then the frame is exposed by
 * gains x a white balance / (1.2 x 2^EV100), and what passes HIGHLIGHT_KNEE by its brightest channel is rolled off
 * toward HIGHLIGHT_MAX, before bloom:
 *   EX_MODE=fused (default)  the engine does it: the meter's target handed to cw_pipeline_set_scene_exposure_texture
 *                            each frame (CW_EXPOSURE_TEXEL_EV100), the white balance as cw_pipeline_set_scene_exposure,
 *                            the roll-off as cw_pipeline_set_scene_highlight_rolloff
 *   EX_MODE=pass             a POST pass of its own (order 290) reads the target and writes the exposed frame: the
 *                            reference picture, one full-frame pass more
 *   EX_MODE=none             the meter alone, nothing exposed (the check that the exposure shows)
 *   EX_MODE=fused-noroll     fused without the roll-off (timing: what the roll-off costs in bloom's first level)
 *   EX_MODE=cpu              the white balance alone as cw_pipeline_set_scene_exposure (timing: the CPU scale's cost)
 * The switch is read every frame (cw_test_env: the debug channel's env request sets it on any host) and applied when it
 * changes. The scene is scene3d's level under a strong sun with the ball glowing far past white (the roll-off's work),
 * an HDR PostProcess with bloom and the ACES Filmic curve. exposure_texture is 640 x 360 (the gate);
 * exposure_texture_perf (EX_PERF) the same at 1920 x 1080 (the timing).
 * Debug fields: ex.mode (0 fused, 1 pass, 2 none, 3 fused without the roll-off, 4 cpu, -1 not applied yet), ex.post_passes (POST passes that ran as passes
 * of their own). */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"

static int32_t mode = -1, post_passes;
static const float BALANCE[3] = { 1.08f, 1.0f, 0.86f }; /* a warm white balance of the game's (CPU) */
static const float HIGHLIGHT_KNEE = 1.5f, HIGHLIGHT_MAX = 4.0f;
static struct {
  unsigned meter, expose;
  int cur, snap;
  double last;
  bool wg;
} X;

#define REC "vec3(0.2126, 0.7152, 0.0722)"
static const char *METER_GLSL =
    "uniform sampler2D u_scene; uniform sampler2D u_prev; uniform vec4 u_p;\n"
    "out vec4 o;\n"
    "void main() {\n"
    "  vec3 sum = vec3(0.0); float weight = 0.0;\n"
    "  for (int j = 0; j < 9; j++) for (int i = 0; i < 16; i++) {\n"
    "    vec2 at = vec2((float(i) + 0.5) / 16.0, (float(j) + 0.5) / 9.0);\n"
    "    vec3 rgb = clamp(textureLod(u_scene, at, 0.0).rgb, 1e-3, 4e3);\n"
    "    vec2 d = (at - 0.5) * vec2(1.1, 1.3); float w = exp(-dot(d, d)) * step(0.01, dot(rgb, " REC "));\n"
    "    sum += log2(rgb) * w; weight += w;\n"
    "  }\n"
    "  vec3 logs = sum / weight;\n"
    "  float logL = log2(dot(exp2(logs), " REC "));\n"
    "  vec3 gains = exp2((logL - logs) * 0.3); gains /= dot(gains, " REC ");\n"
    "  vec4 now = vec4(logL + 3.0 - 0.5, gains);\n"
    "  vec4 prev = texelFetch(u_prev, ivec2(0), 0);\n"
    "  o = u_p.y > 0.5 ? now : mix(prev, now, 1.0 - exp(-u_p.x * 1.5));\n"
    "}\n";
static const char *METER_WGSL =
    "struct U { u_p: vec4f };\n"
    "@group(0) @binding(0) var<uniform> u: U;\n"
    "@group(0) @binding(1) var u_scene: texture_2d<f32>;\n"
    "@group(0) @binding(2) var u_prev: texture_2d<f32>;\n"
    "const REC = vec3f(0.2126, 0.7152, 0.0722);\n"
    "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {\n"
    "  var sum = vec3f(0.0); var weight = 0.0;\n"
    "  for (var j = 0; j < 9; j++) { for (var i = 0; i < 16; i++) {\n"
    "    let at = vec2f((f32(i) + 0.5) / 16.0, (f32(j) + 0.5) / 9.0);\n"
    "    let rgb = clamp(textureSampleLevel(u_scene, cw_linear, at, 0.0).rgb, vec3f(1e-3), vec3f(4e3));\n"
    "    let d = (at - 0.5) * vec2f(1.1, 1.3); let w = exp(-dot(d, d)) * step(0.01, dot(rgb, REC));\n"
    "    sum += log2(rgb) * w; weight += w;\n"
    "  } }\n"
    "  let logs = sum / weight;\n"
    "  let logL = log2(dot(exp2(logs), REC));\n"
    "  var gains = exp2((logL - logs) * 0.3); gains /= dot(gains, REC);\n"
    "  let now = vec4f(logL + 3.0 - 0.5, gains);\n"
    "  let prev = textureLoad(u_prev, vec2i(0), 0);\n"
    "  return select(mix(prev, now, 1.0 - exp(-u.u_p.x * 1.5)), now, u.u_p.y > 0.5);\n"
    "}\n";
/* the reference: the exposure and the roll-off as a pass of the game's own (what a game wrote before the engine took it) */
static const char *EXPOSE_GLSL =
    "uniform sampler2D u_src; uniform sampler2D u_state; uniform vec4 u_bal; uniform vec4 u_cap;\n"
    "out vec4 o;\n"
    "void main() {\n"
    "  vec4 s = texelFetch(u_state, ivec2(0), 0);\n"
    "  vec4 src = texture(u_src, v_uv);\n"
    "  vec3 c = src.rgb * (u_bal.rgb * (s.gba / (1.2 * exp2(s.r))));\n"
    "  float m = max(c.r, max(c.g, c.b)), r = u_cap.y - u_cap.x;\n"
    "  if (r > 0.0 && m > u_cap.x) c *= (u_cap.x + r * (1.0 - exp((u_cap.x - m) / r))) / m;\n"
    "  o = vec4(c, src.a);\n"
    "}\n";
static const char *EXPOSE_WGSL =
    "struct U { u_bal: vec4f, u_cap: vec4f };\n"
    "@group(0) @binding(0) var<uniform> u: U;\n"
    "@group(0) @binding(1) var u_src: texture_2d<f32>;\n"
    "@group(0) @binding(2) var u_state: texture_2d<f32>;\n"
    "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {\n"
    "  let s = textureLoad(u_state, vec2i(0), 0);\n"
    "  let src = textureSampleLevel(u_src, cw_nearest, uv, 0.0);\n"
    "  var c = src.rgb * (u.u_bal.rgb * (s.gba / (1.2 * exp2(s.r))));\n"
    "  let m = max(c.r, max(c.g, c.b)); let r = u.u_cap.y - u.u_cap.x;\n"
    "  if (r > 0.0 && m > u.u_cap.x) { c = c * ((u.u_cap.x + r * (1.0 - exp((u.u_cap.x - m) / r))) / m); }\n"
    "  return vec4f(c, src.a);\n"
    "}\n";

static unsigned prog(const char *name, const char *glsl, const char *wgsl) {
  return X.wg ? cw_pass_program_wgsl(name, wgsl) : cw_pass_program(name, glsl);
}
static const cw_rt *meter_rt(cw_pipeline *p, int k, bool *fresh) {
  return cw_pipeline_rt_persistent(p, k ? "ex.meter1" : "ex.meter0", 1, 1, CW_RT_RGBA16F, fresh);
}

static void meter_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  if (!X.meter) X.meter = prog("ex_meter", METER_GLSL, METER_WGSL);
  if (!X.meter) return;
  bool f0, f1;
  const cw_rt *a = meter_rt(ctx->pipeline, 0, &f0), *b = meter_rt(ctx->pipeline, 1, &f1);
  if (f0 || f1) X.snap = 3;
  const cw_rt *prev = X.cur ? b : a, *next = X.cur ? a : b;
  double dt = X.last > 0 ? ctx->time - X.last : 1.0 / 60;
  X.last = ctx->time;
  cw_pass_bind_target(ctx, next);
  cw_pass_use(X.meter);
  cw_pass_bind_texture(0, ctx->src->tex);
  cw_pass_bind_texture(1, prev->tex);
  if (!X.wg) cw_pass_uniform1i(X.meter, "u_scene", 0), cw_pass_uniform1i(X.meter, "u_prev", 1);
  cw_pass_uniform4f(X.meter, "u_p", (float)fmin(dt, 0.1), X.snap > 0 ? 1.f : 0.f, 0, 0);
  cw_pass_fullscreen();
  X.cur = !X.cur;
  if (X.snap > 0) X.snap--;
  /* fused: the engine reads the target just written, in this frame's bloom and tonemap passes */
  if (mode == 0 || mode == 3) cw_pipeline_set_scene_exposure_texture(ctx->pipeline, next, CW_EXPOSURE_TEXEL_EV100);
}

static void expose_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  if (!X.expose) X.expose = prog("ex_expose", EXPOSE_GLSL, EXPOSE_WGSL);
  if (!X.expose) return;
  bool fresh;
  const cw_rt *state = meter_rt(ctx->pipeline, X.cur ? 1 : 0, &fresh); /* the one the meter just wrote */
  cw_pass_bind_target(ctx, ctx->dst);
  cw_pass_use(X.expose);
  cw_pass_bind_texture(0, ctx->src->tex);
  cw_pass_bind_texture(1, state->tex);
  if (!X.wg) cw_pass_uniform1i(X.expose, "u_src", 0), cw_pass_uniform1i(X.expose, "u_state", 1);
  cw_pass_uniform4f(X.expose, "u_bal", BALANCE[0], BALANCE[1], BALANCE[2], 1);
  cw_pass_uniform4f(X.expose, "u_cap", HIGHLIGHT_KNEE, HIGHLIGHT_MAX, 0, 0);
  cw_pass_fullscreen();
}
static bool expose_active(const cw_pass_ctx *ctx, void *u) {
  (void)ctx, (void)u;
  return mode == 1;
}

/* the switch, applied when it changes */
static void apply_mode(void) {
  const char *m = cw_test_env("EX_MODE");
  int want = m && !strcmp(m, "pass") ? 1 : m && !strcmp(m, "none") ? 2 : m && !strcmp(m, "fused-noroll") ? 3 : m && !strcmp(m, "cpu") ? 4 : 0;
  if (want == mode) return;
  mode = want;
  cw_pipeline *p = cw_pipeline_of(cw_scene_app_tree());
  if (mode == 0 || mode == 3) {
    cw_pipeline_set_scene_exposure(p, BALANCE);
    cw_pipeline_set_scene_highlight_rolloff(p, mode == 0 ? HIGHLIGHT_KNEE : 0, mode == 0 ? HIGHLIGHT_MAX : 0);
  } else if (mode == 4) {
    cw_pipeline_set_scene_exposure(p, BALANCE);
    cw_pipeline_set_scene_exposure_texture(p, NULL, CW_EXPOSURE_TEXEL_EV100);
    cw_pipeline_set_scene_highlight_rolloff(p, 0, 0);
  } else {
    cw_pipeline_set_scene_exposure(p, NULL);
    cw_pipeline_set_scene_exposure_texture(p, NULL, CW_EXPOSURE_TEXEL_EV100);
    cw_pipeline_set_scene_highlight_rolloff(p, 0, 0);
  }
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("ex.mode", &mode);
  cw_debug_i32("ex.post_passes", &post_passes);
  memset(&X, 0, sizeof X);
  X.wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  X.snap = 3;
  cw_tree *t = cw_scene_app_tree();
  cw_node root = cw_tree_root(t);
  cw_node post = cw_node_new("PostProcess", "Post");
  cw_node_add_child(root, post);
  cw_node_set(post, "hdr", cw_val_bool(true));
  cw_node_set(post, "tonemap", cw_val_enum("ACES_FILMIC"));
  cw_node_set(post, "bloom", cw_val_bool(true));
  cw_node_set(post, "bloom_threshold", cw_val_float(1.2f));
  cw_node_set(post, "bloom_intensity", cw_val_float(0.12f));
  cw_node sun = cw_node_get(root, "Level/Sun"), ball = cw_node_get(root, "Level/Ball");
  if (cw_node_valid(sun)) cw_node_set(sun, "energy", cw_val_float(60));
  if (cw_node_valid(ball)) cw_node_set(ball, "emissive", cw_val_color(40.0f, 30.0f, 18.0f, 1));
  cw_pipeline *p = cw_pipeline_of(t);
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "ex_meter", .phase = CW_PHASE_POST, .order = 285, .reads = CW_RES_COLOR,
                                           .execute = meter_exec, .webgpu = true });
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "ex_expose", .phase = CW_PHASE_POST, .order = 290, .reads = CW_RES_COLOR,
                                           .writes = CW_RES_COLOR, .active = expose_active, .execute = expose_exec, .webgpu = true });
}

static void update(void *u, double dt) {
  (void)u, (void)dt;
  apply_mode();
  const cw_pass_stat *st = NULL;
  int n = cw_pipeline_pass_stats(cw_pipeline_of(cw_scene_app_tree()), &st);
  post_passes = 0;
  for (int i = 0; i < n; i++)
    if (st[i].phase == CW_PHASE_POST && st[i].ran && !st[i].fused) post_passes++;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
#ifdef EX_PERF
  static cw_app_desc base = { .title = "exposure_texture_perf", .width = 1920, .height = 1080, .debug = true, .init = init, .update = update };
#else
  static cw_app_desc base = { .title = "exposure_texture", .width = 640, .height = 360, .debug = true, .init = init, .update = update };
#endif
  return cw_scene_app("main.cwscene", &base);
}
