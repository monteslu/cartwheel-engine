/* A coarse relief map stays visible while the camera approaches. */
#include <stdlib.h>
#include <math.h>
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/stream.h"

static cw_geometry_stream *pages;
static t3_renderer *renderer;
static t3_scene *scene;
static t3_camera *cam;
static int32_t ticks, refined, pending, installed, bytes, failures, evictions, triangles;
static int width, height;
static t3_camera *pair[2];
static int split;
static int32_t visible, cancelled, ahead, prepared;
static int32_t requests;
static bool oscillate, placed;
static int32_t placements;
static float target_px;
static int32_t missing;

static void init(void *user) {
  (void)user;
  cw_drawable_size(&width,&height);
  renderer = cw_render3d_window_renderer(width,height);
  t3_renderer_set_clear_color(renderer,0x0c1729,1);
  t3_renderer_set_output_color_space(renderer,T3_SRGB_COLOR_SPACE);
  scene = t3_scene_new();
  cam = t3_perspective_camera_new(48,(float)width/height,0.1f,100);
  t3_light *sun = t3_directional_light_new(0xffd49c,3.7f);
  t3_object_set_position(sun,-4,6,3);
  t3_object_add(&scene->base,sun);
  t3_release(sun);
  t3_light *sky = t3_hemisphere_light_new(0xbadcff,0x643851,1.5f);
  t3_object_add(&scene->base,sky);
  t3_release(sky);
  cw_debug_i32("cw.three.missing",&missing);
  cw_debug_i32("pages.placements",&placements);
  cw_debug_i32("pages.requests",&requests);
  cw_debug_i32("pages.ahead",&ahead);
  cw_debug_i32("pages.prepared",&prepared);
  cw_debug_i32("pages.visible",&visible);
  cw_debug_i32("pages.cancelled",&cancelled);
  cw_debug_i32("pages.tick",&ticks);
  cw_debug_i32("pages.refined",&refined);
  cw_debug_i32("pages.pending",&pending);
  cw_debug_i32("pages.installed",&installed);
  cw_debug_i32("pages.bytes",&bytes);
  cw_debug_i32("pages.failures",&failures);
  cw_debug_i32("pages.evictions",&evictions);
  cw_debug_i32("pages.triangles",&triangles);
}

static void open_pages(void) {
  t3_material *m = t3_mesh_standard_material_new(0xd16832);
  const char *budget = cw_test_env("PAGE_BYTES");
  size_t limit=budget ? (size_t)atoi(budget) : 180000;
  const char *layout=cw_test_env("PAGE_SCENE");
  placed=layout!=NULL;
  if (placed) {
    t3_material *blue=t3_mesh_standard_material_new(0x1689df);
    t3_material *slots[]={m,blue};
    pages=atoi(layout)==2 ? cw_geometry_stream_open("placed.bin",m,limit,2)
                          : cw_geometry_stream_open_scene("placed.bin",slots,2,NULL,limit,2);
    t3_release(blue);
  } else pages=cw_geometry_stream_open("geometry.bin",m,limit,2);
  const char *mode = cw_test_env("PAGE_SPLIT");
  split = mode ? atoi(mode) : 0;
  if (split) {
    float half = 1.5f*width/height;
    for (int i=0; i<2; i++) {
      pair[i] = t3_orthographic_camera_new(-half,half,3,-3,0.1f,100);
      t3_object_set_position(pair[i],i ? 5.5f : -5.5f,0,14);
    }
  }
  const char *margin = cw_test_env("PAGE_OSCILLATE");
  oscillate = margin && cw_geometry_stream_set_hysteresis(pages,(float)atof(margin));
  if (pages) t3_object_add(&scene->base,cw_geometry_stream_group(pages));
  t3_release(m);
}

static void fixed(void *user, double dt) {
  (void)user; (void)dt;
  if (ticks == 1) open_pages();
  ticks++;
  float phase = (float)(ticks%180) * 0.034906585f;
  if (placed) t3_object_set_position(cam,0,0,10);
  else if (oscillate) {
    /* Calibrate at the root boundary, then cross it every four ticks. */
    float offset = ticks <= 2 ? 0 : ((ticks-3)/4)%2 ? 0.1f : -0.1f;
    t3_object_set_position(cam,0,0,12+offset);
  } else t3_object_set_position(cam,4*sinf(phase),0,8+4*cosf(phase));
}

static void render(void *user, double alpha) {
  (void)user; (void)alpha;
  bool calibrate = oscillate && target_px == 0;
  cw_geometry_stream_stats s;
  if (split) {
    int first = split == 2 ? ticks%2 : 0;
    /* Modes 4 and 5 reveal the right view at tick 11, with and without lookahead. */
    bool waiting = ticks < 11;
    cw_geometry_view views[] = {{pair[first],height,false},{pair[1-first],height,split == 4 && waiting}};
    int count = split == 3 || (split == 5 && waiting) ? 1 : 2;
    s = cw_geometry_stream_update_views(pages,views,count,0);
    ahead = s.ahead;
    if (waiting && ahead > prepared) prepared = ahead;
  } else s = cw_geometry_stream_update(pages,cam,height,calibrate ? 1e6f : target_px);
  placements = s.placements;
  visible = s.visible;
  cancelled = (int32_t)s.cancelled;
  if (calibrate) target_px = s.peak_error_px;
  requests=(int32_t)s.requests;
  refined=s.refined; pending=s.pending; installed=(int32_t)s.installs; evictions=(int32_t)s.evictions;
  bytes=(int32_t)(s.detail_bytes+s.pending_bytes); failures=pages ? (int32_t)s.failures : -1;
  cw_render3d_window_target(renderer);
  if (split) {
    int draws = split >= 4 && ticks < 11 ? 1 : 2;
    for (int i=0; i<draws; i++) {
      t3_renderer_set_auto_clear(renderer,i==0);
      t3_renderer_set_viewport(renderer,i*width/2,0,width/2,height);
      t3_renderer_render(renderer,scene,pair[i]);
    }
    t3_renderer_set_auto_clear(renderer,true);
    t3_renderer_set_viewport(renderer,0,0,width,height);
  } else t3_renderer_render(renderer,scene,cam);
  const char *states = t3_renderer_generated_missing(renderer);
  missing = states && *states;
  t3_object *group = cw_geometry_stream_group(pages);
  triangles = 0;
  for (int i=0; group && i<group->child_count; i++)
    triangles += ((t3_mesh *)group->children[i])->geometry->index->count / 3;
}

static void shutdown(void *user) {
  (void)user;
  cw_geometry_stream_close(pages);
  t3_release(pair[0]);
  t3_release(pair[1]);
  t3_release(cam);
  t3_release(scene);
  t3_renderer_destroy(renderer);
}

cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  return (cw_app_desc){.title="Geometry streaming",.width=960,.height=540,.debug=true,
    .init=init,.fixed_update=fixed,.render=render,.shutdown=shutdown};
}
