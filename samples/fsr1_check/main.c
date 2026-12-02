/* fsr1_check: the Upscaler setting's FSR 1 (cartwheel/quality.h, src/render/pipeline_fsr1.c) on a real 3D scene
 * and on a test image, with a HUD over both (tests/fsr1.mjs).
 *
 * The 3D scene is scene3d's level (lit crates, a ball, a floor). The debug command `pattern 1` replaces the scene's
 * picture with a test image drawn by a POST pass at the end of the chain (order 9500), at the scene's size: a colour
 * gradient, a square turned 20 degrees and a disc with hard (unantialiased) edges, a band of one-pixel slanted lines
 * and a zone plate (rings that get finer outwards). The image's own pixels are what EASU reads; the test gets them
 * exactly with `quality fsr_stage input` (the scene copied 1:1 into the output's top-left corner) and runs a CPU
 * version of EASU and RCAS on them.
 *
 * The HUD (the app's render callback: an overlay drawn after the upscale) is an opaque panel with a line of text in
 * the output's bottom-left corner, at the output's full size whatever the scene's share.
 *
 * Debug fields: render.size (cw_render_size), hud.rect (the panel, output pixels: x, y, w, h).
 * Debug commands: pattern 0|1; hud_early 0|1 (the control of the HUD check: the panel, a one-pixel checker, drawn
 * by the pattern pass into the scene before the upscale instead of by the HUD). */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/quality.h"
#include "cartwheel/render2d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/ui.h"

enum { OUT_W = 1280, OUT_H = 720, HUD_X = 16, HUD_Y_BOTTOM = 16, HUD_W = 360, HUD_H = 56 }; /* the HUD panel, in the window pass's logical pixels */
static int32_t render_size[2], hud_rect[4], pattern_on, hud_early;

static const char *const PATTERN_GLSL =
  "uniform vec4 u_size;\n"
  "uniform vec4 u_hud;\n"
  "out vec4 o;\n"
  "void main() {\n"
  "  vec2 p = gl_FragCoord.xy, s = u_size.xy;\n"
  "  vec3 c = vec3(0.12 + 0.55 * p.x / s.x, 0.18 + 0.1 * p.y / s.y, 0.62 - 0.4 * p.x / s.x);\n"
  "  vec2 q = p - s * vec2(0.27, 0.55);\n"
  "  float ca = 0.9396926, sa = 0.3420201;\n"
  "  vec2 r = vec2(ca * q.x + sa * q.y, -sa * q.x + ca * q.y);\n"
  "  if (max(abs(r.x), abs(r.y)) < 0.2 * s.y) c = vec3(0.95, 0.82, 0.18);\n"
  "  if (length(p - s * vec2(0.62, 0.62)) < 0.17 * s.y) c = vec3(0.08, 0.55, 0.92);\n"
  "  if (p.y > 0.08 * s.y && p.y < 0.26 * s.y && p.x > 0.05 * s.x && p.x < 0.5 * s.x && mod(floor(p.x + 0.35 * p.y), 6.0) < 1.0)\n"
  "    c = vec3(1.0);\n"
  "  vec2 z = p - s * vec2(0.82, 0.22);\n"
  "  if (abs(z.x) < 0.15 * s.x && abs(z.y) < 0.2 * s.y) c = vec3(0.5 + 0.5 * cos(dot(z, z) * 0.012));\n"
  "  if (u_size.z > 0.5 && p.x >= u_hud.x && p.y >= u_hud.y && p.x < u_hud.z && p.y < u_hud.w)\n"
  "    c = mod(floor(p.x) + floor(p.y), 2.0) < 1.0 ? vec3(0.06, 0.08, 0.09) : vec3(1.0);\n"
  "  o = vec4(c, 1.0);\n"
  "}\n";
static const char *const PATTERN_WGSL =
  "struct U { u_size: vec4f, u_hud: vec4f };\n"
  "@group(0) @binding(0) var<uniform> u: U;\n"
  "@fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {\n"
  "  let p = floor(cw_frag_coord(pos)) + 0.5; let s = u.u_size.xy;\n"
  "  var c = vec3f(0.12 + 0.55 * p.x / s.x, 0.18 + 0.1 * p.y / s.y, 0.62 - 0.4 * p.x / s.x);\n"
  "  let q = p - s * vec2f(0.27, 0.55);\n"
  "  let ca = 0.9396926; let sa = 0.3420201;\n"
  "  let r = vec2f(ca * q.x + sa * q.y, -sa * q.x + ca * q.y);\n"
  "  if (max(abs(r.x), abs(r.y)) < 0.2 * s.y) { c = vec3f(0.95, 0.82, 0.18); }\n"
  "  if (length(p - s * vec2f(0.62, 0.62)) < 0.17 * s.y) { c = vec3f(0.08, 0.55, 0.92); }\n"
  "  let k = floor(p.x + 0.35 * p.y);\n"
  "  if (p.y > 0.08 * s.y && p.y < 0.26 * s.y && p.x > 0.05 * s.x && p.x < 0.5 * s.x && k - 6.0 * floor(k / 6.0) < 1.0) {\n"
  "    c = vec3f(1.0);\n"
  "  }\n"
  "  let z = p - s * vec2f(0.82, 0.22);\n"
  "  if (abs(z.x) < 0.15 * s.x && abs(z.y) < 0.2 * s.y) { c = vec3f(0.5 + 0.5 * cos(dot(z, z) * 0.012)); }\n"
  "  if (u.u_size.z > 0.5 && p.x >= u.u_hud.x && p.y >= u.u_hud.y && p.x < u.u_hud.z && p.y < u.u_hud.w) {\n"
  "    let k2 = floor(p.x) + floor(p.y);\n"
  "    c = select(vec3f(1.0), vec3f(0.06, 0.08, 0.09), k2 - 2.0 * floor(k2 * 0.5) < 1.0);\n"
  "  }\n"
  "  return vec4f(c, 1.0);\n"
  "}\n";

