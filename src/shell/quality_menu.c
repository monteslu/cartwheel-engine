/* The graphics settings page (cartwheel/quality_menu.h). */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/quality_menu.h"
#include "../render2d/text_raw.h"
#include "cartwheel/prompt.h"
#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/quality.h"
#include "cartwheel/ui.h"

enum { MAX_ROWS = 2 + CW_GFX_ENGINE_COUNT + CW_GFX_MAX_LEVERS };

static struct {
  bool open, changed;
  int row;
  uint64_t last_frame;
  float prev_lx[CW_MAX_PADS], prev_ly[CW_MAX_PADS];
  cw_rect rects[MAX_ROWS];
  int n_rects;
  float overflow; /* debug field quality_menu.overflow: canvas pixels the widest row ran past either edge (0: it fits) */
} M = { .last_frame = UINT64_MAX };

/* rows: 0 the preset, 1..count the settings, then Back */
static int rows(void) { return 2 + cw_gfx_count(); }
static int back_row(void) { return rows() - 1; }

/* debug channel: "quality_menu [1|0]" opens or closes the page (a test's screenshot of it) */
static void cmd_menu(int argc, const char **argv, cw_reply *r) {
  if (argc > 1) {
    if (argv[1][0] == '1') cw_quality_menu_open();
    else cw_quality_menu_close();
  }
  cw_reply_printf(r, "{\"open\":%s,\"row\":%d}", M.open ? "true" : "false", M.row);
}
void cw__quality_menu_register(void); /* quality.c, at startup */
void cw__quality_menu_register(void) {
  static bool done;
  if (done) return;
  done = true;
  cw_debug_command("quality_menu", "quality_menu [1|0]: the graphics settings page (cartwheel/quality_menu.h)", cmd_menu);
  cw_debug_f32("quality_menu.overflow", &M.overflow);
}

/* CW_TEST_QUALITY_MENU_OPEN_PRESS=1 (native, tests/quality-auto-default.mjs control): the old page, which read the press
 * that opened it when the game opened it from a tick and the frame ran another tick after it */
static bool open_press_control(void) {
#if !CW_CART
  static int v = -1;
  if (v < 0) v = getenv("CW_TEST_QUALITY_MENU_OPEN_PRESS") && atoi(getenv("CW_TEST_QUALITY_MENU_OPEN_PRESS")) > 0;
  return v;
#else
  return false;
#endif
}

void cw_quality_menu_open(void) {
  M.open = true;
  M.changed = false;
  M.row = 0;
  M.n_rects = 0;
  /* the press that opened it is not the page's: cw_quality_menu_update reads this frame's input from the next frame on
   * (a game that opens it from a fixed tick runs a second tick in a slow frame, whose update read the same press as
   * accept and turned High into Ultra) */
  if (!open_press_control()) M.last_frame = cw_frame_index();
}
void cw_quality_menu_close(void) { M.open = false; }
bool cw_quality_menu_is_open(void) { return M.open; }
bool cw_quality_menu_changed(void) { return M.changed; }

static void change(int row, int dir) {
  if (row == 0) {
    if (dir < 0) cw_quality_cycle_back();
    else cw_quality_cycle();
  } else if (row < back_row()) cw_gfx_step(row - 1, dir);
  else return;
  M.changed = true;
}

void cw_quality_menu_input(int dy, int dx, bool accept, bool back) {
  if (!M.open) return;
  int n = rows();
  if (dy) M.row = ((M.row + dy) % n + n) % n;
  if (dx) change(M.row, dx);
  if (accept) {
    if (M.row == back_row()) M.open = false;
    else change(M.row, 1);
  }
  if (back) M.open = false;
}

bool cw_quality_menu_tap(cw_vec2 p) {
  if (!M.open) return false;
  for (int i = 0; i < M.n_rects; i++) {
    cw_rect r = M.rects[i];
    if (p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h) {
      M.row = i;
      cw_quality_menu_input(0, 0, true, false);
      return true;
    }
  }
  return false;
}

