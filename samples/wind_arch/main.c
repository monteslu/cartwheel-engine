/* Wind Arch. The signed field is adapted from three.c examples/density.
 * Keep the coarse blocks. Spend at most one rebuild per fixed tick on
 * nearby detail, evicting distant blocks before allocating new buffers. */
#include <math.h>
#include <string.h>
#include <stdlib.h>
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"

enum { BLOCKS=48, LIMIT=8, CAP=4096, STEPS=8, LOOKAHEAD=16 };
typedef struct {
  bool used;
  uint16_t parent[CAP];
  t3_mat4 matrix[CAP];
  t3_color color[CAP];
} detail;
/* A CPU-only ninth slot prepares a replacement without touching the
 * eight resident meshes. Promote it by pointer when a slot opens. */
static detail cache[LIMIT+1], *work=cache+LIMIT;
typedef struct {
  t3_vec3 origin;
  uint16_t cells[16*16*16];
  detail *slot;
  int level;
  t3_instanced_mesh *coarse, *fine;
} brick;
static brick bricks[BLOCKS];
static t3_scene *scene;
static t3_renderer *renderer;
static t3_camera *camera;
static t3_geometry *disc;
static t3_material *sand;
static cw_action pause_turn, zoom;
static bool paused, coarse_only;
static int32_t tick, resident, builds, drops, failures, missing, instances, peak, live, turn;
static int32_t transitions, blocked, high_water;
static float base[49][65][65];

static float value(uint32_t i) {
  i^=i>>16; i*=0x7feb352du;
  i^=i>>15; i*=0x846ca68bu;
  i^=i>>16;
  return (float)(i>>8)*(2.f/16777216.f)-1;
}
static float fade(float t) { return t*t*(3-2*t); }
static float noise3(float x,float y,float z) {
  int ix=(int)floorf(x),iy=(int)floorf(y),iz=(int)floorf(z);
  float u=fade(x-ix),v=fade(y-iy),w=fade(z-iz);
  uint32_t i=ix+iy*1973u+iz*92773u;
  float a[4];
  for (int k=0; k<4; k++) {
    uint32_t j=i+(k&1)*1973u+(k>>1)*92773u;
    a[k]=value(j)*(1-u)+value(j+1)*u;
  }
  return ((1-v)*a[0]+v*a[1])*(1-w)+((1-v)*a[2]+v*a[3])*w;
}

static float field(float x,float y,float z) {
  float warp=noise3(.18f*x,.08f*y,.18f*z);
  float noise=.44f*noise3(.55f*x+.2f*z,.57f*y,.55f*z-.2f*x)
             +.19f*noise3(.85f*x,1.62f*y+.19f*x,.85f*z)+.06f*noise3(1.9f*z,2.73f*y,1.9f*x);
  float ridge=(x+1.4f*warp)*.081f, depth=(z+warp+.06f*y)*.23f;
  float roof=8.4f+1.6f*warp+.14f*z;
  float rock=fmaxf((sqrtf(ridge*ridge+depth*depth)-1)*5,y-roof);
  float arch=5.8f+.52f*warp-sqrtf((x+.17f*z)*(x+.17f*z)+1.15f*y*y);
  float ground=y+.51f*warp+.035f*z-1.9f*expf(-.046f*((x+10)*(x+10)+z*z));
  float rim=sqrtf(.85f*x*x+1.39f*z*z)-13.4f+warp*1.05f-y*.28f;
  ground=fmaxf(ground,fmaxf(rim,-4.f-y+.65f*warp));
  float body=fminf(ground,fmaxf(-3.4f-y,fmaxf(rock,arch)));
  return body+noise*(.24f+.76f*fminf(1,fabsf(y)));
}

/* Trace sunlight against the shared half-metre grid so a change of
 * rendering detail doesn't change the shadow caster. */
static float visibility(t3_vec3 p) {
  float sun=1;
  for (float t=.75f;t<30;) {
    int x=(int)floorf(32.5f+2*(p.x-.74f*t)), y=(int)floorf(16.5f+2*(p.y+.55f*t));
    int z=(int)floorf(32.5f+2*(p.z+.39f*t));
    if ((unsigned)x>=65 || (unsigned)y>=49 || (unsigned)z>=65) break;
    float h=base[y][z][x];
    if (h<0) return 0;
    sun=fminf(sun,5*h/t);
    t+=fmaxf(.37f,.55f*h);
  }
  return sun;
}

