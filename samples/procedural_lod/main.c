/* procedural_lod: a slot canyon of procedural walls (cw_mesh3d_set_procedural, about half a million triangles), drawn as
 * chunks with distance LOD (cw_mesh3d_set_procedural_lod) and culled under a held sun shadow map (VisibilityManager
 * cull_held_casters). tests/procedural-lod.mjs and tests/vis-held-casters.mjs.
 *
 * The camera walks down the slot, low, looking along it (the far walls are many tiny triangles); the slot bends, so
 * wall chunks round the bends are hidden by the near walls. The walls' tops against the sky are the silhouettes the
 * LOD gate measures in pixels.
 *
 * Switches (cw_test_env, read at the build on tick 2; the scene is built then):
 *   PL_POST    1: expose World/Post for diagnostic captures (including per-chunk LOD)
 *   PL_MESHLETS 1: use variable meshlets in WebGPU triangle culling
 *   PL_HIZ     0: depth grid for objects only, 1: also test meshlets, unset: neither
 *   PL_CHUNKS  0: the walls as plain procedural meshes (the reference); 1 (default): chunked (cw_mesh3d_set_procedural_lod)
 *   PL_CHUNK   triangles a chunk (default 8192)
 *   PL_VIS     0: no VisibilityManager (default 1)
 *   PL_LOD     0: the manager's lod off (every chunk level 0); default 1
 *   PL_BUDGET  lod_error_px (default 1)
 *   PL_OCC     1: occlusion queries (occlusion_wait: the same counts on every host)
 *   PL_HOLD    1 (default): the sun's map drawn in the first renders, then held (t3_renderer_set_shadow_hold, a pass
 *              of the SHADOW phase before the engine's visibility pass)
 *   PL_HELD    1: the manager culls casters under the held map (cull_held_casters)
 *   PL_DROP    a tick: the hold dropped for that frame by a pass AFTER the visibility pass (the map drawn again with
 *              whatever the frame shows; held again from the next): cw__visibility_hold_check must show the casters
 *              the cull hid first (control CW_TEST_VIS_HELD_UNSAFE=1: the map loses them for good)
 *   PL_SHADE   flat: the walls unlit white on black, no ground, no shadows (the silhouette images)
 *   PL_RIM   after tick 300 cross above the slot so distant wall silhouettes are exposed
 *   PL_ORTHO  positive view height in metres: fixed side view at PL_BACK metres, all chunks classified
 *   PL_STOP    a tick: the camera stops there (default: never)
 *   PL_SIZE    a tick: the sun's shadow_size changes to 1024 there (a held map of a new size is drawn again: the manager must
 *              keep the casters that frame; control CW_TEST_VIS_HELD_KEY=0)
 *   PL_SHADOW_LOD    the manager's shadow_lod: 0 CAMERA (default), 1 FULL, 2 LIGHT
 *   PL_SHADOW_TEXELS the manager's shadow_lod_texels (default 1)
 *   PL_HOLD_AT a tick: the sun's map drawn every frame up to it, held after (in place of the first renders' hold)
 *   PL_LOD_OFF a tick: the manager's lod turned off there (every chunk drawn at level 0 again)
 *
 * Debug fields: pl.tick, pl.built, pl.chunks, pl.tris (4: the walls' triangles at levels 0..3 summed over chunks),
 * pl.drawn_tris (the triangles the walls' chunks drew at their levels last frame), pl.lod (4: chunks at LOD 0..3+),
 * pl.slod (4: chunks given a shadow level 0..3+), pl.lod_seen / pl.slod_seen (the most chunks at camera levels above 0 /
 * given a shadow level in any frame of the run, and the most given a shadow level above 0: pl.slod_coarse_seen),
 * pl.visible, pl.frustum, pl.occluded, pl.held_culled, pl.held_unculled (this frame), pl.held_total, pl.unculled_total (summed over the run), pl.draws, pl.triangles (three.c's
 * counts of the last frame), pl.proj_scale (pixels per unit at one metre, independent of depth for orthographic views),
 * pl.min_err1 (the smallest level-1 error of any chunk, metres). */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/visibility.h"

