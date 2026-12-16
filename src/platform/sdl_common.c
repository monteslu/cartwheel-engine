/* The SDL2 half of the platform layer, identical in native and cart builds:
 * window + GLES 3.0 context, event translation, game controllers, the raw
 * input snapshot, and the shared frame step (fixed ticks + update + render). */
#include "../debug/perf_internal.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "internal.h"
#include "cartwheel/gl.h"
#include "cartwheel/jobs.h"
#include "cartwheel/debug.h"
#include "cartwheel/core.h"
#include "cartwheel/profile.h"
#include "cartwheel/save.h"
#include "hooks.h"
#include "render/quality_internal.h"
#include "cartwheel/render2d.h"
#include "cartwheel/ui.h"
#if !CW_CART && defined(__APPLE__) && !defined(SDL_VIDEO_DRIVER_UIKIT)
#include <dlfcn.h>
#endif

cw_platform cw__plat;
/* set by the resource system when first used, so apps that never load a
 * resource do not link it (and its decoders) */
void (*cw__res_frame_hook)(void);
void (*cw__update_done_hook)(void);
void (*cw__audio_fence_hook)(bool on);
void (*cw__res_shutdown_hook)(void);

/* The input module (src/input) registers itself here the first time a game
 * defines an action, so a game that never uses actions links no input code. */
static cw__input_hooks input_hooks;
static cw_raw_input_filter raw_filter; /* cw_set_raw_input_filter */
static void *raw_filter_user;

/* ── loading progress and the warm-up (cw_app_desc.warmup) ─────────── */
static int32_t loading[3]; /* debug field cw.loading: done, total, stage */
static bool warmed;        /* the warm-up has finished (or there is none) */
static bool app_inited;    /* the app's init has run (cw__frame) */
/* one warm-up step per frame (the loading screen shows), or the whole
 * warm-up inside the first frame. Spread by default on every host, so the
 * loading screen is the first thing a player sees; a test does it all in the
 * first frame so its frames line up with a run without one: natively a test
 * run (CW_FRAMES; CW_WARMUP_SPREAD=1 spreads it too), in a cart a
 * deterministic run (WC_HOST_FLAG_DETERMINISTIC, romdev's test loads) or a
 * host that asks with the debug request `warmup_spread 0` before the first
 * frame (tools/run-cart.mjs does on Chromium and wasmcart-run, which have no
 * deterministic mode) */
static bool warmup_spread;
static void cmd_warmup_spread(int argc, const char **argv, cw_reply *r) {
  if (cw__plat.simulation && argc > 1 && atoi(argv[1])) {
    cw_reply_error(r, "simulation requires synchronous warm-up");
    return;
  }
  if (argc > 1) warmup_spread = atoi(argv[1]) != 0;
  cw_reply_printf(r, "{\"warmup_spread\":%s}", warmup_spread ? "true" : "false");
}
/* test_run: a test host that keeps its real clock asks for what a deterministic run gets from its flag. One request, since
 * a host's debug mailbox holds one a frame and both must arrive before the first */
void cw__quality_lock(void);
static void cmd_test_run(int argc, const char **argv, cw_reply *r) {
  (void)argc, (void)argv;
  warmup_spread = false;
  cw__quality_lock();
  cw_reply_printf(r, "{\"test_run\":true}");
}
void cw_loading_set(int done, int total, cw_load_stage stage) {
  loading[0] = done < 0 ? 0 : done;
  loading[1] = total < 0 ? 0 : total;
  loading[2] = stage;
}
void cw_loading_get(int *done, int *total, cw_load_stage *stage) {
  if (done) *done = loading[0];
  if (total) *total = loading[1];
  if (stage) *stage = (cw_load_stage)loading[2];
}
/* a loading phase in play (cw_loading_begin): its step, until it is done, and the phase until the frame path ends it */
static bool (*mid_step)(void *);
static void *mid_user;
static bool mid_on;
static void (*mid_restart_hook)(void); /* the scene runner's: its shader phase starts over (src/scene/runner.c) */
void cw__loading_set_restart_hook(void (*fn)(void)) { mid_restart_hook = fn; }
/* work the app's init needs done first, in a frame of its own when the warm-up is spread (the scene runner instances
 * the main scene here, src/scene/runner.c): a scene's load and a long init never share a frame */
static void (*preinit_hook)(void);
static bool preinit_done;
void cw__set_preinit_hook(void (*fn)(void)) { preinit_hook = fn; }
bool cw_loading_active(void) { return (cw__plat.app.warmup || mid_on) && !warmed; }
void cw_loading_begin(bool (*step)(void *user), void *user) {
  mid_step = step, mid_user = user, mid_on = true;
  loading[0] = loading[1] = 0, loading[2] = CW_LOAD_NONE;
  warmed = false;
  if (mid_restart_hook) mid_restart_hook();
}
/* The loading phase's own step (the scene runner calls it where the warm-up calls the app's): true once it is done,
 * or when no phase is loading */
bool cw__loading_mid_step(void) {
  if (!mid_step) return true;
  if (!mid_step(mid_user)) return false;
  mid_step = NULL;
  return true;
}
bool cw__loading_mid(void) { return mid_on; }
/* a scene app's warm-up renders the app under the loading screen past its shader stage (the probe bake, src/scene/runner.c) */
bool cw__loading_renders;
bool cw__loading_mid_has_step(void) { return mid_step != NULL; }
static const char *const LOAD_LABEL[CW_LOAD_STAGE_COUNT] = { "Loading", "Loading assets", "Making textures",
                                                             "Building meshes", "Compiling shaders", "Building the scene" };
/* the built-in loading screen: the stage and a thin bar, centred on a dark
 * page (the web export's panel looks the same, so the hand-off is seamless).
 * Every frame of it moves, so a stage whose bar stands still for a while never
 * looks like a game that has locked up: a soft light sweeps over the bar (the
 * web panel's shine: 1.1 s across, no flash), and a stage that has taken more
 * than a second and a half says how long it has taken (the web panel's
 * counter). Under reduced motion (cw_ui_set_reduced_motion) the counter alone.
 * A frame that never ends shows nothing at all, so a game's loading steps must
 * each stay short (cw_app_desc.warmup). CW_TEST_LOADING_STILL=1: the screen as
 * it was, standing still (the control of gate loading-screen). */
static double ld_stage_at = -1; /* when the stage on the screen began (cw_time) */
static int ld_stage_seen = -1;
static void loading_screen(void) {
  if (cw__plat.simulation) return;
  cw_r2d_begin(&(cw_r2d_pass_desc){ .clear = true, .clear_color = cw_rgba(0.063f, 0.075f, 0.102f, 1) });
  cw_vec2 cs = cw_r2d_canvas_size();
  float s = cs.y / 540.0f, bw = fminf(cs.x * 0.6f, 420 * s), x = (cs.x - bw) * 0.5f, y = cs.y * 0.5f, bh = 6 * s;
  float frac = loading[1] > 0 ? (float)loading[0] / (float)loading[1] : 0;
  if (frac > 1) frac = 1;
  int stage = loading[2] >= 0 && loading[2] < CW_LOAD_STAGE_COUNT ? loading[2] : 0;
  double now = cw_time();
  if (stage != ld_stage_seen || ld_stage_at < 0) ld_stage_seen = stage, ld_stage_at = now;
  const bool still = cw_test_env("CW_TEST_LOADING_STILL") != NULL;
  cw_r2d_rect(cw_rect_make(x, y, bw, bh), cw_rgba(0.165f, 0.188f, 0.271f, 1));
  cw_r2d_rect(cw_rect_make(x, y, bw * frac, bh), cw_rgba(1, 0.698f, 0.243f, 1));
  if (!still && !cw_ui_reduced_motion()) {
    /* the shine: a band 30% of the bar wide, brightest in its middle, from off the left end to off the right one; drawn
     * as thin strips, each clipped to the bar */
    enum { STRIPS = 64 };
    const double period = 1.1;
    float t = (float)fmod(now, period) / (float)period, sw = bw * 0.3f, sx = x - sw + (bw + sw) * t;
    for (int i = 0; i < STRIPS; i++) {
      float a0 = sx + sw * i / STRIPS, a1 = sx + sw * (i + 1) / STRIPS, l = fmaxf(a0, x), r = fminf(a1, x + bw);
      if (r <= l) continue;
      float u = (i + 0.5f) / STRIPS, k = 1 - fabsf(2 * u - 1);
      cw_r2d_rect(cw_rect_make(l, y, r - l, bh), cw_rgba(1, 1, 1, 0.45f * k * k));
    }
  }
  char label[64];
  const cw_text_style st = { .size = 16 * s, .color = cw_rgba(0.604f, 0.631f, 0.714f, 1) };
  snprintf(label, sizeof label, "%s\xe2\x80\xa6 %d%%", LOAD_LABEL[stage], (int)(frac * 100));
  cw_r2d_text(cw_ui_font_sans(), label, cw_v2(x, y + 14 * s), &st);
  double took = now - ld_stage_at;
  if (!still && took >= 1.5) { /* it runs on: how long this stage has taken */
    snprintf(label, sizeof label, "%d s", (int)took);
    cw_text_metrics m = cw_font_measure(cw_ui_font_sans(), label, &st);
    cw_r2d_text(cw_ui_font_sans(), label, cw_v2(x + bw - m.width, y + 14 * s), &st);
  }
  cw_r2d_end();
}

/* A program state no table has makes its draws vanish; the pipeline logs the exact fix, and while any is missing
 * this banner says it on the picture too, so an empty screen is never a mystery (src/render/programs.c). */
