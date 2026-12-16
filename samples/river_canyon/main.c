/* River Canyon. Swim down a sandstone gorge. The same channel function
 * shapes the banks, river grid and player boundaries. */
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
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
static uint32_t underwater, terrain_hash;
static uint32_t seed = 862, tick, hash;
static float sub, speed;
static int32_t laps;
static float rnd(void) {
  seed = seed*1664525u + 1013904223u;
  return (float)(seed >> 8)/16777216;
}
static float mid(float z) { return 3*cw_sin(z*.09f); }
static float width(float z) { return 8 + 2.3f*cw_cos(z*.24f); }
static float depth(float x, float z) {
  float d = fminf(3.6f, (width(z)-fabsf(x-mid(z)))*.86f);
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
static void pine(float x,float y,float z,float h) {
  pillar(x,y-1.8f,z,h*.043f,h+1.8f,1,.6f,XYZ(.22f,.11f,.04f));
  for (int i=0;i<4;i++)
    pillar(x,y+h*(.18f+i*.16f),z,h*(.23f-.033f*i),.4f*h,1,.96f,
           XYZ(.028f+.016f*i,.17f+.048f*i,.085f));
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

static void terrain(void) {
  V sandstone=XYZ(.76f,.197f,.061f), basalt=XYZ(.15f,.132f,.124f);
  for (int side=-1;side<=1;side+=2) {
    for (int j=-30;j<35;j++) {
      float z=2*j, edge=mid(z)+side*width(z);
      float h=4+3*cw_sin(.18f*z+side)+rnd()*3;
      pillar(edge+side*3,-4,z,4,h+4,13,.22f,sandstone);
      pillar(edge+side*8,-4,z,6,12+h+6*rnd(),23,.3f,sandstone);
      for (int k=0;k<4;k++) {
        float r=.2f+rnd()*1.25f;
        /* C leaves argument evaluation order up to the compiler. */
        float px=edge-side*rnd();
        float pz=z+rnd()*2;
        pillar(px,-.8f,pz,r,.8f+r*rnd(),2,.55f,basalt);
      }
      if (rnd()<.66f) pine(edge+side*1.3f,h-.6f,z,2+4*rnd());
      if (rnd()<.65f) pine(edge+side*.1f,.12f,z,1+3*rnd());
    }
  }
  for (int i=0;i<ROCKS;i++) {
    float z=i*2.35f-49, r=.42f+rnd()*.8f;
    float x=mid(z)+(i%2?1:-1)*(2.6f+rnd()*(width(z)-3.4f));
    stone[i].x=x; stone[i].z=z; stone[i].r=r;
    pillar(x,-2,z,r*1.24f,2+.92f*r,3,.31f,basalt);
  }
  for (int j=0;j<NZ;j++) {
    V near_row[2],far_row[2];
    for (int i=0;i<=NX;i++) {
      float x=i*.5f-24, z=j*.5f-56;
      near_row[1]=XYZ(x,-depth(x,z)-.08f,z);
      far_row[1]=XYZ(x,-depth(x,z+.5f)-.08f,z+.5f);
      if (i) band(near_row[0],far_row[0],far_row[1],near_row[1],XYZ(.52f,.42f,.25f));
      near_row[0]=near_row[1]; far_row[0]=far_row[1];
    }
  }
  for (int i=0;i<3400;i++) {
    float z=rnd()*110-55;
    float x=mid(z)+rnd()*18-9;
    float d=depth(x,z);
    float radius=.21f+rnd()*.67f;
    pillar(x,-d-.42f,z,radius,.42f+.36f*rnd(),2,.55f,basalt);
    if (d<.3f && rnd()<.47f) reeds(x,z);
  }
  for (int i=-4;i<=4;i++) {
    float z=62+rnd()*4;
    pillar(i*4,-4,z,6,14+15*rnd(),8,.45f,sandstone);
  }
  /* Water ribbons following a ballistic arc from the lip. */
  falls=XYZ(mid(-22)+width(-22)-3.6f,0,-22);
  pillar(falls.x+7,-3,falls.z,4.6f,14,7,.1f,sandstone);
  for (int i=0;i<68;i++) {
    float z=falls.z-1.7f+i*.05f, reach=5+.9f*rnd();
    V prev={0}, offset=XYZ(0,0,.12f);
    V foam=t3_vec3_scale(XYZ(.62f,1.22f,1.45f),.65f+.8f*rnd());
    for (int j=0;j<=18;j++) {
      float t=j/18.f;
      V p=XYZ(falls.x+5.4f-t*reach,11.4f-12*t*t,z+.14f*rnd()*t);
      if (j) band(prev,p,t3_vec3_add(p,offset),t3_vec3_add(prev,offset),foam);
      prev=p;
    }
  }
  terrain_hash=cw_hash32(pos,count*sizeof(V),CW_HASH32_INIT);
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
  cw_node cliffs=cw_node_new("Node3D","Gorge");
  cw_node_add_child(root,cliffs);
  cw_node3d_set_object(cliffs,&mesh->base);
  t3_release(mesh); t3_release(m); t3_release(g);
}

static cw_action action(const char *name,const char *bindings) {
  cw_action a=cw_action_add(name,.5f);
  cw_action_bind_text(a,bindings);
  return a;
}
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
  cw_node3d_set_position(cw_node_get(root,"Cascade"),t3_vec3_add(falls,XYZ(5.4f,11.4f,0)));
  static float bed[NX*NZ];
  for (int j=0;j<NZ;j++) for (int i=0;i<NX;i++)
    bed[j*NX+i]=depth((i+.5f)*.5f-24,(j+.5f)*.5f-56);
  cw_river_desc desc={.nx=NX,.nz=NZ,.depth=bed,.wind=11,.fetch=520,.heading=78,.discharge=83,.erosion=.12f};
  if (!cw_water_set_river(water,&desc)) cw_warn("canyon: invalid river");
  for (int i=0;i<LOGS;i++) {
    char name[24];
    snprintf(name,sizeof name,"Driftwood%d",i);
    cw_node n=logs[i]=cw_node_new("MeshInstance3D",name);
    cw_node_set(n,"primitive",cw_val_enum("CYLINDER"));
    cw_node_set(n,"size",cw_val_vec3(.22f,1.8f,.22f));
    cw_node_set(n,"color",cw_val_color(.27f,.097f,.024f,1));
    cw_node_add_child(root,n);
    float z=-37+i*7;
    drift[i]=XYZ(mid(z)+(i%2?1.7f:-1.5f),0,z);
  }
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
  if (cw_action_just_pressed(0,reset)) restart();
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
  cw_river_stats stats;
  if (cw_water_river_stats(water,&stats)) hash=stats.hash;
}
static void render(void *user,double alpha) {
  (void)user;
  (void)alpha;
  cw_water_stats stats;
  cw_water_get_stats(cw_scene_app_tree(),&stats);
  underwater=(uint32_t)stats.underwater;
}

cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  static cw_app_desc app={.title="River Canyon",.width=1280,.height=720,.debug=true,.init=init,.fixed_update=fixed,.render=render};
  return cw_scene_app("main.cwscene",&app);
}
