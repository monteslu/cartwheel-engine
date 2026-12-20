/* A coarse relief map stays visible while the camera approaches. */
#include <stdlib.h>
#include <math.h>
#include "cartwheel/debug.h"
#include "cartwheel/profile.h"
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
static bool oscillate, placed, traverse, sweep;
static int32_t submitted, calls, max_tests, max_submitted, max_bytes;
static int32_t placements, batches, tests, batch_tests;
static float target_px;
static int32_t missing, count_mismatches, count_checks;
static bool verify_counts;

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
  cw_debug_i32("pages.submitted",&submitted);
  cw_debug_i32("pages.calls",&calls);
  cw_debug_i32("pages.max_tests",&max_tests);
  cw_debug_i32("pages.max_submitted",&max_submitted);
  cw_debug_i32("pages.batches",&batches);
  cw_debug_i32("pages.tests",&tests);
  cw_debug_i32("pages.batch_tests",&batch_tests);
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
  cw_debug_i32("pages.max_bytes",&max_bytes);
  cw_debug_i32("pages.failures",&failures);
  cw_debug_i32("pages.evictions",&evictions);
  cw_debug_i32("pages.triangles",&triangles);
  cw_debug_i32("pages.count_mismatches",&count_mismatches);
  cw_debug_i32("pages.count_checks",&count_checks);
}

static void open_pages(void) {
  if (cw_test_env("PAGE_TIMING")) t3_renderer_set_gpu_timing(renderer,true);
  verify_counts = cw_test_env("PAGE_VERIFY_COUNTS") != NULL;
  t3_material *m = t3_mesh_standard_material_new(0xd16832);
  const char *budget = cw_test_env("PAGE_BYTES");
  size_t limit=budget ? (size_t)atoi(budget) : 180000;
  const char *layout=cw_test_env("PAGE_SCENE");
  placed=layout!=NULL;
  if (placed) {
    t3_material *blue=t3_mesh_standard_material_new(0x1689df);
    t3_material *slots[]={m,blue};
    int mode=atoi(layout);
    sweep=mode==6;
    traverse=mode==5 || sweep;
    if (traverse) pages=cw_geometry_stream_open_batched("geometry.bin",slots,2,NULL,limit,2,128);
    else if (mode==3) pages=cw_geometry_stream_open_batched("field.bin",slots,2,NULL,limit,2,16);
    else if (mode==4) pages=cw_geometry_stream_open_scene("field.bin",slots,2,NULL,limit,2);
    else pages=mode==2 ? cw_geometry_stream_open("placed.bin",m,limit,2)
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
  if (sweep) {
    float angle = (float)(ticks%720) * 0.00872664626f;
    t3_object_set_position(cam,215*sinf(angle),205*sinf(2*angle),10);
  } else if (traverse) t3_object_set_position(cam,180*sinf(phase),2,10);
  else if (placed) t3_object_set_position(cam,0,0,10);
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
  batches = s.batches;
  tests = (int32_t)s.placement_tests;
  batch_tests = (int32_t)s.batch_tests;
  visible = s.visible;
  cancelled = (int32_t)s.cancelled;
  if (calibrate) target_px = s.peak_error_px;
  requests=(int32_t)s.requests;
  refined=s.refined; pending=s.pending; installed=(int32_t)s.installs; evictions=(int32_t)s.evictions;
  bytes=(int32_t)(s.detail_bytes+s.pending_bytes); failures=pages ? (int32_t)s.failures : -1;
  if (bytes>max_bytes) max_bytes=bytes;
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
  const t3_render_info *info=t3_renderer_info(renderer);
  CW_PROFILE_COUNTER("geometry.render_frame",info->frame);
  CW_PROFILE_COUNTER("geometry.timer_supported",info->gpu_timer_supported);
  if (CW_PROFILE_ON()) {
    static const char *const frames[]={"geometry.source0","geometry.source1","geometry.source2","geometry.source3"};
    static const char *const times[]={"geometry.ms0","geometry.ms1","geometry.ms2","geometry.ms3"};
    _Static_assert(T3_GPU_SAMPLE_CAP == 4, "update geometry trace slots");
    for (unsigned i=0;i<T3_GPU_SAMPLE_CAP;i++) {
      cw_profile_counter(frames[i],i<info->gpu_sample_count ? info->gpu_samples[i].frame : 0);
      cw_profile_counter(times[i],i<info->gpu_sample_count ? info->gpu_samples[i].ms : 0);
    }
  }
  CW_PROFILE_COUNTER("geometry.submitted",info->triangles);
  submitted=(int32_t)info->triangles;
  calls=(int32_t)info->calls;
  if (submitted>max_submitted) max_submitted=submitted;
  if (tests>max_tests) max_tests=tests;
  const char *states = t3_renderer_generated_missing(renderer);
  missing = states && *states;
  uint64_t selected = cw_geometry_stream_triangles(pages);
  triangles = (int32_t)selected;
  if (verify_counts) {
    count_checks++;
    uint64_t reference = 0;
    t3_object *group = cw_geometry_stream_group(pages);
    for (int i=0; group && i<group->child_count; i++) {
      t3_object *obj=group->children[i];
      uint64_t copies=obj->type==T3_INSTANCED_MESH ? ((t3_instanced_mesh *)obj)->count : 1;
      reference += copies*(((t3_mesh *)obj)->geometry->index->count / 3);
    }
    if (reference != selected) count_mismatches++;
  }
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
