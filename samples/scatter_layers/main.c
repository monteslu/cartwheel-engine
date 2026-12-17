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
#include "cartwheel/math.h"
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

/* A foreground tree uses the fixed-step hierarchy. The surrounding stand
 * can keep using the cheaper vertex wind even while a player shakes it. */
enum { LIMBS = 12, SHOOTS = 5, BONES = 1 + LIMBS * (1 + SHOOTS) };
static cw_branch_def bough[BONES];
static cw_branch_pose pose[BONES];
static t3_instanced_mesh *wood_mesh, *leaves;
static t3_vec3 foot;
static int tree_clock;
static float tip_x;
static bool lively;

/* One instanced spray per twig. Each leaf folds about its central vein,
 * with a shaded base, a lighter tip and both windings for the underside. */
static float leaf_random(uint32_t *seed) {
  *seed ^= *seed << 13;
  *seed ^= *seed >> 17;
  *seed ^= *seed << 5;
  return (*seed >> 8) / 16777216.0f;
}

static t3_geometry *leaf_spray(void) {
  enum { COUNT = 480, N = COUNT * 5 };
  static t3_vec3 pos[N], normals[N], rgb[N];
  static uint16_t index[COUNT * 24];
  uint32_t seed = 9671;
  int at = 0;
  for (int i=0;i<COUNT;i++) {
    float s,c;
    cw_sincos(leaf_random(&seed)*CW_TAU,&s,&c);
    float v=1.8f*leaf_random(&seed)-0.84f;
    float r=sqrtf(1-v*v)*(0.2f+0.72f*sqrtf(leaf_random(&seed)));
    float length=0.15f+0.24f*leaf_random(&seed), width=0.34f*length;
    float slope=0.87f*leaf_random(&seed)-0.27f+0.45f*v;
    t3_vec3 a={r*c,v*0.8f,r*s};
    t3_vec3 dir={length*c,length*slope,length*s};
    t3_vec3 side={-width*s,width*0.36f,width*c};
    int k=i*5;
    pos[k]=a;
    pos[k+2]=t3_vec3_add(a,dir);
    pos[k+4]=t3_vec3_lerp(a,pos[k+2],0.48f);
    pos[k+1]=t3_vec3_add(pos[k+4],side);
    pos[k+3]=t3_vec3_sub(pos[k+4],side);
    pos[k+4].y+=0.45f*width;
    float value=(0.86f+v*0.39f)*(0.64f+leaf_random(&seed)*0.7f);
    t3_vec3 tint={0.062f+0.06f*leaf_random(&seed),0.3f,0.026f+0.018f*leaf_random(&seed)};
    for (int j=0;j<5;j++) {
      float radial=0.65f+0.28f*leaf_random(&seed);
      normals[k+j]=t3_vec3_normalize((t3_vec3){c*radial,0.66f+v*0.7f,s*radial});
      rgb[k+j]=t3_vec3_scale(tint,value*(j==0?0.47f:j==2?1.35f:1));
      if (j==4) continue;
      int next=k+(j+1)%4;
      index[at++]=k+j; index[at++]=next; index[at++]=k+4;
      index[at++]=k+4; index[at++]=next; index[at++]=k+j;
    }
  }
  t3_geometry *g=t3_geometry_new();
  t3_attribute *p=t3_attribute_new(T3_FLOAT32,pos,N,3);
  t3_attribute *n=t3_attribute_new(T3_FLOAT32,normals,N,3);
  t3_attribute *col=t3_attribute_new(T3_FLOAT32,rgb,N,3);
  t3_attribute *idx=t3_attribute_new(T3_UINT16,index,at,1);
  t3_geometry_set_attribute(g,T3_ATTR_POSITION,p);
  t3_geometry_set_attribute(g,T3_ATTR_NORMAL,n);
  t3_geometry_set_attribute(g,T3_ATTR_COLOR,col);
  t3_geometry_set_index(g,idx);
  t3_release(p); t3_release(n); t3_release(col); t3_release(idx);
  return g;
}

static t3_instanced_mesh *tree_mesh(t3_geometry *g, unsigned color, int n) {
  t3_material *m = t3_mesh_standard_material_new(color);
  m->roughness = 0.92f;
  m->vertex_colors = g->attributes[T3_ATTR_COLOR] != NULL;
  t3_instanced_mesh *im = t3_instanced_mesh_new(g, m, n);
  im->mesh.base.cast_shadow = im->mesh.base.receive_shadow = true;
  im->instance_matrix->usage = T3_DYNAMIC_DRAW;
  t3_object_add(&cw_render3d_scene(cw_scene_app_tree())->base, im);
  t3_release(g);
  t3_release(m);
  t3_release(im);
  return im;
}

