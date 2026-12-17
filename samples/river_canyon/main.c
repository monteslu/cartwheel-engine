/* River Canyon. Swim down a sandstone gorge. The same channel function
 * shapes the banks, river grid and player boundaries. */
#include "cartwheel/debug.h"
#include "cartwheel/foliage.h"
#include "cartwheel/save.h"
#include "cartwheel/prompt.h"
#include "cartwheel/ui.h"
#include <string.h>
#include "cartwheel/input.h"
#include "cartwheel/jobs.h"
#include "cartwheel/math.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/water.h"
#include <math.h>
#include <stdlib.h>
#include <stdio.h>

typedef t3_vec3 V;
#define XYZ(x,y,z) ((V){x,y,z})
enum { LOGS = 12, ROCKS = 42, NX = 96, NZ = 224 };
static cw_node root, water, camera, logs[LOGS];
static V drift[LOGS], vel, eye, falls;
static struct { float x,z,r; } stone[ROCKS];
static cw_action left,right,forward,back,dive,reset;
static uint32_t underwater, terrain_hash, moving_logs, routed;
static void obstacles(int argc, const char **argv, cw_reply *reply) {
  (void)argc;
  (void)argv;
  moving_logs = !moving_logs;
  if (!moving_logs) cw_water_river_obstacles(water, NULL, 0);
  cw_reply_printf(reply, "%s", moving_logs ? "on" : "off");
}
static uint32_t seed = 862, tick, hash;
static float sub, speed;
static int32_t laps;
static float rnd(void) {
  seed = seed*1664525u + 1013904223u;
  return (float)(seed >> 8)/16777216;
}
static float mid(float z) { return 3*cw_sin(z*.09f); }
static float width(float z) { return 8 + 2.3f*cw_cos(z*.24f); }
static float channel(float x,float z) {
  return fmaxf(0,fminf(3.6f,(width(z)-fabsf(x-mid(z)))*.86f));
}
static float depth(float x, float z) {
  float d = channel(x,z);
  for (int i=0;i<ROCKS;i++) {
    float a=x-stone[i].x, b=z-stone[i].z;
    if (fabsf(b)<3) d=fminf(d,2*(sqrtf(a*a+b*b)-stone[i].r));
  }
  return fmaxf(0,d);
}

/* Batch the faceted terrain into one mesh. Bake sunlight and contact
 * darkening into the faces so the reflected scene has the same colours. */
static V *pos, *rgb;
static int count, capacity;
static void tri(V a,V b,V c,V color) {
  if (count+3>capacity) {
    capacity=capacity?2*capacity:8192;
    pos=realloc(pos,sizeof(V)*capacity);
    rgb=realloc(rgb,sizeof(V)*capacity);
    if (!pos || !rgb) abort();
  }
  V n=t3_vec3_normalize(t3_vec3_cross(t3_vec3_sub(b,a),t3_vec3_sub(c,a)));
  float light=.31f+1.34f*fmaxf(0,.53f*n.x+.75f*n.y-.39f*n.z);
  V v[]={a,b,c};
  for (int i=0;i<3;i++) {
    pos[count]=v[i];
    float wet=v[i].y<.5f?.51f:1;
    if (color.x>color.y) {
      float strata=v[i].y+.15f*cw_sin(.47f*v[i].z)+.055f*v[i].x;
      wet*=.82f+.16f*cw_sin(strata*3.7f)+.1f*cw_sin(strata*9);
    }
    rgb[count++]=t3_vec3_scale(color,light*wet);
  }
}

static void band(V a,V b,V c,V d,V color) {
  tri(a,b,c,color);
  tri(c,d,a,color);
}

/* Irregular stacked cross sections give the cliffs ledges and bedding. */
static void pillar(float x,float y,float z,float r,float h,int layers,float taper,V color) {
  V low[8], high[8];
  float phase=rnd();
  float tilt=rnd()*.22f;
  for (int j=0;j<=layers;j++) {
    float t=(float)j/layers;
    float radius=r*(1-t*taper)*(.86f+.22f*rnd());
    V shade=t3_vec3_scale(color,.62f+.54f*rnd());
    for (int i=0;i<8;i++) {
      float a=phase+.78539816f*i, f=radius*(.88f+.2f*rnd());
      high[i]=XYZ(x+f*cw_cos(a),y+h*t+tilt*f*cw_sin(a),z+f*cw_sin(a));
    }
    if (j) for (int i=0;i<8;i++) {
      int k=(i+1)%8;
      band(low[i],high[i],high[k],low[k],shade);
      if (j==layers) tri(high[i],XYZ(x,y+h,z),high[k],shade);
    }
    for (int i=0;i<8;i++) low[i]=high[i];
  }
}
#include "cliffs.h"