extern int32_t cw__missing_programs;
const char *cw__programs_fix_command(void);
static void missing_programs_banner(void) {
  if (cw__missing_programs <= 0) return;
  cw_r2d_begin(NULL);
  cw_vec2 cs = cw_r2d_canvas_size();
  float s = cs.y / 540.0f, h = 44 * s;
  cw_r2d_rect(cw_rect_make(0, 0, cs.x, h), cw_rgba(0.55f, 0.04f, 0.04f, 0.92f));
  char line[256];
  snprintf(line, sizeof line, "%d draw state(s) have no program and are not drawn. Run: %s", (int)cw__missing_programs,
           cw__programs_fix_command());
  cw_r2d_text(cw_ui_font_sans(), line, cw_v2(10 * s, 8 * s), &(cw_text_style){ .size = 15 * s, .color = cw_rgba(1, 1, 1, 1), .fixed_size = true });
  cw_r2d_text(cw_ui_font_sans(), "then rebuild; the log names each node and material not drawn (guide: rendering-3d.md, Program tables)", cw_v2(10 * s, 26 * s),
              &(cw_text_style){ .size = 11 * s, .color = cw_rgba(1, 0.85f, 0.85f, 1), .fixed_size = true });
  cw_r2d_end();
}

/* cw_platform_touch_primary: a phone or tablet with no pad in use. Natively
 * Android / iOS say so; CW_TOUCH_PRIMARY=1|0 overrides (desktops default to
 * false: SDL2 cannot tell whether a mouse is attached). A cart has no way to
 * ask its host, so the host tells it through the debug channel
 * (`touch_primary 1`: the web export's player does when the browser's
 * pointer is coarse; run-cart --touch-primary for tests). */
static bool touch_primary_hint, pad_used;
bool cw_platform_touch_primary(void) { return touch_primary_hint && !pad_used; }
static void cmd_crisp_ui(int argc, const char **argv, cw_reply *r) {
  cw_platform *p = &cw__plat;
  if (argc > 1) cw_crisp_ui_set(atoi(argv[1]) != 0);
  cw_reply_printf(r, "{\"crisp_ui\":%s,\"ui_min_lines\":%d,\"pixel_scale\":%d,\"k\":%d,\"scene\":[%d,%d],\"view\":[%d,%d,%d,%d]}",
                  p->crisp_ui ? "true" : "false", p->ui_floor, p->pixel_n, p->k, p->scene_w, p->scene_h, p->view_x, p->view_y,
                  p->view_w, p->view_h);
}
static void cmd_touch_primary(int argc, const char **argv, cw_reply *r) {
  if (argc > 1) touch_primary_hint = atoi(argv[1]) != 0;
  cw_reply_printf(r, "{\"touch_primary\":%s,\"hint\":%s,\"pad_used\":%s}", cw_platform_touch_primary() ? "true" : "false",
                  touch_primary_hint ? "true" : "false", pad_used ? "true" : "false");
}
/* cw_platform_vibrate: the request count and its length, read by the host */
static uint32_t vibrate_req[2];
void cw_platform_vibrate(int ms) {
  vibrate_req[0]++;
  vibrate_req[1] = ms > 0 ? (uint32_t)ms : 0;
}
/* cw_input_rumble's hardware half: SDL's controller rumble (a cart's SDL is wasmcart-sdl2, which forwards it to the host's wc_pad_rumble) */
bool cw__platform_pad_has_rumble(int pad) {
  if (pad < 0 || pad >= CW_MAX_PADS || !cw__plat.pads[pad]) return false;
#if SDL_VERSION_ATLEAST(2, 0, 18)
  return SDL_GameControllerHasRumble(cw__plat.pads[pad]) == SDL_TRUE;
#else
  return true;
#endif
}
void cw__platform_pad_rumble(int pad, float low, float high, int ms) {
  if (pad < 0 || pad >= CW_MAX_PADS || !cw__plat.pads[pad]) return;
#if SDL_VERSION_ATLEAST(2, 0, 9)
  /* ms 0 stops: SDL ends the effect when the duration is 0 and both motors are 0 */
  SDL_GameControllerRumble(cw__plat.pads[pad], (Uint16)(low * 65535.0f + 0.5f), (Uint16)(high * 65535.0f + 0.5f), (Uint32)ms);
#else
  (void)low, (void)high, (void)ms;
#endif
}
/* any button or stick on any pad ends touch-primary (a pad merely present,
 * as test hosts and some browsers report one, does not) */
static void note_pad_use(const cw_raw_input *in) {
  for (int i = 0; i < CW_MAX_PADS && !pad_used; i++) {
    const cw_pad_state *ps = &in->pads[i];
    if (!ps->connected) continue;
    if (ps->buttons || ps->pressed) pad_used = true;
    for (int a = 0; a < CW_AXIS_COUNT; a++)
      if (fabsf(ps->axes[a]) > 0.5f) pad_used = true;
  }
}

/* cw_app_desc.touch_pointer: the primary finger is the mouse's left button */
static int touch_primary = -1;
static void touch_pointer(cw_raw_input *in) {
  in->mouse_from_touch = false;
  if (!cw__plat.app.touch_pointer) return;
  if (touch_primary >= 0 && !in->touches[touch_primary].active) { /* lifted: release */
    in->mouse_buttons &= ~1u;
    touch_primary = -1;
  }
  int pick = touch_primary;
  if (pick < 0)
    for (int i = 0; i < CW_MAX_TOUCHES; i++)
      if (in->touches[i].tapped || in->touches[i].active) {
        pick = i;
        break;
      }
  if (pick < 0) return;
  const cw_touch_state *t = &in->touches[pick];
  bool fresh = pick != touch_primary;
  in->mouse_present = true;
  in->mouse_from_touch = true;
  in->mouse_x = t->x;
  in->mouse_y = t->y;
  if (fresh) in->mouse_pressed |= 1u;
  /* held while the finger is down; a finger that landed and lifted within one
   * frame holds for this frame and releases on the next: a click */
  in->mouse_buttons |= 1u;
  touch_primary = pick;
}

void cw__platform_hook_input(const cw__input_hooks *h) { input_hooks = *h; }

static cw__ui_hooks ui_hooks;
void cw__platform_hook_ui(const cw__ui_hooks *h) { ui_hooks = *h; }

static void (*touch_overlay)(void);
void cw__platform_hook_touch_overlay(void (*draw)(void)) { touch_overlay = draw; }

static void emit(const cw_event *e) {
  if (ui_hooks.event) ui_hooks.event(e);
  if (cw__plat.app.event) cw__plat.app.event(cw__plat.app.user, e);
}

/* text queued outside the SDL event loop, emitted by the next poll */
static char pending_text[64][32];
static int pending_text_n;
void cw__platform_queue_text(const char *utf8, int len) {
  /* split into event-sized pieces on UTF-8 boundaries */
  while (len > 0 && pending_text_n < 64) {
    int n = len < 31 ? len : 31;
    while (n < len && n > 0 && ((unsigned char)utf8[n] & 0xc0) == 0x80) n--;
    memcpy(pending_text[pending_text_n], utf8, (size_t)n);
    pending_text[pending_text_n++][n] = 0;
    utf8 += n;
    len -= n;
  }
}

/* ── clipboard ──────────────────────────────────────────────────────── */
static char *private_clip;
static bool clip_private(void) {
#if CW_CART
  return false;
#else
  return getenv("CW_FRAMES") != NULL;
#endif
}
void cw_clipboard_set(const char *utf8) {
  if (!utf8) utf8 = "";
  if (clip_private()) {
    cw_free(private_clip);
    private_clip = cw_strdup(utf8, CW_MEM_GENERAL);
    return;
  }
  SDL_SetClipboardText(utf8);
}
const char *cw_clipboard_get(void) {
  if (clip_private()) {
    const char *s = private_clip ? private_clip : "";
    char *c = cw_frame_alloc(strlen(s) + 1);
    memcpy(c, s, strlen(s) + 1);
    return c;
  }
  char *t = SDL_GetClipboardText();
  const char *s = t ? t : "";
  char *c = cw_frame_alloc(strlen(s) + 1);
  memcpy(c, s, strlen(s) + 1);
  SDL_free(t);
  return c;
}

static int pad_slot_of(SDL_JoystickID id) {
  for (int i = 0; i < CW_MAX_PADS; i++)
    if (cw__plat.pads[i] && SDL_JoystickInstanceID(SDL_GameControllerGetJoystick(cw__plat.pads[i])) == id) return i;
  return -1;
}

/* SDL reports every controller present at start twice: the device list read
 * after init, and an SDL_CONTROLLERDEVICEADDED event queued by its init. Opening
 * both gave one controller two slots (one pad was pad 0 and pad 1 at once, and
 * a third controller found the slots full), so a device already open is
 * skipped. */
static void open_pad(int device_index) {
  if (!SDL_IsGameController(device_index)) return;
  if (pad_slot_of(SDL_JoystickGetDeviceInstanceID(device_index)) >= 0) return;
  /* the slot is the controller's player index when SDL has one and it is free
   * (a wasmcart host's pad id, the XInput slot, the index SDL handed out at
   * connect), so pads that come back in another order keep their players;
   * otherwise the first free slot */
  int want = SDL_JoystickGetDevicePlayerIndex(device_index);
  for (int k = -1; k < CW_MAX_PADS; k++) {
    int i = k < 0 ? want : k;
    if (i < 0 || i >= CW_MAX_PADS || cw__plat.pads[i]) continue;
    cw__plat.pads[i] = SDL_GameControllerOpen(device_index);
    if (!cw__plat.pads[i]) { cw_warn("pad open: %s", SDL_GetError()); return; }
    cw_event e = { .type = CW_EVENT_PAD_ADDED, .pad = { i } };
    emit(&e);
    return;
  }
}

