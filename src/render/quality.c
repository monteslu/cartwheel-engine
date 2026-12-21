/* Graphics settings (cartwheel/quality.h): the settings, the presets that
 * set them, Auto, and what the renderer asks of them (quality_internal.h). */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "cartwheel/quality.h"
#include "cartwheel/debug.h"
#include "cartwheel/core.h"
#include "cartwheel/gpu.h"
#include "cartwheel/platform.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/profile.h"
#include "cartwheel/scene.h"
#include "../debug/profile_internal.h"
#include "pipeline_internal.h"
#include "quality_internal.h"
#include "fsr1_internal.h"

/* the platform (src/platform): the scene's share of the output, and the output's size */
void cw__render_scale_apply(float s);
void cw__output_size(int *w, int *h);
bool cw__display_offered(void);                         /* the Display resolution setting applies on this run */
void cw__display_lines_apply(int lines);                /* the output's lines (0: the host's size) */
void cw__display_size_for(int lines, int *w, int *h);   /* the output a number of lines gives */
void cw__quality_menu_register(void); /* src/shell/quality_menu.c: its debug command */
int cw__host_quality(void);           /* the host's preferred preset: wasmcart's preferred_quality, 0 none, 1 Very Low .. 5 Ultra */

/* ── the settings and the presets ──────────────────────────────────── */

static const float RES[] = { 0.5f, 0.6f, 2.0f / 3.0f, 0.75f, 0.85f, 1.0f };
enum { RES_N = 6, RES_100 = CW_GFX_RES_100 };
enum { SH_MIN = CW_GFX_SHADOWS_MINIMAL, SH_LOW, SH_MEDIUM, SH_HIGH, SH_ULTRA, SH_N };
enum { AA_OFF = CW_GFX_AA_OFF, AA_FXAA, AA_SMAA, AA_FULL, AA_N };
enum { DISP_N = CW_GFX_DISPLAY_2160 + 1 };
static const int VALUES[CW_GFX_ENGINE_COUNT] = { RES_N, 2, SH_N, AA_N, CW_QUALITY_COUNT, CW_UPSCALE_COUNT };
static const char *const SETTING_NAMES[CW_GFX_ENGINE_COUNT] = { "Resolution", "Ambient occlusion", "Shadows", "Anti-aliasing",
                                                                "Effects detail", "Upscaler" };
/* the Display resolution setting's lines (0: Auto, the host's preferred size) */
static const int DISPLAY_LINES[DISP_N] = { 0, 720, 1080, 1440, 2160 };
static const char *const DISPLAYS[DISP_N] = { "Auto", "720p", "1080p", "1440p", "2160p" };
static const char *const NAMES[CW_QUALITY_COUNT] = { "Very Low", "Low", "Medium", "High", "Ultra" };
static const char *const ONOFF[2] = { "Off", "On" };
static const char *const SHADOWS[SH_N] = { "Minimal", "Low", "Medium", "High", "Ultra" };
static const char *const AAS[AA_N] = { "Off", "FXAA", "SMAA", "Full" };
static const char *const UPSCALERS[CW_UPSCALE_COUNT] = { "Bicubic", "FSR 1" };

/* each preset's settings: ssao, shadows, aa, effects (Resolution is the player's, never a preset's) */
enum { P_SSAO, P_SHADOWS, P_AA, P_EFFECTS, P_N };
static const uint8_t PRESET[CW_QUALITY_COUNT][P_N] = {
  [CW_QUALITY_VERY_LOW] = { 0, SH_MIN, AA_FXAA, CW_QUALITY_VERY_LOW },
  [CW_QUALITY_LOW] = { 0, SH_LOW, AA_FXAA, CW_QUALITY_LOW },
  [CW_QUALITY_MEDIUM] = { 1, SH_MEDIUM, AA_SMAA, CW_QUALITY_MEDIUM },
  [CW_QUALITY_HIGH] = { 1, SH_HIGH, AA_FULL, CW_QUALITY_HIGH },
  [CW_QUALITY_ULTRA] = { 1, SH_ULTRA, AA_FULL, CW_QUALITY_ULTRA },
};
static const int P_SETTING[P_N] = { CW_GFX_SSAO, CW_GFX_SHADOWS, CW_GFX_AA, CW_GFX_EFFECTS };

/* effects detail */
typedef struct {
  float particles, density, lod_bias;
  float hrtf;       /* share of the HRTF voice limit (cartwheel/audio.h) */
  int bloom_levels; /* cap (0 = as authored, -1 = no bloom) */
  int ssao;         /* 1 one slice of 4 steps, 2 as authored, 3 raised */
  float lights;     /* clustered lights a cluster keeps (cartwheel/lighting.h max_per_cluster) */
  float distortion; /* share of the frame size the distortion buffer is drawn at (0 = no distortion) */
  float flash_lights; /* share of the explosion flash light pool used */
  float skin;         /* skin shading (cartwheel/skin_shading.h): 0 = plain PBR */
  float ssr;          /* SSR march quality scale (0 = off) */
  bool dof, ssgi;
  float motion_blur; /* share of the authored motion blur samples (0 = off) */
  float shading; /* the lit materials' model: 1 = r187's physical one, 0 = the plain part (src/render/extensions/plain.mjs) */
} effects;
static const effects FX[CW_QUALITY_COUNT] = {
  [CW_QUALITY_VERY_LOW] = { 0.25f, 0.2f, 3.0f, 0.25f, -1, 1, 0.25f, 0, 0, 0, 0, false, false, 0, 0 },
  [CW_QUALITY_LOW] = { 0.4f, 0.35f, 2.0f, 0.25f, 3, 1, 0.375f, 0, 0.25f, 0, 0, false, false, 0, 1 },
  [CW_QUALITY_MEDIUM] = { 0.7f, 0.65f, 1.5f, 0.5f, 5, 1, 0.5f, 0.5f, 0.5f, 1, 0.5f, true, false, 0.6f, 1 },
  [CW_QUALITY_HIGH] = { 1, 1, 1, 1, 0, 2, 1, 1, 1, 1, 1, true, false, 1, 1 },
  [CW_QUALITY_ULTRA] = { 1, 1, 0.75f, 1, 0, 3, 1, 1, 1, 1, 1.5f, true, true, 1.5f, 1 },
};

/* the shadows setting: caster culling (bounding sphere radius / distance under this skips the caster), cascades */
static const float CASTER_MIN[SH_N] = { 0.02f, 0.012f, 0.006f, 0, 0 };
static const int CASCADES[SH_N] = { 1, 2, 3, 4, 4 };

/* Auto's ladder, top first: each rung a full setting vector (one change from the rung above), its levers its
 * preset's; no rung changes Resolution, which stays the player's */
typedef struct {
  uint8_t level, v[P_N];
  float ratio; /* the expected cost against High (refined in the run by what each rung measured) */
} rung_t;
static const rung_t LADDER[] = {
  { CW_QUALITY_HIGH, { 1, SH_HIGH, AA_FULL, CW_QUALITY_HIGH }, 1.0f },
  { CW_QUALITY_HIGH, { 1, SH_MEDIUM, AA_FULL, CW_QUALITY_HIGH }, 0.85f },
  { CW_QUALITY_MEDIUM, { 1, SH_MEDIUM, AA_SMAA, CW_QUALITY_MEDIUM }, 0.6f },
  { CW_QUALITY_MEDIUM, { 0, SH_MEDIUM, AA_SMAA, CW_QUALITY_MEDIUM }, 0.52f },
  { CW_QUALITY_LOW, { 0, SH_LOW, AA_FXAA, CW_QUALITY_LOW }, 0.4f },
  { CW_QUALITY_LOW, { 0, SH_LOW, AA_FXAA, CW_QUALITY_VERY_LOW }, 0.33f },
  { CW_QUALITY_VERY_LOW, { 0, SH_MIN, AA_FXAA, CW_QUALITY_VERY_LOW }, 0.25f },
};
enum { LADDER_N = (int)(sizeof LADDER / sizeof LADDER[0]) };
/* the old engine's Auto words (code 5): their rung's preset on this ladder */
static const uint8_t OLD_RUNG[3] = { 0, 2, 4 };

typedef struct {
  const char *name;
  const char *const *values;
  int count;
  uint8_t preset[CW_QUALITY_COUNT];
} lever;

enum { MODE_PRESET, MODE_CUSTOM, MODE_AUTO };