static void pine(float x,float y,float z,float h) {
  float root_depth=y>2?.22f:1;
  pillar(x,y-root_depth,z,h*.025f,h+root_depth,2,.81f,XYZ(.155f,.061f,.019f));
  /* A spiral of drooping, forked boughs. */
  float phase=6*rnd();
  for (int i=0;i<76;i++) {
    float t=i/76.f, a=phase+i*2.39996f;
    float reach=h*(.025f+.25f*(1-t))*(.54f+.53f*rnd());
    float dx=cw_cos(a), dz=cw_sin(a);
    V base=XYZ(x,y+h*(.16f+.84f*t),z);
    V tip=t3_vec3_add(base,XYZ(dx*reach,-.22f*reach,dz*reach));
    for (int k=-2;k<=2;k++) {
      float f=.87f-.18f*abs(k);
      V fork=t3_vec3_add(base,XYZ(reach*(dx*f-dz*.17f*k),reach*(rnd()*.26f-.32f),
                                 reach*(dz*f+dx*.17f*k)));
      V up=t3_vec3_add(fork,XYZ(.16f*reach*dz,.35f*reach,-.16f*reach*dx));
      V c=t3_vec3_scale(XYZ(.048f,.205f,.071f),.66f+.55f*rnd()+t*.28f);
      tri(base,fork,up,c); tri(up,fork,base,c);
      tri(fork,tip,up,c); tri(up,tip,fork,c);
    }
  }
}

static void boulder(float x,float y,float z,float r,float h,V color) {
  bool large=r>.88f || h>3;
  int n=large?20:7, layers=large?11:3;
  V last[20], row[20];
  float a0=grain(x,z)*6;
  for (int j=0;j<=layers;j++) {
    /* Keep enough rings at the waterline even on deep outcrops. */
    float u=(float)j/layers;
    float t=u*(2-u);
    float w=r*sqrtf(fmaxf(0,1-t*t*t));
    for (int i=0;i<n;i++) {
      float a=a0+i*6.2831853f/n;
      float f=w*(.81f+.29f*grain(i*.37f+x,t*3+z));
      row[i]=XYZ(x+f*cw_cos(a)+t*.19f*r,y+t*h+f*.18f*cw_sin(a),z+f*cw_sin(a));
    }
    for (int i=0;j && i<n;i++) {
      int k=(i+1)%n;
      V c=t3_vec3_scale(color,(.62f+.58f*t)*(.79f+.44f*grain(x+i,z+j)));
      if (j<layers) tri(last[i],row[i],row[k],c);
      tri(row[k],last[k],last[i],c);
    }
    for (int i=0;i<n;i++) last[i]=row[i];
  }
}

static void reeds(float x,float z) {
  for (int k=0;k<42;k++) {
    float a=6.2831853f*rnd(), dx=cw_cos(a), dz=cw_sin(a);
    float radius=.48f*rnd();
    V base=XYZ(x+radius*dx,-.16f,z+radius*dz);
    V tip=t3_vec3_add(base,XYZ(radius*dx,.57f+rnd()*.84f,radius*dz));
    V edge=t3_vec3_add(base,XYZ(.115f*dz,0,-.115f*dx));
    float red=.11f+.15f*rnd();
    V leaf=XYZ(red,.24f+.31f*rnd(),.025f);
    tri(base,edge,tip,leaf);
    tri(base,tip,edge,leaf);
  }
}

static t3_mesh *finish_mesh(void) {
  t3_geometry *g=t3_geometry_new();
  t3_attribute *p=t3_attribute_new(T3_FLOAT32,pos,count,3);
  t3_attribute *c=t3_attribute_new(T3_FLOAT32,rgb,count,3);
  t3_geometry_set_attribute(g,T3_ATTR_POSITION,p);
  t3_geometry_set_attribute(g,T3_ATTR_COLOR,c);
  t3_release(p); t3_release(c);
  free(pos); free(rgb);
  pos=rgb=NULL; count=capacity=0;
  t3_material *m=t3_mesh_basic_material_new(0xffffff);
  m->vertex_colors=true;
  t3_mesh *mesh=t3_mesh_new(g,m);
  t3_release(m); t3_release(g);
  return mesh;
}

