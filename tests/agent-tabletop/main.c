/* Grader fixture only. No rendering or participant scoring. */
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/project.h"
#include "cartwheel/scene_file.h"

static int32_t board[2], turn=1, winner, cursor;
static cw_action keys[6];

static void init(void *user) {
  (void)user;
  cw_project_load_input();
  const char *controls[]={"move_left","move_right","move_up","move_down","place","reset"};
  for(int i=0;i<6;i++) keys[i]=cw_action_find(controls[i]);
  cw_debug_i32("game.p1",&board[0]);
  cw_debug_i32("game.p2",&board[1]);
  cw_debug_i32("game.turn",&turn);
  cw_debug_i32("game.winner",&winner);
  cw_debug_i32("game.cursor",&cursor);
}

static void fixed_update(void *user, double dt) {
  (void)user; (void)dt;
  if(cw_action_just_pressed(0,keys[5])) {
    board[0]=board[1]=cursor=winner=0;
    turn=1;
  }
  if(winner) return;
  if(cw_action_just_pressed(0,keys[0]) && cursor%5) cursor--;
  if(cw_action_just_pressed(0,keys[1]) && cursor%5<4) cursor++;
  if(cw_action_just_pressed(0,keys[2]) && cursor>=5) cursor-=5;
  if(cw_action_just_pressed(0,keys[3]) && cursor<20) cursor+=5;
  int bit=1<<cursor;
  if(!cw_action_just_pressed(0,keys[4]) || ((board[0]|board[1])&bit)) return;
  board[turn-1]|=bit;
  const int dx[]={1,0,1,1},dy[]={0,1,1,-1};
  for(int i=0;i<4;i++) {
    int length=1;
    for(int sign=-1;sign<=1;sign+=2) {
      int x=cursor%5,y=cursor/5;
      for(;;) {
        x+=sign*dx[i]; y+=sign*dy[i];
        if(x<0 || x>=5 || y<0 || y>=5 || !(board[turn-1]&(1<<(x+5*y)))) break;
        length++;
      }
    }
    if(length>=4) { winner=turn; return; }
  }
  turn=3-turn;
}
cw_app_desc cw_main(int argc, char **argv) {
  (void)argc; (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width=640, .height=360, .debug=true, .init=init, .fixed_update=fixed_update };
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene",&app);
}