#include "basin.h"

/* Share scratch storage between the initial coarse pass, speculative
 * work and the demand path. A cut can invalidate at most one block. */
static float grid[33*33*33];
static t3_surfel points[CAP];
static brick *pending;
static int planes, prepared;
static int32_t shaded_ahead, shaded_sync;
static bool reactive, planes_only;
static int32_t ahead, synchronous, hits, canceled, staged, predictions;

static void sample_planes(brick *b,int n,int first,int end) {
  t3_vec3 o=b->origin;
  int i=32+(int)(o.x*2),j=16+(int)(o.y*2),k=32+(int)(o.z*2);
  int index=first*(n+1)*(n+1);
  float step=8.f/n;
  for (int z=first;z<end;z++) for (int y=0;y<=n;y++) for (int x=0;x<=n;x++) {
    grid[index++]=n==16 ? base[j+y][k+z][i+x] :
      (x|y|z)&1 ? field(o.x+x*step,o.y+y*step,o.z+z*step) : base[j+y/2][k+z/2][i+x/2];
  }
}

static void shade(brick *b,int n,t3_instanced_mesh *mesh,int count) {
  t3_vec3 o=b->origin;
  float step=8.f/n;
  for (int i=0;i<count;i++) {
    t3_surfel s=points[i];
    t3_vec3 p=t3_vec3_scale(s.center,step), w=t3_vec3_add(o,p);
    float e=.25f,x=w.x,y=w.y,z=w.z;
    t3_vec3 g=t3_v3(field(x+e,y,z)-field(x-e,y,z),field(x,y+e,z)-field(x,y-e,z),field(x,y,z+e)-field(x,y,z-e));
    t3_vec3 normal=t3_vec3_length_sq(g)>.00001f?t3_vec3_normalize(g):s.normal;
    float radius=step*s.radius*(y<1?1.25f:1.1f);
    t3_vec3 up=fabsf(normal.y)<.9f?t3_v3(0,1,0):t3_v3(1,0,0);
    t3_vec3 u=t3_vec3_scale(t3_vec3_normalize(t3_vec3_cross(up,normal)),radius);
    t3_vec3 v=t3_vec3_cross(normal,u);
    /* Vary the tangent direction to break up the mineral grain. */
    float angle=3.14f*value(s.cell+14043);
    u=t3_vec3_add(t3_vec3_scale(u,cosf(angle)),t3_vec3_scale(v,sinf(angle)));
    v=t3_vec3_cross(normal,u);
    t3_mat4 m={{u.x,u.y,u.z,0,v.x,v.y,v.z,0,normal.x,normal.y,normal.z,0,p.x,p.y,p.z,1}};
    float direct=fmaxf(0,t3_vec3_dot(normal,t3_v3(-.74f,.55f,.39f)))*visibility(w);
    float ambient=.137f+.107f*normal.y;
    float strata=.5f+.3f*noise3(.27f*x,3.2f*y+.21f*x,.4f*z)+.2f*noise3(.4f*y,.9f*z,.8f*x);
    float dust=.46f*fmaxf(0,normal.y-.6f);
    t3_color c={(.29f+.64f*strata+dust)*(ambient+direct),
                (.061f+.34f*strata+.63f*dust)*(ambient+.89f*direct),
                (.036f+.13f*strata+.45f*dust)*(ambient+.23f+.62f*direct)};
    if (n==16) {
      t3_instanced_mesh_set_matrix_at(mesh,i,&m);
      t3_instanced_mesh_set_color_at(mesh,i,c);
      b->cells[s.cell]=(uint16_t)(i+1);
    } else {
      int cell=s.cell, parent=cell%32/2+16*(cell/32%32/2+16*(cell/2048));
      work->parent[prepared+i]=b->cells[parent];
      work->matrix[prepared+i]=m;
      work->color[prepared+i]=c;
    }
  }
}