/* Broken ends, a tapered trunk and strips of dark bark. */
static void driftwood(cw_node node,int id) {
  V prev[32], ring[32];
  float length=1.35f+.85f*grain(id,3);
  for (int j=0;j<=20;j++) {
    float t=j*.05f;
    for (int i=0;i<32;i++) {
      float a=i*.19634954f;
      float radius=(.14f-.07f*t)*(.82f+.31f*grain(i*.35f,t*3+id));
      float split=(j==20?.24f:j==0?-.09f:0)*lattice(i,id);
      ring[i]=XYZ(radius*cw_cos(a)+.034f*cw_sin(6*t),length*(t-.5f)+split,radius*cw_sin(a));
    }
    for (int i=0;i<32;i++) {
      int k=(i+1)%32;
      if (j) {
        float f=.43f+grain(i*.67f,id+t*4);
        band(prev[i],ring[i],ring[k],prev[k],t3_vec3_scale(XYZ(.31f,.123f,.044f),f));
      }
      if (j==20) tri(ring[i],XYZ(0,length*.5f,0),ring[k],XYZ(.64f,.34f,.12f));
      if (!j) tri(ring[k],XYZ(0,-length*.5f,0),ring[i],XYZ(.49f,.23f,.065f));
    }
    for (int i=0;i<32;i++) prev[i]=ring[i];
  }
  pillar(.085f,.17f,0,.046f,.24f,2,.48f,XYZ(.12f,.046f,.019f));
  t3_mesh *mesh=finish_mesh();
  cw_node3d_set_object(node,&mesh->base);
  t3_release(mesh);
}

static void terrain(void) {
  V basalt=XYZ(.13f,.118f,.106f);
  for (int side=-1;side<=1;side+=2) {
    for (int j=-30;j<35;j++) {
      float z=2*j, edge=mid(z)+side*width(z);
      float h=3+4*rnd();
      for (int k=0;k<4;k++) {
        float r=.2f+rnd()*1.25f;
        /* C leaves argument evaluation order up to the compiler. */
        float px=edge-side*rnd();
        float pz=z+rnd()*2;
        boulder(px,-.47f,pz,r,.64f+r*rnd(),basalt);
      }
      if (rnd()<.48f && (side<0 || fabsf(z+22)>3)) pine(edge+side*.32f,.03f,z,h);
      if (rnd()<.4f) {
        float top=brow(z,side);
        pine(edge+side*(setback(top,z,side)+.65f),top-.52f,z,2+3*rnd());
      }
    }
  }
  /* Preserve the original obstacle stream regardless of scenery detail. */
  seed=3943052358u;
  for (int i=0;i<ROCKS;i++) {
    float z=i*2.35f-49, r=.42f+rnd()*.8f;
    float x=mid(z)+(i%2?1:-1)*(2.6f+rnd()*(width(z)-3.4f));
    stone[i].x=x; stone[i].z=z; stone[i].r=r;
    /* The bed continues underneath this outcrop. Bury its base below
     * the deepest point so the underwater view never sees a gap. */
    boulder(x,-3.9f,z,r*1.48f,3.9f+.83f*r,basalt);
    for (int k=0;k<42;k++) rnd(); /* Original three-layer pillar draws. */
  }
  for (int j=0;j<NZ;j++) {
    V near_row[2],far_row[2];
    for (int i=0;i<=NX;i++) {
      float x=i*.5f-24, z=j*.5f-56;
      near_row[1]=XYZ(x,-channel(x,z)-.08f,z);
      far_row[1]=XYZ(x,-channel(x,z+.5f)-.08f,z+.5f);
      if (i) band(near_row[0],far_row[0],far_row[1],near_row[1],XYZ(.52f,.42f,.25f));
      near_row[0]=near_row[1]; far_row[0]=far_row[1];
    }
  }
  for (int i=0;i<3400;i++) {
    float z=rnd()*110-55;
    float x=mid(z)+rnd()*18-9;
    float d=channel(x,z);
    float radius=.21f+rnd()*.67f;
    boulder(x,-d-radius,z,radius,radius+.33f*rnd(),basalt);
    if (d<.3f && rnd()<.47f) reeds(x,z);
  }
  for (int i=-7;i<=7;i++) {
    float z=53+1.4f*grain(i,5);
    boulder(i,-.7f,z,1.4f,1.1f+grain(i,7),basalt);
    pine(i,.25f,z+.7f,2.2f+grain(i,15)*3);
  }
  /* Water ribbons following a ballistic arc from the lip. */
  falls=XYZ(mid(-22)+width(-22)-3.6f,0,-22);
  const float lip=width(-22)+mid(-22)+4;

  for (int i=0;i<68;i++) {
    float z=falls.z-1.7f+i*.05f, reach=lip-falls.x+.9f*(rnd()-.5f);
    V prev={0}, offset=XYZ(0,0,.12f);
    V foam=t3_vec3_scale(XYZ(.62f,1.22f,1.45f),.65f+.8f*rnd());
    for (int j=0;j<=18;j++) {
      float t=j/18.f;
      V p=XYZ(lip-t*reach,11.4f-12*t*t,z+.14f*rnd()*t);
      if (j) band(prev,p,t3_vec3_add(p,offset),t3_vec3_add(prev,offset),foam);
      prev=p;
    }
  }
  terrain_hash=cw_hash32(pos,count*sizeof(V),CW_HASH32_INIT);
  cliff(-1); cliff(1);
  t3_mesh *mesh=finish_mesh();
  cw_node cliffs=cw_node_new("Node3D","Gorge");
  cw_node_add_child(root,cliffs);
  cw_node3d_set_object(cliffs,&mesh->base);
  t3_release(mesh);
}