#define LENGTH 220.0f /* metres of slot */
#define NZ 800        /* samples along a wall */
#define NY 160        /* samples up a wall */
#define HALF 3.2f     /* half the slot's width at the floor */
#define FOV 52.0f

static cw_tree *tree;
static cw_node world, cam, mgr, walls[2];
static uint32_t tick;
static int32_t slodc[4], lod_seen, slod_seen, slod_coarse_seen;
static int32_t built, chunks, tris[4], drawn_tris, lodc[4], visible, frustum, occluded, held_culled, held_unculled, draws, triangles;
static float proj_scale, min_err1, peak_px;
static int32_t peak_level, peak_chunk, peak_wall;
static bool flat;
static int hold_runs;
static int32_t unculled_total, held_total;
static cw_node sun;

static int env_i(const char *n, int d) {
  const char *e = cw_test_env(n);
  return e && *e ? atoi(e) : d;
}
static float env_f(const char *n, float d) {
  const char *e = cw_test_env(n);
  return e && *e ? (float)atof(e) : d;
}

/* the slot's middle at distance z along it (z runs to -LENGTH) */
static float mid_x(float z) { return 9.0f * sinf(z * 0.045f) + 4.0f * sinf(z * 0.11f + 1.0f); }
static float rock(float z, float y) {
  return 0.55f * sinf(0.9f * z + 1.3f * y) + 0.32f * sinf(2.7f * z - 1.9f * y + 1.0f) + 0.14f * sinf(7.1f * z + 5.3f * y + 2.0f) +
         0.05f * sinf(17.0f * z + 13.0f * y);
}
static float top(float z) { return 24.0f + 3.0f * sinf(z * 0.21f) + 1.2f * sinf(z * 0.9f + 0.4f); }

static t3_geometry *wall_geometry(int side) {
  int nv = (NZ + 1) * (NY + 1);
  float *p = malloc(sizeof(float) * 3 * (size_t)nv), *n = malloc(sizeof(float) * 3 * (size_t)nv);
  float s = side ? 1.0f : -1.0f;
  for (int i = 0; i <= NZ; i++) {
    float z = 10.0f - (LENGTH + 20.0f) * (float)i / NZ;
    float h = top(z);
    for (int j = 0; j <= NY; j++) {
      float y = -0.5f + (h + 0.5f) * (float)j / NY; /* (from under the floor: no edge coplanar with it) */
      /* the walls lean out as they rise (the slot opens up), worn by the rock term */
      float off = HALF + 0.08f * y + rock(z, y + 7.0f * (float)side);
      int v = i * (NY + 1) + j;
      p[v * 3] = mid_x(z) + s * off;
      p[v * 3 + 1] = y;
      p[v * 3 + 2] = z;
    }
  }
  /* normals from the grid's neighbours, facing the slot */
  for (int i = 0; i <= NZ; i++)
    for (int j = 0; j <= NY; j++) {
      int a = (CW_MIN(i + 1, NZ)) * (NY + 1) + j, b = (CW_MAX(i - 1, 0)) * (NY + 1) + j;
      int c = i * (NY + 1) + CW_MIN(j + 1, NY), d = i * (NY + 1) + CW_MAX(j - 1, 0);
      float tz[3] = { p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2] };
      float ty[3] = { p[c * 3] - p[d * 3], p[c * 3 + 1] - p[d * 3 + 1], p[c * 3 + 2] - p[d * 3 + 2] };
      float nx = tz[1] * ty[2] - tz[2] * ty[1], ny = tz[2] * ty[0] - tz[0] * ty[2], nz = tz[0] * ty[1] - tz[1] * ty[0];
      float l = sqrtf(nx * nx + ny * ny + nz * nz);
      if (l <= 0) l = 1;
      float k = (nx * -s) < 0 ? -1.0f / l : 1.0f / l; /* toward the slot's middle */
      int v = i * (NY + 1) + j;
      n[v * 3] = nx * k, n[v * 3 + 1] = ny * k, n[v * 3 + 2] = nz * k;
    }
  uint32_t *ix = malloc(sizeof(uint32_t) * 6 * NZ * NY);
  int k = 0;
  for (int i = 0; i < NZ; i++)
    for (int j = 0; j < NY; j++) {
      uint32_t a = (uint32_t)(i * (NY + 1) + j), b = a + NY + 1, c = a + 1, d = b + 1;
      if (side) ix[k++] = a, ix[k++] = c, ix[k++] = b, ix[k++] = b, ix[k++] = c, ix[k++] = d;
      else ix[k++] = a, ix[k++] = b, ix[k++] = c, ix[k++] = b, ix[k++] = d, ix[k++] = c;
    }
  t3_geometry *g = t3_geometry_new();
  t3_attribute *at = t3_attribute_new(T3_FLOAT32, p, nv, 3);
  t3_geometry_set_attribute(g, T3_ATTR_POSITION, at), t3_release(at);
  at = t3_attribute_new(T3_FLOAT32, n, nv, 3);
  t3_geometry_set_attribute(g, T3_ATTR_NORMAL, at), t3_release(at);
  at = t3_attribute_new(T3_UINT32, ix, k, 1);
  t3_geometry_set_index(g, at), t3_release(at);
  t3_geometry_compute_bounding_box(g);
  t3_geometry_compute_bounding_sphere(g);
  free(p), free(n), free(ix);
  return g;
}

