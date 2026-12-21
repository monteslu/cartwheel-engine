/* unit_quality: the graphics settings' choices and save words (cartwheel/quality.h), outside a deterministic run
 * (CW_PLAYER_TIMING: a deterministic run locks Auto and a saved choice out). tests/quality-unit.mjs runs it with each
 * case's control and the restart below.
 *   resolution   the player's 75% stays 75% on every preset and on Auto, the preset's name shown (not Custom), and a
 *                save round trip keeps both (control CW_TEST_QUALITY_OLD_RES: presets set 100% again, as before)
 *   save_compat  every word an older engine wrote (none, a preset byte, Auto rungs, Custom, with levers) restores the
 *                choice and settings it held (control CW_TEST_QUALITY_V2_ONLY: old words read with the new layout)
 *   levers       a lever's five preset values apply on each preset
 *   auto_jump    a slow host (CW_TEST_FRAME_MS=60, a 19 ms budget) starting at High is on the rung that fits within
 *                3 seconds of play (control CW_TEST_QUALITY_NO_JUMP: one rung every 150 frames)
 *   cycle        the graphics row steps through Very Low, Low, Medium, High, Ultra, Auto and back again
 *   upscaler     the Upscaler is the player's: every preset and Auto leave it, the preset's name stays, the save keeps it
 *   display      Display resolution (CW_TEST_DISPLAY=1 offers it natively as a cart does):
 *                Auto is the size the run starts at; 1080p and 1440p resize the output between two frames while the logical
 *                size stays; no preset, Auto or Resolution changes it; every choice's save word keeps it and an older
 *                engine's word reads as Auto; the graphics page asks before it keeps a larger size and goes back on
 *                no, on ten seconds of silence and when it is closed (control CW_TEST_DISPLAY_NO_TRIAL: kept at
 *                once); without CW_TEST_DISPLAY (a native window) it is not offered (control CW_TEST_DISPLAY=stuck:
 *                the engine before it, whose output stays the host's size)
 *   restart      QUALITY_PHASE=1 saves 75% and Medium through the shell; QUALITY_PHASE=2 (a new process on the same
 *                CW_SAVE_FILE) must load both */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/profile.h"
#include "../../src/render/resolution_timer.h"
#include "cartwheel/quality.h"
#include "cartwheel/quality_menu.h"
#include "cartwheel/shell.h"
#define CW_TEST_SAVE cw_shell_save_region()
#define CW_TEST_SAVE_SIZE cw_shell_save_region_size()
#include "test.h"

static bool timed(void) { return getenv("CW_PLAYER_TIMING") != NULL; }
static int phase(void) { const char *p = getenv("QUALITY_PHASE"); return p ? atoi(p) : 0; }

static bool label_is(const char *want) {
  bool ok = !strcmp(cw_quality_label(), want);
  if (!ok) cw_error("label %s, expected %s", cw_quality_label(), want);
  return ok;
}

static void test_resolution_queue(void) {
  cw_res_queue queue = { 0 };
  /* Two views of a pass, plus a different pass. A late readback from a
   * reused slot cannot count toward the current total. */
  for (uint64_t i = 0; i < 100; i++) {
    cw__res_arm(&queue, i, 1);
    for (int j = 0; j < 3; j++) cw__res_submit(&queue, i);
    if (i > CW_RES_DELAY) cw__res_arrive(&queue, i - CW_RES_DELAY - 1, 100);
    cw__res_arrive(&queue, i, 1);
    cw__res_arrive(&queue, i, 2);
    if (i != 2) cw__res_arrive(&queue, i, (float)i);
    if (i < CW_RES_DELAY) {
      CHECK(cw__res_take(&queue, i, 1) == 0);
      continue;
    }
    uint64_t source = i - CW_RES_DELAY;
    unsigned epoch = source == 3 ? 2 : 1;
    float expected = source == 2 || source == 3 ? 0 : 3 + (float)source;
    CHECK(cw__res_take(&queue, i, epoch) == expected);
    CHECK(cw__res_take(&queue, i, epoch) == 0);
  }
}

