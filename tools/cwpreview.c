/* Studio preview of the packed resource, using the same importer, lighting
 * and renderer as a native game. Keep framing fixed through a full orbit. */
#include <math.h>
#include <stdlib.h>
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/resource.h"
#include "three.h"

static t3_renderer *renderer;
static t3_scene *scene;
static t3_camera *camera;
static t3_light *key;
static uint32_t calls, triangles, render_frame, gpu_frame, view;
static double texture_bytes, geometry_bytes;
static double gpu_ms, resource_bytes, file_bytes, read_ms, decode_ms, finish_ms;
static int32_t gpu_supported;
static uint32_t gpu_sources[T3_GPU_SAMPLE_CAP];
static double gpu_times[T3_GPU_SAMPLE_CAP];
static cw_res model;
static t3_vec3 center;
static float distance;
static int frame, steps;

static void bounds(t3_object *o, void *arg) {
  if (o->type != T3_MESH && o->type != T3_SKINNED_MESH) return;
  for (t3_object *p=o; p; p=p->parent) if (!p->visible) return;
  t3_geometry *g = ((t3_mesh *)o)->geometry;
  if (!g) return;
  t3_geometry_compute_bounding_box(g);
  if (!g->has_bounding_box) return;
  t3_box3 *box = arg;
  t3_vec3 lo = g->bounding_box.min, hi = g->bounding_box.max;
  for (int i=0; i<8; i++) {
    t3_vec3 v = {i&1 ? hi.x : lo.x, i&2 ? hi.y : lo.y, i&4 ? hi.z : lo.z};
    v = t3_vec3_apply_mat4(v, &o->matrix_world);
    box->min.x = fminf(box->min.x,v.x);
    box->min.y = fminf(box->min.y,v.y);
    box->min.z = fminf(box->min.z,v.z);
    box->max.x = fmaxf(box->max.x,v.x);
    box->max.y = fmaxf(box->max.y,v.y);
    box->max.z = fmaxf(box->max.z,v.z);
  }
}

static void light(t3_light *l, float x, float y, float z) {
  t3_object_set_position(l,x,y,z);
  t3_object_add((t3_object *)scene,l);
  t3_release(l);
}