static void stage(brick *target,int ticks_left) {
  if (target!=pending) {
    if (pending) canceled++;
    pending=target;
    planes=prepared=0;
  }
  if (!target) return;
  int slice=ticks_left ? (33-planes+ticks_left-1)/ticks_left : 33;
  if (ticks_left && slice>5) slice=5;
  int end=planes+slice;
  if (end>33) end=33;
  sample_planes(target,32,planes,end);
  if (!ticks_left) synchronous+=end-planes;
  else ahead+=end-planes;
  /* Adjacent slices share the last sample plane. No cell is shaded twice. */
  int first=planes && !planes_only ? planes-1 : 0;
  if ((!planes_only || !ticks_left) && prepared>=0 && end-1>first) {
    int n=t3_density_surfels_range(grid,33*33*33,32,first,end-1,points,CAP-prepared);
    if (n<0 || n>CAP-prepared) prepared=-1;
    else {
      shade(target,32,NULL,n);
      prepared+=n;
      if (ticks_left) shaded_ahead+=n;
      else shaded_sync+=n;
    }
  }
  planes=end;
}

static t3_instanced_mesh *extract(brick *b,int n) {
  int count;
  if (n==16) {
    sample_planes(b,n,0,17);
    count=t3_density_surfels(grid,17*17*17,16,points,CAP);
  } else {
    if (pending==b && planes==33) hits++;
    stage(b,0);
    count=prepared;
    pending=NULL;
    planes=prepared=0;
  }
  if (count<0 || count>CAP) { failures++; return NULL; }
  if (!count) return NULL;
  t3_instanced_mesh *mesh=t3_instanced_mesh_new(disc,sand,count);
  t3_vec3 o=b->origin;
  t3_object_set_position(mesh,o.x,o.y,o.z);
  if (n==16) shade(b,n,mesh,count);
  else {
    /* blend() fills the new mesh from the promoted slot this tick. */
    int slot=0;
    while (cache+slot==work || cache[slot].used) slot++;
    b->slot=work;
    work=cache+slot;
  }
  t3_object_add(&scene->base,mesh);
  t3_release(mesh);
  return mesh;
}

/* All children of a coarse cell begin on its disc. New features inside
 * a cell with no coarse crossing grow at their own centers. Reverse the
 * same interpolation before releasing a block, even on a camera cut. */
static void blend(brick *b) {
  t3_instanced_mesh *m=b->fine;
  float t=fade((float)b->level/STEPS);
  for(int i=0;i<m->count;i++) {
    int parent=(int)b->slot->parent[i]-1;
    t3_mat4 to=b->slot->matrix[i], from;
    t3_color c=b->slot->color[i];
    if (parent>=0) {
      t3_instanced_mesh_get_matrix_at(b->coarse,parent,&from);
      float *rgb=t3_attribute_f32(b->coarse->instance_color)+3*parent;
      c.r=rgb[0]*(1-t)+c.r*t;
      c.g=rgb[1]*(1-t)+c.g*t;
      c.b=rgb[2]*(1-t)+c.b*t;
    } else {
      from=to;
      for (int k=0;k<8;k++) from.e[k]=0;
    }
    /* Equivalent half-turns keep the tangent axes from cancelling. */
    if (from.e[0]*to.e[0]+from.e[1]*to.e[1]+from.e[2]*to.e[2]<0)
      for (int k=0;k<8;k++) to.e[k]=-to.e[k];
    for (int k=0;k<16;k++) to.e[k]=from.e[k]*(1-t)+to.e[k]*t;
    t3_instanced_mesh_set_matrix_at(m,i,&to);
    t3_instanced_mesh_set_color_at(m,i,c);
  }
  m->instance_matrix->version++;
  m->instance_color->version++;
  transitions++;
}

