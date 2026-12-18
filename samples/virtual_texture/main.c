#include <stdlib.h>
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/shading.h"
#include "cartwheel/stream.h"

static cw_virtual_texture *vt;
static t3_renderer *renderer;
static t3_scene *scene;
static t3_camera *cam;
static t3_material *paint;
static int32_t tick, ready, pending, level, installs, evictions, failures, missing, bytes;
static float left, span=1;
static int mode;
static int32_t wanted, ahead, requests, cancelled, peak_pending, peak_ahead, retained;

static void init(void *user) {
  (void)user;
  int w,h;
  cw_drawable_size(&w,&h);
  renderer=cw_render3d_window_renderer(w,h);
  t3_renderer_set_output_color_space(renderer,T3_SRGB_COLOR_SPACE);
  scene=t3_scene_new();
  cam=t3_orthographic_camera_new(-1,1,1,-1,0.1f,10);
  t3_object_set_position(cam,0,0,3);
  t3_light *sun=t3_directional_light_new(0xffffff,1.5f);
  t3_object_set_position(sun,1,2,4);
  t3_object_add(&scene->base,sun);
  t3_release(sun);
  t3_light *sky=t3_hemisphere_light_new(0xffffff,0xffffff,1.6f);
  t3_object_add(&scene->base,sky);
  t3_release(sky);
  paint=t3_mesh_standard_material_new(0xffffff);
  t3_geometry *g=t3_plane_geometry_new(2,2,1,1);
  t3_mesh *plane=t3_mesh_new(g,paint);
  t3_object_add(&scene->base,plane);
  t3_release(plane);
  t3_release(g);
  cw_debug_i32("vt.retained",&retained);
  cw_debug_i32("vt.wanted",&wanted);
  cw_debug_i32("vt.ahead",&ahead);
  cw_debug_i32("vt.requests",&requests);
  cw_debug_i32("vt.cancelled",&cancelled);
  cw_debug_i32("vt.peak_pending",&peak_pending);
  cw_debug_i32("vt.peak_ahead",&peak_ahead);
  cw_debug_i32("vt.ready",&ready);
  cw_debug_i32("vt.pending",&pending);
  cw_debug_i32("vt.level",&level);
  cw_debug_i32("vt.installs",&installs);
  cw_debug_i32("vt.evictions",&evictions);
  cw_debug_i32("vt.failures",&failures);
  cw_debug_i32("vt.bytes",&bytes);
  cw_debug_i32("cw.three.missing",&missing);
}
static void fixed(void *user,double dt) {
  (void)user; (void)dt;
  tick++;
  if (tick==2) {
    const char *s=cw_test_env("VT_SIDE");
    const char *test=cw_test_env("VT_VIEWS");
    if (test) mode=atoi(test);
    vt=cw_virtual_texture_open(cw_test_env("VT_REFERENCE")?"128/texture.bin":"32/texture.bin",paint,s?atoi(s):5,2);
  }
  if (cw_test_env("VT_PAN") || mode==6 || mode==7) {
    span=0.5f;
    left=tick<12?0:0.5f;
    t3_object_set_position(cam,2*left-0.5f,-0.5f,3);
    t3_object_set_scale(cam,span,span,1);
  }
}
static void render(void *user,double alpha) {
  (void)user; (void)alpha;
  cw_virtual_texture_stats st;
  if (mode==6 || mode==7) {
    cw_texture_view views[]={{left,0,left+span,span,512,512,false},{0.5f,0,1,0.5f,512,512,true}};
    st=cw_virtual_texture_update_views(vt,views,mode==6 && tick<12 ? 2 : 1);
  } else if (mode) {
    cw_texture_view overview={0,0,1,1,64,64,false};
    float size=mode==4 || mode==9 ? 0.5f : 0.25f;
    cw_texture_view zoom={0,0,size,size,512,512,false};
    cw_texture_view views[]={overview,zoom,zoom};
    int count=3;
    if (mode==2 && tick%2) views[0]=zoom, views[1]=overview;
    if (mode==3 && tick>=12) count=1;
    if (mode==5 && tick<8) views[0]=zoom;
    if (mode==8 && tick==7) views[1].u1=2;
    if (mode==9 && tick<10) count=1;
    if (mode==10) {
      views[0]=(cw_texture_view){0,0,0.5f,0.5f,512,512,false};
      views[1]=(cw_texture_view){0.5f,0,1,1,512,512,true};
      count=2;
    }
    st=cw_virtual_texture_update_views(vt,views,count);
  } else st=cw_virtual_texture_update(vt,left,0,left+span,span,512,512);
  retained=st.retained; wanted=st.wanted; ahead=st.ahead; requests=(int32_t)st.requests; cancelled=(int32_t)st.cancelled;
  if (st.pending>peak_pending) peak_pending=st.pending;
  if (st.pending_ahead>peak_ahead) peak_ahead=st.pending_ahead;
  level=st.level; ready=st.ready; pending=st.pending; installs=(int32_t)st.installs;
  evictions=(int32_t)st.evictions; failures=vt?(int32_t)st.failures:-1; bytes=(int32_t)st.atlas_bytes;
  cw_render3d_window_target(renderer);
  t3_renderer_render(renderer,scene,cam);
  const char *states=t3_renderer_generated_missing(renderer);
  missing=states && *states;
}
static void shutdown(void *user) {
  (void)user;
  cw_virtual_texture_close(vt);
  t3_release(paint);
  t3_release(cam);
  t3_release(scene);
  cw_shading_forget(renderer);
  t3_renderer_destroy(renderer);
}
cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  return (cw_app_desc){.title="Virtual texture",.width=512,.height=512,.debug=true,
    .init=init,.fixed_update=fixed,.render=render,.shutdown=shutdown};
}