static void test_resolution(void) {
  test_resolution_queue();
  if (!timed() || phase()) return;
  cw_quality_set(CW_QUALITY_HIGH, true);
  cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_75);
  uint32_t saved = cw_quality_saved();
  cw_quality_dynamic_resolution(16, CW_GFX_RES_60);
  for (int i = 0; i < 30; i++) cw_quality_dynamic_sample(12);
  CHECK(cw_quality_dynamic_prediction() == 12);
  cw_quality_dynamic_sample(200);
  for (int i = 0; i < 12; i++) cw_quality_dynamic_sample(12);
  CHECK_EQ_INT(cw_gfx_effective(CW_GFX_RESOLUTION), CW_GFX_RES_75);
  for (int i = 0; i < 120; i++) cw_quality_dynamic_sample(25);
  CHECK_EQ_INT(cw_gfx_effective(CW_GFX_RESOLUTION), CW_GFX_RES_60);
  CHECK_EQ_INT(cw_quality_saved(), saved);
  CHECK_EQ_INT(cw_gfx_get(CW_GFX_RESOLUTION), CW_GFX_RES_75);
  for (int i = 0; i < 120; i++) cw_quality_dynamic_sample(0);
  CHECK_EQ_INT(cw_gfx_effective(CW_GFX_RESOLUTION), CW_GFX_RES_60);
  for (int i = 0; i < 330; i++) cw_quality_dynamic_sample(7);
  CHECK_EQ_INT(cw_gfx_effective(CW_GFX_RESOLUTION), CW_GFX_RES_75);
  for (int i = 0; i < 80; i++) cw_quality_dynamic_sample(32);
  cw_quality_dynamic_resolution(0, 0);
  CHECK_EQ_INT(cw_gfx_effective(CW_GFX_RESOLUTION), CW_GFX_RES_75);
  CHECK(cw_quality_dynamic_prediction() == 0);
  CHECK(label_is("High")); /* Resolution alone is no Custom */
  for (int q = 0; q < CW_QUALITY_COUNT; q++) {
    cw_quality_set((cw_quality)q, true);
    int r = cw_gfx_get(CW_GFX_RESOLUTION);
    CHECK_EQ_INT(r, CW_GFX_RES_75);
    CHECK(label_is(cw_quality_name((cw_quality)q)));
    /* a round trip through the save word, from a different choice */
    uint32_t w = cw_quality_saved();
    cw_quality_set(q == CW_QUALITY_HIGH ? CW_QUALITY_LOW : CW_QUALITY_HIGH, true);
    cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
    cw_quality_restore(w);
    int r2 = cw_gfx_get(CW_GFX_RESOLUTION);
    CHECK_EQ_INT(r2, CW_GFX_RES_75);
    CHECK(label_is(cw_quality_name((cw_quality)q)));
    cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_75);
    FOLD(w);
  }
  /* Auto: the cycle after Ultra */
  cw_quality_set(CW_QUALITY_ULTRA, true);
  cw_quality_cycle();
  CHECK(label_is("Auto"));
  int ra = cw_gfx_get(CW_GFX_RESOLUTION);
  CHECK_EQ_INT(ra, CW_GFX_RES_75);
  uint32_t w = cw_quality_saved();
  cw_quality_set(CW_QUALITY_LOW, true);
  cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
  cw_quality_restore(w);
  CHECK(label_is("Auto"));
  int ra2 = cw_gfx_get(CW_GFX_RESOLUTION);
  CHECK_EQ_INT(ra2, CW_GFX_RES_75);
  cw_quality_set(CW_QUALITY_HIGH, true);
  cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
}

/* the engine settings now as one comparable number */
static int settings(void) {
  int v = 0;
  for (int s = 0; s < CW_GFX_UPSCALER; s++) v = v * 8 + cw_gfx_get(s); /* the Upscaler is the player's alone, as Resolution */
  return v;
}
static int vec(int res, int ssao, int sh, int aa, int fx) { return (((res * 8 + ssao) * 8 + sh) * 8 + aa) * 8 + fx; }