static void hold_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  proj_scale = 0.5f * (float)ctx->height * fabsf(ctx->proj.e[5]);
  /* The reference walls are just below the normal scene threshold. */
  if (ctx->renderer && env_i("PL_HIZ", -1) >= 0) t3_renderer_set_triangle_culling(ctx->renderer, 2048);
  if (!ctx->renderer || !env_i("PL_HOLD", 1) || flat) return;
  int at = env_i("PL_HOLD_AT", -1);
  if (at >= 0) {
    t3_renderer_set_shadow_hold(ctx->renderer, built && (int)tick > at);
    return;
  }
  if (!built || hold_runs < 2) { /* the map drawn whole in the first renders after the build, then held */
    hold_runs += built;
    t3_renderer_set_shadow_hold(ctx->renderer, false);
    return;
  }
  t3_renderer_set_shadow_hold(ctx->renderer, true);
}
/* PL_DROP: the hold dropped after the visibility pass, for one frame */
static void drop_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  int at = env_i("PL_DROP", -1);
  if (ctx->renderer && at >= 0 && (int)tick == at) t3_renderer_set_shadow_hold(ctx->renderer, false);
}

static void build(void) {
  cw_pipeline_settings(cw_pipeline_of(tree))->meshlet_culling = env_i("PL_MESHLETS", 0) != 0;
  int hiz = env_i("PL_HIZ", -1);
  cw_pipeline_settings(cw_pipeline_of(tree))->occlusion_cull = hiz >= 0;
  cw_pipeline_settings(cw_pipeline_of(tree))->meshlet_occlusion = hiz > 0;
  flat = cw_test_env("PL_SHADE") && !strcmp(cw_test_env("PL_SHADE"), "flat");
  cw_node root = cw_tree_root(tree);
  world = cw_node_new("Node3D", "World");
  cw_node_add_child(root, world);
  if (env_i("PL_POST", 0)) {
    cw_node post = cw_node_new("PostProcess", "Post");
    cw_node_set(post, "meshlet_culling", cw_val_bool(env_i("PL_MESHLETS", 0) != 0));
    cw_node_set(post, "occlusion_cull", cw_val_bool(hiz >= 0));
    cw_node_set(post, "meshlet_occlusion", cw_val_bool(hiz > 0));
    cw_node_add_child(world, post);
  }
  cw_node env = cw_node_new("WorldEnvironment", "Env");
  if (flat) {
    cw_node_set(env, "background", cw_val_color(0, 0, 0, 1));
    cw_node_set(env, "ambient_energy", cw_val_float(0));
    cw_node_set(env, "hemi_energy", cw_val_float(0));
  } else {
    cw_node_set(env, "background", cw_val_color(0.35f, 0.5f, 0.75f, 1));
    cw_node_set(env, "ambient_energy", cw_val_float(0.6f));
    cw_node_set(env, "hemi_energy", cw_val_float(1.0f));
  }
  cw_node_add_child(world, env);
  if (!flat) {
    sun = cw_node_new("DirectionalLight3D", "Sun");
    cw_node_set(sun, "energy", cw_val_float(3.0f));
    cw_node_set(sun, "shadow", cw_val_bool(true));
    cw_node_set(sun, "shadow_size", cw_val_int(2048));
    cw_node_set(sun, "shadow_extent", cw_val_float(125));
    cw_node_set(sun, "shadow_far", cw_val_float(400));
    cw_node_set(sun, "shadow_bias", cw_val_float(-0.0005f));
    cw_node_add_child(world, sun);
    /* high and to the side: the walls shade the floor and each other */
    cw_node3d_set_position(sun, (t3_vec3){ 80, 150, -100 });
    cw_node3d_look_at(sun, (t3_vec3){ 0, 0, -100 }, (t3_vec3){ 0, 1, 0 });
    cw_node ground = cw_node_new("MeshInstance3D", "Ground");
    cw_node_set(ground, "primitive", cw_val_enum("PLANE"));
    cw_node_set(ground, "size", cw_val_vec3(120, 1, 260));
    cw_node3d_set_position(ground, (t3_vec3){ 0, 0, -100 });
    cw_node_set(ground, "color", cw_val_color(0.55f, 0.42f, 0.3f, 1));
    cw_node_set(ground, "roughness", cw_val_float(0.95f));
    cw_node_set(ground, "static", cw_val_bool(true));
    cw_node_set(ground, "cast_shadow", cw_val_bool(false));
    cw_node_set(ground, "occlusion_cull", cw_val_bool(false));
    cw_node_add_child(world, ground);
  }
  cam = cw_node_new("Camera3D", "Camera");
  cw_node_set(cam, "fov", cw_val_float(FOV));
  float ortho = env_f("PL_ORTHO", 0);
  if (ortho > 0) {
    cw_node_set(cam, "projection", cw_val_enum("ORTHOGONAL"));
    cw_node_set(cam, "size", cw_val_float(ortho));
  }
  cw_node_set(cam, "near", cw_val_float(0.1f));
  cw_node_set(cam, "far", cw_val_float(400));
  cw_node_set(cam, "current", cw_val_bool(true));
  cw_node_add_child(world, cam);
  if (env_i("PL_VIS", 1)) {
    mgr = cw_node_new("VisibilityManager", "Vis");
    if (ortho > 0) cw_node_set(mgr, "frustum_cull", cw_val_bool(false));
    cw_node_set(mgr, "lod", cw_val_bool(env_i("PL_LOD", 1) != 0));
    cw_node_set(mgr, "lod_error_px", cw_val_float(env_f("PL_BUDGET", 1)));
    cw_node_set(mgr, "occlusion_cull", cw_val_bool(env_i("PL_OCC", 0) != 0));
    cw_node_set(mgr, "occlusion_wait", cw_val_bool(true));
    cw_node_set(mgr, "impostors", cw_val_bool(false));
    cw_node_set(mgr, "cull_held_casters", cw_val_bool(env_i("PL_HELD", 0) != 0));
    static const char *const sl[] = { "CAMERA", "FULL", "LIGHT" };
    cw_node_set(mgr, "shadow_lod", cw_val_enum(sl[CW_CLAMP(env_i("PL_SHADOW_LOD", 0), 0, 2)]));
    cw_node_set(mgr, "shadow_lod_texels", cw_val_float(env_f("PL_SHADOW_TEXELS", 1)));
    cw_node_add_child(world, mgr);
  }
  t3_material *mat;
  if (flat) {
    mat = t3_mesh_basic_material_new(0xffffff);
  } else {
    mat = t3_mesh_standard_material_new(0xffffff);
    mat->color = (t3_color){ 0.62f, 0.36f, 0.22f };
    mat->roughness = 0.9f;
  }
  mat->side = T3_DOUBLE_SIDE;
  int chunk = env_i("PL_CHUNK", 8192);
  bool chunked = env_i("PL_CHUNKS", 1) != 0;
  for (int side = 0; side < 2; side++) {
    t3_geometry *g = wall_geometry(side);
    t3_mesh *m = t3_mesh_new(g, mat);
    t3_release(g);
    m->base.cast_shadow = !flat, m->base.receive_shadow = !flat;
    cw_node n = cw_node_new("MeshInstance3D", side ? "WallE" : "WallW");
    cw_node_add_child(world, n);
    cw_node_set(n, "static", cw_val_bool(true));
    cw_node_set(n, "cast_shadow", cw_val_bool(!flat));
    cw_mesh3d_set_procedural(n, m);
    t3_release(m);
    if (chunked) {
      /* Keep the first two rows of faces on each lip. At grazing angles
       * even a small change behind the border can open a hole. */
      int count = (NZ + 1) * (NY + 1);
      uint8_t *locks = malloc((size_t)count);
      for (int i = 0; i <= NZ; i++)
        for (int j = 0; j <= NY; j++) locks[i * (NY + 1) + j] = j <= 2 || j >= NY - 2;
      cw_procedural_lod_desc desc = { .chunk_triangles = chunk, .vertex_locks = locks, .vertex_lock_count = count };
      if (!cw_mesh3d_set_procedural_lod(n, &desc)) cw_error("procedural_lod: the LOD build was refused");
      free(locks);
    }
    walls[side] = n;
  }
  t3_release(mat);
  chunks = 0;
  memset(tris, 0, sizeof tris);
  min_err1 = 0;
  for (int s = 0; s < 2; s++) {
    cw_procedural_lod_info li;
    chunks += cw_mesh3d_procedural_lod_info(walls[s], &li);
    for (int l = 0; l < 4; l++) tris[l] += li.tris[l];
    if (li.chunks && li.min_error[1] > 0) min_err1 = min_err1 > 0 ? fminf(min_err1, li.min_error[1]) : li.min_error[1];
  }
  built = 1;
}

