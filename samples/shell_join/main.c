/* shell_join: the game shell's join screen opened in the middle of a match.
 *
 * Two players start. A pad that has no seat pressing A takes a seat at once (cw_shell_join_press, one press).
 * West (X) on any seated pad, or a pad that has no seat pressing Start, opens the join screen over the running match: a third and fourth pad take a seat with A, a seated pad leaves with B,
 * Start confirms and play carries on with the new seating (every seat keeps its number). The game only answers players_changed.
 *
 * Start on any pad at the title or on the join screen plays: a pad with no seat takes a free one first. shell_join_slow is
 * this game with two seats (so a third pad finds them taken) and a start that takes about 300 ms, a game loading its world:
 * "Starting..." is on screen before that work begins.
 *
 * SHELL_JOIN_PANEL=1 in a native build: draw the title down the left edge and let the shell handle taps.
 * SHELL_JOIN_PANEL=full shows all four game pages in the panel.
 * SHELL_SELECTION=0..3 (cw_test_env): the menus' selection style, COLOUR, MARKER, UNDERLINE or INVERSE.
 * SHELL_TWO_COLOUR=1 and its companions (samples/common/shell_two_colour.h): the shell in two colours, the game's picture too. */
#include <stdio.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/platform.h"
#include "cartwheel/render2d.h"
#include "cartwheel/shell.h"
#include "cartwheel/ui.h"
#include "../common/shell_two_colour.h"

#ifndef SHELL_JOIN_SEATS
#define SHELL_JOIN_SEATS 4
#endif
#ifndef SHELL_JOIN_START_WORK
#define SHELL_JOIN_START_WORK 0u
#endif

static struct {
  int32_t players;      /* the match's player count (the highest seat held plus one) */
  int32_t seats;        /* bit per seat held now */
  int32_t changes;      /* how many times players_changed answered */
  int32_t ticks;        /* play ticks (they stop under the join screen) */
  int32_t opened;       /* how many times the join screen was opened */
  int32_t pressed;      /* how many pads joined with one press */
  int32_t starts;       /* how many times the shell called start */
  float x[4];           /* each player's square, moved by its stick */
  cw_action left, right, open;
} G;

static void start(int players, void *user) {
  (void)user;
  G.players = players;
  G.seats = (1 << players) - 1;
  G.ticks = 0;
  G.starts++;
  for (volatile uint32_t i = 0; i < SHELL_JOIN_START_WORK; i = i + 1) {} /* loading (the clock stands still inside a frame) */
  for (int i = 0; i < 4; i++) G.x[i] = 80.0f + 60.0f * (float)i;
}
static void players_changed(int players, void *user) {
  (void)user;
  for (int i = G.players; i < players; i++) G.x[i] = 80.0f + 60.0f * (float)i; /* a new seat starts at its place */
  G.players = players;
  G.seats = 0;
  for (int i = 0; i < players; i++) G.seats |= cw_shell_seat_taken(i) ? 1 << i : 0;
  G.changes++;
}

/* The drawing and the hit areas share one layout. Leave the shell in
 * charge of who moves the selection and what each choice does. */
static void title_panel(cw_vec2 canvas, cw_shell_title_row *rows, int count, int selected, void *user) {
  (void)user;
  cw_font font = cw_ui_font_sans();
  float step = canvas.y / (count + 1);
  for (int i = 0; i < count; i++) {
    cw_rect r = cw_rect_make(0.04f * canvas.x, step * (0.5f + i), canvas.x * 0.43f, step * 0.9f);
    rows[i].bounds = r;
    cw_r2d_rect(r, cw_hex(i == selected ? 0xffda70ff : 0x0c1730ff));
    cw_text_style style = { .size = 24, .color = i == selected ? cw_hex(0x0c1730ff) : CW_WHITE };
    float width = cw_font_measure(font, rows[i].label, &style).width;
    if (width > r.w - 32) style.size *= (r.w - 32) / width;
    float height = cw_text_drawn_size(font, style.size);
    cw_r2d_text(font, rows[i].label, cw_v2(r.x + 16, r.y + (r.h - height) * 0.5f), &style);
  }
}