/* ── render scale (cw_app_desc.render_scale) ─────────────────────────── */

/* cw.view: logical w, h, then the picture's rect in the framebuffer: w, h, x, y
 * (pixel_scale centres it with bars when the output is not a multiple) */
static int32_t view_dbg[6];

/* The frame of a logical size lw x lh: its scale (pixels per logical unit) and its size in pixels, for a chosen
 * number of lines (the Display resolution setting; 0: none chosen). *fit says the host's preference sized it.
 * Reads the app and the host's preference and writes nothing else: the settings page asks it for the sizes of
 * values that are not in use (cw__display_size_for) while the frame's jobs read the platform's own. */
static float frame_for(int lines, int lw, int lh, int *w, int *h, bool *fit_out) {
  const cw_platform *p = &cw__plat;
  float s = p->app.render_scale;
#if !CW_CART
  const char *env = getenv("CW_RENDER_SCALE");
  if (env && *env) s = strtof(env, NULL);
#endif
  /* auto with a host preference (a cart, cw_app_desc.render_scale): the
   * largest scale whose frame fits the preferred size, so the host's 540, 720
   * or 1080 lines are the frame's lines for a game of the host's aspect, and a
   * game of another aspect fits inside it (16:9 in a 640x480 preference is
   * 640x360; under a fit mode the logical size took the host's aspect and
   * the frame IS the preference) and never declares a frame larger than the
   * host asked for */
  bool fit = !(s > 0) && (p->host_pref_w > 0 || p->host_pref_h > 0);
  /* the player's Display resolution (cartwheel/quality.h): that many lines whatever the host prefers or the app's
   * scale says, the width from the logical size's aspect (the host's under a fit mode, else the design's) */
  bool chosen = lines > 0 && cw__display_offered();
  if (chosen) {
    fit = false;
    s = (float)lines / (float)lh;
  } else if (fit) {
    float sw = p->host_pref_w > 0 ? (float)p->host_pref_w / (float)lw : 1e9f;
    float sh = p->host_pref_h > 0 ? (float)p->host_pref_h / (float)lh : 1e9f;
    s = CW_MIN(sw, sh);
  }
  if (!(s > 0)) s = lh < 1080 ? 1080.0f / (float)lh : 1.0f;
#if defined(__ANDROID__) || (defined(__APPLE__) && defined(SDL_VIDEO_DRIVER_UIKIT))
  s = 1; /* a phone's window is the screen: its density is the scale */
#endif
  if (s > 8 && !chosen) s = 8; /* a chosen Display resolution is its lines whatever the design size */
  int pw = CW_MAX(1, (int)lroundf((float)lw * s)), ph = CW_MAX(1, (int)lroundf((float)lh * s));
  if (chosen) {
    /* never a frame the GPU cannot hold in one texture (2160 lines of a 21:9 picture are 5040 across, past a
     * device whose limit is 4096): the largest of that shape which fits */
    int max = cw__display_max_side();
    if (max > 0 && (pw > max || ph > max)) {
      s *= CW_MIN((float)max / (float)pw, (float)max / (float)ph);
      pw = CW_CLAMP((int)floorf((float)lw * s), 1, max);
      ph = CW_CLAMP((int)floorf((float)lh * s), 1, max);
    }
    pw -= pw & 1 && pw > 1; /* an even width, as every standard size has (odd from a rounded aspect only) */
  }
  if (fit) { /* rounding never takes a side past the preference */
    if (p->host_pref_w > 0) pw = CW_MIN(pw, p->host_pref_w);
    if (p->host_pref_h > 0) ph = CW_MIN(ph, p->host_pref_h);
  }
  *w = pw, *h = ph;
  if (fit_out) *fit_out = fit;
  return s;
}

void cw__resolve_scale(void) {
  cw_platform *p = &cw__plat;
  /* the logical size: the design size, or under cw_app_desc.fit the host
   * preference's aspect within the app's bounds */
  cw_fit_logical_size(&p->app, p->host_pref_w, p->host_pref_h, &p->fit_w, &p->fit_h);
  const int lw = p->fit_w, lh = p->fit_h;
  bool fit = false;
  float s = frame_for(p->display_lines, lw, lh, &p->px_w, &p->px_h, &fit);
  p->scale = s;
  p->scale_pts = s;
  p->dpi = 1;
  /* pixel_scale and crisp UI (cw_app_desc.pixel_scale, ui_min_lines) */
  int n = p->app.pixel_scale, floor_lines = p->app.ui_min_lines;
#if !CW_CART
  const char *pe = getenv("CW_PIXEL_SCALE"), *ue = getenv("CW_UI_MIN_LINES");
  if (pe && *pe) n = atoi(pe);
  if (ue && *ue) {
    floor_lines = atoi(ue);
    p->crisp_ui = floor_lines > 0;
  }
#endif
  p->pixel_n = CW_CLAMP(n, 1, 16);
  p->ui_floor = CW_CLAMP(floor_lines, 0, 4320);
  if (!p->ui_floor) p->crisp_ui = false;
  /* A cart whose host gave a size hands the host the low frame (the host
   * scales it: RetroArch's Integer Scale), made a whole multiple k of the
   * scene only to reach the crisp-UI floor; fixed for the run (a libretro
   * frontend sizes its video once). Everywhere else the output keeps its
   * size and the scene renders at 1/N of it (set_window_px). */
  p->pixel_host = fit && (p->pixel_n > 1 || p->ui_floor > 0);
  if (p->pixel_host) {
    int sw = CW_MAX(1, p->px_w / p->pixel_n), sh = CW_MAX(1, p->px_h / p->pixel_n);
    int k = p->ui_floor > 0 && sh < p->ui_floor ? (p->ui_floor + sh - 1) / sh : 1;
    p->k = k;
    p->px_w = sw * k;
    p->px_h = sh * k;
    p->scale = (float)p->px_h / (float)lh;
    p->scale_pts = p->scale;
  }
}

/* cw_app_desc.fit: the logical size for a screen of sw x sh. Pure (no
 * platform state): cw__resolve_scale sizes the run with it, tests and tools
 * ask it directly. */
void cw_fit_logical_size(const cw_app_desc *a, int sw, int sh, int *w, int *h) {
  int dw = a->width > 0 ? a->width : 1280, dh = a->height > 0 ? a->height : 720;
  *w = dw;
  *h = dh;
  if (a->fit == CW_FIT_LETTERBOX || sw <= 0 || sh <= 0) return;
  float lo = a->aspect_min > 0 ? a->aspect_min : 4.0f / 3.0f;
  float hi = a->aspect_max > 0 ? a->aspect_max : 2.4f; /* 2560x1080, 3440x1440: the "21:9" screens */
  if (hi < lo) {
    float t = lo;
    lo = hi;
    hi = t;
  }
  float aspect = CW_CLAMP((float)sw / (float)sh, lo, hi);
  if (a->fit == CW_FIT_HEIGHT) *w = CW_MAX(1, (int)lroundf((float)dh * aspect));
  else *h = CW_MAX(1, (int)lroundf((float)dw / aspect));
}

/* the scene and the picture for an output of w x h (cw_app_desc.pixel_scale) */
static void pixel_layout(int w, int h) {
  cw_platform *p = &cw__plat;
  if (p->pixel_host) { /* k fixed at resolve: the output is the picture */
    p->scene_w = CW_MAX(1, w / p->k);
    p->scene_h = CW_MAX(1, h / p->k);
  } else {
    p->k = p->pixel_n;
    p->scene_w = CW_MAX(1, w / p->k);
    p->scene_h = CW_MAX(1, h / p->k);
  }
  p->view_w = p->scene_w * p->k;
  p->view_h = p->scene_h * p->k;
  p->view_x = (w - p->view_w) / 2;
  p->view_y = (h - p->view_h) / 2;
  /* the render resolution setting (cartwheel/quality.h): with no pixel
   * scale, the scene renders at a share of the output and is scaled up with
   * a filter into all of it; the UI draws at the output's resolution */
  p->upscale = p->k == 1 && p->res_scale > 0 && p->res_scale < 0.999f;
  if (p->upscale) {
    p->scene_w = CW_MAX(1, (int)lroundf((float)w * p->res_scale));
    p->scene_h = CW_MAX(1, (int)lroundf((float)h * p->res_scale));
    p->view_w = w;
    p->view_h = h;
    p->view_x = p->view_y = 0;
  }
}

/* ── the Display resolution setting (cartwheel/quality.h) ─────────────
 *
 * A cart's output is its own to size (wasmcart SPEC.md "Resolution changes"): the host's preferred size is where
 * it starts, and the player's choice of lines replaces it. Natively the window (or the screen, fullscreen) is the
 * output, so nothing is offered; nor in a deterministic run (its size is fixed), nor for an app whose picture is a
 * fixed pixel size the host scales (pixel_scale, ui_min_lines). */
/* CW_TEST_DISPLAY (tests/quality-unit.mjs natively, where it is read at init; tests/display-resolution.mjs in a
 * cart, a gate switch its host delivers at frame 2): 1 = offer the setting natively as a cart does, the window
 * standing in for the cart's frame; stuck = offer it and never resize (the engine before the setting: the output
 * stays the host's size whatever the player picks), the gates' control; grow = a GL host is only checked for a frame
 * too small (the check of v0.129.0), the control of the smaller-size check */