static struct {
  bool inited;
  int32_t level;   /* cw.quality: the preset (Custom: the one it came from) */
  int32_t mode;    /* cw.quality_mode */
  uint8_t v[CW_GFX_ENGINE_COUNT + CW_GFX_MAX_LEVERS];
  uint8_t user_res; /* the player's Resolution (a resolution rung of Auto draws below it) */
  uint8_t display;  /* the player's Display resolution (CW_GFX_DISPLAY_*): outside v, which presets, Auto and scopes work on */
  /* The Display resolution the save word carries: the choice, except while the graphics page tries a larger size
   * (cw__quality_display_trial: the page asks the player to keep it and goes back when nobody answers). A size the
   * device cannot draw, where the picture is black, the GPU is lost or the page dies, is then never what the next
   * run starts at: until it is kept the word holds the size before. */
  uint8_t display_kept;
  lever levers[CW_GFX_MAX_LEVERS];
  int n_levers;
  bool chosen;     /* the player (or a save) chose: the game's Auto default no longer applies */
  bool keep_msaa;  /* cw_quality_keep_msaa */
  /* Auto */
  int32_t rung;
  int fail_rung;   /* the highest rung over budget in this run (-1 none) */
  float budget;
  bool in_play, gpu_timed;
  bool retrying;   /* a run trying the rung above its saved one: unproven until it has held for a while */
  double last_t;
  float avg;
  int frames;
  float rung_cost[LADDER_N]; /* what each rung averaged when it last held a while (0 = never) */
  cw_quality_change_fn fn;
  void *fn_user;
} Q = { .level = CW_QUALITY_HIGH, .budget = 19, .fail_rung = -1, .user_res = RES_100,
        .v = { RES_100, 1, SH_HIGH, AA_FULL, CW_QUALITY_HIGH, CW_UPSCALE_BICUBIC } };

/* scopes (cw_quality_scope_push): caps on top of the player's settings, innermost last */
enum { SCOPE_MAX = 4 };
static struct { char name[24]; int8_t cap[CW_GFX_ENGINE_COUNT]; } SCOPES[SCOPE_MAX];
static int n_scopes;
static bool flat; /* CW_TEST_QUALITY_FLAT (native): every preset draws High's settings (the range gate's control) */
/* gate controls (native, tests/quality-unit.mjs): the old engine's behaviour back, one at a time */
static bool old_res;  /* CW_TEST_QUALITY_OLD_RES: a preset sets Resolution to 100% and only 100% matches a preset */
static bool v2_only;  /* CW_TEST_QUALITY_V2_ONLY: every saved word read with the new layout */
static bool no_jump;  /* CW_TEST_QUALITY_NO_JUMP: Auto steps one rung at a time, never jumps */
/* the host's preferred preset (cw__host_quality, read at cw__quality_init): where the settings start when the player has
 * chosen nothing; never in a deterministic run. cw.quality_host is what the host asked for, as it wrote it (0 none). */
static int32_t host_q;
static bool host_start; /* the settings started at the host's preset */
static int auto_from;   /* the rung Auto started on when nothing was chosen (0, the top) */
/* Auto is on as the engine's own default: nothing was chosen, the host prefers no preset and the game asked for neither
 * Auto nor a preset. The game's first preset (cw_quality_set(q, false)) or cw_quality_auto(false) turns it off. */
static bool auto_default;
/* the game measures Auto itself (it called cw_quality_auto_measure): the engine's own measure at each frame's end
 * (cw__quality_frame_end) steps aside */
static bool game_measures;
/* CW_TEST_QUALITY_OLD_DEFAULT (native, tests/quality-auto-default.mjs control): the old default, High with Auto off and
 * no measuring by the engine, unless the game asks */
static bool old_default;
/* CW_TEST_QUALITY_HOST (native, tests/quality-host.mjs controls): ignore = the host's preset never applies; over_save =
 * it applies over a saved choice; det = it applies in a deterministic run */
enum { HOST_CTL_NONE, HOST_CTL_IGNORE, HOST_CTL_OVER_SAVE, HOST_CTL_DET };
static int host_ctl;
/* a setting as drawn: the player's value, lowered by every scope that caps it */
static struct {
  unsigned epoch;
  float budget, prediction, trend;
  int minimum, cap, last, samples, over, under;
} dynamic_res;
static int bounded_setting(int s) {
  int v = Q.v[s];
  if (flat && s != CW_GFX_RESOLUTION && s != CW_GFX_UPSCALER) v = s == CW_GFX_SSAO ? 1 : s == CW_GFX_SHADOWS ? SH_HIGH : s == CW_GFX_AA ? AA_FULL : CW_QUALITY_HIGH;
  for (int i = 0; i < n_scopes; i++)
    if (SCOPES[i].cap[s] >= 0 && v > SCOPES[i].cap[s]) v = SCOPES[i].cap[s];
  return v;
}

static int ev(int s) {
  int v = bounded_setting(s);
  if (s == CW_GFX_RESOLUTION && dynamic_res.budget > 0) v = CW_MIN(v, dynamic_res.cap);
  return v;
}

static void cmd_quality(int argc, const char **argv, cw_reply *r);
static void changed(void);
/* the platform found the host does not resize (a GL host from before wasmcart's GPU resize): back on the lines the
 * host's frame has (Auto, the size at load, on every host that refuses) */
extern void (*cw__display_refused_hook)(int lines);
static void display_refused(int lines);
/* The graphics page's trial of a Display resolution (src/shell/quality_menu.c). While on, a pick changes the output
 * and not the kept choice; keep makes the pick the kept one, and turning the trial off without it goes back. */
static bool display_trial;
static void init_once(void);
static void auto_start(int rung);
static void set_rung(int rung);
static bool locked(void);
static long display_px(int v);
/* Auto as it was when a trial began. A size on trial may cost more than the frame's budget, and Auto steps down under
 * it; where only frame time is measured (GL, a browser) Auto never climbs back, so a size the player turned down
 * would leave the rest of the session a rung or more lower. Going back puts Auto where it was. */
static struct {
  bool on;
  int rung, fail_rung;
  bool retrying;
  float rung_cost[LADDER_N];
} trial_auto;
/* The kept Display resolution changed (from value `before`): what Auto measured belongs to the old size. Fewer pixels:
 * Auto starts again from the top, as a run does (a rung it left at the larger size may fit now, and a frame-timed
 * Auto never climbs to find out). More: it goes on from its rung and measures again. */
/* CW_TEST_DISPLAY_AUTO_STAYS (native, tests/quality-unit.mjs control): Auto is left wherever a size took it */
static bool display_auto_stays(void) {
#if !CW_CART
  return getenv("CW_TEST_DISPLAY_AUTO_STAYS") != NULL;
#else
  return false;
#endif
}
static void auto_after_display(int before) {
  if (Q.mode != MODE_AUTO || locked() || before == Q.display_kept || display_auto_stays()) return;
  if (display_px(Q.display_kept) < display_px(before)) auto_start(0);
  else memset(Q.rung_cost, 0, sizeof Q.rung_cost);
}
void cw__quality_display_trial(bool on, bool keep);
int cw__quality_display_kept(void);
int cw__quality_display_kept(void) { return Q.display_kept; }
void cw__quality_display_trial(bool on, bool keep) {
  init_once();
  if (on) {
    if (!display_trial) {
      trial_auto.on = Q.mode == MODE_AUTO;
      trial_auto.rung = Q.rung, trial_auto.fail_rung = Q.fail_rung, trial_auto.retrying = Q.retrying;
      memcpy(trial_auto.rung_cost, Q.rung_cost, sizeof Q.rung_cost);
    }
    display_trial = true;
    return;
  }
  if (!display_trial) return;
  display_trial = false;
  if (keep) {
    if (Q.display_kept != Q.display) {
      int before = Q.display_kept;
      Q.display_kept = Q.display;
      auto_after_display(before);
      changed(); /* the word changed: a game that keeps it from its change callback writes it now */
    }
  } else if (Q.display != Q.display_kept) {
    cw_gfx_set(CW_GFX_DISPLAY, Q.display_kept);
    if (trial_auto.on && Q.mode == MODE_AUTO && !locked() && !display_auto_stays()) {
      Q.fail_rung = trial_auto.fail_rung, Q.retrying = trial_auto.retrying;
      memcpy(Q.rung_cost, trial_auto.rung_cost, sizeof Q.rung_cost);
      if (Q.rung != trial_auto.rung) set_rung(trial_auto.rung);
      changed();
    }
  }
}
/* FSR 1's parameters (the Upscaler setting's FSR 1): RCAS sharpness in stops as three.js and AMD default it */
static cw_fsr1_params FSR = { .sharpness = 0.2f };
static bool forced; /* CW_QUALITY (native): this preset whatever else asks */

static bool env_on(const char *k) {
#if !CW_CART
  const char *e = getenv(k);
  return e && atoi(e) > 0;
#else
  (void)k;
  return false;
#endif
}