static void tree_start(t3_vec3 base, bool active) {
  foot = base;
  if (!wood_mesh) {
    wood_mesh = tree_mesh(t3_cylinder_geometry_new(0.63f,1,1,9,1,false),0x724328,BONES);
    leaves = tree_mesh(leaf_spray(),0xffffff,LIMBS*SHOOTS);
    uint32_t seed = 5231;
    for (int i=0;i<LIMBS*SHOOTS;i++) {
      float t = leaf_random(&seed);
      float h = 0.7f + 0.45f*i/(LIMBS*SHOOTS);
      t3_instanced_mesh_set_color_at(leaves,i,(t3_color){(0.59f+1.35f*t)*h,h,(1.23f-0.62f*t)*h});
    }
  }
  wood_mesh->mesh.base.visible = leaves->mesh.base.visible = true;
  tree_clock = 0;
  lively = active;
  memset(pose,0,sizeof pose);
  bough[0] = (cw_branch_def){ -1, 0, {0.2f,5.3f,0.1f},0.62f,0.68f,0.82f,0.14f };
  for (int i=0;i<LIMBS;i++) {
    int j = 1+i*(1+SHOOTS);
    float theta = 2.39996f*i, h = (float)i/LIMBS;
    float reach = (1.95f - 1.1f*h)*(1+0.19f*cw_sin(i*3.67f));
    float s,c;
    cw_sincos(theta,&s,&c);
    bough[j] = (cw_branch_def){0,0.29f+0.67f*h,{c*reach,1.18f+0.33f*s,s*reach},1.28f+h,0.4f,1,0.42f};
    for (int k=0;k<SHOOTS;k++) {
      float a,b;
      cw_sincos(theta+2.29f*k,&a,&b);
      bough[j+k+1]=(cw_branch_def){j,0.48f+0.13f*k,{b*0.76f,0.62f+0.22f*a,a*0.76f},
                                   2.8f+0.23f*k,0.34f,0.64f,0.65f};
    }
  }
}

static void tree_step(float dt) {
  cw_wind w=cw_wind_default();
  w.strength=0.64f;
  w.frequency=0.68f;
  if (lively && tree_clock==30) pose[1].velocity.z=6;
  if (!cw_wind_branches(lively?&w:NULL,foot,bough,pose,BONES,tree_clock*dt,dt)) return;
  tree_clock++;
  tip_x=pose[2].tip.x;
  int n=0;
  for (int i=0;i<BONES;i++) {
    t3_mat4 m;
    t3_vec3 dir=t3_vec3_sub(pose[i].tip,pose[i].base);
    t3_vec3 a=t3_vec3_normalize(dir);
    t3_quat turn=t3_quat_normalize((t3_quat){a.z,0,-a.x,1+a.y});
    bool shoot=i>0 && bough[i].parent>0;
    float r=i==0?0.23f:shoot?0.04f:0.105f;
    t3_mat4_compose(&m,t3_vec3_lerp(pose[i].base,pose[i].tip,0.5f),turn,(t3_vec3){r,t3_vec3_length(dir),r});
    t3_instanced_mesh_set_matrix_at(wood_mesh,i,&m);
    if (shoot) {
      float size=0.62f+0.19f*cw_sin(i*2.17f);
      t3_mat4_compose(&m,pose[i].tip,turn,(t3_vec3){size*1.08f,size*1.11f,size});
      t3_instanced_mesh_set_matrix_at(leaves,n++,&m);
    }
  }
  wood_mesh->instance_matrix->version++;
  leaves->instance_matrix->version++;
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
  bool wide = false, demo = false, still = false;
  if (wood_mesh) wood_mesh->mesh.base.visible = leaves->mesh.base.visible = false;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "branches")) demo = true;
    if (!strcmp(argv[i], "still")) still = true;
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
  if (demo) {
    walking = 0;
    float h = cw_terrain_height_at(t, 0, 0);
    tree_start((t3_vec3){0,h-0.15f,0},!still);
    cw_node3d_set_position(camera, (t3_vec3){-4,h+2,-6});
    cw_node3d_look_at(camera,(t3_vec3){0,h+3.4f,0},(t3_vec3){0,1,0});
  }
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
  if (wood_mesh && wood_mesh->mesh.base.visible) tree_step((float)dt);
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
  cw_debug_command("grove", "grove [wide|walk|branches] [still] [autumn] [clear] [floor]", grove);
  cw_debug_f32("scatter.tip_x",&tip_x);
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