static void init(void *user) {
  (void)user;
  int w,h;
  cw_drawable_size(&w,&h);
  renderer=cw_render3d_window_renderer(w,h);
  t3_renderer_set_clear_color(renderer,0x74bce0,1);
  t3_renderer_set_output_color_space(renderer,T3_SRGB_COLOR_SPACE);
  scene=t3_scene_new();
  uint8_t sky[256*4];
  for(int i=0;i<256;i++) {
    float u=(float)i/255;
    sky[i*4]=(uint8_t)(42+201*ramp(u,-.09f,.39f));
    sky[i*4+1]=(uint8_t)(108+129*ramp(u,-.09f,.4f));
    sky[i*4+2]=(uint8_t)(174+55*ramp(u,-.09f,.4f));
    sky[i*4+3]=255;
  }
  t3_texture *background=t3_texture_new(1,256,sky);
  background->color_space=T3_SRGB_COLOR_SPACE;
  t3_scene_set_background_texture(scene,background);
  t3_release(background);
  camera=t3_perspective_camera_new(52,(float)w/h,.1f,780);
  disc=t3_circle_geometry_new(1,10);
  sand=t3_mesh_basic_material_new(0xffffff);
  uint8_t pores[64*64*4];
  for(int i=0;i<64*64;i++) {
    float f=.81f+.082f*value(i+7141)+.045f*noise3(.4f*(i%64),.4f*(i/64),1);
    pores[4*i]=pores[4*i+1]=pores[4*i+2]=(uint8_t)(255*clamp01(f));
    pores[4*i+3]=255;
  }
  t3_texture *mineral=t3_texture_new(64,64,pores);
  t3_material_set_map(sand,mineral);
  t3_release(mineral);
  for(int y=0;y<49;y++) for(int z=0;z<65;z++) for(int x=0;x<65;x++)
    base[y][z][x]=field(.5f*x-16,.5f*y-8,.5f*z-16);
  for(int i=0;i<BLOCKS;i++) {
    brick *b=bricks+i;
    b->origin=t3_v3(8*(i%4)-16,8*(i/4%3)-8,8*(i/12)-16);
    b->coarse=extract(b,16);
    if (b->coarse) live++;
  }
  add_basin();
  pause_turn=cw_action_add("pause",.5f);
  zoom=cw_action_add("inspect",.5f);
  cw_action_bind_text(pause_turn,"key:space, pad:south");
  cw_action_bind_text(zoom,"key:up, pad:north");
  cw_debug_i32("arch.predictions",&predictions);
  cw_debug_i32("arch.ahead_planes",&ahead);
  cw_debug_i32("arch.shaded_ahead",&shaded_ahead);
  cw_debug_i32("arch.shaded_sync",&shaded_sync);
  cw_debug_i32("arch.sync_planes",&synchronous);
  cw_debug_i32("arch.staged",&staged);
  cw_debug_i32("arch.hits",&hits);
  cw_debug_i32("arch.canceled",&canceled);
  cw_debug_i32("arch.tick",&tick);
  cw_debug_i32("arch.turn",&turn);
  cw_debug_i32("arch.blocks",&live);
  cw_debug_i32("arch.resident",&resident);
  cw_debug_i32("arch.builds",&builds);
  cw_debug_i32("arch.drops",&drops);
  cw_debug_i32("arch.instances",&instances);
  cw_debug_i32("arch.peak",&peak);
  cw_debug_i32("arch.failures",&failures);
  cw_debug_i32("arch.transitions",&transitions);
  cw_debug_i32("arch.waits",&blocked);
  cw_debug_i32("arch.max_detail",&high_water);
  cw_debug_i32("cw.three.missing",&missing);
}

static t3_vec3 viewpoint(int angle_tick,bool close) {
  float angle=angle_tick*.00872664626f-.44f;
  float radius=close?18:33-5*cosf(angle*2);
  return t3_v3(radius*sinf(angle),6+7*sinf(angle)*sinf(angle),radius*cosf(angle));
}

/* Run the identical residency policy on real and predicted views. Stop
 * the forecast at the first admission, before it needs mesh data. */
static brick *advance(int levels[BLOCKS],t3_vec3 eye,int *occupied) {
  float distances[BLOCKS];
  bool wanted[BLOCKS]={false};
  for(int i=0;i<BLOCKS;i++)
    distances[i]=t3_vec3_distance(eye,t3_vec3_add(bricks[i].origin,t3_v3(4,4,4)))-(levels[i]?.75f:0);
  brick *next=NULL;
  for(int j=0;!coarse_only && j<LIMIT;j++) {
    int best=-1;
    for(int i=0;i<BLOCKS;i++)
      if (bricks[i].coarse && !wanted[i] && distances[i]<31 &&
          (best<0 || distances[i]<distances[best])) best=i;
    if (best<0) break;
    wanted[best]=true;
    if (!levels[best] && !next) next=bricks+best;
  }
  int count=0;
  for(int i=0;i<BLOCKS;i++) {
    if (!levels[i]) continue;
    if (!wanted[i]) levels[i]--;
    else if (levels[i]<STEPS) levels[i]++;
    if (levels[i]) count++;
  }
  *occupied=count;
  return next;
}