static void place_camera(void) {
  if (env_f("PL_ORTHO", 0) > 0) {
    cw_node3d_set_position(cam, (t3_vec3){ -env_f("PL_BACK", 40), 12, -70 });
    cw_node3d_look_at(cam, (t3_vec3){ 0, 12, -70 }, (t3_vec3){ 0, 1, 0 });
    return;
  }
  int stop = env_i("PL_STOP", -1);
  uint32_t t = stop >= 0 && tick > (uint32_t)stop ? (uint32_t)stop : tick;
  if (env_i("PL_RIM", 0) && t > 300) {
    float x = -12.0f + 2.0f * (float)(t - 300);
    cw_node3d_set_position(cam, (t3_vec3){ x, 55, 30 });
    cw_node3d_look_at(cam, (t3_vec3){ 0, 0, -140 }, (t3_vec3){ 0, 1, 0 });
    return;
  }
  float z = -0.35f * (float)t, ahead = z - 12.0f;
  t3_vec3 at = { mid_x(z), 1.6f, z };
  cw_node3d_set_position(cam, at);
  cw_node3d_look_at(cam, (t3_vec3){ mid_x(ahead), 2.6f, ahead }, (t3_vec3){ 0, 1, 0 });
}

static void init(void *u) {
  (void)u;
  tree = cw_scene_app_tree();
  cw_debug_u32("pl.tick", &tick);
  cw_debug_i32("pl.built", &built);
  cw_debug_i32("pl.chunks", &chunks);
  cw_debug_field("pl.tris", tris, CW_DBG_I32, 4);
  cw_debug_i32("pl.drawn_tris", &drawn_tris);
  cw_debug_f32("pl.peak_px", &peak_px);
  cw_debug_i32("pl.peak_level", &peak_level);
  cw_debug_i32("pl.peak_chunk", &peak_chunk);
  cw_debug_i32("pl.peak_wall", &peak_wall);
  cw_debug_field("pl.lod", lodc, CW_DBG_I32, 4);
  cw_debug_field("pl.slod", slodc, CW_DBG_I32, 4);
  cw_debug_i32("pl.lod_seen", &lod_seen);
  cw_debug_i32("pl.slod_seen", &slod_seen);
  cw_debug_i32("pl.slod_coarse_seen", &slod_coarse_seen);
  cw_debug_i32("pl.visible", &visible);
  cw_debug_i32("pl.frustum", &frustum);
  cw_debug_i32("pl.occluded", &occluded);
  cw_debug_i32("pl.held_culled", &held_culled);
  cw_debug_i32("pl.held_unculled", &held_unculled);
  cw_debug_i32("pl.unculled_total", &unculled_total);
  cw_debug_i32("pl.held_total", &held_total);
  cw_debug_i32("pl.draws", &draws);
  cw_debug_i32("pl.triangles", &triangles);
  cw_debug_f32("pl.proj_scale", &proj_scale);
  cw_debug_f32("pl.min_err1", &min_err1);
  cw_pipeline *p = cw_pipeline_of(tree);
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "pl_hold", .phase = CW_PHASE_SHADOW, .order = 1000, .execute = hold_exec, .webgpu = true });
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "pl_drop", .phase = CW_PHASE_SHADOW, .order = 3000, .execute = drop_exec, .webgpu = true });
}

