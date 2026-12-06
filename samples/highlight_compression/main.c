/* highlight_compression: a beam of light lands on a sandy floor beside a wall in a dim room; the pool is about 30
 * times white. The engine's local highlight compression (cw_pipeline_set_scene_highlight_compression) brings the pool
 * down into the tone curve's range while the sand's grain keeps its contrast, and leaves the wall and the dim floor
 * as they were (tests/highlight-compression.mjs).
 *
 * HC_MODE (read every frame through cw_test_env, so the debug channel's env request sets it on any host; applied
 * when it changes):
 *   on (default)  the compression: pivot 0.6, ratio 0.25, edge 1 stop, saturation 1
 *   off           none (the ACES Filmic curve alone: the pool clips to white)
 *   rolloff       the highlight roll-off alone (cw_pipeline_set_scene_highlight_rolloff 1.5, 4: flat cream)
 *   texture       the compression with the scene exposure read from a 1 x 1 texture a pass of the sample writes each
 *                 frame (cw_pipeline_set_scene_exposure_texture, its rgb: 2) and the PostProcess exposure, the bloom
 *                 threshold and the roll-off (with HC_ROLL) set so the tone curve sees what `on` gives it: the same
 *                 picture as `on`
 *   onoff         the compression set and then turned off again (the picture of `off`, byte for byte)
 * HC_ROLL=1 adds the roll-off (1.5, 4 at the curve's input) after the compression in `on` and `texture`; HC_PIVOT=<v>
 * sets the pivot (the gate's control: a pivot under the dim floor changes it); HC_SAT=<v> the saturation (0: the
 * colour's own ratios, the gate's control for the pool's colour); HC_DETAIL=<v> the detail gain
 * (cw_pipeline_set_scene_highlight_detail; 1 by default).
 * Debug fields: hc.mode (0 on, 1 off, 2 rolloff, 3 texture, 4 onoff, -1 not applied yet). */
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"

static int32_t mode = -1;
static int roll = -1;
static float pivot = -1, sat = -1, detail = -1;
static const float PIVOT = 0.6f, RATIO = 0.25f, EDGE = 1.0f, SAT = 1.0f, KNEE = 1.5f, MAXV = 4.0f, THRESH = 1.2f, TEX_SCALE = 2.0f;
static unsigned scale_prog;
static cw_node post;

static const char *SCALE_GLSL = "uniform vec4 u_v;\nout vec4 o;\nvoid main() { o = u_v; }\n";
static const char *SCALE_WGSL =
    "struct U { u_v: vec4f };\n"
    "@group(0) @binding(0) var<uniform> u: U;\n"
    "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f { return u.u_v; }\n";

/* the exposure texture: a 1 x 1 target written each frame before bloom, handed to the engine (texture mode) */
static void scale_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  if (mode != 3) return;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (!scale_prog) scale_prog = wg ? cw_pass_program_wgsl("hc_scale", SCALE_WGSL) : cw_pass_program("hc_scale", SCALE_GLSL);
  if (!scale_prog) return;
  bool fresh;
  const cw_rt *t = cw_pipeline_rt_persistent(ctx->pipeline, "hc.scale", 1, 1, CW_RT_RGBA16F, &fresh);
  cw_pass_bind_target(ctx, t);
  cw_pass_use(scale_prog);
  cw_pass_uniform4f(scale_prog, "u_v", TEX_SCALE, TEX_SCALE, TEX_SCALE, 1);
  cw_pass_fullscreen();
  cw_pipeline_set_scene_exposure_texture(ctx->pipeline, t, CW_EXPOSURE_TEXEL_RGB);
}