static void init(void *user) {
  const char *path = getenv("CW_PREVIEW_MODEL");
  if (!path || !getenv("CW_FRAMES")) CW_FATAL("Run cw assets with --turntable MODEL");
  /* Repeat identical camera poses while late timer queries resolve. */
  const char *orbit = getenv("CW_PREVIEW_STEPS");
  steps = orbit ? atoi(orbit) : atoi(getenv("CW_FRAMES")) - 1;
  if (steps < 1 || steps > 72) CW_FATAL("Invalid preview frame count");
  int w,h;
  cw_drawable_size(&w,&h);
  renderer = cw_render3d_window_renderer(w,h);
  t3_renderer_set_clear_color(renderer,0x182437,1);
  t3_renderer_set_output_color_space(renderer,T3_SRGB_COLOR_SPACE);
  t3_renderer_set_gpu_timing(renderer,true);
  cw_debug_u32("preview.view",&view);
  cw_debug_u32("preview.calls",&calls);
  cw_debug_u32("preview.triangles",&triangles);
  cw_debug_u32("preview.render_frame",&render_frame);
  cw_debug_u32("preview.gpu_frame",&gpu_frame);
  cw_debug_f64("preview.gpu_ms",&gpu_ms);
  cw_debug_i32("preview.gpu_supported",&gpu_supported);
  cw_debug_field("preview.sources",gpu_sources,CW_DBG_U32,T3_GPU_SAMPLE_CAP);
  cw_debug_field("preview.times",gpu_times,CW_DBG_F64,T3_GPU_SAMPLE_CAP);
  scene = t3_scene_new();
  cw_res_stats before, after;
  cw_res_get_stats(&before);
  model = cw_res_load(path,CW_RES_GLTF);
  cw_res_get_stats(&after);
  texture_bytes = (double)(after.texture_bytes - before.texture_bytes);
  geometry_bytes = (double)(after.geometry_bytes - before.geometry_bytes);
  resource_bytes = (double)(after.bytes - before.bytes);
  file_bytes = (double)(after.file_bytes - before.file_bytes);
  read_ms = after.read_ms - before.read_ms;
  decode_ms = after.decode_ms - before.decode_ms;
  finish_ms = after.finish_ms - before.finish_ms;
  cw_debug_f64("preview.texture_bytes",&texture_bytes);
  cw_debug_f64("preview.geometry_bytes",&geometry_bytes);
  cw_debug_f64("preview.resource_bytes",&resource_bytes);
  cw_debug_f64("preview.file_bytes",&file_bytes);
  cw_debug_f64("preview.read_ms",&read_ms);
  cw_debug_f64("preview.decode_ms",&decode_ms);
  cw_debug_f64("preview.finish_ms",&finish_ms);
  if (!cw_res_gltf(model)) CW_FATAL("Cannot load preview model");
  t3_object *o = cw_gltf_instantiate(model);
  if (!o) CW_FATAL("Cannot instantiate preview model");
  t3_object_add((t3_object *)scene,o);
  t3_object_update_matrix_world(scene,true);
  t3_box3 box = {{INFINITY,INFINITY,INFINITY},{-INFINITY,-INFINITY,-INFINITY}};
  t3_object_traverse(o,bounds,&box);
  t3_release(o);
  t3_vec3 lo=box.min, hi=box.max;
  center = (t3_vec3){(lo.x+hi.x)/2,(lo.y+hi.y)/2,(lo.z+hi.z)/2};
  float radius = hypotf(hypotf(hi.x-lo.x,hi.z-lo.z),hi.y-lo.y)*0.5f;
  if (!isfinite(radius) || radius<=0) CW_FATAL("No measurable mesh in preview model");
  distance = radius * 3.55f;
  camera = t3_perspective_camera_new(38,1,radius*0.05f,radius*8);
  key = t3_directional_light_new(0xfff0db,4.3f);
  light(key,4,7,5);
  light(t3_hemisphere_light_new(0xe2efff,0xb4a69c,2.3f),0,1,0);
}

static void render(void *user, double alpha) {
  view = (uint32_t)(frame++ % steps);
  const float angle = 6.28318530718f * view / steps;
  /* Keep the key light in camera space so the back stays legible. */
  t3_object_set_position(key,6*sinf(angle+0.63f),5,6*cosf(angle+0.63f));
  float r = distance*cosf(0.23f);
  t3_object_set_position(camera,center.x+r*sinf(angle),center.y+distance*sinf(0.23f),center.z+r*cosf(angle));
  t3_object_look_at(camera,center.x,center.y,center.z);
  cw_render3d_window_target(renderer);
  t3_renderer_render(renderer,scene,camera);
  const t3_render_info *info = t3_renderer_info(renderer);
  calls = info->calls;
  triangles = info->triangles;
  render_frame = info->frame;
  gpu_frame = info->gpu_frame;
  gpu_ms = info->gpu_ms;
  gpu_supported = info->gpu_timer_supported;
  for (unsigned i=0;i<T3_GPU_SAMPLE_CAP;i++) {
    gpu_sources[i] = i<info->gpu_sample_count ? info->gpu_samples[i].frame : 0;
    gpu_times[i] = i<info->gpu_sample_count ? info->gpu_samples[i].ms : 0;
  }
  if (info->skipped || !info->calls) CW_FATAL("Preview draw failed, check the three.c program table");
}

static void finish(void *user) {
  t3_release(scene);
  t3_release(camera);
  cw_res_release(model);
  t3_renderer_destroy(renderer);
}

cw_app_desc cw_main(int argc, char **argv) {
  return (cw_app_desc){.title="Cartwheel Engine asset preview",.width=1080,.height=1080,.render_scale=1,
                       .init=init,.render=render,.shutdown=finish,.debug=true};
}