static void init_once(void) {
  if (Q.inited) return;
  Q.inited = true;
  old_res = env_on("CW_TEST_QUALITY_OLD_RES");
  v2_only = env_on("CW_TEST_QUALITY_V2_ONLY");
  no_jump = env_on("CW_TEST_QUALITY_NO_JUMP");
  if (old_res || v2_only || no_jump) cw_warn("quality: a gate control is on (CW_TEST_QUALITY_OLD_RES / V2_ONLY / NO_JUMP)");
  cw_debug_field("cw.quality", &Q.level, CW_DBG_I32, 1);
  cw_debug_field("cw.quality_mode", &Q.mode, CW_DBG_I32, 1);
  cw_debug_field("cw.quality_rung", &Q.rung, CW_DBG_I32, 1);
  cw_debug_field("cw.quality_scopes", &n_scopes, CW_DBG_I32, 1);
  cw_debug_f32("cw.quality_predicted_ms", &dynamic_res.prediction);
  cw_debug_field("cw.quality_host", &host_q, CW_DBG_I32, 1);
  cw_debug_command("quality",
                   "quality [verylow|low|medium|high|ultra|auto|lock | rung <0-6> | set <setting> <value> | scope push <setting>=<cap>... | scope pop]: "
                   "the graphics settings (cartwheel/quality.h); rung: Auto on that rung of its ladder (0 High, 1 High with shadows "
                   "Medium, 2 Medium, 3 Medium with ambient occlusion off, 4 Low, 5 Low with effects Very Low, 6 Very Low), held "
                   "there in a test run; settings and values (a name or its number): resolution 50|60|67|75|85|100 "
                   "(0-5), ssao off|on (0-1), shadows minimal|low|medium|high|ultra (0-4), aa off|fxaa|smaa|full (0-3), effects "
                   "verylow|low|medium|high|ultra (0-4), upscaler bicubic|fsr1 (0-1), display auto|720|1080|1440|2160 (a cart's output, "
                   "cartwheel/quality.h Display resolution), or a game setting's name (spaces as _) and its "
                   "value's label or number | fsr <sharpness 0..2> [denoise 0|1]: FSR 1's RCAS | fsr_stage full|easu|input: what the "
                   "upscale draws (a test's view of EASU alone, or the scene's own pixels 1:1 at the top-left)",
                   cmd_quality);
  cw__quality_menu_register();
  cw__display_refused_hook = display_refused;
}

/* Auto, and a saved choice, never apply in a deterministic run (every host
 * starts at High); a choice made in it does (it comes from input every host
 * replays alike). CW_QUALITY fixes the preset against everything. */
static bool test_lock; /* cw__quality_lock: a test host that is not a deterministic run */
static bool locked(void) { return forced || test_lock || cw_is_deterministic_run(); }

/* the host's preferred preset as an engine preset, or -1: none, a fixed preset (CW_QUALITY), a test host, a deterministic run */
static int host_preset(void) {
  if (host_ctl == HOST_CTL_IGNORE || host_q < 1 || host_q > CW_QUALITY_COUNT || forced || test_lock) return -1;
  if (cw_is_deterministic_run() && host_ctl != HOST_CTL_DET) return -1;
  return host_q - 1;
}

static void auto_start(int rung);
static void measure(bool in_play);
static void apply_preset(cw_quality q);
static void changed(void);

/* cw_quality_scene_scale: the game's own share of the output for the 3D scene (0: the Resolution setting's) */
static float scene_scale;
/* the scene's share of the output into the platform: the game's, else the Resolution setting's */
static void scale_apply(void) { cw__render_scale_apply(scene_scale > 0 ? scene_scale : RES[ev(CW_GFX_RESOLUTION)]); }
static void reset_prediction(void) {
  dynamic_res.epoch++;
  dynamic_res.samples = dynamic_res.over = dynamic_res.under = 0;
  dynamic_res.prediction = dynamic_res.trend = 0;
  dynamic_res.last = ev(CW_GFX_RESOLUTION);
}

void cw_quality_dynamic_resolution(float budget_ms, int minimum) {
  init_once();
  dynamic_res.budget = !locked() && isfinite(budget_ms) && budget_ms > 0 ? budget_ms : 0;
  dynamic_res.minimum = CW_CLAMP(minimum, CW_GFX_RES_50, CW_GFX_RES_100);
  dynamic_res.cap = CW_GFX_RES_100;
  reset_prediction();
  scale_apply();
}

float cw_quality_dynamic_prediction(void) { return dynamic_res.prediction; }

int cw_quality_dynamic_sample(float ms) {
  int r = ev(CW_GFX_RESOLUTION);
  if (!dynamic_res.budget || scene_scale > 0 || locked() || !isfinite(ms) || ms <= 0 || ms > 250) return r;
  if (r != dynamic_res.last) reset_prediction();
  float budget = dynamic_res.budget;
  float prior = dynamic_res.samples ? dynamic_res.prediction : 0;
  /* Limit an isolated spike's influence and extrapolate the smoothed
   * trend one frame. Sustained pressure must survive the dwell period. */
  if (!dynamic_res.samples) dynamic_res.prediction = ms;
  float delta = CW_CLAMP(ms - dynamic_res.prediction, -budget, budget);
  dynamic_res.trend = 0.65f * dynamic_res.trend + 0.07f * delta;
  dynamic_res.prediction = CW_CLAMP(dynamic_res.prediction + 0.32f * delta + dynamic_res.trend, 0.01f, 250.0f);
  float estimate = dynamic_res.prediction;
  if (dynamic_res.samples < 120) dynamic_res.samples++;
  dynamic_res.over = estimate > 1.05f * budget && ms > budget ? CW_MIN(12, dynamic_res.over + 1) : 0;
  dynamic_res.under = estimate < 0.72f * budget && ms < budget ? CW_MIN(90, dynamic_res.under + 1) : 0;
  int next = r;
  if (dynamic_res.samples >= 30 && dynamic_res.over >= 12 && r > dynamic_res.minimum) next--;
  if (dynamic_res.under >= 90 && r < bounded_setting(CW_GFX_RESOLUTION)) {
    float ratio = RES[r + 1] / RES[r];
    if (estimate * ratio * ratio < budget * 0.95f) next++;
  }
  if (CW_PROFILE_ON())
    cw__profile_resolution((cw_resolution_sample){
      .sample_ms = ms, .budget_ms = budget, .prior_ms = prior, .estimate_ms = estimate,
      .scale = RES[r], .next_scale = RES[next], .samples = dynamic_res.samples,
      .over = dynamic_res.over, .under = dynamic_res.under });
  if (next != r) {
    dynamic_res.cap = next;
    reset_prediction();
    float ratio = RES[next] / RES[r];
    dynamic_res.prediction = estimate * ratio * ratio;
    scale_apply();
  }
  return next;
}

void cw_quality_scene_scale(float s) {
  float next = s > 0 ? CW_CLAMP(s, 0.1f, 1.0f) : 0;
  if (next != scene_scale) reset_prediction();
  scene_scale = next;
  scale_apply();
}
float cw_quality_scene_scale_get(void) { return scene_scale; }

/* the upscale filter: the player's Upscaler, for the Resolution setting's scale only (a game's own scene_scale look
 * keeps the plain filter it was made with) */
cw_upscaler cw__quality_upscaler(void) {
  if (scene_scale > 0) return CW_UPSCALE_BICUBIC;
  return (cw_upscaler)CW_CLAMP(ev(CW_GFX_UPSCALER), 0, CW_UPSCALE_COUNT - 1);
}
const cw_fsr1_params *cw__quality_fsr1(void) { return &FSR; }
void cw_quality_fsr_sharpness(float stops) { FSR.sharpness = CW_CLAMP(stops, 0.0f, 2.0f); }
float cw_quality_fsr_sharpness_get(void) { return FSR.sharpness; }

/* Auto and a saved choice locked out as in a deterministic run, for a test host (Chromium, wasmcart-native) that keeps its
 * real clock: Auto steps by how fast this machine ran, and a test's picture must not depend on that */
void cw__quality_lock(void) {
  init_once();
  test_lock = true;
  if (dynamic_res.budget > 0) cw_quality_dynamic_resolution(0, 0);
  if (Q.mode == MODE_AUTO || (host_start && !Q.chosen)) { /* a test draws High, whatever the host prefers */
    Q.mode = MODE_PRESET;
    cw_quality_set(CW_QUALITY_HIGH, false);
  }
  cw_info("quality: locked for a test run");
}

/* the settings took effect: the platform's scene size, the game's callback */
static void changed(void) {
  reset_prediction();
  scale_apply();
  Q.frames = 0;
  Q.avg = 0;
  if (Q.fn) Q.fn((cw_quality)Q.level, Q.fn_user);
}

/* every setting of preset q but Resolution, which stays the player's */
static void apply_preset(cw_quality q) {
  for (int i = 0; i < P_N; i++) Q.v[P_SETTING[i]] = PRESET[q][i];
  Q.v[CW_GFX_RESOLUTION] = old_res ? RES_100 : Q.user_res;
  if (old_res) Q.user_res = RES_100;
  for (int i = 0; i < Q.n_levers; i++) Q.v[CW_GFX_ENGINE_COUNT + i] = Q.levers[i].preset[q];
  Q.level = q;
}

