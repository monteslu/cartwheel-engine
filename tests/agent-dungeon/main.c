/* CPU grader fixture. Walk around a seeded obstacle, collecting a key on the way. */
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/project.h"
#include "cartwheel/scene_file.h"
#include <stdlib.h>
#include <stdio.h>

static int32_t seed, start, key, gate = 9, cell, move, held, won, rows[8];
static int bot, tick;
static cw_action actions[4];
static char names[8][16];

static void init(void *user) {
  (void)user;
  cw_project_load_input();
  const char *controls[] = {"move_left", "move_right", "move_up", "move_down"};
  for (int i=0; i<4; i++) actions[i] = cw_action_find(controls[i]);
  seed = atoi(getenv("DUNGEON_SEED"));
  bot = atoi(getenv("DUNGEON_BOT"));
  int column = 3 + seed % 4;
  key = atoi(getenv("DUNGEON_NO_KEY")) ? -1 : 16 + column;
  rows[1] = 2 | (1 << (2*(column-1)));
  rows[3] = 1 << (2*column);
  for (int i=0; i<8; i++) {
    snprintf(names[i],sizeof names[i],"game.row%d",i);
    cw_debug_i32(names[i],&rows[i]);
  }
  cw_debug_i32("game.seed",&seed);
  cw_debug_i32("game.start",&start);
  cw_debug_i32("game.key",&key);
  cw_debug_i32("game.exit",&gate);
  cw_debug_i32("game.cell",&cell);
  cw_debug_i32("game.move",&move);
  cw_debug_i32("game.held",&held);
  cw_debug_i32("game.won",&won);
}

static void fixed_update(void *user, double dt) {
  (void)user; (void)dt;
  move = 0;
  if (!tick++ || won) return;
  if (bot) move = !held ? (cell%8 < key%8 ? 2 : 4) : (cell%8 > 1 ? 1 : 3);
  else for (int i=0; i<4; i++) if (cw_action_pressed(0,actions[i])) move = i+1;
  const int offsets[] = {0,-1,1,-8,8};
  int next = cell + offsets[move];
  if (next<0 || next>=64 || abs(next%8-cell%8)>1 || ((rows[next/8]>>(2*(next%8)))&3)) return;
  if (next==gate && !held) return;
  cell = next;
  if (cell==key) held = 1;
  if (cell==gate) won = 1;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc; (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width=640, .height=360, .debug=true, .init=init, .fixed_update=fixed_update };
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene",&app);
}