typedef struct {
  uint32_t word;
  const char *label;
  int level, settings;
} old_case;

static void check_old(const old_case *c) {
  cw_quality_set(CW_QUALITY_HIGH, true);
  cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
  cw_quality_restore(c->word);
  bool ok = label_is(c->label);
  int lvl = cw_quality_get(), st = settings();
  CHECK(ok);
  CHECK_EQ_INT(lvl, c->level);
  CHECK_EQ_INT(st, c->settings);
  if (!ok || lvl != c->level || st != c->settings) cw_error("old word 0x%x", c->word);
  FOLD(st);
}

static void test_save_compat(void) {
  if (!timed() || phase()) return;
  enum { R100 = CW_GFX_RES_100, R75 = CW_GFX_RES_75 };
  const int HIGH = vec(R100, 1, CW_GFX_SHADOWS_HIGH, CW_GFX_AA_FULL, CW_QUALITY_HIGH);
  const old_case cases[] = {
    { 0, "High", CW_QUALITY_HIGH, HIGH }, /* nothing chosen: the choice before stands */
    { 1, "Low", CW_QUALITY_LOW, vec(R100, 0, CW_GFX_SHADOWS_LOW, CW_GFX_AA_FXAA, CW_QUALITY_LOW) },
    { 2, "Medium", CW_QUALITY_MEDIUM, vec(R100, 1, CW_GFX_SHADOWS_MEDIUM, CW_GFX_AA_SMAA, CW_QUALITY_MEDIUM) },
    { 3, "High", CW_QUALITY_HIGH, HIGH },
    { 4, "Ultra", CW_QUALITY_ULTRA, vec(R100, 1, CW_GFX_SHADOWS_ULTRA, CW_GFX_AA_FULL, CW_QUALITY_ULTRA) },
    /* Auto at its old rungs (High, Medium, Low), retried one rung up as before */
    { 5 | 0 << 3, "Auto", CW_QUALITY_HIGH, HIGH },
    { 5 | 1 << 3, "Auto", CW_QUALITY_HIGH, vec(R100, 1, CW_GFX_SHADOWS_MEDIUM, CW_GFX_AA_FULL, CW_QUALITY_HIGH) },
    { 5 | 2 << 3, "Auto", CW_QUALITY_MEDIUM, vec(R100, 0, CW_GFX_SHADOWS_MEDIUM, CW_GFX_AA_SMAA, CW_QUALITY_MEDIUM) },
    /* Custom: 75%, ambient occlusion off, shadows High, FXAA, effects Ultra */
    { 6 | 3 << 3 | 0 << 6 | 2 << 7 | 1 << 9 | 3 << 11, "Custom", CW_QUALITY_ULTRA,
      vec(R75, 0, CW_GFX_SHADOWS_HIGH, CW_GFX_AA_FXAA, CW_QUALITY_ULTRA) },
    /* Custom that is the old Low with every setting written out: Low */
    { 6 | 5 << 3 | 0 << 6 | 0 << 7 | 1 << 9 | 0 << 11, "Low", CW_QUALITY_LOW, vec(R100, 0, CW_GFX_SHADOWS_LOW, CW_GFX_AA_FXAA, CW_QUALITY_LOW) },
    /* Custom from High with SMAA (the old SMAA kept the scene's MSAA: Full) and shadows Low */
    { 6 | 5 << 3 | 1 << 6 | 0 << 7 | 2 << 9 | 2 << 11, "Custom", CW_QUALITY_HIGH,
      vec(R100, 1, CW_GFX_SHADOWS_LOW, CW_GFX_AA_FULL, CW_QUALITY_HIGH) },
  };
  for (size_t i = 0; i < CW_ARRAY_LEN(cases); i++) check_old(&cases[i]);
  cw_quality_set(CW_QUALITY_HIGH, true);
}