static void fixed(void *u, double dt) {
  (void)u, (void)dt;
  tick++;
  if (!built && tick >= 2) build();
  if (built) place_camera();
  if (built && cw_node_valid(mgr) && (int)tick == env_i("PL_LOD_OFF", -1)) cw_node_set(mgr, "lod", cw_val_bool(false));
  if (built && (int)tick == env_i("PL_SIZE", -1)) cw_node_set(sun, "shadow_size", cw_val_int(1024)); /* a held map of a new size is drawn again */
}

static void render(void *u, double alpha) {
  (void)u, (void)alpha;
  if (!built) return;
  drawn_tris = 0;
  for (int s = 0; s < 2; s++) {
    cw_procedural_lod_info li;
    cw_mesh3d_procedural_lod_info(walls[s], &li);
    drawn_tris += li.drawn_tris;
  }
  cw_visibility_stats vs;
  cw_visibility_get_stats(tree, &vs);
  peak_px = vs.lod_peak_px;
  peak_level = vs.lod_peak_level;
  peak_chunk = vs.lod_peak_chunk;
  peak_wall = vs.lod_peak_mesh.id == walls[0].id ? 0 : vs.lod_peak_mesh.id == walls[1].id ? 1 : -1;
  for (int k = 0; k < 4; k++) lodc[k] = vs.lod_counts[k], slodc[k] = vs.shadow_lod_counts[k];
  lod_seen = CW_MAX(lod_seen, lodc[1] + lodc[2] + lodc[3]);
  slod_seen = CW_MAX(slod_seen, slodc[0] + slodc[1] + slodc[2] + slodc[3]);
  slod_coarse_seen = CW_MAX(slod_coarse_seen, slodc[1] + slodc[2] + slodc[3]);
  visible = vs.visible, frustum = vs.frustum_culled, occluded = vs.occlusion_culled;
  held_culled = vs.held_casters_culled, held_unculled = vs.held_unculled;
  unculled_total += held_unculled, held_total += held_culled;
  cw_render3d_stats rs;
  cw_render3d_get_stats(tree, &rs);
  draws = rs.draw_calls, triangles = rs.triangles;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "procedural_lod", .width = 960, .height = 540, .debug = true, .init = init,
                              .fixed_update = fixed, .render = render };
  return cw_scene_app(NULL, &base);
}
