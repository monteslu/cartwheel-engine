/* post_scene_grade: an app's scene-linear grade run by the tonemap pass (cw_pipeline_set_scene_grade) against the same
 * grade in a POST pass of the app's own between bloom and the tone curve (tests/post-scene-grade.mjs).
 *
 * With it, an exposure of the app's before bloom (cw_pipeline_set_scene_exposure, a cooler white balance at 1.6x)
 * against the same scale in a pass of its own before bloom (POST, order 280).
 *
 * The scene is scene3d's level (lit crates, a ball, a floor) under a stronger sun, the ball glowing, with an HDR PostProcess, bloom from a low threshold and
 * the ACES Filmic curve. The grade: contrast around middle grey, saturation, a tint across the picture (left cool,
 * right warm) and a vignette, with its strengths in the grade's parameters.
 *
 * Switches (environment, native runs):
 *   SG_MODE=fused (default)  the grade in the tonemap pass, bloom's composite fused there too
 *   SG_MODE=pass             the grade in a pass of its own (POST, order 400): the reference picture
 *   SG_MODE=none             no grade
 *   CW_TEST_SCENE_GRADE=skip (engine) the tonemap pass leaves the grade out: the gate's control
 *   CW_TEST_SCENE_EXPOSURE=skip (engine) the tonemap pass leaves the exposure out of its read: the second control
 * Debug fields: sg.mode (0 fused, 1 pass, 2 none), sg.post_passes (POST passes that ran as passes of their own, fused
 * ones not counted). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/scene_file.h"

static int32_t mode, post_passes;
static const float PARAMS[4] = { 1.25f, 1.4f, 0.35f, 0.22f }; /* contrast, saturation, tint, vignette */
static const float EXPOSURE[3] = { 1.5f, 1.6f, 1.75f };

#define GRADE_BODY_GLSL                                                                     \
  "  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));\n"                                  \
  "  c *= pow(max(luma, 0.0001) / 0.18, P.x - 1.0);\n"                                       \
  "  float g = dot(c, vec3(0.2126, 0.7152, 0.0722));\n"                                     \
  "  c = max(mix(vec3(g), c, P.y), vec3(0.0));\n"                                           \
  "  c *= mix(vec3(1.0 - P.z, 1.0, 1.0 + P.z), vec3(1.0 + P.z, 1.0, 1.0 - P.z), uv.x);\n"  \
  "  c *= 1.0 - smoothstep(0.3, 0.9, length(uv - 0.5)) * P.w;\n"
static const char *GRADE_GLSL =
    "vec3 cw_scene_grade(vec3 c, vec2 uv) {\n  vec4 P = u_sg0;\n" GRADE_BODY_GLSL "  return c;\n}\n";
static const char *GRADE_WGSL =
    "fn cw_scene_grade(c0: vec3f, uv: vec2f) -> vec3f {\n"
    "  let P = u.u_sg0;\n"
    "  var c = c0;\n"
    "  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));\n"
    "  c = c * pow(max(luma, 0.0001) / 0.18, P.x - 1.0);\n"
    "  let g = dot(c, vec3f(0.2126, 0.7152, 0.0722));\n"
    "  c = max(mix(vec3f(g), c, P.y), vec3f(0.0));\n"
    "  c = c * mix(vec3f(1.0 - P.z, 1.0, 1.0 + P.z), vec3f(1.0 + P.z, 1.0, 1.0 - P.z), uv.x);\n"
    "  c = c * (1.0 - smoothstep(0.3, 0.9, length(uv - 0.5)) * P.w);\n"
    "  return c;\n"
    "}\n";
/* the same grade as a pass of its own (the reference) */
static const char *PASS_GLSL =
    "uniform sampler2D u_src; uniform vec4 u_sg0;\nout vec4 o;\n"
    "vec3 grade(vec3 c, vec2 uv) {\n  vec4 P = u_sg0;\n" GRADE_BODY_GLSL "  return c;\n}\n"
    "void main() { vec4 s = texture(u_src, v_uv); o = vec4(grade(s.rgb, v_uv), s.a); }\n";
static const char *PASS_WGSL_TAIL =
    "@group(0) @binding(1) var u_src: texture_2d<f32>;\n"
    "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {\n"
    "  let s = textureSampleLevel(u_src, cw_nearest, uv, 0.0);\n"
    "  return vec4f(cw_scene_grade(s.rgb, uv), s.a);\n"
    "}\n";