static void apply_mode(void) {
  const char *m = cw_test_env("HC_MODE"), *r = cw_test_env("HC_ROLL"), *pv = cw_test_env("HC_PIVOT"), *sv = cw_test_env("HC_SAT"), *dv = cw_test_env("HC_DETAIL");
  int want = !m || !strcmp(m, "on") ? 0 : !strcmp(m, "off") ? 1 : !strcmp(m, "rolloff") ? 2 : !strcmp(m, "texture") ? 3 : !strcmp(m, "onoff") ? 4 : 0;
  int want_roll = r && atoi(r) ? 1 : 0;
  float want_pivot = pv ? (float)atof(pv) : PIVOT, want_sat = sv ? (float)atof(sv) : SAT, want_detail = dv ? (float)atof(dv) : 1.0f;
  if (want == mode && want_roll == roll && want_pivot == pivot && want_sat == sat && want_detail == detail) return;
  mode = want, roll = want_roll, pivot = want_pivot, sat = want_sat, detail = want_detail;
  cw_pipeline *p = cw_pipeline_of(cw_scene_app_tree());
  bool tex = mode == 3;
  float k = tex ? TEX_SCALE : 1.0f;
  cw_node_set(post, "exposure", cw_val_float(1.0f / k));
  cw_node_set(post, "bloom_threshold", cw_val_float(THRESH * k));
  if (!tex) cw_pipeline_set_scene_exposure_texture(p, NULL, CW_EXPOSURE_TEXEL_RGB);
  bool hc = mode == 0 || mode == 3 || mode == 4;
  cw_pipeline_set_scene_highlight_compression(p, hc ? pivot : 0, RATIO, EDGE, sat);
  cw_pipeline_set_scene_highlight_detail(p, detail);
  if (mode == 4) cw_pipeline_set_scene_highlight_compression(p, 0, 1, EDGE, SAT);
  bool ro = mode == 2 || (roll && (mode == 0 || mode == 3));
  cw_pipeline_set_scene_highlight_rolloff(p, ro ? KNEE * k : 0, ro ? MAXV * k : 0);
}

/* the sand: grains and soft ripples, sRGB, repeated over the floor */
static t3_texture *sand(void) {
  enum { N = 256 };
  static uint8_t px[N * N * 4];
  uint32_t s = 12345;
  for (int y = 0; y < N; y++)
    for (int x = 0; x < N; x++) {
      s = s * 1664525u + 1013904223u;
      float grain = (float)(s >> 8) / 16777216.0f;
      float ripple = 0.5f + 0.5f * sinf((float)x * 0.0981747f * 3 + 1.7f * sinf((float)y * 0.0490874f));
      float v = 0.55f + 0.25f * ripple + 0.2f * grain;
      uint8_t *p = px + (y * N + x) * 4;
      p[0] = (uint8_t)(v * 230), p[1] = (uint8_t)(v * 196), p[2] = (uint8_t)(v * 150), p[3] = 255;
    }
  t3_texture *t = t3_data_texture_new(N, N, px);
  t->color_space = T3_SRGB_COLOR_SPACE;
  t->wrap_s = t->wrap_t = T3_REPEAT;
  t->repeat = (t3_vec2){ 4, 4 };
  t->generate_mipmaps = true;
  t->version++;
  return t;
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("hc.mode", &mode);
  cw_tree *tr = cw_scene_app_tree();
  cw_node root = cw_tree_root(tr);
  post = cw_node_new("PostProcess", "Post");
  cw_node_add_child(root, post);
  cw_node_set(post, "hdr", cw_val_bool(true));
  cw_node_set(post, "tonemap", cw_val_enum("ACES_FILMIC"));
  cw_node_set(post, "bloom", cw_val_bool(true));
  cw_node_set(post, "bloom_threshold", cw_val_float(THRESH));
  cw_node_set(post, "bloom_intensity", cw_val_float(0.06f));
  t3_material *m = t3_mesh_standard_material_new(0xffffff);
  m->roughness = 1, m->metalness = 0;
  m->map = sand();
  t3_geometry *g = t3_plane_geometry_new(12, 12, 1, 1);
  t3_mesh *floor = t3_mesh_new(g, m);
  t3_object_set_rotation(floor, -1.5707963f, 0, 0);
  floor->base.receive_shadow = true;
  cw_node n = cw_node_new("MeshInstance3D", "Floor");
  cw_node_add_child(root, n);
  cw_mesh3d_set_procedural(n, floor);
  t3_release(floor);
  t3_release(g);
  cw_pipeline_add_pass(cw_pipeline_of(tr), &(cw_pass_desc){ .name = "hc_scale", .phase = CW_PHASE_POST, .order = 285,
                                                             .execute = scale_exec, .webgpu = true });
}

static void update(void *u, double dt) {
  (void)u, (void)dt;
  apply_mode();
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "highlight_compression", .width = 640, .height = 360, .debug = true, .init = init, .update = update };
  return cw_scene_app("main.cwscene", &base);
}