/* the preset every setting but Resolution matches, else -1 */
static int matching_preset(void) {
  for (int q = 0; q < CW_QUALITY_COUNT; q++) {
    bool same = true;
    if (old_res && Q.v[CW_GFX_RESOLUTION] != RES_100) same = false;
    for (int i = 0; i < P_N && same; i++) same = Q.v[P_SETTING[i]] == PRESET[q][i];
    for (int i = 0; i < Q.n_levers && same; i++) same = Q.v[CW_GFX_ENGINE_COUNT + i] == Q.levers[i].preset[q];
    if (same) return q;
  }
  return -1;
}

static void set_rung(int rung) {
  Q.rung = CW_CLAMP(rung, 0, LADDER_N - 1);
  const rung_t *r = &LADDER[Q.rung];
  for (int i = 0; i < P_N; i++) Q.v[P_SETTING[i]] = r->v[i];
  Q.v[CW_GFX_RESOLUTION] = Q.user_res;
  for (int i = 0; i < Q.n_levers; i++) Q.v[CW_GFX_ENGINE_COUNT + i] = Q.levers[i].preset[r->level];
  Q.level = r->level;
}

/* a rung of Auto's ladder as typed after "rung": "5", " 5" (0 High .. LADDER_N - 1 Very Low), or -1 */
static int rung_by_name(const char *s) {
  while (*s == ' ') s++;
  char *end;
  long v = strtol(s, &end, 10);
  return *s && !*end && v >= 0 && v < LADDER_N ? (int)v : -1;
}

/* a preset's name as typed: "Very Low", "verylow", "very_low", "vlow" */
static bool same_name(const char *a, const char *b);
static int preset_by_name(const char *s) {
  for (int i = 0; i < CW_QUALITY_COUNT; i++)
    if (same_name(s, NAMES[i])) return i;
  if (same_name(s, "vlow")) return CW_QUALITY_VERY_LOW;
  return -1;
}

void cw__quality_init(void) {
  init_once();
  if (cw_is_deterministic_run()) { /* every host draws the same frame */
    apply_preset(CW_QUALITY_HIGH);
    Q.mode = MODE_PRESET;
  }
#if !CW_CART
  /* CW_QUALITY=verylow|low|medium|high|ultra: a fixed preset (comparing presets in a test run); rung0..rung6: Auto's
   * ladder held on that rung (tools/programs.mjs surveys the rungs between the presets: High with shadows Medium...) */
  const char *env = getenv("CW_QUALITY");
  int q = env && *env ? preset_by_name(env) : -1;
  int qr = env && !strncmp(env, "rung", 4) ? rung_by_name(env + 4) : -1;
  if (q >= 0) {
    apply_preset((cw_quality)q);
    Q.mode = MODE_PRESET;
    forced = true;
  } else if (qr >= 0) {
    forced = true; /* locked: Auto measures nothing, so the rung holds */
    Q.chosen = true;
    auto_start(qr);
  }
  const char *fl = getenv("CW_TEST_QUALITY_FLAT");
  flat = fl && atoi(fl) > 0;
  if (flat) cw_warn("CW_TEST_QUALITY_FLAT: every preset draws High's settings (a gate control)");
  const char *hc = getenv("CW_TEST_QUALITY_HOST");
  host_ctl = !hc ? HOST_CTL_NONE : !strcmp(hc, "ignore") ? HOST_CTL_IGNORE : !strcmp(hc, "over_save") ? HOST_CTL_OVER_SAVE
           : !strcmp(hc, "det") ? HOST_CTL_DET : HOST_CTL_NONE;
  if (host_ctl) cw_warn("CW_TEST_QUALITY_HOST=%s: the host's preferred quality is handled wrongly (a gate control)", hc);
  old_default = env_on("CW_TEST_QUALITY_OLD_DEFAULT");
  if (old_default) cw_warn("CW_TEST_QUALITY_OLD_DEFAULT: High with Auto off when nothing is chosen (a gate control)");
#endif
  /* the host's preferred preset (a player's setting on a web player): a fixed preset when nothing is chosen, Auto off. A
   * saved choice (cw_quality_restore) and the player's choice replace it. */
  host_q = (int32_t)cw__host_quality();
  int hp = host_preset();
  if (hp >= 0) {
    apply_preset((cw_quality)hp);
    Q.mode = MODE_PRESET;
    host_start = true;
    cw_info("quality: the host asks for %s: kept until the player chooses", NAMES[hp]);
  } else if (!locked() && !old_default) {
    /* nothing chosen and no preset asked for: Auto from the top rung (High), measured by the engine at each frame's
     * end. The top, not a rung lower: where only frame time is measured (GL, a browser) Auto never climbs, so a lower
     * start would hold a fast machine below High for good; a slow one jumps to its rung within a couple of seconds. */
    auto_default = true;
    auto_from = 0;
    auto_start(0);
  }
  scale_apply();
}

/* the engine's own measure for Auto, at the end of every frame (src/platform/pixel.c): in play unless a loading phase
 * runs or the debugger holds the game. A game that calls cw_quality_auto_measure itself decides instead. */
void cw__quality_frame_end(void) {
  if (game_measures || old_default) return;
  int done = 0, total = 0;
  cw_load_stage st;
  cw_loading_get(&done, &total, &st);
  bool loading = total > 0 && done < total;
  measure(!loading && !cw_debug_paused());
}

cw_quality cw_quality_get(void) { return (cw_quality)Q.level; }
const char *cw_quality_name(cw_quality q) { return q >= 0 && q < CW_QUALITY_COUNT ? NAMES[q] : "?"; }

void cw_quality_set(cw_quality q, bool user) {
  init_once();
  if (forced || q < 0 || q >= CW_QUALITY_COUNT) return;
  if (user || (auto_default && !Q.chosen && Q.mode == MODE_AUTO)) { /* the player's choice, or the game's own preset over the engine's Auto default */
    Q.chosen = Q.chosen || user;
    Q.mode = MODE_PRESET;
    auto_default = false;
  }
  if (Q.mode == MODE_AUTO) { /* the game or a tool: Auto goes on from the first rung at or below that preset */
    int r = 0;
    while (r < LADDER_N - 1 && LADDER[r].level > q) r++;
    set_rung(r);
  } else {
    Q.mode = MODE_PRESET;
    apply_preset(q);
  }
  changed();
}

void cw_quality_keep_msaa(bool on) { Q.keep_msaa = on; }

/* ── the settings ──────────────────────────────────────────────────── */

/* a listed setting (the engine's, the game's levers); Display resolution has its own id outside the list */
static bool valid(int s) { return s >= 0 && s < CW_GFX_ENGINE_COUNT + Q.n_levers; }
int cw_gfx_count(void) { return CW_GFX_ENGINE_COUNT + Q.n_levers; }
const char *cw_gfx_name(int s) {
  if (s == CW_GFX_DISPLAY) return "Display resolution";
  if (!valid(s)) return "?";
  return s < CW_GFX_ENGINE_COUNT ? SETTING_NAMES[s] : Q.levers[s - CW_GFX_ENGINE_COUNT].name;
}
bool cw_gfx_offered(int s) { return s == CW_GFX_DISPLAY ? cw__display_offered() : valid(s); }
int cw_gfx_value_count(int s) {
  if (s == CW_GFX_DISPLAY) return cw__display_offered() ? DISP_N : 1; /* Auto alone: the window, or a fixed size, is the output */
  if (!valid(s)) return 0;
  return s < CW_GFX_ENGINE_COUNT ? VALUES[s] : Q.levers[s - CW_GFX_ENGINE_COUNT].count;
}
int cw_gfx_get(int s) { return s == CW_GFX_DISPLAY ? Q.display : valid(s) ? Q.v[s] : 0; }
float cw_gfx_render_scale(void) { return RES[ev(CW_GFX_RESOLUTION)]; }
int cw_gfx_effective(int s) { return s == CW_GFX_DISPLAY ? Q.display : valid(s) ? (s < CW_GFX_ENGINE_COUNT ? ev(s) : Q.v[s]) : 0; }

/* the pixels of the output a Display resolution value gives */
static long display_px(int v) {
  int w = 0, h = 0;
  cw__display_size_for(DISPLAY_LINES[CW_CLAMP(v, 0, DISP_N - 1)], &w, &h);
  return (long)w * h;
}

static void display_refused(int lines) {
  int v = CW_GFX_DISPLAY_AUTO;
  for (int i = 1; i < DISP_N; i++)
    if (DISPLAY_LINES[i] == lines) v = i;
  Q.display = Q.display_kept = (uint8_t)v;
  changed();
}

static const char *value_name(int s, int v) {
  static char buf[48];
  switch (s) {
  case CW_GFX_RESOLUTION: snprintf(buf, sizeof buf, "%d%%", (int)(RES[v] * 100 + 0.5f)); return buf;
  case CW_GFX_SSAO: return ONOFF[v];
  case CW_GFX_SHADOWS: return SHADOWS[v];
  case CW_GFX_AA: return AAS[v];
  case CW_GFX_EFFECTS: return NAMES[v];
  case CW_GFX_UPSCALER: return UPSCALERS[v];
  case CW_GFX_DISPLAY: return DISPLAYS[CW_CLAMP(v, 0, DISP_N - 1)];
  default: return Q.levers[s - CW_GFX_ENGINE_COUNT].values[v];
  }
}