static int lever_a = -1, lever_b = -1;
static void test_levers(void) {
  static const char *const FOUR[] = { "None", "Few", "Some", "All" };
  static const char *const TWO[] = { "Off", "On" };
  lever_a = cw_quality_lever_add("Debris", FOUR, 4, (cw_quality_lever_presets){ .very_low = 0, .low = 1, .medium = 2, .high = 3, .ultra = 3 });
  lever_b = cw_quality_lever_add("Glints", TWO, 2, (cw_quality_lever_presets){ .very_low = 0, .low = 0, .medium = 1, .high = 1, .ultra = 1 });
  CHECK(lever_a == CW_GFX_ENGINE_COUNT && lever_b == CW_GFX_ENGINE_COUNT + 1);
  static const int WANT_A[CW_QUALITY_COUNT] = { 0, 1, 2, 3, 3 }, WANT_B[CW_QUALITY_COUNT] = { 0, 0, 1, 1, 1 };
  for (int q = 0; q < CW_QUALITY_COUNT; q++) {
    cw_quality_set((cw_quality)q, true);
    int a = cw_gfx_get(lever_a), b = cw_gfx_get(lever_b);
    CHECK_EQ_INT(a, WANT_A[q]);
    CHECK_EQ_INT(b, WANT_B[q]);
    FOLD(a), FOLD(b);
  }
  cw_quality_set(CW_QUALITY_HIGH, true);
  if (!timed() || phase()) return;
  /* an old Custom word with levers (bits 13+, two bits each): Debris Some, Glints Off */
  old_case c = { 6 | 5 << 3 | 1 << 6 | 2 << 7 | 2 << 9 | 2 << 11 | 2 << 13 | 0 << 15, "Custom", CW_QUALITY_HIGH, vec(5, 1, 3, 3, 3) };
  check_old(&c);
  int a = cw_gfx_get(lever_a), b = cw_gfx_get(lever_b);
  CHECK_EQ_INT(a, 2);
  CHECK_EQ_INT(b, 0);
  /* and the new word keeps them */
  uint32_t w = cw_quality_saved();
  cw_quality_set(CW_QUALITY_LOW, true);
  cw_quality_restore(w);
  int a2 = cw_gfx_get(lever_a), b2 = cw_gfx_get(lever_b);
  CHECK_EQ_INT(a2, 2);
  CHECK_EQ_INT(b2, 0);
  CHECK(label_is("Custom"));
  cw_quality_set(CW_QUALITY_HIGH, true);
}

static void test_auto_jump(void) {
  if (!timed() || phase() || !getenv("CW_TEST_FRAME_MS")) return;
  cw_quality_set(CW_QUALITY_HIGH, true);
  cw_quality_auto(false, 19);
  cw_quality_set(CW_QUALITY_ULTRA, true);
  cw_quality_cycle(); /* Auto, from its top rung (High) */
  CHECK(label_is("Auto"));
  int at = -1;
  for (int f = 0; f < 600 && at < 0; f++) {
    cw_quality_auto_measure(true);
    if (cw_quality_get() == CW_QUALITY_VERY_LOW) at = f;
    for (uint64_t t = cw_profile_now_ns(); cw_profile_now_ns() - t < 200000;) {}
  }
  cw_info("auto_jump: Very Low after %d frames", at);
  CHECK(at >= 0 && at <= 180); /* 3 seconds of play at 60 Hz */
  /* Auto never lowers Resolution, even with the old opt-in called: seven more seconds over budget at Very Low (that
   * opt-in's rungs below Very Low took one each 150 frames). A lower resolution and its upscaler are the player's choice. */
  cw_quality_full_resolution(false);
  cw_quality_auto(false, 10); /* Very Low (60 ms x 0.25) over a 10 ms budget */
  CHECK(label_is("Auto"));
  for (int f = 0; f < 420; f++) {
    cw_quality_auto_measure(true);
    for (uint64_t t = cw_profile_now_ns(); cw_profile_now_ns() - t < 200000;) {}
  }
  int res = cw_gfx_get(CW_GFX_RESOLUTION);
  CHECK_EQ_INT(res, CW_GFX_RES_100);
  CHECK(cw_quality_get() == CW_QUALITY_VERY_LOW);
  cw_quality_set(CW_QUALITY_HIGH, true);
}