static void init(void *user) {
  (void)user;
  /* SHELL_JOIN_FONT=mono: the shell in the wide monospaced font, as a game with a wide font of its own (the graphics page
   * at 200% is laid out from its measured text: the quality-menu-wide gate) */
  const char *font = getenv("SHELL_JOIN_FONT");
  /* SHELL_JOIN_SEATS=1..4: this many seats instead of the build's (the join screen centres its row for any count) */
  const char *seats = getenv("SHELL_JOIN_SEATS");
  int max_players = seats && *seats >= '1' && *seats <= '4' ? *seats - '0' : SHELL_JOIN_SEATS;
  const char *layout = getenv("SHELL_JOIN_PANEL");
  bool full = layout && !strcmp(layout, "full");
  bool panel = full || (layout && !strcmp(layout, "1"));
  cw_shell_init(&(cw_shell_desc){ .title = "Join Demo",
                                  .title_items = { panel ? "Credits" : NULL, panel ? "How to play" : NULL,
                                                   full ? "Records" : NULL, full ? "Challenges" : NULL },
                                  .draw_title = panel ? title_panel : NULL,
                                  .max_players = max_players, .start = start,
                                  .players_changed = players_changed,
                                  .draw_background = two_background_wanted(),
                                  .font = font && !strcmp(font, "mono") ? cw_ui_font_mono() : (cw_font){ 0 } });
  G.left = cw_action_add("left", 0.2f);
  G.right = cw_action_add("right", 0.2f);
  G.open = cw_action_add("join", 0.5f);
  cw_action_bind_text(G.left, "key:left, axis:lx-");
  cw_action_bind_text(G.right, "key:right, axis:lx+");
  cw_action_bind_text(G.open, "pad:west, key:j");
  cw_debug_i32("game.players", &G.players);
  cw_debug_i32("game.seats", &G.seats);
  cw_debug_i32("game.changes", &G.changes);
  cw_debug_i32("game.ticks", &G.ticks);
  cw_debug_i32("game.opened", &G.opened);
  cw_debug_i32("game.pressed", &G.pressed);
  cw_debug_i32("game.starts", &G.starts);
}

static void fixed_update(void *user, double dt) {
  (void)user;
  const char *sel = cw_test_env("SHELL_SELECTION"); /* 0..3: the menus' selection style (cw_shell_set_selection) */
  if (sel && *sel) cw_shell_set_selection((cw_shell_selection)atoi(sel));
  two_colour_tick();
  if (!cw_shell_update()) return; /* a menu, or the join screen, owns this tick */
  if (cw_shell_join_press()) G.pressed++; /* a pad without a seat pressed A: seated already */
  bool ask = cw_shell_join_requested();   /* Start on a pad without a seat: offer the join screen */
  for (int p = 0; p < G.players; p++) {
    if (!((G.seats >> p) & 1)) continue; /* an empty seat */
    G.x[p] += cw_input_axis(p, G.left, G.right) * 200.0f * (float)dt;
    if (cw_action_just_pressed(p, G.open)) ask = true;
  }
  if (ask && cw_shell_join_open()) G.opened++;
  G.ticks++;
}

static void render(void *user, double alpha) {
  (void)user, (void)alpha;
  static const uint32_t col[4] = { 0xe05050ff, 0x50a0e0ff, 0x60d070ff, 0xe0c040ff };
  bool two = two_on(); /* the game's picture in the shell's two colours */
  cw_r2d_begin(&(cw_r2d_pass_desc){ .clear = true, .clear_color = two ? two_paper() : cw_hex(0x1c1e26ff) });
  if (cw_shell_screen_now() == CW_SHELL_PLAY || cw_shell_screen_now() == CW_SHELL_JOIN)
    for (int p = 0; p < G.players; p++)
      if ((G.seats >> p) & 1) cw_r2d_rect(cw_rect_make(two ? floorf(G.x[p]) : G.x[p], 60.0f + 70.0f * (float)p, 50, 50), two ? two_ink() : cw_hex(col[p]));
  /* the HUD: only in play, never under the menus (cw_shell_hud_shown) */
  if (cw_shell_hud_shown()) {
    char line[32];
    snprintf(line, sizeof line, "Players %d", G.players);
    cw_r2d_text(cw_ui_font_sans(), line, cw_v2(16, 16), &(cw_text_style){ .size = 360.0f * 0.03f, .color = CW_WHITE });
  }
  cw_r2d_end();
  cw_shell_draw(); /* the menus, in their own pass */
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  return (cw_app_desc){
    .title = "cartwheel shell join",
    .width = 640,
    .height = 360,
    .init = init,
    .fixed_update = fixed_update,
    .render = render,
    .save = cw_shell_save_region(),
    .save_size = cw_shell_save_region_size(),
    .debug = true,
    .user = &G,
  };
}