const char *cw_gfx_value_label(int s) {
  static char buf[48];
  if (s == CW_GFX_DISPLAY) { /* "Auto  1280x720" (what the host's size gives), "1920x1080" */
    int w = 0, h = 0, v = Q.display;
    if (!cw__display_offered()) cw__output_size(&w, &h); /* the window is the output */
    else cw__display_size_for(DISPLAY_LINES[v], &w, &h);
    if (w > 0 && h > 0) snprintf(buf, sizeof buf, v ? "%dx%d" : "Auto  %dx%d", w, h);
    else snprintf(buf, sizeof buf, "%s", DISPLAYS[v]);
    return buf;
  }
  if (!valid(s)) return "?";
  int v = Q.v[s];
  if (s == CW_GFX_RESOLUTION) {
    int w = 0, h = 0;
    cw__output_size(&w, &h);
    float k = RES[v];
    if (w > 0 && h > 0)
      snprintf(buf, sizeof buf, "%d%%  %dx%d", (int)(k * 100 + 0.5f), CW_MAX(1, (int)(w * k + 0.5f)), CW_MAX(1, (int)(h * k + 0.5f)));
    else snprintf(buf, sizeof buf, "%d%%", (int)(k * 100 + 0.5f));
    return buf;
  }
  return value_name(s, v);
}

/* a setting set by the player or a tool: Resolution alone touches nothing else */
static void set_value(int s, int value) {
  value = CW_CLAMP(value, 0, cw_gfx_value_count(s) - 1);
  Q.chosen = true;
  if (s == CW_GFX_UPSCALER) { /* the player's alone, as Resolution: no preset, Custom or Auto change follows */
    Q.v[s] = (uint8_t)value;
    changed();
    return;
  }
  if (s == CW_GFX_DISPLAY) { /* the player's alone too: the output's size, from the next frame */
    int before = Q.display_kept;
    Q.display = (uint8_t)value;
    cw__display_lines_apply(DISPLAY_LINES[value]);
    if (!display_trial) { /* set by the game or a tool: kept at once (the page keeps its own picks, cw__quality_display_trial) */
      Q.display_kept = Q.display;
      auto_after_display(before);
    }
    changed();
    return;
  }
  if (s == CW_GFX_RESOLUTION) {
    Q.user_res = (uint8_t)value;
    Q.v[s] = (uint8_t)value;
    if (old_res) { /* the old engine: Resolution counted in the match (100% only), so another is Custom */
      int p = matching_preset();
      Q.mode = p >= 0 ? MODE_PRESET : MODE_CUSTOM;
    }
    changed();
    return;
  }
  Q.v[s] = (uint8_t)value;
  int p = matching_preset();
  if (p >= 0) {
    Q.mode = MODE_PRESET;
    Q.level = p;
  } else Q.mode = MODE_CUSTOM;
  changed();
}

void cw_gfx_set(int s, int value) {
  init_once();
  if (forced || !(valid(s) || (s == CW_GFX_DISPLAY && cw__display_offered()))) return; /* (not offered: setting it changes nothing) */
  set_value(s, value);
}

void cw_gfx_step(int s, int dir) {
  int n = cw_gfx_value_count(s);
  if (n <= 0) return;
  cw_gfx_set(s, ((cw_gfx_get(s) + (dir < 0 ? -1 : 1)) % n + n) % n);
}

int cw_quality_lever_add(const char *name, const char *const *values, int value_count, cw_quality_lever_presets presets) {
  init_once();
  if (Q.n_levers >= CW_GFX_MAX_LEVERS || !name || !values || value_count < 1) return -1;
  lever *l = &Q.levers[Q.n_levers];
  l->name = name;
  l->values = values;
  l->count = CW_MIN(value_count, CW_GFX_LEVER_MAX_VALUES);
  const uint8_t p[CW_QUALITY_COUNT] = { presets.very_low, presets.low, presets.medium, presets.high, presets.ultra };
  for (int q = 0; q < CW_QUALITY_COUNT; q++) l->preset[q] = (uint8_t)CW_CLAMP(p[q], 0, l->count - 1);
  int id = CW_GFX_ENGINE_COUNT + Q.n_levers++;
  Q.v[id] = l->preset[Q.level]; /* what the preset now picks */
  return id;
}

/* ── reading them ──────────────────────────────────────────────────── */

static const effects *fx(void) { return &FX[ev(CW_GFX_EFFECTS)]; }
float cw_quality_scale(const char *knob) {
  if (!knob) return 1;
  if (!strcmp(knob, "particles")) return fx()->particles;
  if (!strcmp(knob, "lights")) return fx()->lights;
  if (!strcmp(knob, "density") || !strcmp(knob, "grass") || !strcmp(knob, "crowd") || !strcmp(knob, "scatter")) return fx()->density;
  if (!strcmp(knob, "hrtf_voices")) return fx()->hrtf;
  if (!strcmp(knob, "distortion")) return fx()->distortion;
  if (!strcmp(knob, "dispersion")) return 0; /* distortion is colourless: no preset splits its colours */
  if (!strcmp(knob, "flash_lights")) return fx()->flash_lights;
  if (!strcmp(knob, "skin")) return fx()->skin;
  if (!strcmp(knob, "shading")) return fx()->shading;
  return 1;
}
float cw_quality_density(void) { return fx()->density; }
bool cw__quality_small_hdr(void) { return ev(CW_GFX_EFFECTS) <= CW_QUALITY_LOW; }
bool cw__quality_light_bloom(void) { return ev(CW_GFX_EFFECTS) <= CW_QUALITY_LOW; }
bool cw__quality_fused_post(void) { return ev(CW_GFX_EFFECTS) <= CW_QUALITY_LOW; }
int cw_quality_count(int n, const char *knob) {
  if (n <= 0) return n;
  int k = (int)((float)n * cw_quality_scale(knob) + 0.5f);
  return k < 1 ? 1 : k > n ? n : k;
}

void cw_quality_on_change(cw_quality_change_fn fn, void *user) {
  Q.fn = fn;
  Q.fn_user = user;
}

/* ── Auto ──────────────────────────────────────────────────────────── */

static void auto_start(int rung) {
  Q.mode = MODE_AUTO;
  Q.fail_rung = -1;
  Q.retrying = false;
  memset(Q.rung_cost, 0, sizeof Q.rung_cost);
  set_rung(rung);
  changed();
}

/* kept for older games: Auto never changes Resolution, whatever this is given */
void cw_quality_full_resolution(bool on) {
  (void)on;
  init_once();
}
bool cw_quality_is_full_resolution(void) { return true; }

void cw_quality_auto(bool on, float budget_ms) {
  init_once();
  if (budget_ms > 0) Q.budget = budget_ms;
  /* the player's choice and the host's preset are overrides: Auto stays as they set it */
  if (locked() || Q.chosen || host_start) return;
  auto_default = false;
  if (on && Q.mode != MODE_AUTO) {
    auto_from = 0;
    auto_start(0);
  } else if (!on && Q.mode == MODE_AUTO) {
    Q.mode = MODE_PRESET;
    cw_quality_set(CW_QUALITY_HIGH, false);
  }
}

void cw_quality_forget(void) {
  init_once();
  if (locked()) return;
  Q.chosen = false;
  Q.retrying = false;
  auto_default = false;
  int hp = host_preset();
  if (hp >= 0) {
    Q.mode = MODE_PRESET;
    host_start = true;
    apply_preset((cw_quality)hp);
    changed();
  } else if (old_default) {
    Q.mode = MODE_PRESET;
    apply_preset(CW_QUALITY_HIGH);
    changed();
  } else {
    auto_default = true;
    auto_from = 0;
    auto_start(0);
  }
}
bool cw_quality_is_auto(void) { return Q.mode == MODE_AUTO && !locked(); }
bool cw_quality_is_custom(void) { return Q.mode == MODE_CUSTOM; }
float cw_quality_auto_cost(void) { return Q.frames > 30 ? Q.avg : 0; }

/* the frame's GPU time (ms) where the host times the GPU: the current
 * tree's pipeline, every pass summed; <= 0 when it cannot */
static float gpu_frame_ms(void) {
  cw_tree *t = cw_current_tree();
  cw_pipeline *p = t ? cw_tree_slot(t, "pipeline") : NULL;
  return p ? cw_pipeline_gpu_ms(p) : 0;
}

int cw_quality_dynamic_poll(void) {
  if (dynamic_res.budget > 0 && !locked() && scene_scale == 0) {
    cw__gpu_timing_request();
    cw_tree *t = cw_current_tree();
    cw_pipeline *p = t ? cw_tree_slot(t, "pipeline") : NULL;
    if (p && cw_gpu_backend() != CW_GPU_WEBGPU) {
      if (ev(CW_GFX_RESOLUTION) != dynamic_res.last) reset_prediction();
      float ms = cw__res_take(&p->resolution_times, p->frame, dynamic_res.epoch);
      if (ms > 0) cw_quality_dynamic_sample(ms);
      cw__res_arm(&p->resolution_times, p->frame, dynamic_res.epoch);
    } else if (p && p->gpu_unread) {
      p->gpu_unread = false;
      return cw_quality_dynamic_sample(cw_pipeline_gpu_ms(p));
    }
  }
  return ev(CW_GFX_RESOLUTION);
}

