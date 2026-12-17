#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/project.h"
#include "cartwheel/render2d.h"
#include "cartwheel/scene_file.h"
#include <stdio.h>
#include <stdlib.h>

static int32_t p1, p2, turn=1, score1, score2, cursor;
static cw_action left, right, place, undo1, undo2;

static void init(void *user) {
  (void)user;
  const char *path=getenv("PLACEMENT_SAVE");
  if(path && *path) {
    FILE *f=fopen(path,"r");
    if(!f || fscanf(f,"%d%d%d%d%d%d",&p1,&p2,&turn,&score1,&score2,&cursor)!=6) abort();
    fclose(f);
  }
  cw_project_load_input();
  left=cw_action_find("move_left");
  right=cw_action_find("move_right");
  place=cw_action_find("place");
  undo1=cw_action_find("undo1");
  undo2=cw_action_find("undo2");
#define FIELD(f) cw_debug_i32("game." #f, &f)
  FIELD(p1); FIELD(p2); FIELD(turn); FIELD(score1); FIELD(score2); FIELD(cursor);
#undef FIELD
}

static void fixed_update(void *user, double dt) {
  (void)user; (void)dt;
  if(cw_action_just_pressed(0,left) && cursor>0) cursor--;
  if(cw_action_just_pressed(0,right) && cursor<8) cursor++;
  int bit=1<<cursor;
  if(!cw_action_just_pressed(0,place) || ((p1|p2)&bit)) return;
  if(turn==1) { p1|=bit; score1+=cursor+1; }
  else { p2|=bit; score2+=cursor+1; }
  turn=3-turn;
}

static void render(void *user,double alpha) {
  (void)user; (void)alpha;
  cw_r2d_begin(NULL);
  const unsigned a=0xff723dff,b=0x27ecd5ff;
  cw_r2d_rect(cw_rect_make(100,250,18*score1,32),cw_hex(a));
  cw_r2d_rect(cw_rect_make(1820-18*score2,250,18*score2,32),cw_hex(b));
  for(int i=0;i<9;i++) {
    int bit=1<<i;
    cw_r2d_rect(cw_rect_make(100+192*i,450,184,184),cw_hex(p1&bit?a:p2&bit?b:0x405472ff));
  }
  cw_r2d_rect(cw_rect_make(100+192*cursor,655,184,22),cw_hex(turn==1?a:b));
  cw_r2d_end();
}

cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app={.width=1920,.height=1080,.debug=true,
    .init=init,.fixed_update=fixed_update,.render=render};
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene",&app);
}