bool cw_quality_menu_update(void) {
  if (!M.open) return false;
  if (cw_frame_index() == M.last_frame) return true;
  M.last_frame = cw_frame_index();
  const cw_raw_input *in = cw_input_raw();
  if (!in) return true;
  const uint8_t *k = in->keys_pressed;
  /* SDL scancodes: arrows, W A S D, Return, Space, Escape, Backspace */
  int dy = (k[81] || k[22]) - (k[82] || k[26]);
  int dx = (k[79] || k[7]) - (k[80] || k[4]);
  bool accept = k[40] || k[44], back = k[41] || k[42];
  for (int p = 0; p < CW_MAX_PADS; p++) {
    const cw_pad_state *pd = &in->pads[p];
    if (!pd->connected) {
      M.prev_lx[p] = M.prev_ly[p] = 0;
      continue;
    }
    uint32_t b = pd->pressed;
    if (b & (1u << CW_PAD_UP)) dy = -1;
    if (b & (1u << CW_PAD_DOWN)) dy = 1;
    if (b & (1u << CW_PAD_LEFT)) dx = -1;
    if (b & (1u << CW_PAD_RIGHT)) dx = 1;
    if (b & (1u << CW_PAD_SOUTH)) accept = true;
    if (b & (1u << CW_PAD_EAST)) back = true;
    /* the left stick: past half way, once per push */
    float lx = pd->axes[CW_AXIS_LX], ly = pd->axes[CW_AXIS_LY];
    if (ly < -0.5f && M.prev_ly[p] >= -0.5f) dy = -1;
    if (ly > 0.5f && M.prev_ly[p] <= 0.5f) dy = 1;
    if (lx < -0.5f && M.prev_lx[p] >= -0.5f) dx = -1;
    if (lx > 0.5f && M.prev_lx[p] <= 0.5f) dx = 1;
    M.prev_lx[p] = lx;
    M.prev_ly[p] = ly;
  }
  if ((in->mouse_pressed & 1) && cw_quality_menu_tap(cw_r2d_window_to_canvas(cw_v2(in->mouse_x, in->mouse_y)))) return true;
  cw_quality_menu_input(dy, dx, accept, back);
  return true;
}

/* two colours (cw_quality_menu_style.two_colour): this draw's ink and paper, every element one or the other */
static struct { bool on; cw_color ink, paper; } Q2;
static cw_text_style text_style(float size, cw_color c) {
  return (cw_text_style){ .size = size, .color = c, .outline_width = size * 0.06f, .outline_color = Q2.on ? Q2.paper : cw_rgba(0, 0, 0, 0.8f) };
}
static float text_w(cw_font f, const char *s, float size) {
  cw_text_style st = text_style(size, cw_rgba(1, 1, 1, 1));
  return cw_font_measure(f, s, &st).width;
}
static bool text_plain; /* the next text() without its outline (the highlighted row on its INVERSE plate) */
static void text(cw_font f, const char *s, float x, float y, float size, cw_color c, int align /* 0 left 1 center 2 right */) {
  cw_text_style st = text_style(size, c);
  if (text_plain) st.outline_width = 0, text_plain = false;
  if (align) {
    cw_text_metrics m = cw_font_measure(f, s, &st);
    x -= align == 1 ? m.width * 0.5f : m.width;
  }
  cw_r2d_text(f, s, cw_v2(x, y), &st);
}

/* CW_TEST_QUALITY_MENU=centre: the columns split at the centre whatever their widths (the layout before; a gate's control) */
static bool centre_test(void) {
  static int v = -1;
  if (v < 0) {
    const char *e = getenv("CW_TEST_QUALITY_MENU");
    v = e && !strcmp(e, "centre");
  }
  return v;
}

/* the hint line: the shell's menu actions as button prompts, broken into lines when too wide (frame arena) */
static const char *fit_hint(cw_font f, const char *markup, float size, float maxw) {
  if (cw_prompt_text_size(f, markup, -1, size).x <= maxw) return markup;
  size_t n = strlen(markup), k = 0;
  char *o = cw_frame_alloc(n + 1);
  for (size_t i = 0; i < n;) {
    if (!strncmp(markup + i, "    ", 4)) {
      o[k++] = '\n';
      i += 4;
    } else o[k++] = markup[i++];
  }
  o[k] = 0;
  return o;
}

/* Sizes at a text scale of 100% are shares of the canvas height; every gap comes from the size the text draws at
 * (cw_text_drawn_size), so at 200% the rows that no longer fit scroll with the highlighted one. */