static int display_test(void) {
#if CW_CART
  const char *e = cw_test_env("CW_TEST_DISPLAY");
#else
  const char *e = getenv("CW_TEST_DISPLAY");
#endif
  return !e || !*e ? 0 : !strcmp(e, "stuck") ? 2 : !strcmp(e, "grow") ? 3 : atoi(e) > 0;
}
/* the host did not follow a size change (display_verify): nothing is offered for the rest of the run */
static bool display_refused;
static bool display_pending;                   /* a size change waits for the frame's end */
static int display_verify_w, display_verify_h; /* a size change the next frame checks the host followed (0: none) */
bool cw__display_offered(void) {
  cw_platform *p = &cw__plat;
#if !CW_CART
  if (!display_test()) return false;
#endif
  if (display_refused) return false;
  return !p->deterministic_run && p->app.pixel_scale <= 1 && p->app.ui_min_lines <= 0;
}
/* The largest side of a frame this GPU holds in one 2D texture, 0 before the device exists (WebGPU: the device's
 * maxTextureDimension2D; GL: GL_MAX_TEXTURE_SIZE, read once). */
int cw__display_max_side(void) {
  static int gl_max;
  if (!cw__plat.window) return 0;
  if (cw_gpu_backend() == CW_GPU_WEBGPU) return cw__display_wgpu_max_side();
  if (!gl_max) {
    GLint v = 0;
    glGetIntegerv(GL_MAX_TEXTURE_SIZE, &v);
    gl_max = v > 0 ? (int)v : 4096;
  }
  return gl_max;
}
/* the output a number of lines gives (0: the host's preferred size, as the run would start), for the setting's
 * label and the page's question. Computed aside: the platform's own size is not touched. */
void cw__display_size_for(int lines, int *w, int *h);
void cw__display_size_for(int lines, int *w, int *h) {
  const cw_platform *p = &cw__plat;
  int lw = p->fit_w > 0 ? p->fit_w : p->app.width, lh = p->fit_h > 0 ? p->fit_h : p->app.height;
  frame_for(lines, CW_MAX(1, lw), CW_MAX(1, lh), w, h, NULL);
}
/* cw.display: the lines chosen (0: the host's size), and 1 once a host refused a size change */
static int32_t display_dbg[2];
void (*cw__display_refused_hook)(int lines);   /* quality.c: the setting is back on the lines the host's frame has */
/* the lines the host's frame is known to have: the run's first, then each change the host followed */
static int display_good_lines;
void cw__display_lines_apply(int lines) {
  cw_platform *p = &cw__plat;
  if (lines < 0) lines = 0;
  if (lines == p->display_lines) return;
  if (display_test() == 2) return; /* the control */
  p->display_lines = lines;
  display_dbg[0] = lines;
  /* before the window exists (a saved choice restored in init runs after it; this is a tool or a test setting it
   * early) the first resolve takes it; after, the size changes between two frames (cw__display_apply_pending) */
  if (p->window) display_pending = true;
  else {
    display_good_lines = lines; /* the frame the host makes at load */
    if (p->scale > 0) cw__resolve_scale();
  }
}
static void set_window_px(int w, int h);
/* The size the next frame will have: the output's, or the one a pending Display resolution change gives. A cart
 * writes it into wc_info_t at the end of wc_render (cart.c), so the host has resized the frame it hands the cart
 * (its GL redirect framebuffer, its canvas) before the frame that draws at it. Nothing of the platform changes
 * here: jobs still running for the frame just drawn read the size it was drawn at. */
void cw__display_next_size(int *w, int *h) {
  const cw_platform *p = &cw__plat;
  *w = p->px_w, *h = p->px_h;
  if (display_pending && p->window) cw__display_size_for(p->display_lines, w, h);
}

/* The start of a frame, where a resized native window is taken up too: the output takes the size the setting now
 * gives (the host adopted it after the last wc_render). The logical size stays; the scale changes with it, so the
 * app sees a CW_EVENT_RESIZE of the same logical size and every target sized from the output follows. */
bool cw__display_apply_pending(void) {
  cw_platform *p = &cw__plat;
  if (!display_pending) return false;
  display_pending = false;
  int ow = p->px_w, oh = p->px_h;
  cw__resolve_scale();
  if (!p->window || (p->px_w == ow && p->px_h == oh)) return false;
  SDL_SetWindowSize(p->window, p->px_w, p->px_h);
  set_window_px(p->px_w, p->px_h);
  cw_event e = { .type = CW_EVENT_RESIZE };
  e.size.w = p->win_w;
  e.size.h = p->win_h;
  emit(&e);
  cw_info("display: %dx%d", p->px_w, p->px_h);
  display_verify_w = p->px_w, display_verify_h = p->px_h;
  return true;
}

#if CW_CART
/* GL: does the default framebuffer hold the pixel (x, y)? The pixel is cleared through the scissor to a known colour
 * and read back, twice with two colours; a framebuffer that ends before it leaves the read untouched (WebGL) or
 * undefined (never both colours in turn). The scissor, the colour mask and the framebuffer binding are read first
 * and put back (the 2D renderer and three.c keep both across frames); the clear colour is every clear's own. */
#ifndef GL_SCISSOR_BOX
#define GL_SCISSOR_BOX 0x0C10
#endif
#ifndef GL_COLOR_WRITEMASK
#define GL_COLOR_WRITEMASK 0x0C23
#endif
#ifndef GL_FRAMEBUFFER_BINDING
#define GL_FRAMEBUFFER_BINDING 0x8CA6
#endif
static bool gl_pixel_holds(int x, int y) {
  static const unsigned char probe[2][3] = { { 51, 102, 204 }, { 204, 51, 102 } };
  glScissor(x, y, 1, 1);
  bool ok = true;
  for (int i = 0; i < 2 && ok; i++) {
    unsigned char px[4] = { 0, 0, 0, 0 };
    glClearColor((float)probe[i][0] / 255.0f, (float)probe[i][1] / 255.0f, (float)probe[i][2] / 255.0f, 1);
    glClear(GL_COLOR_BUFFER_BIT);
    glReadPixels(x, y, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, px);
    for (int c = 0; c < 3; c++) ok = ok && abs((int)px[c] - (int)probe[i][c]) <= 2;
  }
  return ok;
}
/* GL: is the default framebuffer a w x h frame? Its far corner must be there (a host that kept a smaller frame would
 * show a cropped corner of a larger picture), and the pixels just past its right and top edges must not (a host that
 * kept a larger frame would show a smaller picture in its corner, the rest of it stale). */
static bool gl_frame_is(int w, int h) {
  GLint scissor[4] = { 0 }, box[4] = { 0 }, mask[4] = { 1, 1, 1, 1 }, fb[4] = { 0 };
  glGetIntegerv(GL_SCISSOR_TEST, scissor);
  glGetIntegerv(GL_SCISSOR_BOX, box);
  glGetIntegerv(GL_COLOR_WRITEMASK, mask);
  glGetIntegerv(GL_FRAMEBUFFER_BINDING, fb);
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  glEnable(GL_SCISSOR_TEST);
  glColorMask(1, 1, 1, 1);
  bool ok = gl_pixel_holds(w - 1, h - 1);
  /* CW_TEST_DISPLAY=grow (tests/display-resolution.mjs control): the far corner alone, as v0.129.0 checked */
  if (ok && display_test() != 3) ok = !gl_pixel_holds(w, h - 1) && !gl_pixel_holds(w - 1, h);
  glScissor(0, 0, w, h);
  glClearColor(0, 0, 0, 1);
  glClear(GL_COLOR_BUFFER_BIT);
  glScissor(box[0], box[1], box[2], box[3]);
  if (!scissor[0]) glDisable(GL_SCISSOR_TEST);
  glColorMask(mask[0] != 0, mask[1] != 0, mask[2] != 0, mask[3] != 0);
  glBindFramebuffer(GL_FRAMEBUFFER, (GLuint)fb[0]);
  return ok;
}
#endif

/* The first frame after a size change, before anything draws: a GL host that did not give the cart a frame of the
 * new size (a host from before wasmcart's GPU resize: its redirect framebuffer keeps its first size, and the
 * picture would be a cropped corner of a larger frame, or a smaller frame in the corner of the old one) is found
 * out, the output goes back to the size the host's frame has (the one before the change), and the setting is no
 * longer offered on this run. A WebGPU cart configures its own surface, so its frame always has the size. */
static void display_verify(void) {
  if (!display_verify_w) return;
  int w = display_verify_w, h = display_verify_h;
  display_verify_w = display_verify_h = 0;
  cw_platform *p = &cw__plat;
  (void)w, (void)h;
#if CW_CART
  if (cw_gpu_backend() != CW_GPU_WEBGPU && p->window && w == p->px_w && h == p->px_h && !gl_frame_is(w, h)) {
    display_refused = true;
    p->display_lines = display_good_lines;
    display_dbg[0] = display_good_lines, display_dbg[1] = 1;
    cw__resolve_scale();
    SDL_SetWindowSize(p->window, p->px_w, p->px_h);
    set_window_px(p->px_w, p->px_h);
    cw_event e = { .type = CW_EVENT_RESIZE };
    e.size.w = p->win_w;
    e.size.h = p->win_h;
    emit(&e);
    cw_warn("display: this host kept a %dx%d frame when the game asked for %dx%d (wasmcart SPEC.md \"Resolution changes\", "
            "GPU carts); Display resolution is not offered on it", p->px_w, p->px_h, w, h);
    if (cw__display_refused_hook) cw__display_refused_hook(display_good_lines);
    return;
  }
#endif
  display_good_lines = p->display_lines;
}