/* a rung's expected cost: what it measured in this run, else the cost now scaled by the ladder's ratios */
static float expected_cost(int r, float now) {
  if (Q.rung_cost[r] > 0) return Q.rung_cost[r];
  return now * LADDER[r].ratio / LADDER[Q.rung].ratio;
}

static void log_step(int to, const char *why, float budget) {
  const rung_t *a = &LADDER[Q.rung], *b = &LADDER[to];
  cw_info("quality: auto %s rung %d -> %s rung %d (%s %s averaged %.1f ms, budget %.1f)", NAMES[a->level], Q.rung, NAMES[b->level], to,
          why, Q.gpu_timed ? "GPU time" : "frames", (double)Q.avg, (double)budget);
}

#if !CW_CART
static double test_slow_ms = -1; /* CW_TEST_FRAME_MS (native): every frame of play takes this long on Auto's clock */
#endif

void cw_quality_auto_measure(bool in_play) {
  game_measures = true;
  measure(in_play);
}

static void measure(bool in_play) {
  /* the real clock, not cw_time(): a host may deliver a fixed step whatever the frame took (a libretro core does, for its
   * audio), and on that clock every frame looks on time */
  double now = (double)cw_profile_now_ns() / 1e9;
  double d = (now - Q.last_t) * 1000.0;
  bool was = Q.in_play;
  Q.last_t = now;
  Q.in_play = in_play;
#if !CW_CART
  if (test_slow_ms < 0) {
    const char *e = getenv("CW_TEST_FRAME_MS");
    test_slow_ms = e && atof(e) > 0 ? atof(e) : 0;
  }
#endif
  if (!in_play || !was || !cw_quality_is_auto()) return;
#if !CW_CART
  /* the slow-frame host: each rung's frame time as the ladder's ratio of High's */
  if (test_slow_ms > 0) d = test_slow_ms * LADDER[Q.rung].ratio;
#endif
  if (d <= 0 || d > 250) return; /* a hitch (loading, a tab in the background) says nothing */
  /* the GPU's own time where timing it is cheap (native WebGPU's timestamps;
   * GL's timer queries cost the CPU a driver sync a frame): asked for while
   * Auto runs */
  float g = 0;
#if !CW_CART
  if (cw_gpu_backend() == CW_GPU_WEBGPU && test_slow_ms <= 0) {
#else
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
#endif
    cw__gpu_timing_request();
    g = gpu_frame_ms();
  }
  Q.gpu_timed = g > 0;
  float cost = Q.gpu_timed ? g : (float)d;
  float budget = Q.gpu_timed ? Q.budget * 0.75f : Q.budget;
  /* the first frames after a change settle (shaders, uploads, timers) before they count */
  if (++Q.frames <= 30) {
    Q.avg = cost;
    return;
  }
  Q.avg += (cost - Q.avg) * 0.05f;
  if (Q.frames > 150) Q.rung_cost[Q.rung] = Q.avg;
  /* a big overshoot a second into a rung: straight to the rung expected to fit (every rung above it is over) */
  if (!no_jump && Q.frames == 90 && Q.avg > budget * 1.6f && Q.rung < LADDER_N - 1) {
    int to = Q.rung + 1;
    while (to < LADDER_N - 1 && expected_cost(to, Q.avg) > budget) to++;
    log_step(to, "jump:", budget);
    Q.rung_cost[Q.rung] = Q.avg;
    Q.fail_rung = CW_MAX(Q.fail_rung, to - 1);
    Q.retrying = false;
    set_rung(to);
    changed();
    return;
  }
  if (Q.frames > 150 && Q.avg <= budget) Q.retrying = false;
  if (Q.frames > 150 && Q.avg > budget && Q.rung < LADDER_N - 1) {
    log_step(Q.rung + 1, "step:", budget);
    Q.fail_rung = CW_MAX(Q.fail_rung, Q.rung);
    Q.retrying = false;
    set_rung(Q.rung + 1);
    changed();
  } else if (Q.gpu_timed && Q.frames > 300 && Q.avg < budget * 0.55f && Q.rung > 0 && Q.rung - 1 > Q.fail_rung) {
    log_step(Q.rung - 1, "up:", budget);
    set_rung(Q.rung - 1);
    changed();
  }
}

/* ── a settings entry ──────────────────────────────────────────────── */

/* the choices in order: the presets, then Auto */
static int choice_now(void) { return Q.mode == MODE_AUTO ? CW_QUALITY_COUNT : Q.level; }
static void choose(int c) {
  if (c == CW_QUALITY_COUNT) {
    Q.chosen = true;
    auto_start(Q.mode == MODE_AUTO ? Q.rung : 0);
  } else cw_quality_set((cw_quality)c, true);
}
void cw_quality_cycle(void) {
  init_once();
  if (forced) return;
  choose((choice_now() + 1) % (CW_QUALITY_COUNT + 1)); /* from Custom: the preset after the one it came from */
}
void cw_quality_cycle_back(void) {
  init_once();
  if (forced) return;
  int c = choice_now();
  if (Q.mode == MODE_CUSTOM) c++; /* back to the preset it came from */
  choose((c + CW_QUALITY_COUNT) % (CW_QUALITY_COUNT + 1));
}

const char *cw_quality_label(void) {
  return Q.mode == MODE_AUTO ? "Auto" : Q.mode == MODE_CUSTOM ? "Custom" : NAMES[Q.level];
}
const char *cw_render_res_label(void) {
  static char buf[16];
  int w = 0, h = 0;
  cw_render_size(&w, &h);
  snprintf(buf, sizeof buf, "%dp", h);
  return buf;
}

/* The save word.
 *   v2 (written now): bits 0-2 = 7; bits 3-5 the choice (0..4 a preset, 5 Auto, 6 Custom); bits 6-8 Resolution;
 *   Auto: bits 9-12 the rung; Custom: bit 13 ambient occlusion, 14-16 shadows, 17-18 anti-aliasing, 19-21 effects,
 *   22-29 the game's levers (2 bits each); bit 30 the Upscaler (any choice). The Display resolution (0 Auto, 1..4 720p,
 *   1080p, 1440p, 2160p) is in three bits the choice leaves free: 13-15 under Auto, 9-11 under a preset or Custom. An
 *   engine from before it reads those bits as nothing and keeps the rest. 31 bits.
 *   Older words (read as before): 0 none, 1-4 Low..Ultra + 1, 5 Auto (its old ladder's rung in bits 3-5), 6 Custom
 *   (bits 3-5 resolution, 6 ssao, 7-8 shadows Low..Ultra, 9-10 aa Off/FXAA/SMAA, 11-12 effects Low..Ultra, 13-20 levers). */
enum { W_V2 = 7, C_AUTO = 5, C_CUSTOM = 6 };
uint32_t cw_quality_saved(void) {
  uint32_t res = (uint32_t)Q.user_res << 6 | (uint32_t)(Q.v[CW_GFX_UPSCALER] & 1) << 30;
  uint32_t disp = (uint32_t)(Q.display_kept & 7);
  res |= disp << (Q.mode == MODE_AUTO ? 13 : 9);
  if (Q.mode == MODE_AUTO) { /* a rung still being retried is not saved; a game's own Auto default counts once it has stepped
                             * down from where it started */
    int rung = CW_MIN(Q.rung + Q.retrying, LADDER_N - 1);
    return Q.chosen || rung > auto_from ? W_V2 | (uint32_t)C_AUTO << 3 | res | (uint32_t)rung << 9 : 0;
  }
  if (!Q.chosen) return 0;
  if (Q.mode == MODE_PRESET) return W_V2 | (uint32_t)Q.level << 3 | res;
  uint32_t w = W_V2 | (uint32_t)C_CUSTOM << 3 | res | (uint32_t)Q.v[CW_GFX_SSAO] << 13 | (uint32_t)Q.v[CW_GFX_SHADOWS] << 14 |
               (uint32_t)Q.v[CW_GFX_AA] << 17 | (uint32_t)Q.v[CW_GFX_EFFECTS] << 19;
  for (int i = 0; i < Q.n_levers; i++) w |= (uint32_t)(Q.v[CW_GFX_ENGINE_COUNT + i] & 3) << (22 + 2 * i);
  return w;
}