static bool pattern_active(const cw_pass_ctx *ctx, void *u) {
  (void)ctx, (void)u;
  return pattern_on != 0;
}

static void pattern_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  static unsigned prog;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (!prog) prog = wg ? cw_pass_program_wgsl("fsr1_pattern", PATTERN_WGSL) : cw_pass_program("fsr1_pattern", PATTERN_GLSL);
  if (!prog) return;
  cw_pass_bind_target(ctx, ctx->dst);
  cw_pass_use(prog);
  cw_pass_uniform4f(prog, "u_size", (float)ctx->width, (float)ctx->height, hud_early ? 1.0f : 0.0f, 0);
  /* hud_early: the HUD's panel (a one-pixel checker) drawn here, at the scene's size before the upscale (the control) */
  int lw = 0, lh = 0;
  cw_window_size(&lw, &lh);
  float k = lw > 0 ? (float)ctx->width / (float)lw : 1.0f; /* scene pixels per logical pixel */
  cw_pass_uniform4f(prog, "u_hud", (float)HUD_X * k, (float)HUD_Y_BOTTOM * k, (float)(HUD_X + HUD_W) * k, (float)(HUD_Y_BOTTOM + HUD_H) * k);
  cw_pass_fullscreen();
}

static void cmd_pattern(int argc, const char **argv, cw_reply *r) {
  if (argc > 1) pattern_on = atoi(argv[1]) != 0;
  cw_reply_printf(r, "{\"pattern\":%d}", pattern_on);
}
static void cmd_hud_early(int argc, const char **argv, cw_reply *r) {
  if (argc > 1) hud_early = atoi(argv[1]) != 0;
  cw_reply_printf(r, "{\"hud_early\":%d}", hud_early);
}

static void init(void *u) {
  (void)u;
  cw_debug_field("render.size", render_size, CW_DBG_I32, 2);
  cw_debug_field("hud.rect", hud_rect, CW_DBG_I32, 4);
  cw_debug_i32("pattern", &pattern_on);
  cw_debug_command("pattern", "pattern 0|1: the test image in place of the scene's picture", cmd_pattern);
  cw_debug_command("hud_early", "hud_early 0|1: the HUD panel drawn into the scene before the upscale (a control)", cmd_hud_early);
  cw_pipeline_add_pass(cw_pipeline_of(cw_scene_app_tree()),
                       &(cw_pass_desc){ .name = "fsr1_pattern", .phase = CW_PHASE_POST, .order = 9500, .reads = CW_RES_COLOR,
                                        .writes = CW_RES_COLOR, .active = pattern_active, .execute = pattern_exec, .webgpu = true });
}

static void update(void *u, double dt) {
  (void)u, (void)dt;
  cw_render_size(&render_size[0], &render_size[1]);
}

/* the HUD: an opaque panel and a text line, bottom-left, at the output's size */
static void render(void *u, double alpha) {
  (void)u, (void)alpha;
  int w = 0, h = 0, lw = 0, lh = 0;
  cw_drawable_size(&w, &h);
  cw_window_size(&lw, &lh); /* the window pass's canvas: logical pixels */
  float k = lw > 0 ? (float)w / (float)lw : 1.0f;
  float x = HUD_X, y = (float)lh - HUD_H - HUD_Y_BOTTOM;
  hud_rect[0] = (int32_t)(x * k + 0.5f), hud_rect[1] = (int32_t)(y * k + 0.5f);
  hud_rect[2] = (int32_t)(HUD_W * k + 0.5f), hud_rect[3] = (int32_t)(HUD_H * k + 0.5f);
  if (hud_early) return; /* drawn by the pattern pass instead */
  cw_r2d_begin(&(cw_r2d_pass_desc){ 0 });
  cw_r2d_rect(cw_rect_make(x, y, HUD_W, HUD_H), cw_hex(0x101418ff));
  cw_r2d_text(cw_ui_font_sans(), "HUD 0123456789 Score", (cw_vec2){ x + 12, y + 12 },
              &(cw_text_style){ .size = 28, .color = cw_hex(0xffffffff) });
  cw_r2d_end();
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "fsr1_check", .width = OUT_W, .height = OUT_H, .debug = true, .init = init, .update = update,
                              .render = render };
  return cw_scene_app("main.cwscene", &base);
}
