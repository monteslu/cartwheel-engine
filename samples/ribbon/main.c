/* Ribbon. A closed, twisted band photographed under a procedural HDR rig. */
#include <math.h>
#include <stdlib.h>
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"

typedef t3_vec3 V;
#define V3(x,y,z) ((V){(x),(y),(z)})
#define TAU 6.28318530718f
static t3_renderer *renderer;
static t3_scene *scene;
static t3_camera *camera;
static t3_mesh *band;
static int32_t ticks, missing;
static float angle, roughness;

static V curve(float u) {
  float r=1.46f+.63f*cosf(3*u)+.16f*sinf(u+.7f);
  return V3(r*cosf(2*u),r*sinf(2*u),.86f*sinf(3*u)+.21f*cosf(2*u+.4f));
}

static t3_geometry *sculpt(void) {
  enum { N=768, M=96 };
  V *points=malloc(N*M*sizeof(V));
  uint32_t *indices=malloc(6*N*M*sizeof(uint32_t));
  for (int i=0;i<N;i++) {
    float u=TAU*i/N;
    V c=curve(u), t=t3_vec3_normalize(t3_vec3_sub(curve(u+.001f),curve(u-.001f)));
    V a=t3_vec3_normalize(t3_vec3_cross(t,V3(0,0,1))), b=t3_vec3_cross(t,a);
    float twist=2*u+.72f*cosf(3*u+.7f)+.2f;
    float width=.49f+.15f*sinf(2*u-.5f)+.08f*cosf(5*u);
    for (int j=0;j<M;j++) {
      float v=TAU*j/M;
      float x=width*cosf(v), y=.157f*sinf(v)+.12f*cosf(2*v)*cosf(u);
      V d=t3_vec3_scale(a,x*cosf(twist)-y*sinf(twist));
      V e=t3_vec3_scale(b,x*sinf(twist)+y*cosf(twist));
      int k=i*M+j, next=(i+1)%N*M, l=(j+1)%M;
      points[k]=t3_vec3_add(c,t3_vec3_add(d,e));
      uint32_t *p=indices+6*k;
      p[0]=k; p[1]=i*M+l; p[2]=next+j;
      p[3]=next+j; p[4]=i*M+l; p[5]=next+l;
    }
  }
  t3_geometry *g=t3_geometry_new();
  t3_attribute *pos=t3_attribute_new(T3_FLOAT32,points,N*M,3);
  t3_attribute *ix=t3_attribute_new(T3_UINT32,indices,6*N*M,1);
  t3_geometry_set_attribute(g,T3_ATTR_POSITION,pos);
  t3_geometry_set_index(g,ix);
  t3_geometry_compute_vertex_normals(g);
  t3_release(pos); t3_release(ix);
  free(points); free(indices);
  return g;
}

/* Rectangular light banks and broad colored bounce, in linear radiance. */
static t3_texture *studio(void) {
  enum { W=1024,H=512 };
  float *data=malloc(W*H*4*sizeof(float));
  for (int j=0;j<H;j++) for (int i=0;i<W;i++) {
    float u=(i+.5f)/W, v=(j+.5f)/H;
    float key=(u>.26f && u<.51f && v>.65f && v<.87f)?9:0;
    float rim=(u>.77f && u<.798f && v>.23f && v<.78f)?13:0;
    float warm=6*expf(-60*(v-.27f)*(v-.27f)-80*(u-.48f)*(u-.48f));
    float cool=4*expf(-48*(v-.62f)*(v-.62f)-84*(u-.87f)*(u-.87f));
    float *p=data+4*(j*W+i);
    p[0]=.013f+key+rim*.6f+warm+cool*.015f;
    p[1]=.018f+key*.96f+rim*.9f+warm*.18f+cool*.52f;
    p[2]=.029f+key*.87f+rim+warm*.022f+cool;
    p[3]=1;
  }
  t3_texture *tex=t3_data_texture_new_typed(W,H,data,T3_FLOAT_TYPE);
  tex->mapping=T3_EQUIRECTANGULAR_REFLECTION_MAPPING;
  free(data);
  return tex;
}

static void lamp(t3_light *l,float x,float y,float z) {
  t3_object_set_position(l,x,y,z);
  t3_object_add(&scene->base,l);
  t3_release(l);
}
static void init(void *user) {
  (void)user;
  int w,h;
  cw_drawable_size(&w,&h);
  renderer=cw_render3d_window_renderer(w,h);
  t3_renderer_set_clear_color(renderer,0x090d16,1);
  t3_renderer_set_output_color_space(renderer,T3_SRGB_COLOR_SPACE);
  t3_renderer_set_tone_mapping(renderer,T3_ACES_FILMIC_TONE_MAPPING,1.18f);
  scene=t3_scene_new();
  t3_texture *env=studio();
  t3_scene_set_environment(scene,env);
  t3_release(env);
  camera=t3_perspective_camera_new(30,(float)w/h,.1f,80);
  t3_object_set_position(camera,0,0,11.2f);
  t3_geometry *g=sculpt();
  t3_material *m=t3_mesh_standard_material_new(0xe6ecff);
  m->metalness=.975f;
  m->roughness=.19f;
  roughness=m->roughness;
  cw_debug_f32("ribbon.roughness",&roughness);
  band=t3_mesh_new(g,m);
  t3_object_add(&scene->base,band);
  t3_release(g); t3_release(m); t3_release(band);
  lamp(t3_directional_light_new(0xffb473,2),-3,2,2);
  lamp(t3_directional_light_new(0x64dfff,3),1,3,-2);
  lamp(t3_hemisphere_light_new(0xc8dbff,0xa4736c,.3f),0,1,0);
  cw_debug_i32("ribbon.tick",&ticks);
  cw_debug_i32("cw.three.missing",&missing);
}
static void fixed(void *u,double dt) {
  (void)u; (void)dt;
  angle=++ticks*TAU/720;
  if (ticks==2) {
    const char *value=cw_test_env("RIBBON_ROUGHNESS");
    if (value) roughness=fminf(1,fmaxf(0,(float)atof(value)));
    band->materials[0]->roughness=roughness;
  }
}
static void render(void *u,double alpha) {
  (void)u; (void)alpha;
  t3_object_set_rotation(band,.32f,angle,-.4f);
  cw_render3d_window_target(renderer);
  t3_renderer_render(renderer,scene,camera);
  const char *states=t3_renderer_generated_missing(renderer);
  missing=states && *states;
  if (missing && ticks<=2) cw_warn("ribbon: %s",states);
}
static void shutdown(void *u) {
  (void)u;
  t3_release(scene); t3_release(camera);
  t3_renderer_destroy(renderer);
}
cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  return (cw_app_desc){.title="Ribbon",.width=1920,.height=1080,.debug=true,
    .init=init,.fixed_update=fixed,.render=render,.shutdown=shutdown};
}