/* the graphics row (the shell, the quality page) steps through every choice and back */
static void test_cycle(void) {
  if (phase()) return;
  static const char *const ORDER[] = { "Very Low", "Low", "Medium", "High", "Ultra", "Auto", "Very Low" };
  cw_quality_set(CW_QUALITY_VERY_LOW, true);
  for (int i = 1; i < (int)CW_ARRAY_LEN(ORDER); i++) {
    cw_quality_cycle();
    CHECK(label_is(ORDER[i]));
  }
  for (int i = (int)CW_ARRAY_LEN(ORDER) - 2; i >= 0; i--) {
    cw_quality_cycle_back();
    CHECK(label_is(ORDER[i]));
  }
  cw_quality_set(CW_QUALITY_HIGH, true);
}

/* the Upscaler: the player's alone, as Resolution: no preset sets it or reads it, a preset keeps its name, Auto stays
 * Auto, every preset and Auto rung leaves it, and the save word keeps it */
static void test_upscaler(void) {
  if (!timed() || phase()) return;
  cw_quality_set(CW_QUALITY_MEDIUM, true);
  int v0 = cw_gfx_get(CW_GFX_UPSCALER);
  CHECK_EQ_INT(v0, CW_GFX_UPSCALER_BICUBIC); /* the default */
  cw_gfx_set(CW_GFX_UPSCALER, CW_GFX_UPSCALER_FSR1);
  CHECK(label_is("Medium"));
  CHECK(!strcmp(cw_gfx_value_label(CW_GFX_UPSCALER), "FSR 1"));
  for (int q = 0; q < CW_QUALITY_COUNT; q++) {
    cw_quality_set((cw_quality)q, true);
    int v = cw_gfx_get(CW_GFX_UPSCALER);
    CHECK_EQ_INT(v, CW_GFX_UPSCALER_FSR1);
    uint32_t w = cw_quality_saved();
    cw_gfx_set(CW_GFX_UPSCALER, CW_GFX_UPSCALER_BICUBIC);
    cw_quality_restore(w);
    int v2 = cw_gfx_get(CW_GFX_UPSCALER);
    CHECK_EQ_INT(v2, CW_GFX_UPSCALER_FSR1);
    CHECK(label_is(cw_quality_name((cw_quality)q)));
  }
  cw_quality_set(CW_QUALITY_ULTRA, true);
  cw_quality_cycle(); /* Auto */
  cw_gfx_set(CW_GFX_UPSCALER, CW_GFX_UPSCALER_BICUBIC);
  CHECK(label_is("Auto"));
  int va = cw_gfx_get(CW_GFX_UPSCALER);
  CHECK_EQ_INT(va, CW_GFX_UPSCALER_BICUBIC);
  cw_quality_fsr_sharpness(5.0f);
  CHECK(cw_quality_fsr_sharpness_get() == 2.0f); /* clamped */
  cw_quality_fsr_sharpness(0.2f);
  cw_quality_set(CW_QUALITY_HIGH, true);
}

/* Display resolution. The suite's design size is 64x64 at a render scale of 8, so Auto (what the
 * run starts at) is 512x512 and 1080p is 1080x1080. */