void cw_quality_menu_draw(const cw_quality_menu_style *style) {
  if (!M.open) return;
  cw_quality_menu_style st = style ? *style : (cw_quality_menu_style){ 0 };
  if (!st.font.id) st.font = cw_ui_font_sans();
  if (st.accent.a == 0) st.accent = cw_rgba(1.0f, 0.78f, 0.25f, 1);
  int sel_style = st.selection >= 0 && st.selection <= 3 ? st.selection : 0;
  cw_color sel_text = st.selection_text.a > 0 ? st.selection_text : cw_rgba(0.02f, 0.02f, 0.05f, 1);
  if (!st.set_backdrop) st.backdrop = cw_rgba(0.02f, 0.02f, 0.05f, 0.92f);
  if (!st.title) st.title = "Graphics";
  /* two colours: ink for text, marks and the INVERSE plate (COLOUR cannot show: INVERSE), paper behind and round them;
   * every edge one bit (cw__r2d_set_hard), the backdrop opaque paper, no faint plate */
  Q2.on = st.two_colour;
  cw_color white = cw_rgba(1, 1, 1, 1), row_c = cw_rgba(1, 1, 1, 0.88f), mark = cw_rgba(1, 1, 1, 0.7f);
  if (Q2.on) {
    Q2.ink = st.ink.a > 0 ? cw_rgba(st.ink.r, st.ink.g, st.ink.b, 1) : white;
    Q2.paper = st.paper.a > 0 ? cw_rgba(st.paper.r, st.paper.g, st.paper.b, 1) : cw_rgba(0.02f, 0.02f, 0.05f, 1);
    st.accent = white = row_c = mark = Q2.ink;
    sel_text = Q2.paper;
    if (sel_style == 0) sel_style = 3;
    if (st.backdrop.a > 0) st.backdrop = Q2.paper;
    cw__r2d_set_hard(true);
    cw__prompt_two_colour(true, Q2.ink, Q2.paper);
  }
  cw_vec2 sz = cw_r2d_canvas_size();
  float u = st.size > 0 ? st.size : sz.y / 24.0f, d = cw_text_drawn_size(st.font, u);
  if (st.backdrop.a > 0) cw_r2d_rect(cw_rect_make(0, 0, sz.x, sz.y), st.backdrop);
  float cx = sz.x * 0.5f;
  text(st.font, st.title, cx, sz.y * 0.08f, u * 1.6f, white, 1);
  /* the hint first: the rows stop above it */
  const char *hint = NULL;
  float hs = u * 0.75f, foot = sz.y - u * 1.0f, hint_h = 0;
  bool prompts = !cw_quality_is_auto() && cw_action_find("ui_up") >= 0 && cw_action_find("ui_left") >= 0 && cw_action_find("ui_back") >= 0;
  if (cw_quality_is_auto()) hint = "Auto keeps the frame under budget by changing these as you play";
  else if (prompts) hint = fit_hint(st.font, "{ui_up|ui_down} choose    {ui_left|ui_right} change    {ui_back} back", hs, sz.x * 0.94f);
  else hint = "up and down to choose, left and right to change";
  if (prompts) hint_h = cw_prompt_text_size(st.font, hint, -1, hs).y;
  else {
    cw_text_style hst = { .size = u * 0.7f, .wrap_width = sz.x * 0.94f, .align = CW_ALIGN_CENTER };
    hint_h = cw_font_measure(st.font, hint, &hst).height;
  }
  /* two columns about the centre: names right-aligned left of it, values left-aligned right of it */
  int n = rows();
  float step = d * 1.45f, gap = d * 0.8f, top = sz.y * 0.08f + cw_text_drawn_size(st.font, u * 1.6f) * 1.3f;
  float y = fmaxf(sz.y * 0.08f + u * 2.6f, top), bottom = foot - hint_h - d * 0.4f;
  int first = 0, count = n;
  if ((float)n * step + d * 0.65f > bottom - y) { /* scroll, the highlighted row in view */
    y += d * 0.5f;
    count = CW_MAX(1, (int)((bottom - y - d * 0.5f) / step));
    first = CW_CLAMP(M.row - count / 2, 0, n - count);
  }
  float y_top = y;
  M.n_rects = n < MAX_ROWS ? n : MAX_ROWS;
  /* the two columns from their measured widths: the widest name and value side by side, the pair centred on the
   * canvas (a long value such as "100%  1920x1080" pushes the split left), and the row text smaller only when even
   * that is wider than the canvas */
  float wn = 0, wv = 0;
  for (int i = 0; i < n && i < MAX_ROWS; i++) {
    if (i == back_row()) continue;
    wn = fmaxf(wn, text_w(st.font, i == 0 ? "Preset" : cw_gfx_name(i - 1), u));
    wv = fmaxf(wv, text_w(st.font, cw_frame_printf("<  %s  >", i == 0 ? cw_quality_label() : cw_gfx_value_label(i - 1)), u));
  }
  float avail = sz.x * 0.94f, ru = u;
  bool centre = centre_test(); /* the control: the old split at the centre, at the full size */
  if (!centre && wn + wv + gap * 2 > avail) {
    float k = (avail - gap * 2) / fmaxf(wn + wv, 1.0f);
    ru = u * k, wn *= k, wv *= k;
  }
  float split = centre ? cx : cx + (wn - wv) * 0.5f;
  M.overflow = fmaxf(0.0f, fmaxf(wn - (split - gap), split + gap + wv - sz.x));
  float rw = fminf(sz.x * 0.96f, fmaxf(fmaxf(d * 30, sz.x * 0.6f), wn + wv + gap * 2 + d));
  for (int i = 0; i < M.n_rects; i++) M.rects[i] = cw_rect_make(0, 0, 0, 0);
  for (int i = first; i < first + count && i < MAX_ROWS; i++) {
    bool sel = i == M.row;
    cw_color c = sel ? (sel_style == 3 ? sel_text : st.accent) : row_c;
    if (i == back_row() && first == 0 && count == n) y += d * 0.3f;
    cw_rect r = cw_rect_make(cx - rw * 0.5f, y - d * 0.2f, rw, step * 0.92f);
    if (sel && (sel_style == 3 || !Q2.on)) cw_r2d_rect(r, sel_style == 3 ? st.accent : cw_rgba(1, 1, 1, 0.08f));
    float x0 = cx, x1 = cx; /* the row's text from x0 to x1 (the selection's mark) */
    if (i == back_row()) {
      float bw = text_w(st.font, "Back", u);
      text_plain = sel && sel_style == 3;
      text(st.font, "Back", cx, y, u, c, 1);
      x0 = cx - bw * 0.5f, x1 = cx + bw * 0.5f;
    } else {
      const char *name = i == 0 ? "Preset" : cw_gfx_name(i - 1);
      char val[64];
      if (i == 0) snprintf(val, sizeof val, "<  %s  >", cw_quality_label());
      else snprintf(val, sizeof val, "<  %s  >", cw_gfx_value_label(i - 1));
      text_plain = sel && sel_style == 3;
      text(st.font, name, split - gap, y, ru, c, 2);
      text_plain = sel && sel_style == 3;
      text(st.font, val, split + gap, y, ru, c, 0);
      if (sel && (sel_style == 1 || sel_style == 2)) x0 = split - gap - text_w(st.font, name, ru), x1 = split + gap + text_w(st.font, val, ru);
    }
    if (sel && sel_style == 1) {
      cw_vec2 p[3] = { { x0 - d * 0.95f, y + d * 0.2f }, { x0 - d * 0.95f, y + d * 0.95f }, { x0 - d * 0.4f, y + d * 0.575f } };
      cw_r2d_polygon(p, 3, st.accent);
    } else if (sel && sel_style == 2) cw_r2d_rect(cw_rect_make(x0, y + d * 1.18f, x1 - x0, fmaxf(2.0f, d * 0.09f)), st.accent);
    M.rects[i] = r;
    y += step;
    if (i == 0 && count == n) y += d * 0.35f; /* the preset apart from the settings it sets */
  }
  float ms = d * 0.28f;
  if (first > 0) cw_r2d_polygon((cw_vec2[3]){ { cx - ms, y_top - d * 0.3f + ms * 0.5f }, { cx + ms, y_top - d * 0.3f + ms * 0.5f }, { cx, y_top - d * 0.3f - ms * 0.5f } }, 3, mark);
  if (first + count < n) cw_r2d_polygon((cw_vec2[3]){ { cx - ms, y + d * 0.05f - ms * 0.5f }, { cx + ms, y + d * 0.05f - ms * 0.5f }, { cx, y + d * 0.05f + ms * 0.5f } }, 3, mark);
  if (prompts) cw_prompt_text(st.font, hint, -1, cw_v2(cx, foot - hint_h), hs, Q2.on ? Q2.ink : cw_rgba(1, 1, 1, 0.75f), CW_ALIGN_CENTER);
  else cw_r2d_text(st.font, hint, cw_v2(cx - sz.x * 0.47f, foot - hint_h),
                   &(cw_text_style){ .size = u * 0.7f, .wrap_width = sz.x * 0.94f, .align = CW_ALIGN_CENTER,
                                     .color = Q2.on ? Q2.ink : cw_rgba(1, 1, 1, 0.6f), .outline_width = u * 0.042f,
                                     .outline_color = Q2.on ? Q2.paper : cw_rgba(0, 0, 0, 0.8f) });
  if (Q2.on) {
    cw__r2d_set_hard(false);
    cw__prompt_two_colour(false, Q2.ink, Q2.paper);
    Q2.on = false;
  }
}
