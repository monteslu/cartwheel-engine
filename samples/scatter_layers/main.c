/* scatter_layers: a terrain's scatter on render layers of its own and casting from a far LOD (TerrainScatter3D
 * render_layers and cast_shadow_lods; tests/scatter-layers.mjs). foliage_field's grass field with a layer of the
 * built-in TREE (two LODs, the coarser from 10 m) under a low sun, seen from a play camera 3 m up.
 *
 * Switches (environment, native runs):
 *   SL_PREPASS=off (default) | full | layers   no depth prepass, the prepass of everything, or of layer 0 alone
 *                                             (depth_prepass_layers 1: the terrain)
 *   SL_LAYER=1      the grass and the trees on render layer 1 (render_layers 2) and the camera drawing layers 0 and 1
 *                   (cull_layers 3): the picture is the same, the scatter is no longer on layer 0
 *   SL_CULL=1       the camera drawing layer 0 alone (cull_layers 1): with SL_LAYER the scatter is not drawn
 *   SL_CAST=<n>     the trees' cast_shadow_lods (default 0: LOD 0 alone)
 *   CW_TEST_PREPASS_SHIFT=1, CW_TEST_PREPASS_SEPARATE=1 (engine) the prepass's depth squeezed into half the range, in a
 *                   pass of its own: what it drew shows (the gate's controls)
 *   CW_TEST_SCATTER_RENDER_LAYERS=0, CW_TEST_SCATTER_CAST_LODS=1 (engine) the two properties ignored (controls) */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/terrain.h"
#include "cartwheel/render3d.h"
#include <math.h>
#include "cartwheel/scene.h"
#include "cartwheel/scene_file.h"

static int32_t gpu_cells, cpu_cells, kept, candidates, instances, ticks;
static cw_node ground, meadow, wood;
/* A meandering track selects the painted layer. A separate odd-width
 * grayscale map varies the meadow density away from its edges. */
static void field(void) {
  if (!cw_test_env("SL_UNMASKED")) cw_node_set(meadow,"density_map",cw_val_string("meadow.png"));
  if (cw_test_env("SL_SEASON")) {
    cw_node_set(meadow,"seasonal",cw_val_bool(true));
    cw_node_set(meadow,"season",cw_val_float(0.25f));
  }
  cw_node_set(meadow,"layers",cw_val_int(1));
  cw_node_set(meadow,"scale_min",cw_val_float(0.45f));
  cw_node_set(meadow,"scale_max",cw_val_float(1.65f));
  cw_node_set(meadow,"tint_jitter",cw_val_float(0.48f));
  cw_node_set(wood,"shape",cw_val_enum("ROCK"));
  cw_node_set(wood,"scale_min",cw_val_float(0.14f));
  cw_node_set(wood,"scale_max",cw_val_float(1.05f));
  cw_node_set(wood,"tint_jitter",cw_val_float(0.5f));
  cw_node_set(wood,"align",cw_val_bool(true));
  cw_terrain *t=cw_terrain_of(ground);
  static uint32_t ctl[257*257];
  static float h[257*257];
  for (int z=0;z<257;z++) for (int x=0;x<257;x++) {
    float dz=z-128.0f;
    float track=128+0.38f*dz+4*sinf(dz*0.18f)+2*sinf(dz*0.29f);
    float dx=x-track;
    float ridge=2.8f*sinf(x*0.14f+0.5f*cosf(z*0.19f))+1.4f*cosf(z*0.17f-x*0.044f);
    h[z*257+x]=5+ridge*dx*dx/(120+dx*dx)+0.7f*sinf(dz*0.2f);
    int blend=(int)(255-120*fabsf(x-track));
    ctl[z*257+x]=cw_terrain_control(0,1,blend>0?blend:0,0,0,x<88 && z<98);
  }
  cw_terrain_set_heights_m(t,0,0,257,257,h);
  cw_terrain_set_control(t,0,0,257,257,ctl);
  cw_terrain_set_layer_pixels(t,0,(const uint8_t[]){88,101,36,128},NULL,1,1,1);
  cw_terrain_set_layer_pixels(t,1,(const uint8_t[]){164,105,52,128},NULL,1,1,1);
  cw_terrain_scatter_invalidate(t);
}