static bool render_scale_pending;
void cw__render_scale_apply(float s) {
  cw_platform *p = &cw__plat;
  if (s == p->res_scale) return;
  p->res_scale = s;
  /* Graphics settings may change after this frame's scene target was
   * acquired. Keep its dimensions stable until the next frame begins. */
  render_scale_pending = true;
}

/* the SDL window's size changed (or is first known), w x h in window points:
 * the output is its drawable, in pixels (a HiDPI display, macOS retina, has
 * dpi pixels per point: the scene, the view rect and the upscale are sized in
 * pixels or they fill a corner of the window); logical = pixels / scale */
static void set_window_px(int w, int h) {
  cw_platform *p = &cw__plat;
  int pw = w, ph = h;
  if (p->window) {
    if (cw_gpu_backend() == CW_GPU_WEBGPU) SDL_GetWindowSizeInPixels(p->window, &pw, &ph);
    else SDL_GL_GetDrawableSize(p->window, &pw, &ph);
    if (pw <= 0 || ph <= 0) pw = w, ph = h;
  }
  if (!(p->scale_pts > 0)) p->scale_pts = p->scale;
  p->dpi = w > 0 && h > 0 ? (float)ph / (float)h : 1.0f;
  p->scale = p->scale_pts * p->dpi;
  p->px_w = pw;
  p->px_h = ph;
  pixel_layout(pw, ph);
  /* logical = the picture's pixels / scale (the whole output unless pixel_scale left bars) */
  p->win_w = CW_MAX(1, (int)lroundf((float)p->view_w / p->scale));
  p->win_h = CW_MAX(1, (int)lroundf((float)p->view_h / p->scale));
  view_dbg[0] = p->win_w;
  view_dbg[1] = p->win_h;
  view_dbg[2] = p->view_w;
  view_dbg[3] = p->view_h;
  view_dbg[4] = p->view_x;
  view_dbg[5] = p->view_y;
}

bool cw__sdl_init(void) {
  cw_platform *p = &cw__plat;
  if (!(p->scale > 0)) cw__resolve_scale();
#if defined(__ANDROID__) || (defined(__APPLE__) && defined(SDL_VIDEO_DRIVER_UIKIT))
  touch_primary_hint = true;
#endif
#if !CW_CART
  if (getenv("CW_TOUCH_PRIMARY")) touch_primary_hint = atoi(getenv("CW_TOUCH_PRIMARY")) != 0;
#endif
  cw_debug_field("cw.loading", loading, CW_DBG_I32, 3);
  cw_debug_field("cw.view", view_dbg, CW_DBG_I32, 6);
  cw_debug_field("cw.display", display_dbg, CW_DBG_I32, 2);
  cw__quality_init(); /* cartwheel/quality.h: High and fixed in a deterministic run */
  cw_debug_command("warmup_spread", "warmup_spread [1|0]: one warm-up step per frame (cw_app_desc.warmup)", cmd_warmup_spread);
  cw_debug_command("test_run", "test_run: warmup_spread 0 and quality lock, for a test host with a real clock", cmd_test_run);
#if !CW_CART
  /* CW_WARMUP_SPREAD=1 or 0 decides; otherwise spread unless it is a test run.
   * A game the editor launches gets 0: the editor steps it tick by tick from
   * a paused start, so its first frames must be playable (src/remote/native.c) */
  const char *spread_env = getenv("CW_WARMUP_SPREAD");
  warmup_spread = spread_env && *spread_env ? atoi(spread_env) != 0 : !getenv("CW_FRAMES");
#else
  warmup_spread = !p->deterministic_run;
#endif
  cw_debug_command("crisp_ui", "crisp_ui [1|0]: the UI at the picture's resolution (cw_app_desc.ui_min_lines; a no-op unless the app offers it)", cmd_crisp_ui);
  cw_debug_command("touch_primary", "touch_primary [1|0]: the device is touch-first (cw_platform_touch_primary)", cmd_touch_primary);
  if (p->simulation) {
    /* Linux timeline checkpoints require a single thread, including SDL. */
    if (SDL_Init(SDL_INIT_EVENTS | (getenv("CW_TIMELINE") ? 0 : SDL_INIT_TIMER)) != 0) {
      cw_error("simulation SDL_Init: %s", SDL_GetError());
      return false;
    }
    set_window_px(p->px_w, p->px_h);
    warmup_spread = false;
    goto register_debug;
  }
  bool wgpu = cw_gpu_backend() == CW_GPU_WEBGPU;
#if !CW_CART && defined(__APPLE__)
#define CW_WGPU_WINDOW_FLAGS SDL_WINDOW_METAL
#else
#define CW_WGPU_WINDOW_FLAGS 0
#endif
  if (!wgpu) SDL_SetHint(SDL_HINT_OPENGL_ES_DRIVER, "1");
#if defined(__ANDROID__) || (defined(__APPLE__) && defined(SDL_VIDEO_DRIVER_UIKIT))
  /* a resizable window would make SDL request any orientation (overriding
   * the manifest / Info.plist): keep the game's own aspect */
  SDL_SetHint(SDL_HINT_ORIENTATIONS, p->app.width >= p->app.height ? "LandscapeLeft LandscapeRight" : "Portrait PortraitUpsideDown");
#endif
#if !CW_CART && !defined(_WIN32)
  /* A test run (CW_FRAMES) never opens a window on the desktop: SDL's offscreen
   * driver gives it a virtual window (GL: EGL surfaceless; WebGPU: no surface
   * at all, see gpu.c). Hundreds of short-lived X11 windows per suite went
   * through the user's Xwayland, which aborted once mid-suite (2026-10-06).
   * CW_TEST_WINDOW=1 or an explicit SDL_VIDEODRIVER keeps a real window. */
  if (getenv("CW_FRAMES") && !getenv("SDL_VIDEODRIVER") && !(getenv("CW_TEST_WINDOW") && atoi(getenv("CW_TEST_WINDOW"))))
    setenv("SDL_VIDEODRIVER", "offscreen", 1);
#endif
  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_EVENTS | SDL_INIT_GAMECONTROLLER | SDL_INIT_AUDIO) != 0) {
    cw_error("SDL_Init: %s", SDL_GetError());
    return false;
  }
  bool no_msaa = false;
  for (;;) { /* another pass when WebGPU falls back to GL, or GL to no multisampling */
    if (!wgpu) {
#if !CW_CART && defined(__APPLE__) && !defined(SDL_VIDEO_DRIVER_UIKIT)
      /* macOS: GLES is ANGLE (Metal), linked through @rpath. SDL opens
       * libGLESv2 / libEGL by leaf name, which dyld does not look up through
       * the app's rpath: give it the files beside the libGLESv2 this process
       * linked (Contents/Frameworks in a bundle) */
      Dl_info di;
      if (!getenv("SDL_VIDEO_EGL_DRIVER") && dladdr((const void *)glGetString, &di) && di.dli_fname) {
        char dir[1024], path[1100];
        snprintf(dir, sizeof dir, "%s", di.dli_fname);
        char *slash = strrchr(dir, '/');
        if (slash) {
          *slash = 0;
          snprintf(path, sizeof path, "%s/libGLESv2.dylib", dir);
          setenv("SDL_VIDEO_GL_DRIVER", path, 0);
          snprintf(path, sizeof path, "%s/libEGL.dylib", dir);
          setenv("SDL_VIDEO_EGL_DRIVER", path, 0);
        }
      }
#endif
      SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
      SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
      SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
      SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 24);
      SDL_GL_SetAttribute(SDL_GL_STENCIL_SIZE, 8);
      if (p->app.msaa > 0 && !no_msaa) {
        SDL_GL_SetAttribute(SDL_GL_MULTISAMPLEBUFFERS, 1);
        SDL_GL_SetAttribute(SDL_GL_MULTISAMPLESAMPLES, p->app.msaa);
      }
    }
    /* WebGPU: no GL context (a dual cart's host traps every gl import); on
     * macOS a Metal view for Dawn's surface */
    /* (a test run's offscreen window has no Metal view, nor needs one: WebGPU
     * draws into a texture there) */
    const char *vdrv = SDL_GetCurrentVideoDriver();
    bool offscreen = vdrv && !strcmp(vdrv, "offscreen");
    Uint32 wflags = SDL_WINDOW_ALLOW_HIGHDPI | SDL_WINDOW_RESIZABLE | (wgpu ? (offscreen ? 0 : CW_WGPU_WINDOW_FLAGS) : SDL_WINDOW_OPENGL);
    /* WebGPU: no graphics API of SDL's own on the window (on macOS SDL would
     * otherwise give a flagless window GL, and load the GLES library) */
    SDL_SetHint(SDL_HINT_VIDEO_EXTERNAL_CONTEXT, wgpu ? "1" : "0");
#if !CW_CART
    { /* a desktop window larger than the display: lower the scale to fit (the
       * logical size stays), never below 1 */
      const char *drv = SDL_GetCurrentVideoDriver();
      SDL_Rect r;
      if (p->scale > 1 && drv && strcmp(drv, "offscreen") != 0 && SDL_GetDisplayUsableBounds(0, &r) == 0 && r.w > 0 && r.h > 0) {
        float f = CW_MIN((float)r.w / (float)p->px_w, (float)(r.h - 40) / (float)p->px_h); /* room for a title bar */
        if (f < 1) {
          p->scale = CW_MAX(1.0f, p->scale * f);
          p->scale_pts = p->scale;
          p->px_w = (int)lroundf((float)p->fit_w * p->scale);
          p->px_h = (int)lroundf((float)p->fit_h * p->scale);
        }
      }
    }