static cw_action action(const char *name,const char *bindings) {
  cw_action a=cw_action_add(name,.5f);
  cw_action_bind_text(a,bindings);
  return a;
}
#include "riverbank.h"

static void restart(void) {
  eye=XYZ(mid(-43),1.36f,-43);
  vel=XYZ(0,0,1);
}
static void init(void *user) {
  (void)user;
  root=cw_node_get(cw_tree_root(cw_scene_app_tree()),"Root");
  water=cw_node_get(root,"Water");
  camera=cw_node_get(root,"Camera");
  terrain();
  cw_node3d_set_position(cw_node_get(root,"Spray"),falls);
  cw_node3d_set_position(cw_node_get(root,"Mist"),falls);
  cw_node3d_set_position(cw_node_get(root,"Cascade"),t3_vec3_add(falls,XYZ(7.6f,11.4f,0)));
  static float bed[NX*NZ];
  for (int j=0;j<NZ;j++) for (int i=0;i<NX;i++)
    bed[j*NX+i]=depth((i+.5f)*.5f-24,(j+.5f)*.5f-56);
  cw_river_desc desc={.nx=NX,.nz=NZ,.depth=bed,.wind=11,.fetch=520,.heading=78,.discharge=83,.erosion=.12f};
  if (!cw_water_set_river(water,&desc)) cw_warn("canyon: invalid river");
  for (int i=0;i<LOGS;i++) {
    char name[24];
    snprintf(name,sizeof name,"Driftwood%d",i);
    cw_node n=logs[i]=cw_node_new("Node3D",name);
    cw_node_add_child(root,n);
    driftwood(n,i);
    float z=-37+i*7;
    drift[i]=XYZ(mid(z)+(i%2?1.7f:-1.5f),0,z);
  }
  bank_init();
  left=action("swim_left","key:a, key:left, pad:left");
  right=action("swim_right","key:d, key:right, pad:right");
  forward=action("downstream","key:w, key:up, pad:up");
  back=action("upstream","key:s, key:down, pad:down");
  dive=action("dive","key:space, pad:south");
  reset=action("restart","key:r, pad:north");
  restart();
  cw_debug_f32_array("canyon.eye",&eye.x,3);
  cw_debug_u32("canyon.underwater",&underwater);
  cw_debug_u32("canyon.terrain",&terrain_hash);
  cw_debug_command("driftwood", "driftwood: toggle shallow hulls that redirect the current", obstacles);
  cw_debug_u32("canyon.routed",&routed);
  cw_debug_u32("canyon.tick",&tick);
  cw_debug_u32("canyon.hash",&hash);
  cw_debug_f32("canyon.depth",&sub);
  cw_debug_f32("canyon.speed",&speed);
  cw_debug_i32("canyon.laps",&laps);
}