static bool display_case(void) { return timed() && !phase() && getenv("CW_TEST_DISPLAY") != NULL; }
static bool label_of_display(const char *want) {
  bool ok = !strcmp(cw_gfx_value_label(CW_GFX_DISPLAY), want);
  if (!ok) cw_error("display label %s, expected %s", cw_gfx_value_label(CW_GFX_DISPLAY), want);
  return ok;
}
static void test_display(void) {
  if (!timed() || phase()) return;
  if (!getenv("CW_TEST_DISPLAY")) { /* a native window: the window is the output, nothing to choose */
    CHECK(!cw_gfx_offered(CW_GFX_DISPLAY));
    CHECK_EQ_INT(cw_gfx_value_count(CW_GFX_DISPLAY), 1);
    cw_gfx_set(CW_GFX_DISPLAY, CW_GFX_DISPLAY_1440);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_AUTO);
    CHECK(cw_gfx_offered(CW_GFX_RESOLUTION) && cw_gfx_offered(CW_GFX_UPSCALER));
    for (int i = 0; i < cw_gfx_count(); i++) CHECK(strcmp(cw_gfx_name(i), "Display resolution") != 0); /* not in the list */
    return;
  }
  CHECK(cw_gfx_offered(CW_GFX_DISPLAY));
  CHECK_EQ_INT(cw_gfx_value_count(CW_GFX_DISPLAY), 5);
  CHECK(!strcmp(cw_gfx_name(CW_GFX_DISPLAY), "Display resolution"));
  CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_AUTO);
  CHECK(label_of_display("Auto  512x512"));
  cw_quality_set(CW_QUALITY_HIGH, true);
  cw_gfx_set(CW_GFX_DISPLAY, CW_GFX_DISPLAY_1440);
  CHECK(label_is("High")); /* the output's size alone is no Custom */
  CHECK(label_of_display("1440x1440"));
  /* every preset, Auto and a Custom choice keep it, in the settings and through the save word (three bits: 13-15
   * under Auto, 9-11 otherwise): each value is put into a word and restored, then set and read back from the word */
  for (int c = 0; c < CW_QUALITY_COUNT + 2; c++) {
    if (c < CW_QUALITY_COUNT) cw_quality_set((cw_quality)c, true);
    else if (c == CW_QUALITY_COUNT) {
      cw_quality_set(CW_QUALITY_ULTRA, true);
      cw_quality_cycle(); /* Auto */
      CHECK(label_is("Auto"));
    } else {
      cw_quality_set(CW_QUALITY_HIGH, true);
      cw_gfx_set(CW_GFX_SSAO, CW_GFX_SSAO_OFF);
      cw_gfx_set(CW_GFX_SHADOWS, CW_GFX_SHADOWS_MINIMAL);
      CHECK(label_is("Custom"));
    }
    cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_75);
    cw_gfx_set(CW_GFX_UPSCALER, CW_GFX_UPSCALER_FSR1);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_1440); /* no preset, Auto or setting moved it */
    char was[16];
    snprintf(was, sizeof was, "%s", cw_quality_label());
    int shift = c == CW_QUALITY_COUNT ? 13 : 9;
    uint32_t base = cw_quality_saved() & ~(7u << shift);
    FOLD(base);
    for (int v = 0; v < 5; v++) {
      cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
      cw_gfx_set(CW_GFX_UPSCALER, CW_GFX_UPSCALER_BICUBIC);
      cw_quality_restore(base | (uint32_t)v << shift);
      CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), v);
      CHECK_EQ_INT(cw_quality_saved() >> shift & 7, v); /* and it is in the word again */
      CHECK_EQ_INT(cw_gfx_get(CW_GFX_RESOLUTION), CW_GFX_RES_75);
      CHECK_EQ_INT(cw_gfx_get(CW_GFX_UPSCALER), CW_GFX_UPSCALER_FSR1);
      CHECK(label_is(was));
      /* set by the game or a tool (cw_gfx_set): in the word at once */
      cw_gfx_set(CW_GFX_DISPLAY, (v + 2) % 5);
      CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), (v + 2) % 5);
      CHECK_EQ_INT(cw_quality_saved() >> shift & 7, (v + 2) % 5);
    }
    cw_quality_restore(base | (uint32_t)CW_GFX_DISPLAY_1440 << shift);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_1440);
    cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
    cw_gfx_set(CW_GFX_UPSCALER, CW_GFX_UPSCALER_BICUBIC);
  }
  /* a word from an engine before the setting (High, 75%: 7 | 3 << 3 | 3 << 6) holds none: Auto */
  cw_quality_restore(7u | 3u << 3 | 3u << 6);
  CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_AUTO);
  CHECK(label_is("High"));
  /* The graphics page asks before it keeps a larger size (row 1 is Display resolution here; Auto is 512x512, so
   * 720p is larger): the picture's size is the pick at once, the save word holds the size before until the player
   * accepts, and back, ten seconds of no answer or closing the page go back to it. A smaller size is kept at once. */
  {
    void cw__quality_menu_trial_tick(float seconds);
    cw_quality_set(CW_QUALITY_HIGH, true);
    cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
    cw_gfx_set(CW_GFX_DISPLAY, CW_GFX_DISPLAY_AUTO);
    cw_quality_menu_open();
    cw_quality_menu_input(1, 0, false, false); /* down to the row */
    cw_quality_menu_input(0, 1, false, false); /* right: 720p, on trial */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_720);
    CHECK_EQ_INT(cw_quality_saved() >> 9 & 7, CW_GFX_DISPLAY_AUTO); /* not kept yet */
    CHECK(!cw_quality_menu_changed());
    cw_quality_menu_input(1, 0, false, false); /* up and down do nothing under the question */
    cw_quality_menu_input(0, 0, true, false);  /* accept: keep */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_720);
    CHECK_EQ_INT(cw_quality_saved() >> 9 & 7, CW_GFX_DISPLAY_720);
    CHECK(cw_quality_menu_changed() && cw_quality_menu_is_open());
    cw_quality_menu_input(0, 1, false, false); /* 1080p on trial */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_1080);
    cw_quality_menu_input(0, 0, false, true);  /* back: the size before, the page stays open */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_720);
    CHECK_EQ_INT(cw_quality_saved() >> 9 & 7, CW_GFX_DISPLAY_720);
    CHECK(cw_quality_menu_is_open());
    cw_quality_menu_input(0, 1, false, false); /* 1080p on trial again: nobody answers */
    cw__quality_menu_trial_tick(9.0f);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_1080);
    cw__quality_menu_trial_tick(2.0f);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_720);
    cw_quality_menu_input(0, 1, false, false); /* on trial, then two more to the right under the question: 2160p */
    cw_quality_menu_input(0, 1, false, false);
    cw_quality_menu_input(0, 1, false, false);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_2160);
    CHECK_EQ_INT(cw_quality_saved() >> 9 & 7, CW_GFX_DISPLAY_720);
    cw_quality_menu_close();                   /* the game closed the page under the question */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_720);
    cw_quality_menu_open();
    cw_quality_menu_input(1, 0, false, false);
    cw_quality_menu_input(0, -1, false, false); /* left: Auto, fewer pixels, kept at once and no question */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_AUTO);
    CHECK_EQ_INT(cw_quality_saved() >> 9 & 7, CW_GFX_DISPLAY_AUTO);
    cw_quality_menu_input(1, 0, false, false); /* so down moves on to Resolution */
    cw_quality_menu_input(0, -1, false, false);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_RESOLUTION), CW_GFX_RES_85);
    cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
    cw_quality_menu_close();
  }
  /* Auto under the question: a size on trial that costs too much takes Auto down its ladder, and going back puts Auto
   * where it was (a frame-timed Auto never climbs back by itself); a kept larger size keeps the rung it reached, and
   * a kept smaller one starts Auto from the top again, as a run does */
  {
    cw_quality_set(CW_QUALITY_ULTRA, true);
    cw_quality_cycle(); /* Auto, on its top rung (High) */
    CHECK(label_is("Auto"));
    cw_gfx_set(CW_GFX_DISPLAY, CW_GFX_DISPLAY_720);
    cw_quality_menu_open();
    cw_quality_menu_input(1, 0, false, false);
    cw_quality_menu_input(0, 1, false, false); /* 1080p on trial */
    cw_free(cw_debug_run("quality rung 4"));   /* what Auto does over budget: Low */
    CHECK_EQ_INT(cw_quality_get(), CW_QUALITY_LOW);
    cw_quality_menu_input(0, 0, false, true);  /* go back */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_720);
    CHECK_EQ_INT(cw_quality_get(), CW_QUALITY_HIGH);
    CHECK(label_is("Auto"));
    cw_quality_menu_input(0, 1, false, false); /* on trial again, and kept this time */
    cw_free(cw_debug_run("quality rung 4"));
    cw_quality_menu_input(0, 0, true, false);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_1080);
    CHECK_EQ_INT(cw_quality_get(), CW_QUALITY_LOW);
    cw_quality_menu_input(0, -1, false, false); /* 720p: fewer pixels, kept at once */
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_720);
    CHECK_EQ_INT(cw_quality_get(), CW_QUALITY_HIGH);
    CHECK(label_is("Auto"));
    cw_quality_menu_close();
    cw_quality_set(CW_QUALITY_HIGH, true);
    cw_gfx_set(CW_GFX_DISPLAY, CW_GFX_DISPLAY_AUTO);
  }
  /* the step wraps: Auto, 720p, 1080p, 1440p, 2160p, Auto */
  for (int v = 1; v <= 5; v++) {
    cw_gfx_step(CW_GFX_DISPLAY, 1);
    CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), v % 5);
  }
  /* a scope caps nothing of it (its id is outside the list a cap array covers), and the list did not grow */
  CHECK(CW_GFX_DISPLAY >= CW_GFX_ENGINE_COUNT + CW_GFX_MAX_LEVERS);
  for (int i = 0; i < cw_gfx_count(); i++) CHECK(strcmp(cw_gfx_name(i), "Display resolution") != 0);
  cw_gfx_set(CW_GFX_DISPLAY, CW_GFX_DISPLAY_1080);
  int8_t caps[CW_GFX_ENGINE_COUNT] = { 0 };
  CHECK(cw_quality_scope_push("t", caps));
  CHECK_EQ_INT(cw_gfx_effective(CW_GFX_DISPLAY), CW_GFX_DISPLAY_1080);
  cw_quality_scope_pop();
  cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_100);
  CHECK(label_of_display("1080x1080"));
  /* the output is still the host's size in this frame: it changes between two frames (cw_test_late checks it) */
  int w0, h0;
  cw_drawable_size(&w0, &h0);
  CHECK_EQ_INT(w0, 512);
  CHECK_EQ_INT(h0, 512);
}
/* frame 2: the output took the 1080 lines test_display left chosen, and the logical size did not move */
void cw_test_late(void) {
  if (!display_case()) return;
  int before = cw_test_failed, w, h, lw, lh;
  cw_drawable_size(&w, &h);
  cw_window_size(&lw, &lh);
  CHECK_EQ_INT(w, 1080);
  CHECK_EQ_INT(h, 1080);
  CHECK_EQ_INT(lw, 64);
  CHECK_EQ_INT(lh, 64);
  CHECK(!strcmp(cw_gfx_value_label(CW_GFX_RESOLUTION), "100%  1080x1080"));
  CHECK_EQ_INT(cw_gfx_get(CW_GFX_DISPLAY), CW_GFX_DISPLAY_1080);
  CHECK_EQ_INT(cw_quality_saved() >> 9 & 7, CW_GFX_DISPLAY_1080);
  cw_info("quality.display_output: %s (%dx%d output, %dx%d logical)", cw_test_failed == before ? "ok" : "FAILED", w, h, lw, lh);
}

static void test_restart(void) {
  if (!timed() || !phase()) return;
  cw_shell_init(&(cw_shell_desc){ .title = "t", .max_players = 1 });
  if (phase() == 1) {
    cw_gfx_set(CW_GFX_RESOLUTION, CW_GFX_RES_75);
    cw_quality_set(CW_QUALITY_MEDIUM, true);
    cw_shell_save_commit();
    CHECK(label_is("Medium"));
  } else {
    int r = cw_gfx_get(CW_GFX_RESOLUTION);
    CHECK_EQ_INT(r, CW_GFX_RES_75);
    CHECK(label_is("Medium"));
  }
}

CW_TEST_SUITE("quality", { "resolution", test_resolution }, { "save_compat", test_save_compat }, { "levers", test_levers },
              { "auto_jump", test_auto_jump }, { "cycle", test_cycle }, { "upscaler", test_upscaler }, { "display", test_display }, { "restart", test_restart })