#endif
    p->window = SDL_CreateWindow(p->app.title ? p->app.title : "cartwheel", SDL_WINDOWPOS_CENTERED,
                                 SDL_WINDOWPOS_CENTERED, p->px_w, p->px_h, wflags);
    if (!p->window && !wgpu && p->app.msaa > 0 && !no_msaa) {
      /* a multisampled window surface the GLES driver cannot make (ANGLE
       * on some Macs): the same window without multisampling */
      cw_warn("SDL_CreateWindow with %dx MSAA: %s; trying without multisampling", p->app.msaa, SDL_GetError());
      SDL_GL_SetAttribute(SDL_GL_MULTISAMPLEBUFFERS, 0);
      SDL_GL_SetAttribute(SDL_GL_MULTISAMPLESAMPLES, 0);
      no_msaa = true;
      continue;
    }
    if (!p->window) {
      cw_error("SDL_CreateWindow: %s", SDL_GetError());
      return false;
    }
    if (wgpu) {
      if (cw__wgpu_init()) break;
      /* WebGPU the run picked itself and could not start (no adapter, no
       * surface): a new window, on GL */
      if (!cw__gpu_fallback_to_gl()) return false;
      SDL_DestroyWindow(p->window);
      p->window = NULL;
      wgpu = false;
      SDL_SetHint(SDL_HINT_OPENGL_ES_DRIVER, "1");
      continue;
    } else {
      p->gl = SDL_GL_CreateContext(p->window);
      if (!p->gl) {
        cw_error("SDL_GL_CreateContext (GLES 3.0): %s", SDL_GetError());
        return false;
      }
      SDL_GL_MakeCurrent(p->window, p->gl);
      SDL_GL_SetSwapInterval(p->app.vsync_off ? 0 : 1);
      cw_log(CW_LOG_INFO, "GL: %s | %s | %s", (const char *)glGetString(GL_VERSION), (const char *)glGetString(GL_RENDERER),
             (const char *)glGetString(GL_SHADING_LANGUAGE_VERSION));
    }
    break;
  }
  {
    int w, h;
    SDL_GetWindowSize(p->window, &w, &h);
    set_window_px(w, h);
  }
  for (int i = 0; i < SDL_NumJoysticks(); i++) open_pad(i);
register_debug:
  if (p->app.debug || cw__debug_remote_requested()) { /* the platform's own state, readable by name */
    cw__debug_channel_init();
    cw_debug_field("cw.frame", &p->frame, CW_DBG_U32, 1);
    cw_debug_field("cw.tick", &p->tick, CW_DBG_U32, 1);
    cw_debug_field("cw.frame_dt", &p->frame_dt, CW_DBG_F64, 1);
    /* every pad the platform delivers (cw_pad_state, after the input script) */
    static const char *const names[CW_MAX_PADS][3] = {
      { "cw.pad0.buttons", "cw.pad0.axes", "cw.pad0.connected" }, { "cw.pad1.buttons", "cw.pad1.axes", "cw.pad1.connected" },
      { "cw.pad2.buttons", "cw.pad2.axes", "cw.pad2.connected" }, { "cw.pad3.buttons", "cw.pad3.axes", "cw.pad3.connected" } };
    for (int i = 0; i < CW_MAX_PADS; i++) {
      cw_debug_u32(names[i][0], &p->input.pads[i].buttons);
      cw_debug_f32_array(names[i][1], p->input.pads[i].axes, CW_AXIS_COUNT);
      cw_debug_field(names[i][2], &p->input.pads[i].connected, CW_DBG_U8, 1);
    }
    cw_debug_field("cw.vibrate", vibrate_req, CW_DBG_U32, 2);
    cw_debug_field("cw.rumble", cw__rumble_req, CW_DBG_U32, 5);
    cw_debug_field("cw.simulation", &p->simulation, CW_DBG_U8, 1);
    if (!p->simulation) cw__gpu_debug_register();
  }
  return true;
}

static int mouse_button_index(Uint8 b) {
  return b == SDL_BUTTON_LEFT ? 0 : b == SDL_BUTTON_RIGHT ? 1 : b == SDL_BUTTON_MIDDLE ? 2 : -1;
}

void cw__sdl_poll(void) {
  cw_platform *p = &cw__plat;
  cw_raw_input *in = &p->input;
  in->wheel_x = in->wheel_y = 0;
  /* "went down since the last frame" bits: a press released inside this
   * event batch still reaches the input module */
  memset(in->keys_pressed, 0, sizeof in->keys_pressed);
  in->mouse_pressed = 0;
  for (int i = 0; i < CW_MAX_TOUCHES; i++) in->touches[i].tapped = false;
  uint32_t pad_pressed[CW_MAX_PADS] = { 0 };
  SDL_Event ev;
  while (SDL_PollEvent(&ev)) {
    cw_event e = { 0 };
    switch (ev.type) {
    case SDL_QUIT:
      p->quit = true;
      e.type = CW_EVENT_QUIT;
      break;
    case SDL_WINDOWEVENT:
      if (ev.window.event == SDL_WINDOWEVENT_SIZE_CHANGED) {
        set_window_px(ev.window.data1, ev.window.data2);
        e.type = CW_EVENT_RESIZE;
        e.size.w = p->win_w;
        e.size.h = p->win_h;
      } else if (ev.window.event == SDL_WINDOWEVENT_FOCUS_GAINED || ev.window.event == SDL_WINDOWEVENT_FOCUS_LOST) {
        e.type = CW_EVENT_FOCUS;
        e.focus.gained = ev.window.event == SDL_WINDOWEVENT_FOCUS_GAINED;
      }
      break;
    case SDL_KEYDOWN:
    case SDL_KEYUP:
      e.type = ev.type == SDL_KEYDOWN ? CW_EVENT_KEY_DOWN : CW_EVENT_KEY_UP;
      e.key.scancode = ev.key.keysym.scancode;
      e.key.repeat = ev.key.repeat != 0;
      if (e.key.scancode >= 0 && e.key.scancode < CW_KEY_COUNT) {
        in->keys[e.key.scancode] = ev.type == SDL_KEYDOWN;
        if (ev.type == SDL_KEYDOWN && !e.key.repeat) in->keys_pressed[e.key.scancode] = 1;
      }
      break;
    case SDL_TEXTINPUT:
      e.type = CW_EVENT_TEXT;
      SDL_strlcpy(e.text.utf8, ev.text.text, sizeof e.text.utf8);
      break;
    case SDL_MOUSEMOTION:
      if (ev.motion.which == SDL_TOUCH_MOUSEID) break;
      in->mouse_present = true;
      in->mouse_x = ((float)ev.motion.x * p->dpi - (float)p->view_x) / p->scale; /* window points -> pixels -> logical (the picture's origin) */
      in->mouse_y = ((float)ev.motion.y * p->dpi - (float)p->view_y) / p->scale;
      e.type = CW_EVENT_MOUSE_MOVE;
      e.mouse.x = in->mouse_x;
      e.mouse.y = in->mouse_y;
      break;
    case SDL_MOUSEBUTTONDOWN:
    case SDL_MOUSEBUTTONUP: {
      if (ev.button.which == SDL_TOUCH_MOUSEID) break;
      int b = mouse_button_index(ev.button.button);
      if (b < 0) break;
      in->mouse_present = true;
      if (ev.type == SDL_MOUSEBUTTONDOWN) {
        in->mouse_buttons |= 1u << b;
        in->mouse_pressed |= 1u << b;
      } else {
        in->mouse_buttons &= ~(1u << b);
      }
      e.type = ev.type == SDL_MOUSEBUTTONDOWN ? CW_EVENT_MOUSE_DOWN : CW_EVENT_MOUSE_UP;
      e.mouse.button = b;
      e.mouse.x = ((float)ev.button.x * p->dpi - (float)p->view_x) / p->scale;
      e.mouse.y = ((float)ev.button.y * p->dpi - (float)p->view_y) / p->scale;
      break;
    }
    case SDL_MOUSEWHEEL:
      in->wheel_x += ev.wheel.preciseX;
      in->wheel_y += ev.wheel.preciseY;
      e.type = CW_EVENT_WHEEL;
      e.wheel.x = ev.wheel.preciseX;
      e.wheel.y = ev.wheel.preciseY;
      break;
    case SDL_FINGERDOWN:
    case SDL_FINGERMOTION:
    case SDL_FINGERUP: {
      int slot = (int)(ev.tfinger.fingerId % CW_MAX_TOUCHES);
      if (slot < 0) slot = -slot;
      in->touches[slot].active = ev.type != SDL_FINGERUP;
      if (ev.type == SDL_FINGERDOWN) in->touches[slot].tapped = true;
      /* SDL normalizes by (size - 1) (X11, wasmcart-sdl2); snapping to 1/8
       * window pixel removes the float round trip so every host reports the
       * same point, then window pixels -> logical */
      in->touches[slot].x = (roundf(ev.tfinger.x * (float)(p->px_w - 1) * 8.0f) / 8.0f - (float)p->view_x) / p->scale;
      in->touches[slot].y = (roundf(ev.tfinger.y * (float)(p->px_h - 1) * 8.0f) / 8.0f - (float)p->view_y) / p->scale;
      break;
    }
    case SDL_CONTROLLERBUTTONDOWN: {
      int slot = pad_slot_of(ev.cbutton.which);
      if (slot >= 0 && ev.cbutton.button < CW_PAD_BUTTON_COUNT) pad_pressed[slot] |= 1u << ev.cbutton.button;
      break;
    }
    case SDL_CONTROLLERDEVICEADDED:
      open_pad(ev.cdevice.which);
      break;
    case SDL_CONTROLLERDEVICEREMOVED: {
      int slot = pad_slot_of(ev.cdevice.which);
      if (slot >= 0) {
        SDL_GameControllerClose(p->pads[slot]);
        p->pads[slot] = NULL;
        e.type = CW_EVENT_PAD_REMOVED;
        e.pad.index = slot;
      }
      break;
    }
    default:
      break;
    }
    if (e.type != CW_EVENT_NONE) emit(&e);
  }
  /* a button is pressed on the frame its press event arrives, or the frame it reads down after reading up (a pad
   * that connects with a button already down, as a host that plugs a pad and presses on one frame does: the press
   * event came before the pad was opened, so it had no slot, or never came at all) */
  static uint32_t pad_held[CW_MAX_PADS];
  for (int i = 0; i < CW_MAX_PADS; i++) {
    cw_pad_state *ps = &in->pads[i];
    SDL_GameController *gc = p->pads[i];
    memset(ps, 0, sizeof *ps);
    if (!gc) {
      pad_held[i] = 0;
      continue;
    }
    ps->connected = true;
    for (int b = 0; b < CW_PAD_BUTTON_COUNT; b++)
      if (SDL_GameControllerGetButton(gc, (SDL_GameControllerButton)b)) ps->buttons |= 1u << b;
    ps->pressed = pad_pressed[i] | (ps->buttons & ~pad_held[i]);
    pad_held[i] = ps->buttons;
    for (int a = 0; a < CW_AXIS_COUNT; a++) {
      float v = SDL_GameControllerGetAxis(gc, (SDL_GameControllerAxis)a) / 32767.0f;
      ps->axes[a] = v < -1 ? -1 : v;
    }
  }
#if !CW_CART
  cw__input_script_apply(in, p->frame);
#endif
#if CW_CART
  extern void cw__cart_pad_extras(cw_raw_input *in);
  cw__cart_pad_extras(in);
#endif
  /* text that arrived outside SDL (cart wc_on_text, the native input script) */
  for (int i = 0; i < pending_text_n; i++) {
    cw_event e = { .type = CW_EVENT_TEXT };
    SDL_strlcpy(e.text.utf8, pending_text[i], sizeof e.text.utf8);
    emit(&e);
  }
  pending_text_n = 0;
  note_pad_use(in);
  touch_pointer(in);
  if (raw_filter) raw_filter(in, p->frame, raw_filter_user);
}