static int32_t forest_count;
static int walking;
static cw_forest forest = { -1, -1, -1, 0 };
static void grove(int argc, const char **argv, cw_reply *reply) {
  if (cw_node_valid(meadow)) {
    field();
    cw_node_free(meadow);
    cw_node_free(wood);
  }
  cw_terrain *t = cw_terrain_of(ground);
  cw_terrain_forest_remove(t, &forest);
  cw_forest_def d = cw_forest_default_def();
  cw_terrain_def shade = *cw_terrain_get_def(t);
  shade.macro_tint = 0.58f;
  shade.macro_tint_scale = 4;
  cw_terrain_set_shading(t, &shade);
  d.trees.wind = d.grass.wind = cw_wind_default();
  d.trees.wind.strength = 0.18f;
  d.grass.density = 3.4f;
  d.trees.layers = d.grass.layers = d.litter.layers = 1;
  static uint8_t tree_mask[256*256];
  for (int z=0;z<256;z++) {
    float dz=z-127.5f, track=128+0.38f*dz+4*sinf(dz*0.18f)+2*sinf(dz*0.29f);
    for (int x=0;x<256;x++) tree_mask[z*256+x]=fabsf(x+0.5f-track)>2.3f?255:0;
  }
  d.trees.density_map=tree_mask;
  d.trees.dm_w=d.trees.dm_h=256;
  d.trees.gpu_distribution = d.grass.gpu_distribution = d.litter.gpu_distribution = cw_test_env("SL_GPU") != NULL;
  d.trees.seasonal = d.grass.seasonal = true;
  d.trees.season = d.grass.season = 0.25f;
  walking = 0;
  bool wide = false;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "walk")) walking = ticks + 1;
    if (!strcmp(argv[i], "wide")) wide = true;
    if (!strcmp(argv[i], "autumn")) d.trees.season = d.grass.season = 0.5f;
    if (!strcmp(argv[i], "clear")) d.coverage = 0;
    if (!strcmp(argv[i], "floor")) d.transmission = 1;
  }
  if (!cw_terrain_forest_add(t, &d, &forest)) {
    cw_reply_printf(reply, "forest failed");
    return;
  }
  forest_count = forest.tree_count;
  cw_node camera = cw_node_get(cw_tree_root(cw_scene_app_tree()), "World/Camera");
  float y = cw_terrain_height_at(t, -6, -7);
  cw_node3d_set_position(camera, wide ? (t3_vec3){ -12, 35, -24 } : (t3_vec3){ -6, y + 1.7f, -7 });
  cw_node3d_look_at(camera, wide ? (t3_vec3){ 0, 3, 5 } : (t3_vec3){ 0, 6.5f, 1 }, (t3_vec3){ 0, 1, 0 });
  cw_reply_printf(reply, "trees %d", forest_count);
}

static void fixed(void *u,double dt) {
  (void)u; (void)dt;
  ticks++;
  if (cw_node_valid(meadow) && ticks==2 && cw_test_env("SL_GPU")) {
    cw_node_set(meadow,"gpu_distribution",cw_val_bool(true));
    cw_node_set(wood,"gpu_distribution",cw_val_bool(true));
  }
  if (cw_node_valid(meadow) && ticks==2 && cw_test_env("SL_FIELD")) field();
  cw_terrain *t=cw_terrain_of(ground);
  if (walking) {
    float z = -7 + 80 * sinf((ticks - walking) * (0.075f / 80));
    float x = 0.38f*z + 4*sinf(z*0.18f) + 2*sinf(z*0.29f);
    float y = cw_terrain_height_at(t, x, z) + 1.75f;
    cw_node cam = cw_node_get(cw_tree_root(cw_scene_app_tree()), "World/Camera");
    cw_node3d_set_position(cam,(t3_vec3){x,y,z});
    cw_node3d_look_at(cam,(t3_vec3){x+4,y-0.2f,z+6},(t3_vec3){0,1,0});
  }
  if (cw_node_valid(meadow) && ticks==12 && cw_test_env("SL_SEASON")) cw_node_set(meadow,"season",cw_val_float(0.5f));
  if (ticks==3 && cw_test_env("SL_RESET")) cw_terrain_scatter_invalidate(t);
  if (cw_node_valid(meadow) && ticks>=2 && cw_test_env("SL_FIELD")) {
    cw_node camera=cw_node_get(cw_tree_root(cw_scene_app_tree()),"World/Camera");
    float step=cw_test_env("SL_MOVE")?(float)ticks:0;
    float z=step*0.8f-6, x=0.35f*step;
    float y=cw_terrain_height_at(t,x,z)+2.2f+0.32f*step;
    cw_node3d_set_position(camera,(t3_vec3){x,y,z});
    cw_node3d_look_at(camera,(t3_vec3){x+2,y-4-step*0.25f,z+9},(t3_vec3){0,1,0});
  }
  cw_terrain_stats st;
  cw_terrain_get_stats(t,&st);
  gpu_cells=(int32_t)st.scatter_gpu_cells; cpu_cells=(int32_t)st.scatter_cpu_cells;
  candidates=(int32_t)st.scatter_gpu_candidates; kept=(int32_t)st.scatter_gpu_kept;
  instances=st.scatter_instances;
}