static void fixed(void *user,double dt) {
  (void)user;
  tick++;
  float step=(float)dt;
  if (cw_action_just_pressed(0,reset)) { restart(); load_bank(); }
  float steer=cw_input_axis(0,right,left), thrust=cw_input_axis(0,back,forward);
  /* Relax towards the open middle of a bend when the player lets go. */
  float guide=.55f*(mid(eye.z+4)-eye.x);
  V stroke=XYZ(steer?steer*4:guide,0,thrust*5);
  cw_water_swim_velocity(water,eye.x,eye.z,stroke,.24f,step,&vel);
  V next=t3_vec3_add(eye,t3_vec3_scale(vel,step));
  if (next.z>49) { laps++; restart(); }
  else {
    float z=fmaxf(-51,next.z);
    if (depth(next.x,z)>1) { eye.x=next.x; eye.z=z; }
    else if (depth(eye.x,z)>1) eye.z=z;
    else if (depth(next.x,eye.z)>1) eye.x=next.x;
  }
  speed=vel.z;
  double time=cw_water_time(water);
  float surface=cw_water_height_at(water,eye.x,eye.z,time);
  float level=cw_action_pressed(0,dive)?-1.55f:1.3f;
  eye.y+=(surface+level-eye.y)*step*5;
  eye.y=fmaxf(eye.y,.38f-depth(eye.x,eye.z));
  sub=surface-eye.y;
  cw_node3d_set_position(camera,eye);
  cw_node3d_look_at(camera,XYZ(mid(eye.z+12)+steer*3,eye.y-.65f,eye.z+12),XYZ(0,1,0));
  cw_water_ripple_follow(water,eye.x,eye.z);
  if (tick%3==0)
    cw_water_splash(water,falls.x+.55f*cw_sin(tick),falls.z+1.5f*cw_cos(tick*.23f),.76f,.19f,1);
  for (int i=0;i<ROCKS;i++) {
    float x=stone[i].x,z=stone[i].z;
    if (fabsf(z-eye.z)<15 && tick%5==(uint32_t)(i%5))
      cw_water_splash(water,x+.55f*cw_cos(tick+i),z+stone[i].r,.68f,.09f,.94f);
  }
  for (int i=0;i<LOGS;i++) {
    V *p=drift+i;
    cw_river_sample current={0};
    if (p->z>52 || !cw_water_river_at(water,p->x,p->z,&current)) {
      p->z=-51; p->x=mid(-51)+(i%2?1:-1);
    } else {
      p->x+=current.current.x*step;
      p->z+=current.current.z*step;
    }
    p->y=cw_water_height_at(water,p->x,p->z,time)+.04f;
    cw_node3d_set_position(logs[i],*p);
    cw_node3d_set_rotation(logs[i],XYZ(1.57f,i+.23f*(float)time,.06f*cw_sin(tick*.09f+i)));
    cw_water_wake(water,p->x,p->z,current.current.x,current.current.z,.28f,.035f,.43f);
  }
  /* Submit a snapshot at 10 Hz, after every log read the same field. */
  if (moving_logs && tick%6==0) {
    cw_river_obstacle hull[LOGS];
    for (int i=0;i<LOGS;i++)
      hull[i]=(cw_river_obstacle){drift[i].x,drift[i].z,.14f,.675f+.425f*grain(i,3),i+.23f*(float)time,.08f};
    if (cw_water_river_obstacles(water,hull,LOGS)) routed++;
  }
  bank_tick(step,time);
  cw_river_stats stats;
  if (cw_water_river_stats(water,&stats)) hash=stats.hash;
}
static void render(void *user,double alpha) {
  (void)user;
  (void)alpha;
  cw_water_stats stats;
  cw_water_get_stats(cw_scene_app_tree(),&stats);
  underwater=(uint32_t)stats.underwater;
  bank_prompt();
}

cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  static cw_app_desc app={.title="River Canyon",.save=bank_save,.save_size=sizeof bank_save,.width=1280,.height=720,.debug=true,.init=init,.fixed_update=fixed,.render=render};
  return cw_scene_app("main.cwscene",&app);
}