void cw_set_raw_input_filter(cw_raw_input_filter fn, void *user) {
  raw_filter = fn;
  raw_filter_user = user;
}

/* the debugger's pause: steps left, and the wall time spent paused (taken
 * out of cw_time() so the game's clock stops with its simulation) */
static struct { bool paused; uint32_t steps; double held; } dbg;

static void frame_body(double now);
void cw__frame(double now) {
  cw_platform *p = &cw__plat;
  uint64_t tick0 = p->tick;
  cw__profile_frame_begin(p->frame, p->tick);
  frame_body(now);
  cw__profile_frame_end((uint32_t)(p->tick - tick0));
}

static void frame_body(double now) {
  cw_platform *p = &cw__plat;
  double raw = p->frame == 0 ? p->fixed_dt : now - p->last;
  double dt = raw;
  if (dt < 0) dt = 0;
  if (dt > 0.25) dt = 0.25; /* a stall (debugger, tab switch) is not simulated */
  /* A frame that lasted one fixed step arrives with rounding noise that
   * depends on the host's clock (native: frame / hz, a cart: the host's
   * milliseconds / 1000), so the same run summed different dts per host and
   * time-based state (a caption cue starting at 0.5 s) flipped a frame
   * between hosts. Snap it: every host passes the same dt bit for bit. The
   * same for a frame of a whole number of fixed steps (a 60 Hz frame of a
   * 120 Hz game: cw.frame_dt differed in its last bit between native and
   * the cart hosts). */
  double whole = floor(dt / p->fixed_dt + 0.5);
  if (whole >= 1 && whole <= 8 && fabs(dt - whole * p->fixed_dt) < p->fixed_dt * 1e-6) dt = whole * p->fixed_dt;
  p->last = now;
  p->frame_dt = dt;
  p->now = now - dbg.held;
  cw__perf_frame_begin();
  cw__display_apply_pending(); /* a Display resolution picked in the last frame (a cart announced it at its end) */
  display_verify();
  if (render_scale_pending) {
    if (p->px_w > 0 && p->px_h > 0) pixel_layout(p->px_w, p->px_h);
    render_scale_pending = false;
  }
  if (!p->simulation) cw__pixel_frame_begin(); /* pixel_scale / crisp UI: the scene's target (pixel.c) */
  cw_frame_arena_begin(p->frame);
  if (cw__res_frame_hook) {
    CW_PROFILE_SCOPE("resources.frame");
    cw__res_frame_hook(); /* deferred frees, async loads finishing under the budget */
  }
  CW_PROFILE_BEGIN("debug.channel");
  cw__debug_channel_poll();
  CW_PROFILE_END();
  if (!app_inited) {
    /* The app's init runs here, in the first frame, not at startup: with a
     * spread warm-up the first frame is only the loading screen (no app work,
     * no game shaders), so a player sees something as soon as the platform is
     * up, and the init runs in the next frame under that screen. A test (no
     * spread) runs it in this frame, before the warm-up and the first tick, as
     * a run without a warm-up does: the same order either way. Requests that
     * arrived in this frame (warmup_spread 0) are answered first; one naming
     * a command the app registers in its init is held until the init has run
     * (cw__debug_channel_app_ready), never answered as unknown. */
    if (p->app.warmup && warmup_spread && p->frame == 0) { /* events wait for the next frame's poll */
      loading_screen();
      cw__host_debug_update();
      p->frame++;
      if (!p->simulation) cw__pixel_frame_end();
      cw__debug_frame_end();
      return;
    }
    const bool alone = p->app.warmup && warmup_spread && !cw_test_env("CW_TEST_LOADING_INIT_SHARED");
    if (preinit_hook && !preinit_done) {
      preinit_done = true;
      CW_PROFILE_BEGIN("app.preinit");
      preinit_hook();
      CW_PROFILE_END();
      if (alone) {
        loading_screen();
        cw__host_debug_update();
        p->frame++;
        if (!p->simulation) cw__pixel_frame_end();
        cw__debug_frame_end();
        return;
      }
    }
    app_inited = true;
    CW_PROFILE_BEGIN("app.init");
    if (p->app.init) p->app.init(p->app.user);
    CW_PROFILE_END();
    cw__debug_channel_app_ready();
    /* with a spread warm-up the init has its frame to itself: the first warm-up step starts in the next one, so a
     * long init and a long first step never add up to one frame the screen cannot be drawn in.
     * CW_TEST_LOADING_INIT_SHARED=1: the scene's load, the init and the first step in one frame, as before (the
     * control of gate loading-screen) */
    if (alone) {
      loading_screen();
      cw__host_debug_update();
      p->frame++;
      if (!p->simulation) cw__pixel_frame_end();
      cw__debug_frame_end();
      return;
    }
  }
  if (dbg.paused) {
    /* a step frame runs exactly one tick and an update of one fixed dt, as an
     * unpaused 1/60 s frame runs them; a held frame runs neither */
    bool step = dbg.steps > 0;
    dbg.held += step ? raw - p->fixed_dt : raw;
    p->now = now - dbg.held;
    CW_PROFILE_BEGIN("input");
    cw__sdl_poll();
    CW_PROFILE_END();
    if (!step) {
      cw__profile_frame_render();
      CW_PROFILE_BEGIN("render");
      if (!p->simulation && p->app.render) p->app.render(p->app.user, p->accumulator / p->fixed_dt);
      if (!p->simulation && touch_overlay) touch_overlay();
      CW_PROFILE_END();
      p->frame++;
      if (!p->simulation) cw__pixel_frame_end();
      cw__debug_frame_end();
      return;
    }
    dbg.steps--;
    dt = p->fixed_dt;
    p->accumulator = 0;
  } else {
    p->now = now - dbg.held;
    CW_PROFILE_BEGIN("input");
    cw__sdl_poll();
    CW_PROFILE_END();
  }
  if (input_hooks.frame_begin) input_hooks.frame_begin(&p->input);
  if ((p->app.warmup || mid_on) && !warmed) {
    /* one step per frame, the loading screen between them; a test does it
     * all in this frame (the same work, and frames line up with no warm-up).
     * A loading phase in play (cw_loading_begin) runs here the same way: a
     * scene app's warm-up hook runs its step, then the shader phase; an app
     * with no warm-up hook runs the step alone */
    CW_PROFILE_BEGIN("app.warmup");
    do warmed = p->app.warmup ? p->app.warmup(p->app.user) : cw__loading_mid_step();
    while (!warmed && !warmup_spread);
    if (warmed) mid_on = false;
    CW_PROFILE_END();
    if (!warmed) {
      /* the shader stage renders the app under the loading screen: its
       * first renders build the programs the scene needs (a scene app
       * renders a slice of the scene per frame, src/scene/runner.c) */
      if ((loading[2] == CW_LOAD_SHADERS || cw__loading_renders) && p->app.render) p->app.render(p->app.user, 0);
      loading_screen();
      cw__host_debug_update();
      p->frame++;
      if (!p->simulation) cw__pixel_frame_end();
      cw__debug_frame_end();
      return;
    }
    if (loading[1] > 0) loading[0] = loading[1];
    p->accumulator = 0; /* the warm-up's frames are not game time */
    dt = p->fixed_dt;
  }
  if (ui_hooks.frame_begin) ui_hooks.frame_begin(dt);
  cw__perf_mark(CW_PERF_INPUT);
  int max_sub = p->app.max_substeps > 0 ? p->app.max_substeps : 5;
  p->accumulator += dt;
  int steps = 0;
  /* hosts hand over frame times as doubles in ms; k*16.666..ms differences can
   * land a hair under fixed_dt, so a tolerance keeps exactly one tick per
   * 1/60 s frame on every host (native, romdev, browser) */
  const double eps = 1e-6;
  while (p->accumulator >= p->fixed_dt - eps && steps < max_sub) {
    /* a tick began a loading phase (cw_loading_begin): no more ticks until it has loaded */
    if (mid_on && !warmed) {
      p->accumulator = 0;
      break;
    }
    CW_PROFILE_SCOPE("fixed_update");
    if (input_hooks.tick_begin) input_hooks.tick_begin(); /* the per-tick action snapshot */
    if (p->app.fixed_update) p->app.fixed_update(p->app.user, p->fixed_dt);
    p->accumulator -= p->fixed_dt;
    p->tick++;
    steps++;
  }
  /* behind by more than the cap: drop the backlog instead of spiralling */
  if (p->accumulator >= p->fixed_dt - eps) p->accumulator = 0;
  if (p->accumulator < 0) p->accumulator = 0;
  if (input_hooks.ticks_end) input_hooks.ticks_end(); /* queries read the frame snapshot again */
  cw__perf_mark(CW_PERF_SIM);
  CW_PROFILE_BEGIN("update");
  if (p->app.update) p->app.update(p->app.user, dt);
  CW_PROFILE_END();
  cw__perf_mark(CW_PERF_UPDATE);
  if (cw__update_done_hook) cw__update_done_hook();
  cw__profile_frame_render();
  CW_PROFILE_BEGIN("render");
  if (!p->simulation && p->app.render) p->app.render(p->app.user, p->accumulator / p->fixed_dt);
  if (!p->simulation && touch_overlay) touch_overlay(); /* the engine's on-screen touch controls, over the HUD (src/input/touch.c) */
  if (!p->simulation) missing_programs_banner();
  CW_PROFILE_END();
  cw__perf_mark(CW_PERF_RENDER);
  cw__perf_render_end(!p->simulation && p->app.render);
  cw__host_debug_update();
  p->frame++;
  if (!p->simulation) cw__pixel_frame_end();
  cw__debug_frame_end();
}