/* A continuous orbit only exposes one new future view per tick. Reuse
 * the last simulated levels until the camera changes or a mesh loads.
 * If the forecast already found a request, it stays first in line. */
static void forecast(const int levels[BLOCKS],bool close) {
  static int future[BLOCKS], last_tick, horizon;
  static bool was_paused, was_close;
  if (!last_tick || tick-last_tick!=1 || paused!=was_paused || close!=was_close) {
    memcpy(future,levels,sizeof future);
    horizon=0;
    was_paused=paused;
    was_close=close;
  } else {
    horizon--;
    if (pending && horizon>0) {
      last_tick=tick;
      stage(pending,horizon);
      return;
    }
  }
  last_tick=tick;
  while (horizon<LOOKAHEAD) {
    int count;
    horizon++;
    predictions++;
    t3_vec3 eye=viewpoint(paused?turn:(turn+horizon)%720,close);
    brick *next=advance(future,eye,&count);
    if (next && count<LIMIT) {
      stage(next,horizon);
      return;
    }
  }
  stage(NULL,horizon);
}

static void fixed(void *user,double dt) {
  (void)user; (void)dt;
  if (tick==1) {
    coarse_only=cw_test_env("ARCH_COARSE")!=NULL;
    planes_only=cw_test_env("ARCH_PLANES_ONLY")!=NULL;
    reactive=cw_test_env("ARCH_REACTIVE")!=NULL;
  }
  if (cw_action_just_pressed(0,pause_turn)) paused=!paused;
  if (!paused) turn=(turn+1)%720;
  tick++;
  bool close=cw_action_pressed(0,zoom);
  t3_vec3 eye=viewpoint(turn,close);
  t3_object_set_position(camera,eye.x,eye.y,eye.z);
  t3_object_look_at(camera,0,2.5f,0);
  int levels[BLOCKS], occupied;
  for(int i=0;i<BLOCKS;i++) levels[i]=bricks[i].level;
  brick *next=advance(levels,eye,&occupied);
  for(int i=0;i<BLOCKS;i++) {
    brick *b=bricks+i;
    if (!b->fine || levels[i]==b->level) continue;
    b->level=levels[i];
    if (b->level) blend(b);
    if (!b->level) {
      b->slot->used=false;
      b->slot=NULL;
      b->coarse->mesh.base.visible=true;
      t3_object_remove(&scene->base,b->fine);
      b->fine=NULL;
      resident--; drops++;
    }
  }
  if (next && occupied==LIMIT) blocked++;
  if (next && occupied<LIMIT) {
    next->fine=extract(next,32);
    if (next->fine) {
      next->slot->used=true;
      next->level=1;
      blend(next);
      next->coarse->mesh.base.visible=false;
      resident++; builds++;
    } else failures++;
  } else if (!coarse_only && !reactive) {
    forecast(levels,close);
  }
  staged=planes;
  int detailed=0;
  instances=0;
  for(int i=0;i<BLOCKS;i++) {
    t3_instanced_mesh *m=bricks[i].fine?bricks[i].fine:bricks[i].coarse;
    if(m) instances+=m->count;
    if(bricks[i].fine) detailed+=m->count;
  }
  if (detailed>high_water) high_water=detailed;
  if(resident>peak) peak=resident;
}

static void render(void *user,double alpha) {
  (void)user; (void)alpha;
  cw_render3d_window_target(renderer);
  t3_renderer_render(renderer,scene,camera);
  const char *states=t3_renderer_generated_missing(renderer);
  missing=states && *states;
}

static void shutdown(void *user) {
  (void)user;
  t3_release(scene); t3_release(camera); t3_release(disc); t3_release(sand);
  t3_renderer_destroy(renderer);
}

cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  return (cw_app_desc){.title="Wind Arch",.width=960,.height=540,.debug=true,
    .init=init,.fixed_update=fixed,.render=render,.shutdown=shutdown};
}
