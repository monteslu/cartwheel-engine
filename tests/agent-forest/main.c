#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/gpu.h"
#include "cartwheel/gl.h"
#include "forest.h"
#include "data.h"
#include <math.h>
#include <time.h>
#include <stdio.h>
#include <stdlib.h>

static t3_renderer *renderer;
static t3_scene *scene;
static t3_camera *camera;
static int frame, distance, lateral, width, height;
static int checkpoints[3][2];
static unsigned calls[3];
static double times[300];

static double now_ms(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC,&t)) abort();
  return (double)t.tv_sec*1000 + (double)t.tv_nsec/1e6;
}

static void attribute(t3_geometry *g,t3_attr_slot slot,const float *values,int count) {
  t3_attribute *a=t3_attribute_new(T3_FLOAT32,values,count,3);
  t3_geometry_set_attribute(g,slot,a);
  t3_release(a);
}

static void add_light(t3_light *light,float x,float y,float z) {
  t3_object_set_position(light,x,y,z);
  t3_object_add((t3_object *)scene,light);
  t3_release(light);
}

static void init(void *user) {
  cw_drawable_size(&width,&height);
  if (width!=1920 || height!=1080) CW_FATAL("Expected 1920x1080");
  renderer=cw_render3d_window_renderer(width,height);
  t3_renderer_set_output_color_space(renderer,T3_SRGB_COLOR_SPACE);
  scene=t3_scene_new();
  scene->has_background=true;
  scene->background=t3_color_hex(0xbad9ff);
  scene->fog=t3_fog_exp2(0xbad9ff,.018f);
  camera=t3_perspective_camera_new(66,16.f/9,.1f,175);
  add_light(t3_hemisphere_light_new(0xfff3d1,0x507171,1.6f),0,1,0);
  add_light(t3_directional_light_new(0xffedbe,2.3f),-4,3,-2);
  t3_geometry *shapes[SHAPES];
  t3_material *materials[MATERIALS];
  for (int i=0;i<SHAPES;i++) {
    t3_geometry *g=shapes[i]=t3_geometry_new();
    attribute(g,T3_ATTR_POSITION,data[i].position,data[i].n);
    attribute(g,T3_ATTR_NORMAL,data[i].normal,data[i].n);
    if (data[i].color) attribute(g,T3_ATTR_COLOR,data[i].color,data[i].n);
  }
  for (int i=0;i<MATERIALS;i++) {
    t3_material *m=materials[i]=t3_mesh_lambert_material_new(0xffffff);
    m->color=colors[i];
    m->flat_shading=i!=0;
    m->vertex_colors=i>=2;
    if (i>=2) m->side=T3_DOUBLE_SIDE;
  }
  populate(renderer,scene,shapes,materials);
  for (int i=0;i<SHAPES;i++) t3_release(shapes[i]);
  for (int i=0;i<MATERIALS;i++) t3_release(materials[i]);
}

static void render(void *user,double alpha) {
  int tick=++frame-30;
  if (tick>300) return;
  double start=now_ms();
  if (tick>0) {
    uint32_t held=cw_input_raw()->pads[0].buttons;
    distance+=!!(held & (1u<<CW_PAD_UP));
    lateral+=!!(held & (1u<<CW_PAD_RIGHT))-!!(held & (1u<<CW_PAD_LEFT));
  }
  int t=tick>0?tick:0;
  t3_object_set_position(camera,lateral*.022f,3.2f+sinf(t*.032f),16-distance*.24f);
  t3_object_look_at(camera,sinf(t*.023f)*4,5,-10-distance*.24f);
  cw_render3d_window_target(renderer);
  t3_renderer_render(renderer,scene,camera);
  if (!cw_gpu_finish()) CW_FATAL("GPU wait failed");
  double elapsed=now_ms()-start;
  const t3_render_info *info=t3_renderer_info(renderer);
  if (info->skipped || !info->calls || cw_gpu_error_count() || (cw_gpu_backend()==CW_GPU_GL && glGetError()!=GL_NO_ERROR)) CW_FATAL("Forest render failed");
  if (tick<=0) return;
  times[tick-1]=elapsed;
  if (tick==1 || tick==150 || tick==300) {
    calls[tick/150]=info->calls;
    checkpoints[tick/150][0]=distance;
    checkpoints[tick/150][1]=lateral;
  }
}

static void finish(void *user) {
  const char *out=getenv("CW_FOREST_STATS");
  if (out) {
    FILE *f=fopen(out,"w");
    if (!f || frame!=330) CW_FATAL("Incomplete forest replay");
    fprintf(f,"{\"width\":%d,\"height\":%d,\"states\":[",width,height);
    for (int i=0;i<3;i++) fprintf(f,"%s{\"tick\":%d,\"distance\":%d,\"lateral\":%d}",
      i?",":"",i?150*i:1,checkpoints[i][0],checkpoints[i][1]);
    fprintf(f,"],\"calls\":[%u,%u,%u],\"ms\":[",calls[0],calls[1],calls[2]);
    for (int i=0;i<300;i++) fprintf(f,"%s%.9g",i?",":"",times[i]);
    fputs("]}\n",f);
    fclose(f);
  }
  t3_release(camera);
  t3_release(scene);
  t3_renderer_destroy(renderer);
}

cw_app_desc cw_main(int argc,char **argv) {
  return (cw_app_desc){.title="Forest",.width=1920,.height=1080,.render_scale=1,
    .init=init,.render=render,.shutdown=finish};
}