/* a Custom choice's settings (Resolution already set): its preset if they match one */
static void restore_custom(const uint8_t v[P_N], uint32_t levers) {
  for (int i = 0; i < P_N; i++) Q.v[P_SETTING[i]] = (uint8_t)CW_MIN(v[i], VALUES[P_SETTING[i]] - 1);
  for (int i = 0; i < Q.n_levers; i++) Q.v[CW_GFX_ENGINE_COUNT + i] = (uint8_t)CW_MIN((levers >> (2 * i)) & 3, (uint32_t)Q.levers[i].count - 1);
  Q.chosen = true;
  int p = matching_preset();
  Q.mode = p >= 0 ? MODE_PRESET : MODE_CUSTOM;
  Q.level = p >= 0 ? p : Q.v[CW_GFX_EFFECTS];
  changed();
}
/* Auto from a saved rung: one rung up (a frame-timed run has no other way back, so one bad session would otherwise last for good) */
static void restore_auto(int rung) {
  Q.chosen = true;
  rung = CW_CLAMP(rung, 0, LADDER_N - 1);
  auto_start(rung > 0 ? rung - 1 : 0);
  Q.retrying = rung > 0;
}
static void restore_res(int res) {
  Q.user_res = (uint8_t)CW_CLAMP(res, 0, RES_N - 1);
  Q.v[CW_GFX_RESOLUTION] = Q.user_res;
}

/* the saved Display resolution: only where it applies (a cart), and a value this engine knows */
static void restore_display(int v) {
  if (v < 0 || v >= cw_gfx_value_count(CW_GFX_DISPLAY)) v = CW_GFX_DISPLAY_AUTO;
  Q.display = Q.display_kept = (uint8_t)v;
  cw__display_lines_apply(DISPLAY_LINES[v]);
}

static void restore_word(uint32_t saved);
void cw_quality_restore(uint32_t saved) {
  init_once();
  if (locked()) return;
  restore_word(saved);
  int hp = host_ctl == HOST_CTL_OVER_SAVE ? host_preset() : -1;
  if (hp >= 0) { /* the gate control: the host's preset over the player's saved choice */
    Q.mode = MODE_PRESET;
    apply_preset((cw_quality)hp);
    changed();
  }
}
static void restore_word(uint32_t saved) {
  uint32_t m = saved & 7;
  if (m == W_V2 || (v2_only && saved)) {
    uint32_t c = saved >> 3 & 7;
    restore_res((int)(saved >> 6 & 7));
    Q.v[CW_GFX_UPSCALER] = (uint8_t)(saved >> 30 & 1);
    if (c <= C_CUSTOM) restore_display((int)(saved >> (c == C_AUTO ? 13 : 9) & 7));
    if (c < CW_QUALITY_COUNT) cw_quality_set((cw_quality)c, true);
    else if (c == C_AUTO) restore_auto((int)(saved >> 9 & 15));
    else if (c == C_CUSTOM) {
      uint8_t v[P_N] = { (uint8_t)(saved >> 13 & 1), (uint8_t)(saved >> 14 & 7), (uint8_t)(saved >> 17 & 3), (uint8_t)(saved >> 19 & 7) };
      restore_custom(v, saved >> 22);
    }
    return;
  }
  /* an older engine's word */
  if (m >= 1 && m <= 4) { /* Low..Ultra: at 100% */
    restore_res(RES_100);
    cw_quality_set((cw_quality)m, true);
  } else if (m == 5) {
    int old = (int)(saved >> 3 & 7);
    restore_res(RES_100);
    restore_auto(OLD_RUNG[CW_MIN(old, 2)]);
  } else if (m == 6) {
    restore_res((int)(saved >> 3 & 7));
    static const uint8_t OLD_AA[4] = { AA_OFF, AA_FXAA, AA_FULL, AA_FULL }; /* the old SMAA kept the scene's MSAA: Full */
    uint8_t v[P_N] = { (uint8_t)(saved >> 6 & 1), (uint8_t)((saved >> 7 & 3) + 1), OLD_AA[saved >> 9 & 3], (uint8_t)((saved >> 11 & 3) + 1) };
    restore_custom(v, saved >> 13);
  }
}

/* names alike ignoring case, spaces and underscores ("distant_ground" is "Distant ground") */
static bool same_name(const char *a, const char *b) {
  for (;;) {
    while (*a == ' ' || *a == '_') a++;
    while (*b == ' ' || *b == '_') b++;
    char x = (char)(*a >= 'A' && *a <= 'Z' ? *a + 32 : *a), y = (char)(*b >= 'A' && *b <= 'Z' ? *b + 32 : *b);
    if (x != y) return false;
    if (!x) return true;
    a++, b++;
  }
}
static int setting_by_name(const char *n) {
  static const char *const short_names[CW_GFX_ENGINE_COUNT] = { "resolution", "ssao", "shadows", "aa", "effects", "upscaler" };
  if (same_name(n, "display") || same_name(n, "Display resolution")) return CW_GFX_DISPLAY;
  for (int i = 0; i < CW_GFX_ENGINE_COUNT; i++)
    if (same_name(n, short_names[i]) || same_name(n, SETTING_NAMES[i])) return i;
  for (int i = 0; i < Q.n_levers; i++)
    if (same_name(n, Q.levers[i].name)) return CW_GFX_ENGINE_COUNT + i;
  return -1;
}
/* a value as typed: its label ("minimal", "smaa", "75" or "75%" for Resolution), else its number; -1 unknown */
static int value_by_name(int s, const char *t) {
  for (int v = 0; v < cw_gfx_value_count(s); v++) {
    const char *nm = value_name(s, v);
    if (same_name(t, nm)) return v;
    if (s == CW_GFX_RESOLUTION) {
      char pct[8];
      snprintf(pct, sizeof pct, "%d", (int)(RES[v] * 100 + 0.5f));
      if (same_name(t, pct)) return v;
    }
  }
  if (s == CW_GFX_EFFECTS) {
    int q = preset_by_name(t);
    if (q >= 0) return q;
  }
  if (s == CW_GFX_DISPLAY) { /* its lines: "1080" is 1080p, never the value numbered 1080 */
    for (int v = 1; v < DISP_N; v++)
      if (atoi(t) == DISPLAY_LINES[v]) return v;
  }
  char *end;
  long v = strtol(t, &end, 10);
  return *t && !*end ? (int)v : -1;
}

static void cmd_quality(int argc, const char **argv, cw_reply *r) {
  /* an explicit request applies in a test run too (the same command on every
   * host: the run stays deterministic); only Auto and the player's saved
   * choice are locked there */
  if (argc > 1) {
    if (!strcasecmp(argv[1], "auto")) {
      if (!locked()) {
        Q.chosen = true;
        auto_start(0);
      }
    } else if (!strcasecmp(argv[1], "lock")) {
      cw__quality_lock();
    } else if (!strcasecmp(argv[1], "rung")) { /* Auto on a rung of its ladder: in a locked run it measures nothing, so it holds */
      int n = argc > 2 ? rung_by_name(argv[2]) : -1;
      if (n < 0) {
        cw_reply_error(r, "quality rung <0-6>: a rung of Auto's ladder (0 High .. 6 Very Low)");
        return;
      }
      Q.chosen = true;
      auto_start(n);
    } else if (!strcasecmp(argv[1], "fsr")) { /* fsr <sharpness> [denoise] */
      if (argc > 2) cw_quality_fsr_sharpness((float)atof(argv[2]));
      if (argc > 3) FSR.denoise = atoi(argv[3]) != 0;
    } else if (!strcasecmp(argv[1], "fsr_stage")) {
      const char *st = argc > 2 ? argv[2] : "";
      int v = !strcasecmp(st, "full") ? CW_FSR1_STAGE_FULL : !strcasecmp(st, "easu") ? CW_FSR1_STAGE_EASU
            : !strcasecmp(st, "input") ? CW_FSR1_STAGE_INPUT : -1;
      if (v < 0) {
        cw_reply_error(r, "quality fsr_stage full|easu|input");
        return;
      }
      FSR.stage = v;
    } else if (!strcasecmp(argv[1], "scope")) { /* scope push <setting>=<cap> ... | scope pop */
      if (argc > 2 && !strcasecmp(argv[2], "pop")) cw_quality_scope_pop();
      else if (argc > 3 && !strcasecmp(argv[2], "push")) {
        int8_t caps[CW_GFX_ENGINE_COUNT];
        memset(caps, -1, sizeof caps);
        for (int i = 3; i < argc; i++) {
          char nm[24];
          const char *eq = strchr(argv[i], '=');
          int s = -1;
          if (eq && eq - argv[i] < (int)sizeof nm) {
            memcpy(nm, argv[i], (size_t)(eq - argv[i]));
            nm[eq - argv[i]] = 0;
            s = setting_by_name(nm);
          }
          int v = s >= 0 && s < CW_GFX_ENGINE_COUNT ? value_by_name(s, eq + 1) : -1;
          if (v < 0) {
            cw_reply_error(r, "quality scope push <resolution|ssao|shadows|aa|effects>=<highest value> ...");
            return;
          }
          caps[s] = (int8_t)v;
        }
        cw_quality_scope_push("debug", caps);
      } else {
        cw_reply_error(r, "quality scope push <setting>=<cap> ... | quality scope pop");
        return;
      }
    } else if (!strcasecmp(argv[1], "set")) {
      int s = argc > 3 ? setting_by_name(argv[2]) : -1;
      int v = s >= 0 ? value_by_name(s, argv[3]) : -1;
      if (s < 0 || v < 0) {
        cw_reply_error(r, "quality set <resolution|ssao|shadows|aa|effects|upscaler|display|a game setting> <value>");
        return;
      }
      bool was_chosen = Q.chosen;
      set_value(s, v);
      Q.chosen = was_chosen || Q.chosen;
    } else {
      int q = preset_by_name(argv[1]);
      if (q < 0) {
        cw_reply_error(r, "quality: verylow, low, medium, high, ultra, auto or set <setting> <value>");
        return;
      }
      Q.chosen = true;
      Q.mode = MODE_PRESET;
      apply_preset((cw_quality)q);
      changed();
    }
  }
  cw_reply_printf(r, "{\"quality\":\"%s\",\"preset\":\"%s\",\"auto\":%s,\"rung\":%d,\"locked\":%s,\"cost_ms\":%.2f,\"gpu_timed\":%s,\"saved\":%u,\"host\":%d,\"host_start\":%s,\"settings\":{",
                  cw_quality_label(), NAMES[Q.level], cw_quality_is_auto() ? "true" : "false", Q.rung, locked() ? "true" : "false",
                  (double)cw_quality_auto_cost(), Q.gpu_timed ? "true" : "false", cw_quality_saved(), (int)host_q, host_start ? "true" : "false");
  for (int i = 0; i < cw_gfx_count(); i++) cw_reply_printf(r, "%s\"%s\":\"%s\"", i ? "," : "", cw_gfx_name(i), cw_gfx_value_label(i));
  cw_reply_printf(r, ",\"%s\":\"%s\"", cw_gfx_name(CW_GFX_DISPLAY), cw_gfx_value_label(CW_GFX_DISPLAY));
  cw_reply_printf(r, "},\"upscaler_drawn\":\"%s\",\"fsr_sharpness\":%g,\"fsr_denoise\":%s,\"fsr_stage\":%d,\"particles\":%g,\"density\":%g,\"flat\":%s}",
                  UPSCALERS[cw__quality_upscaler()], (double)FSR.sharpness, FSR.denoise ? "true" : "false", FSR.stage,
                  (double)fx()->particles, (double)fx()->density, flat ? "true" : "false");
}