static void init(void *u) {
  (void)u;
  cw_tree *t = cw_scene_app_tree();
  cw_node root = cw_tree_root(t);
  const char *pp = getenv("SL_PREPASS"), *ly = getenv("SL_LAYER"), *cs = getenv("SL_CAST");
  bool layer = ly && atoi(ly);
  cw_node terrain = cw_node_get(root, "World/Terrain"), grass = cw_node_get(root, "World/Terrain/Grass");
  cw_node trees = cw_node_new("TerrainScatter3D", "Trees");
  cw_node_add_child(terrain, trees);
  ground=terrain; meadow=grass; wood=trees;
  cw_debug_command("grove", "grove [wide|walk] [autumn] [clear] [floor]", grove);
  cw_debug_i32("scatter.trees",&forest_count);
  cw_debug_i32("scatter.gpu",&gpu_cells);
  cw_debug_i32("scatter.cpu",&cpu_cells);
  cw_debug_i32("scatter.kept",&kept);
  cw_debug_i32("scatter.candidates",&candidates);
  cw_debug_i32("scatter.instances",&instances);
  cw_node_set(trees, "shape", cw_val_enum("TREE"));
  cw_node_set(trees, "density", cw_val_float(0.03f));
  cw_node_set(trees, "min_slope", cw_val_float(40));
  cw_node_set(trees, "align", cw_val_bool(false));
  cw_node_set(trees, "scale_min", cw_val_float(1.5f));
  cw_node_set(trees, "scale_max", cw_val_float(2.2f));
  cw_node_set(trees, "visible_range", cw_val_float(60));
  cw_node_set(trees, "lod_distance", cw_val_float(10));
  cw_node_set(trees, "cast_shadow", cw_val_bool(true));
  cw_node_set(trees, "seed", cw_val_int(5));
  if (cs) cw_node_set(trees, "cast_shadow_lods", cw_val_int(atoi(cs)));
  cw_node sky = cw_node_get(root, "World/Sky");
  if (cw_node_valid(sky)) cw_node_set(sky, "time_of_day", cw_val_float(16.5f)); /* a low sun: long shadows over the field */
  cw_node cam = cw_node_get(root, "World/Camera");
  cw_node_set(cam, "position", cw_val_vec3(0, 3, -6));
  if (layer) {
    cw_node_set(grass, "render_layers", cw_val_int(2));
    cw_node_set(trees, "render_layers", cw_val_int(2));
    cw_node_set(cam, "cull_layers", cw_val_int(3));
  }
  const char *cu = getenv("SL_CULL");
  if (cu && atoi(cu)) cw_node_set(cam, "cull_layers", cw_val_int(1));
  cw_node post = cw_node_get(root, "World/Post");
  cw_node_set(post, "hdr", cw_val_bool(true));
  cw_node_set(post, "msaa", cw_val_int(4));
  cw_node_set(post, "tonemap", cw_val_enum("ACES_FILMIC"));
  if (pp && strcmp(pp, "off")) cw_node_set(post, "depth_prepass", cw_val_bool(true));
  if (pp && !strcmp(pp, "layers")) cw_node_set(post, "depth_prepass_layers", cw_val_int(1));
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "scatter_layers", .width = 640, .height = 360, .debug = true, .init = init, .fixed_update = fixed };
  return cw_scene_app("main.cwscene", &base);
}