/* ── the debugger's pause (cartwheel/debug.h) ──────────────────────── */
void cw_debug_pause(bool paused) {
  dbg.paused = paused;
  if (!paused) dbg.steps = 0;
}
bool cw_debug_paused(void) { return dbg.paused; }
void cw_debug_step(uint32_t ticks) {
  dbg.paused = true;
  dbg.steps += ticks;
}
uint32_t cw_debug_steps_left(void) { return dbg.steps; }

void cw__shutdown(void) {
  cw_platform *p = &cw__plat;
  cw__profile_shutdown(); /* a CW_PROFILE_TRACE run that quit early writes what it has */
  if (p->app.shutdown && app_inited) p->app.shutdown(p->app.user);
  if (cw__res_shutdown_hook) cw__res_shutdown_hook(); /* while the GL context is still current */
  cw_audio_close();
  cw_jobs_shutdown();
  cw__pixel_shutdown();
  cw__wgpu_shutdown();
  for (int i = 0; i < CW_MAX_PADS; i++)
    if (p->pads[i]) SDL_GameControllerClose(p->pads[i]);
  if (p->gl) SDL_GL_DeleteContext(p->gl);
  if (p->window) SDL_DestroyWindow(p->window);
  SDL_Quit();
}

/* ── queries ───────────────────────────────────────────────────────── */

const cw_raw_input *cw_input_raw(void) { return &cw__plat.input; }
void cw_window_size(int *w, int *h) {
  if (w) *w = cw__plat.win_w;
  if (h) *h = cw__plat.win_h;
}
void cw_design_size(int *w, int *h) {
  if (w) *w = cw__plat.app.width;
  if (h) *h = cw__plat.app.height;
}
void cw_drawable_size(int *w, int *h) {
  cw_platform *p = &cw__plat;
  if (p->simulation) { *w = p->px_w; *h = p->px_h; return; }
  int t = cw__pixel_target();
  if (t == 1) { /* the scene's target */
    *w = p->scene_w;
    *h = p->scene_h;
  } else if (t == 2) { /* the UI's: the picture's size */
    *w = p->view_w;
    *h = p->view_h;
  } else if (cw_gpu_backend() == CW_GPU_WEBGPU) cw__wgpu_drawable_size(w, h);
  else SDL_GL_GetDrawableSize(p->window, w, h);
}
void cw_render_size(int *w, int *h) {
  cw_platform *p = &cw__plat;
  if (p->k > 1 || p->upscale) {
    if (w) *w = p->scene_w;
    if (h) *h = p->scene_h;
    return;
  }
  int dw = 0, dh = 0;
  if (p->window) {
    if (cw_gpu_backend() == CW_GPU_WEBGPU) cw__wgpu_drawable_size(&dw, &dh);
    else SDL_GL_GetDrawableSize(p->window, &dw, &dh);
  }
  if (w) *w = dw;
  if (h) *h = dh;
}
/* the output's size in pixels (the render resolution setting's 100%: quality.c) */
void cw__output_size(int *w, int *h);
void cw__output_size(int *w, int *h) {
  *w = cw__plat.px_w;
  *h = cw__plat.px_h;
}
void cw_crisp_ui_set(bool on) {
  cw_platform *p = &cw__plat;
  if (!p->ui_floor) return;
  p->crisp_ui = on;
  p->crisp_ui_chosen = true;
}
bool cw_crisp_ui(void) { return cw__plat.crisp_ui; }
bool cw_crisp_ui_offered(void) { return cw__plat.ui_floor > 0; }
uint8_t cw_crisp_ui_saved(void) { return cw__plat.crisp_ui_chosen ? (uint8_t)(cw__plat.crisp_ui ? 2 : 1) : 0; }
void cw_crisp_ui_restore(uint8_t saved) {
  if (saved == 1 || saved == 2) cw_crisp_ui_set(saved == 2);
}
float cw_pixel_ratio(void) {
  int dw = 0, dh = 0;
  cw_drawable_size(&dw, &dh);
  return cw__plat.win_w > 0 && dw > 0 ? (float)dw / (float)cw__plat.win_w : 1.0f;
}
double cw_time(void) { return cw__plat.now; }
double cw_frame_dt(void) { return cw__plat.frame_dt; }
uint64_t cw_frame_index(void) { return cw__plat.frame; }
uint64_t cw_tick_index(void) { return cw__plat.tick; }
double cw_fixed_dt(void) { return cw__plat.fixed_dt; }
bool cw_is_deterministic_run(void) { return cw__plat.deterministic_run; }
int cw__host_quality(void); /* src/render/quality.c */
int cw__host_quality(void) { return cw__plat.host_quality; }
void *cw_save_data(size_t *size) {
  if (size) *size = cw__plat.app.save ? cw__plat.app.save_size : 0;
  return cw__plat.app.save;
}
cw_save_store *cw_save_app_store(cw_save_legacy_fn legacy, void *user) {
  static cw_save_store st;
  size_t size;
  void *block = cw_save_data(&size);
  if (st.base == block && st.size == size && block) return &st; /* opened already, over the same data */
  if (!block || size < 16) {
    cw_error("save store: the app has no save data (set cw_app_desc.save and save_size, at least 16 bytes)");
    return NULL;
  }
  return cw_save_open(&st, block, size, legacy, user) ? &st : NULL;
}
uint32_t cw_host_seed(void) { return cw__plat.host_seed; }
void cw_quit(void) { cw__plat.quit = true; }
void cw_set_title(const char *title) {
  if (cw__plat.window) SDL_SetWindowTitle(cw__plat.window, title);
}

/* declared in platform.h since the start; both loop owners provide
 * cw_asset_size/cw_asset_read, so the whole-file helper lives here */
void *cw_asset_load(const char *path, size_t *len) {
  long n = cw_asset_size(path);
  if (n < 0) return NULL;
  char *buf = malloc((size_t)n + 1);
  if (!buf) return NULL;
  long got = n ? cw_asset_read(path, buf, (size_t)n) : 0;
  if (got != n) {
    free(buf);
    return NULL;
  }
  buf[n] = 0;
  if (len) *len = (size_t)n;
  return buf;
}

void cw__platform_system_locale(char *out, size_t cap) {
  if (!out || !cap) return;
  out[0] = 0;
  SDL_Locale *ls = SDL_GetPreferredLocales();
  if (ls && ls[0].language)
    snprintf(out, cap, "%s%s%s", ls[0].language, ls[0].country ? "-" : "", ls[0].country ? ls[0].country : "");
  if (ls) SDL_free(ls);
}