/* ── scopes ───────────────────────────────────────────────────────── */

bool cw_quality_scope_push(const char *name, const int8_t caps[CW_GFX_ENGINE_COUNT]) {
  if (n_scopes >= SCOPE_MAX || !caps) {
    cw_warn("quality scope \"%s\": %s", name ? name : "", caps ? "too many open scopes" : "no caps");
    return false;
  }
  snprintf(SCOPES[n_scopes].name, sizeof SCOPES[n_scopes].name, "%s", name ? name : "");
  for (int i = 0; i < CW_GFX_ENGINE_COUNT; i++) SCOPES[n_scopes].cap[i] = caps[i] < 0 ? (int8_t)-1 : caps[i];
  n_scopes++;
  changed();
  return true;
}
void cw_quality_scope_pop(void) {
  if (n_scopes <= 0) return;
  n_scopes--;
  changed();
}
int cw_quality_scope_count(void) { return n_scopes; }

/* ── what the renderer asks ───────────────────────────────────────── */

/* CW_TEST_SSGI_IGNORE_PRESETS=1: ssgi_presets read as Ultra only, as before it existed (the control of
 * tests/ssgi-lambert.mjs's below-Ultra check) */
static bool ssgi_opt_in_ignored(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_SSGI_IGNORE_PRESETS"); v = e && atoi(e); }
  return v;
}

void cw__quality_post(cw_post_settings *s) {
  const effects *e = fx();
  if (s->ssao) {
    if (!ev(CW_GFX_SSAO)) s->ssao = false;
    else if (e->ssao <= 1) {
      s->ssao_slices = 1;
      s->ssao_steps = s->ssao_steps > 4 ? 4 : s->ssao_steps;
    } else if (e->ssao == 3) {
      s->ssao_slices = s->ssao_slices < 3 ? 3 : s->ssao_slices;
      s->ssao_steps = s->ssao_steps < 8 ? 8 : s->ssao_steps;
    }
  }
  /* SSR: off below Medium, fewer march steps on Medium, more on Ultra */
  if (s->ssr) {
    if (e->ssr <= 0) s->ssr = false;
    else s->ssr_quality = CW_MIN(1.0f, s->ssr_quality * e->ssr);
  }
  if (s->dof && !e->dof) s->dof = false;
  /* motion blur: off below Medium, fewer reads on Medium, more on Ultra */
  if (s->glints && e->motion_blur <= 0) s->glints = false; /* glints: off below Medium, as motion blur */
  if (s->motion_blur) {
    if (e->motion_blur <= 0) s->motion_blur = false;
    else s->motion_blur_samples = CW_CLAMP((int)((float)s->motion_blur_samples * e->motion_blur + 0.5f), 1, 32);
  }
  /* SSGI: Ultra only (several ms of an integrated GPU even at half resolution), unless the game names a lower preset
   * (ssgi_presets): there it keeps its values, capped below High (one slice; 8, 6, 4 steps at most) */
  if (s->ssgi && !e->ssgi) {
    int lowest = CW_QUALITY_ULTRA - CW_CLAMP((int)s->ssgi_presets, 0, CW_QUALITY_ULTRA), level = ev(CW_GFX_EFFECTS);
    if (ssgi_opt_in_ignored()) lowest = CW_QUALITY_ULTRA;
    if (level < lowest) s->ssgi = false;
    else if (level < CW_QUALITY_HIGH) {
      static const int STEPS[CW_QUALITY_HIGH] = { [CW_QUALITY_VERY_LOW] = 4, [CW_QUALITY_LOW] = 6, [CW_QUALITY_MEDIUM] = 8 };
      s->ssgi_slices = CW_MIN(s->ssgi_slices, 1);
      s->ssgi_steps = CW_MIN(s->ssgi_steps, STEPS[level]);
    }
  }
  if (s->bloom && e->bloom_levels < 0) s->bloom = false;
  else if (s->bloom && e->bloom_levels > 0 && s->bloom_levels > e->bloom_levels) s->bloom_levels = e->bloom_levels;
  int aa = ev(CW_GFX_AA);
  /* Off is no antialiasing at all: the post AA and the scene's MSAA (its cost back, on GL and WebGPU alike) */
  if (aa == AA_OFF) s->aa = CW_AA_NONE, s->msaa = 0;
  /* TAA is the scene's own antialiasing too: FXAA (Very Low, Low) draws without it and its velocity pass */
  bool had_taa = s->taa;
  if (aa <= AA_FXAA) s->taa = false;
  if (aa == AA_FXAA || aa == AA_SMAA) {
    /* the scene's MSAA off (unless the game keeps it), the post filter in its place; a scene with no AA at all keeps none */
    bool any = s->aa != CW_AA_NONE || s->msaa > 1 || had_taa;
    bool keep = Q.keep_msaa && s->msaa > 1;
    if (!keep) s->msaa = 0;
    if (aa == AA_FXAA) s->aa = any && !(keep && s->aa == CW_AA_NONE) ? CW_AA_FXAA : s->aa;
    else if (any && s->aa != CW_AA_FXAA && !(keep && s->aa == CW_AA_NONE)) s->aa = CW_AA_SMAA;
  }
}

static int shadows(void) { return ev(CW_GFX_SHADOWS); }
int cw__quality_shadow_size(int authored) {
  int sh = shadows();
  int s = authored;
  if (sh == SH_ULTRA) s = CW_MIN(authored * 2, 4096);
  else if (sh == SH_LOW || sh == SH_MEDIUM) s = CW_MIN(authored, 1024);
  else if (sh == SH_MIN) s = CW_CLAMP(authored / 2, 512, 1024);
  if (s > authored && sh != SH_ULTRA) s = authored; /* never above what the light asks below Ultra */
  return s < 256 ? (authored < 256 ? authored : 256) : s;
}
bool cw__quality_soft_shadows(void) { return shadows() >= SH_MEDIUM; }
int cw__quality_shadow_level(void) { return shadows(); }
int cw__quality_cascades(int authored) { return CW_MIN(authored, CASCADES[shadows()]); }
float cw__quality_shadow_distance(void) { int sh = shadows(); return sh == SH_MIN ? 0.5f : sh == SH_ULTRA ? 1.5f : 1.0f; }
bool cw__quality_local_shadows(void) { return shadows() > SH_MIN; }
float cw__quality_caster_min(void) { return CASTER_MIN[shadows()]; }
float cw__quality_lod_bias(void) { return fx()->lod_bias; }
int cw__quality_effects(void) { return ev(CW_GFX_EFFECTS); }