static void grade_pass(cw_pass_ctx *ctx, void *u) {
  (void)u;
  static unsigned prog;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (!prog) {
    static char w[4096];
    snprintf(w, sizeof w, "struct U { u_sg0: vec4f };\n@group(0) @binding(0) var<uniform> u: U;\n%s%s", GRADE_WGSL, PASS_WGSL_TAIL);
    prog = wg ? cw_pass_program_wgsl("sg_grade", w) : cw_pass_program("sg_grade", PASS_GLSL);
  }
  if (!prog) return;
  cw_pass_bind_target(ctx, ctx->dst);
  cw_pass_use(prog);
  cw_pass_bind_texture(0, ctx->src->tex);
  if (!wg) cw_pass_uniform1i(prog, "u_src", 0);
  cw_pass_uniform4f(prog, "u_sg0", PARAMS[0], PARAMS[1], PARAMS[2], PARAMS[3]);
  cw_pass_fullscreen();
}

/* the exposure as a pass of its own (the reference): max(colour, 0) x the scale */
static const char *EXP_GLSL = "uniform sampler2D u_src; uniform vec4 u_e;\nout vec4 o;\n"
                              "void main() { vec4 s = texture(u_src, v_uv); o = vec4(max(s.rgb, vec3(0.0)) * u_e.rgb, s.a); }\n";
static const char *EXP_WGSL = "struct U { u_e: vec4f };\n@group(0) @binding(0) var<uniform> u: U;\n"
                              "@group(0) @binding(1) var u_src: texture_2d<f32>;\n"
                              "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {\n"
                              "  let s = textureSampleLevel(u_src, cw_nearest, uv, 0.0);\n"
                              "  return vec4f(max(s.rgb, vec3f(0.0)) * u.u_e.rgb, s.a);\n}\n";
static void expose_pass(cw_pass_ctx *ctx, void *u) {
  (void)u;
  static unsigned prog;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (!prog) prog = wg ? cw_pass_program_wgsl("sg_expose", EXP_WGSL) : cw_pass_program("sg_expose", EXP_GLSL);
  if (!prog) return;
  cw_pass_bind_target(ctx, ctx->dst);
  cw_pass_use(prog);
  cw_pass_bind_texture(0, ctx->src->tex);
  if (!wg) cw_pass_uniform1i(prog, "u_src", 0);
  cw_pass_uniform4f(prog, "u_e", EXPOSURE[0], EXPOSURE[1], EXPOSURE[2], 1);
  cw_pass_fullscreen();
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("sg.mode", &mode);
  cw_debug_i32("sg.post_passes", &post_passes);
  const char *m = getenv("SG_MODE");
  mode = m && !strcmp(m, "pass") ? 1 : m && !strcmp(m, "none") ? 2 : 0;
  cw_tree *t = cw_scene_app_tree();
  cw_node post = cw_node_new("PostProcess", "Post");
  cw_node_add_child(cw_tree_root(t), post);
  cw_node_set(post, "hdr", cw_val_bool(true));
  cw_node_set(post, "tonemap", cw_val_enum("ACES_FILMIC"));
  cw_node_set(post, "bloom", cw_val_bool(true));
  cw_node_set(post, "bloom_threshold", cw_val_float(0.6f));
  cw_node_set(post, "bloom_intensity", cw_val_float(0.3f));
  /* brighter than scene3d's dusk: a strong sun, and a glowing ball for bloom to spread */
  cw_node root = cw_tree_root(t);
  cw_node sun = cw_node_get(root, "Level/Sun"), ball = cw_node_get(root, "Level/Ball");
  if (cw_node_valid(sun)) cw_node_set(sun, "energy", cw_val_float(60));
  if (cw_node_valid(ball)) {
    cw_node_set(ball, "emissive", cw_val_color(6.0f, 4.8f, 3.0f, 1));
  }
  cw_pipeline *p = cw_pipeline_of(t);
  if (mode == 0) {
    cw_pipeline_set_scene_grade(p, GRADE_GLSL, GRADE_WGSL);
    cw_pipeline_set_scene_grade_params(p, PARAMS, NULL);
    cw_pipeline_set_scene_exposure(p, EXPOSURE);
  } else if (mode == 1) {
    cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "sg_expose", .phase = CW_PHASE_POST, .order = 280, .reads = CW_RES_COLOR,
                                             .writes = CW_RES_COLOR, .execute = expose_pass, .webgpu = true });
    cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "sg_grade", .phase = CW_PHASE_POST, .order = 400, .reads = CW_RES_COLOR,
                                             .writes = CW_RES_COLOR, .execute = grade_pass, .webgpu = true });
  }
}

static void update(void *u, double dt) {
  (void)u, (void)dt;
  const cw_pass_stat *st = NULL;
  int n = cw_pipeline_pass_stats(cw_pipeline_of(cw_scene_app_tree()), &st);
  post_passes = 0;
  for (int i = 0; i < n; i++)
    if (st[i].phase == CW_PHASE_POST && st[i].ran && !st[i].fused) post_passes++;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "post_scene_grade", .width = 640, .height = 360, .debug = true, .init = init, .update = update };
  return cw_scene_app("main.cwscene", &base);
}
