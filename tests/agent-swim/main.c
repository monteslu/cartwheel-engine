/* CPU grading fixture only. Exercise the engine's analytic waves. */
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/project.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/water.h"
#include <math.h>

static int32_t x=-1000,y,surface,swimming,gate,tick,depth;
static cw_action left,right,dive;
static const cw_waves waves={.count=2,.wave={{0,5,.12f,0},{0,2.3f,.04f,0}},.speed=1};

static void init(void *user) {
  (void)user;
  cw_project_load_input();
  left=cw_action_find("move_left");
  right=cw_action_find("move_right");
  dive=cw_action_find("dive");
#define FIELD(f) cw_debug_i32("game." #f, &f)
  FIELD(x); FIELD(y); FIELD(surface); FIELD(swimming); FIELD(gate);
#undef FIELD
}

static void fixed(void *user,double dt) {
  (void)user;
  int prev=x;
  if(cw_action_pressed(0,left)) x-=50;
  if(cw_action_pressed(0,right)) x+=50;
  surface=(int32_t)lroundf(1000*cw_waves_height(&waves,x*.001f,0,++tick*dt));
  swimming=x>=0;
  if(!swimming) { depth=y=0; return; }
  if(cw_action_pressed(0,dive)) { if(depth<1500) depth+=50; }
  else if(depth>0) depth-=50;
  y=surface-depth;
  if(prev<4000 && x>=4000 && y>=-2000 && y<=-1000) gate++;
}
cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app={.width=640,.height=360,.debug=true,.init=init,.fixed_update=fixed};
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene",&app);
}
