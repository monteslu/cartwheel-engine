/* LightProbeGrid3D (cartwheel/gi.h): three.js r187's LightProbeGrid on
 * three.c. Each probe renders the scene into six small faces, an extension
 * material ("giproj", src/gi/extensions/giproj.mjs) projects them onto L2
 * spherical harmonics on the GPU and writes the seven packed groups into the
 * grid's atlas, and the "gi" shading part reads the atlas per pixel. */
#include <math.h>
#include <string.h>

#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/quality.h"
#include "cartwheel/shading.h"
#include "gi_internal.h"
#include "scene/scene_internal.h"
#include "render/lighting_internal.h"
#include "render/quality_internal.h"
#include "render/ext_slots.h"

static const char *const grid_update_names[] = { "BAKED", "INCREMENTAL", "DIRTY", NULL };

static const cw_node_type *grid_t;

/* the faces' cameras: giproj.mjs's FACES (look along f, up u) */
static const float FACE_F[6][3] = { { 1, 0, 0 }, { -1, 0, 0 }, { 0, 1, 0 }, { 0, -1, 0 }, { 0, 0, 1 }, { 0, 0, -1 } };
static const float FACE_U[6][3] = { { 0, 1, 0 }, { 0, 1, 0 }, { 0, 0, 1 }, { 0, 0, -1 }, { 0, 1, 0 }, { 0, 1, 0 } };

/* ── quality ──────────────────────────────────────────────────────────── */

static int effects(void) { return cw__quality_effects(); } /* src/render/quality.c */
/* probes refreshed per frame once baked (INCREMENTAL) */
static int refresh_budget(const probe_grid *p) {
  int e = effects(), n = p->probes_per_frame;
  if (e <= CW_QUALITY_LOW) return 0; /* Very Low, Low: the bake only */
  if (e == CW_QUALITY_MEDIUM) return (n + 1) / 2;
  if (e >= CW_QUALITY_ULTRA) return n * 2;
  return n;
}
static int face_size(const probe_grid *p) {
  int s = p->cube_size;
  if (effects() <= CW_QUALITY_LOW && s > 8) s = 8;
  return s < 4 ? 4 : s > CW_GI_FACE_MAX ? CW_GI_FACE_MAX : s;
}

/* ── geometry of the grid ────────────────────────────────────────────── */

void cw__grid_bounds(cw_node n, const probe_grid *p, float lo[3], float hi[3]) {
  const t3_mat4 *m = cw_node3d_global_transform(n);
  float pos[3] = { 0, 0, 0 }, s[3] = { 1, 1, 1 };
  if (m) {
    for (int k = 0; k < 3; k++) {
      const float *col = &m->e[k * 4];
      s[k] = sqrtf(col[0] * col[0] + col[1] * col[1] + col[2] * col[2]);
    }
    pos[0] = m->e[12], pos[1] = m->e[13], pos[2] = m->e[14];
  }
  for (int k = 0; k < 3; k++) {
    float h = 0.5f * fabsf((&p->size.x)[k]) * s[k];
    lo[k] = pos[k] - h, hi[k] = pos[k] + h;
  }
}

static void grid_res(const probe_grid *p, int r[3]) {
  for (int k = 0; k < 3; k++) {
    int v = (int)(&p->probes.x)[k];
    if (v <= 0) v = (int)lroundf(fabsf((&p->size.x)[k])) + 1; /* r187: one a metre, plus one */
    r[k] = v < 2 ? 2 : v > 32 ? 32 : v;
  }
}

/* r187's order: x fastest, then z, then y */
static void probe_pos(const probe_grid *p, const int r[3], int i, int *ix, int *iy, int *iz, float out[3]) {
  const float *lo = p->lo, *hi = p->hi;
  *ix = i % r[0];
  *iy = i / (r[0] * r[2]);
  *iz = (i / r[0]) % r[2];
  int id[3] = { *ix, *iy, *iz };
  for (int k = 0; k < 3; k++) out[k] = lo[k] + (hi[k] - lo[k]) * (float)id[k] / (float)(r[k] - 1);
}

/* ── localized refresh ──────────────────────────────────────────────── */

int cw_light_probe_grid_invalidate(cw_node grid, t3_vec3 lower, t3_vec3 upper) {
  probe_grid *p = cw_node_data_t(grid, grid_t);
  if (!p || !p->atlas || p->update_mode != 2) return 0;
  const int *r = p->res_now;
  float lo[3], hi[3];
  if (p->following) {
    memcpy(lo, p->lo, sizeof lo);
    memcpy(hi, p->hi, sizeof hi);
  } else cw__grid_bounds(grid, p, lo, hi);
  int first[3], last[3];
  for (int k = 0; k < 3; k++) {
    float a = (&lower.x)[k], b = (&upper.x)[k];
    if (!isfinite(a) || !isfinite(b) || a > b || b < lo[k] || a > hi[k]) return 0;
    float extent = hi[k] - lo[k];
    if (!isfinite(extent)) return 0;
    /* Round outwards to include both endpoints of each interpolation cell. */
    first[k] = extent > 0 ? (int)floorf((fmaxf(lo[k], a) - lo[k]) / extent * (r[k] - 1)) : 0;
    last[k] = extent > 0 ? (int)ceilf((fminf(hi[k], b) - lo[k]) / extent * (r[k] - 1)) : r[k] - 1;
  }
  if (!p->dirty) p->dirty = cw_calloc((size_t)r[0] * r[1] * r[2], 1, CW_MEM_RENDER);
  int before = p->dirty_count;
  for (int y = first[1]; y <= last[1]; y++)
    for (int z = first[2]; z <= last[2]; z++)
      for (int x = first[0]; x <= last[0]; x++) {
        int i = (y * r[2] + z) * r[0] + x;
        if (!p->dirty[i]) p->dirty[i] = 1, p->dirty_count++;
      }
  return p->dirty_count - before;
}

/* A local influence box for doors, emissive surfaces and other changes
 * that cannot be inferred from point and spot lights. Keep the last
 * rendered transform, including rotation even when the AABB is unchanged. */
typedef struct probe_region {
  t3_vec3 size;
  float padding;
  bool active, requested, reflections, previous_reflections, track_emission;
  uint64_t emission;
  t3_mat4 previous;
  t3_vec3 previous_size, lower, upper;
  float previous_padding;
} probe_region;

static cw_node_type region_type;

static void queue_region(gi_tree *g, const probe_region *r) {
  if (r->previous_reflections) cw__gi_invalidate_reflections(g, r->lower, r->upper);
  for (int i = 0; i < g->grids.count; i++)
    cw_light_probe_grid_invalidate(g->grids.data[i], r->lower, r->upper);
}

/* Read the materials used for this render. Mesh resources can contain
 * several meshes and material slots. Avoid hashing material identity or
 * version: a roughness edit may replace a shared material without changing
 * its light. The texture key also catches in-place uploads and UV edits. */
static uint64_t emission_key(const t3_object *o, uint64_t h) {
  if (!o) return h;
  if (o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_BATCHED_MESH) {
    const t3_mesh *mesh = (const t3_mesh *)o;
    for (int i = 0; i < mesh->material_count; i++) {
      const t3_material *m = mesh->materials[i];
      if (!m) continue;
      float k = m->visible ? m->emissive_intensity : 0;
      float rgb[] = { m->emissive.r * k, m->emissive.g * k, m->emissive.b * k };
      h = cw_hash_bytes(rgb, sizeof rgb, h);
      if (rgb[0] || rgb[1] || rgb[2]) h = cw__lighting_texture_key(m->emissive_map, h);
    }
  }
  for (int i = 0; i < o->child_count; i++) h = emission_key(o->children[i], h);
  return h;
}

uint64_t cw__gi_emission_key(const t3_object *o) { return emission_key(o, 0); }

static void track_regions(gi_tree *g) {
  for (int i = 0; i < g->regions.count; i++) {
    cw_node n = g->regions.data[i];
    probe_region *r = cw_node_data_t(n, &region_type);
    if (!r) continue;
    const t3_mat4 *m = cw_node_visible_in_tree(n) ? cw_node3d_global_transform(n) : NULL;
    if (!m) {
      if (r->active) queue_region(g, r);
      r->active = false;
      continue;
    }
    if (r->track_emission) {
      uint64_t emission = cw__gi_emission_key(cw__mesh3d_content(cw_node_parent(n)));
      if (r->emission != emission) r->requested = true;
      r->emission = emission;
    }
    if (r->active && !r->requested && r->previous_reflections == r->reflections && r->previous_padding == r->padding &&
        !memcmp(&r->previous_size, &r->size, sizeof r->size) &&
        !memcmp(&r->previous, m, sizeof *m)) continue;
    t3_vec3 lower, upper;
    /* Project the three local half axes onto each world axis. Handles
     * rotated, mirrored and nonuniformly scaled parents including shear. */
    for (int k = 0; k < 3; k++) {
      float h = fmaxf(0, r->padding);
      for (int j = 0; j < 3; j++) h += 0.5f * fabsf(m->e[4*j+k] * (&r->size.x)[j]);
      (&lower.x)[k] = m->e[12+k] - h;
      (&upper.x)[k] = m->e[12+k] + h;
    }
    if (r->active && (r->previous_reflections != r->reflections || memcmp(&lower, &r->lower, sizeof lower) || memcmp(&upper, &r->upper, sizeof upper)))
      queue_region(g, r);
    r->lower = lower;
    r->upper = upper;
    r->previous = *m;
    r->previous_size = r->size;
    r->previous_padding = r->padding;
    r->previous_reflections = r->reflections;
    r->active = true;
    r->requested = false;
    queue_region(g, r);
  }
}

static void region_init(cw_node n, void *data) {
  (void)n;
  ((probe_region *)data)->track_emission = true;
  ((probe_region *)data)->size = (t3_vec3){ 1, 1, 1 };
}

static void region_enter(cw_node n, void *data) {
  (void)data;
  gi_tree *g = cw__gi_tree(cw_node_tree(n));
  cw_array_push(&g->regions, n);
}

static void region_exit(cw_node n, void *data) {
  cw_tree *t = cw_node_tree(n);
  gi_tree *g = t ? cw_tree_slot(t, "gi") : NULL;
  probe_region *r = data;
  if (g) {
    if (r->active) queue_region(g, r);
    for (int i = 0; i < g->regions.count; i++)
      if (g->regions.data[i].id == n.id) {
        g->regions.data[i] = g->regions.data[--g->regions.count];
        break;
      }
  }
  r->active = false;
}

static bool region_invalidate(cw_node n, const cw_value *args, int argc, cw_value *ret, void *user) {
  (void)args, (void)ret, (void)user;
  probe_region *r = cw_node_data_t(n, &region_type);
  if (!r || argc) return false;
  r->requested = true;
  return true;
}

static const cw_prop region_props[] = {
  CW_PROP_FIELD(probe_region, size, CW_T_VEC3, CW_PROP_DEFAULT, "Full local box dimensions before the node and parent transforms."),
  CW_PROP_FIELD(probe_region, track_emission, CW_T_BOOL, CW_PROP_DEFAULT, "Refresh when the parent mesh's emission or emissive map changes."),
  CW_PROP_FIELD(probe_region, reflections, CW_T_BOOL, CW_PROP_DEFAULT, "Refresh reflection probes intersecting the old and new boxes, even without a bounce grid."),
  CW_PROP_FIELD(probe_region, padding, CW_T_FLOAT, CW_PROP_DEFAULT, "Extra reach on each side in world units, independent of scale."),
  CW_PROP_END
};

static cw_node_type region_type = {
  .name = "LightProbeRegion3D", .parent = "Node3D", .data_size = sizeof(probe_region), .props = region_props,
  .doc = "Queue old and new influence boxes in DIRTY probe grids when a prop moves, appears, disappears or changes emission.",
  .init = region_init, .enter_tree = region_enter, .exit_tree = region_exit,
};

static void light_region(cw_node grid, const grid_light *s) {
  if (!s->visible || s->energy == 0) return;
  float r = s->radius;
  if (r <= 0) {
    cw_light_probe_grid_invalidate(grid, (t3_vec3){ -1e30f, -1e30f, -1e30f }, (t3_vec3){ 1e30f, 1e30f, 1e30f });
    return;
  }
  t3_vec3 a = { s->pos.x - r, s->pos.y - r, s->pos.z - r };
  t3_vec3 b = { s->pos.x + r, s->pos.y + r, s->pos.z + r };
  cw_light_probe_grid_invalidate(grid, a, b);
}

/* Compare by scene order. Reordering can invalidate extra boxes, but no
 * removed light is dereferenced and every changed footprint is covered. */
static void track_lights(gi_tree *g, cw_node n, probe_grid *p) {
  int count = g->ix_lights.count;
  for (int i = 0; i < count; i++) {
    t3_light *l = g->ix_lights.data[i];
    grid_light s;
    memset(&s, 0, sizeof s);
    s.visible = true;
    for (t3_object *o = &l->base; o; o = o->parent)
      if (!o->visible) { s.visible = false; break; }
    s.pos = t3_mat4_get_position(&l->base.matrix_world);
    s.radius = l->distance;
    s.energy = l->intensity;
    s.color = l->color;
    s.decay = l->decay;
    s.shadow = l->base.cast_shadow;
    s.spot = l->base.type == T3_SPOT_LIGHT;
    if (s.spot) {
      if (l->target) s.target = t3_mat4_get_position(&l->target->matrix_world);
      s.angle = l->angle;
      s.penumbra = l->penumbra;
    }
    if (i < p->previous.count) {
      grid_light *old = &p->previous.data[i];
      if (!memcmp(old, &s, sizeof s)) continue;
      light_region(n, old);
      memcpy(old, &s, sizeof s);
    } else {
      cw_array_push(&p->previous, s);
    }
    if (!p->clear_atlas) light_region(n, &s);
  }
  while (p->previous.count > count) light_region(n, &p->previous.data[--p->previous.count]);
}

/* ── GPU resources ───────────────────────────────────────────────────── */

static t3_render_target *half_rt(int w, int h, bool depth, bool sample_depth, t3_filter f) {
  t3_render_target_options o = t3_render_target_options_default();
  o.type = T3_HALF_FLOAT_TYPE;
  o.depth_buffer = depth;
  o.mag_filter = o.min_filter = f;
  o.generate_mipmaps = false;
  if (sample_depth) o.depth_texture = t3_depth_texture_new(w, h, 0);
  t3_render_target *rt = t3_render_target_new(w, h, &o);
  if (o.depth_texture) t3_release(o.depth_texture);
  return rt;
}

static void grid_free_gpu(probe_grid *p) {
  if (p->atlas) t3_release(p->atlas), p->atlas = NULL;
  if (p->scratch) t3_release(p->scratch), p->scratch = NULL;
  if (p->pair) t3_release(p->pair), p->pair = NULL;
  p->pair_local = p->pair_outer = 0;
  cw_free(p->scratch_dirty);
  p->scratch_dirty = NULL;
  p->scrolling = false;
  p->reused_probes = 0;
  p->atlas_w = p->atlas_h = 0;
  cw_array_free(&p->previous);
  cw_free(p->dirty);
  p->dirty = NULL;
  p->dirty_cursor = p->dirty_count = 0;
  p->last_probe = -1;
  p->fair_turn = false;
}

static void release_faces(gi_tree *g, int fs) {
  t3_render_target **faces = g->face_pool[fs];
  if (g->face == faces) g->face = NULL;
  for (int k = 0; k < 6; k++) {
    if (faces[k]) t3_release(faces[k]);
    faces[k] = NULL;
  }
}

static void shared_free(gi_tree *g) {
  for (int fs = 4; fs <= CW_GI_FACE_MAX; fs++) release_faces(g, fs);
  if (g->face_cam) t3_release(g->face_cam), g->face_cam = NULL;
  if (g->proj_scene) t3_release(g->proj_scene), g->proj_scene = NULL;
  if (g->vis_scene) t3_release(g->vis_scene), g->vis_scene = NULL;
  if (g->proj_cam) t3_release(g->proj_cam), g->proj_cam = NULL;
  g->face_size = 0;
}

void cw__gi_grid_tree_free(gi_tree *g) { cw_array_free(&g->regions); shared_free(g); }

static t3_scene *projection_scene(const char *extension) {
  t3_scene *scene = t3_scene_new();
  t3_material *mat = t3_mesh_basic_material_new(0xffffff);
  t3_material_set_extension(mat, extension);
  mat->depth_test = mat->depth_write = false;
  t3_geometry *geo = t3_plane_geometry_new(2, 2, 1, 1);
  t3_mesh *quad = t3_mesh_new(geo, mat);
  t3_release(geo);
  t3_release(mat);
  T3_OBJ(quad)->frustum_culled = false;
  t3_object_add(&scene->base, quad);
  t3_release(quad);
  return scene;
}

static void shared_ready(gi_tree *g, int fs, bool visibility) {
  t3_render_target **faces = g->face_pool[fs];
  if (faces[0] && visibility && !faces[0]->depth_texture) release_faces(g, fs);
  if (!faces[0]) {
    for (int k = 0; k < 6; k++) faces[k] = half_rt(fs, fs, true, visibility, T3_NEAREST);
    g->stats.grid_face_allocations += 6;
  }
  g->face = faces;
  g->face_size = fs;
  if (!g->face_cam) g->face_cam = t3_perspective_camera_new(90, 1, 0.05f, 100);
  if (!g->proj_scene) {
    g->proj_scene = projection_scene("giproj");
    g->vis_scene = projection_scene("givis");
    g->proj_cam = t3_orthographic_camera_new(-1, 1, 1, -1, 0, 2);
    t3_object_set_position(g->proj_cam, 0, 0, 1);
  }
}

/* ── the projection's fill hook ──────────────────────────────────────── */

static void proj_fill(t3_extension_ctx *c, void *user) {
  gi_tree *g = user;
  float v[4] = { (float)g->face_size, (float)g->proj_group, 0, 0 };
  cw_ext_uniform(c, "giProj", v, 4);
  char nm[8] = "giF0";
  for (int k = 0; k < 6; k++) {
    nm[3] = (char)('0' + k);
    static int sl[6];
    cw_ext_texture_at(c, &sl[k], nm, g->face[k]->texture);
  }
}

static void vis_fill(t3_extension_ctx *c, void *user) {
  gi_tree *g = user;
  float v[4] = { (float)g->face_size, g->face_cam->near, g->face_cam->far, cw_gpu_reversed_depth() ? 1 : 0 };
  cw_ext_uniform(c, "giDepth", v, 4);
  char nm[] = "giD0";
  static int sl[6];
  for (int k = 0; k < 6; k++) {
    nm[3] = (char)('0' + k);
    cw_ext_texture_at(c, &sl[k], nm, g->face[k]->depth_texture);
  }
}

/* ── capture one probe ───────────────────────────────────────────────── */

static void capture_probe(gi_tree *g, t3_renderer *r, t3_scene *scene, probe_grid *p, const int res[3], int i) {
  int ix, iy, iz;
  float pos[3];
  probe_pos(p, res, i, &ix, &iy, &iz, pos);
  t3_camera *cam = g->face_cam;
  cam->near = p->near;
  cam->far = p->far;
  t3_camera_update_projection_matrix(cam);
  bool clear = t3_renderer_get_auto_clear(r);
  t3_renderer_set_auto_clear(r, true);
  for (int k = 0; k < 6; k++) {
    T3_OBJ(cam)->up = (t3_vec3){ FACE_U[k][0], FACE_U[k][1], FACE_U[k][2] };
    t3_object_set_position(cam, pos[0], pos[1], pos[2]);
    t3_object_look_at(cam, pos[0] + FACE_F[k][0], pos[1] + FACE_F[k][1], pos[2] + FACE_F[k][2]);
    t3_object_update_matrix_world(T3_OBJ(cam), true);
    t3_renderer_set_render_target(r, g->face[k]);
    t3_renderer_render(r, scene, cam);
  }
  /* Seven SH texels followed by an optional six faces of four RGBA rows. */
  t3_renderer_set_auto_clear(r, false);
  for (int grp = 0; grp < 7 + p->depth_visibility; grp++) {
    int rows = grp == 7 ? 24 : 1;
    g->proj_group = grp;
    int x = iz * res[0] + ix, y = grp * res[1] + iy * rows;
    p->atlas->viewport[0] = x, p->atlas->viewport[1] = y, p->atlas->viewport[2] = 1, p->atlas->viewport[3] = rows;
    p->atlas->scissor[0] = x, p->atlas->scissor[1] = y, p->atlas->scissor[2] = 1, p->atlas->scissor[3] = rows;
    p->atlas->scissor_test = true;
    t3_renderer_set_render_target(r, p->atlas);
    t3_renderer_render(r, grp == 7 ? g->vis_scene : g->proj_scene, g->proj_cam);
  }
  t3_renderer_set_auto_clear(r, clear);
  t3_renderer_set_render_target(r, NULL);
  p->last_probe = i;
  p->updates++;
}

/* ── per frame ───────────────────────────────────────────────────────── */

void cw_gi_set_grid_budget(cw_tree *tree, int probes_per_frame) {
  if (!tree) return;
  gi_tree *g = cw__gi_tree(tree);
  g->grid_budget = probes_per_frame > 0 ? probes_per_frame : 0;
}

static bool copy_grid(t3_renderer *r, probe_grid *p, const t3_copy_rect *rects, int count) {
  if (!t3_renderer_copy_rects(r, p->atlas, p->scratch, rects, count)) return false;
  t3_render_target *old = p->atlas;
  p->atlas = p->scratch;
  p->scratch = old;
  return true;
}

/* Atlas layout is (z * nx + x, group * ny + y). Extend the nearest
 * retained edge into each exposed strip, matching the shader's clamp at
 * the old boundary. Copy XZ across all groups at once, then Y
 * across all slices. The two passes also cover diagonal corners without
 * a product of the exposed widths in the number of copy commands. */
static bool slide_grid(t3_renderer *r, probe_grid *p, const int d[3]) {
  int nx = p->res_now[0], ny = p->res_now[1], nz = p->res_now[2];
  int total = nx * ny * nz;
  int x0 = CW_MAX(0, -d[0]), x1 = CW_MIN(nx, nx - d[0]);
  int y0 = CW_MAX(0, -d[1]), y1 = CW_MIN(ny, ny - d[1]);
  int z0 = CW_MAX(0, -d[2]), z1 = CW_MIN(nz, nz - d[2]);
  if (!p->scratch) p->scratch = half_rt(p->atlas_w, p->atlas_h, false, false, T3_LINEAR);
  bool wgpu = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (wgpu) cw__gi_wgpu_order(), t3_renderer_set_external_encoder(r, 0);
  else t3_renderer_reset_bindings(r);
  int horizontal = d[0] || d[2] ? nz * (nx - (x1 - x0) + 1) : 0;
  int vertical = d[1] ? (7 + p->depth_visibility) * (ny - (y1 - y0) + 1) : 0;
  t3_copy_rect *rects = cw_frame_alloc((size_t)CW_MAX(horizontal, vertical) * sizeof *rects);
  bool ok = true;
  if (horizontal) {
    int count = 0;
    for (int z = 0; z < nz; z++) {
      int src = CW_CLAMP(z + d[2], 0, nz - 1) * nx;
      for (int x = 0; x < nx;) {
        int width = x == x0 ? x1 - x0 : 1;
        int sx = src + CW_CLAMP(x + d[0], 0, nx - 1);
        rects[count++] = (t3_copy_rect){ sx, 0, z * nx + x, 0, width, p->atlas_h };
        x += width;
      }
    }
    ok = copy_grid(r, p, rects, count);
  }
  if (ok && vertical) {
    int count = 0;
    for (int group = 0; group < 7 + p->depth_visibility; group++) {
      int rows = group == 7 ? 24 : 1;
      for (int y = 0; y < ny;) {
        int height = y == y0 ? y1 - y0 : 1;
        int sy = group * ny + rows * CW_CLAMP(y + d[1], 0, ny - 1);
        rects[count++] = (t3_copy_rect){ 0, sy, 0, group * ny + rows * y, p->atlas_w, rows * height };
        y += height;
      }
    }
    ok = copy_grid(r, p, rects, count);
  }
  if (!wgpu) t3_renderer_reset_bindings(r);
  if (!ok) return false;

  /* Move unfinished work too. A second step before the first strip
   * finishes can evict pending probes or leave them in the overlap. */
  if (!p->scratch_dirty) p->scratch_dirty = cw_calloc((size_t)total, 1, CW_MEM_RENDER);
  memset(p->scratch_dirty, 1, (size_t)total);
  p->dirty_count = total;
  p->reused_probes = 0;
  for (int y = y0; y < y1; y++) for (int z = z0; z < z1; z++) for (int x = x0; x < x1; x++) {
    int i = (y * nz + z) * nx + x;
    int from = i + (d[1] * nz + d[2]) * nx + d[0];
    if (p->dirty && p->dirty[from]) continue;
    p->scratch_dirty[i] = 0;
    p->dirty_count--;
    p->reused_probes++;
  }
  uint8_t *prior = p->dirty;
  p->dirty = p->scratch_dirty;
  p->scratch_dirty = prior;
  p->scrolling = true;
  return true;
}

static void restart_grid(probe_grid *p) {
  p->next = p->sweeps = p->reused_probes = 0;
  p->baked = p->requested = p->rebaking = p->scrolling = false;
  p->clear_atlas = true;
  if (p->dirty_count) memset(p->dirty, 0, (size_t)p->res_now[0] * p->res_now[1] * p->res_now[2]);
  p->dirty_count = 0;
}

/* Let the initial bake finish at one fixed location, even in motion.
 * Each grid snaps independently, so nested grids can have different steps. */
static void follow_view(cw_pass_ctx *ctx, probe_grid *p) {
  if (!ctx->camera || (!p->baked && !p->clear_atlas) || p->rebaking) return;
  t3_vec3 eye = t3_mat4_get_position(&ctx->camera->base.matrix_world);
  int delta[3];
  bool changed = false, overlap = true;
  float margin = CW_CLAMP(p->follow_hysteresis, 0.f, 0.5f);
  float cell[3], offset[3];
  for (int k = 0; k < 3; k++) {
    float step = (p->base_hi[k] - p->base_lo[k]) / (p->res_now[k] - 1);
    float position = step > 0 ? (&eye.x)[k] / step : 0;
    /* Hold each axis independently near a boundary. Snap straight to
     * the destination on a long move, including the initial placement. */
    cell[k] = !p->clear_atlas && margin > 0 && fabsf(position - p->cell[k]) < 0.5f + margin
                ? p->cell[k] : roundf(position);
    offset[k] = step * cell[k];
    if (!isfinite(p->base_lo[k] + offset[k]) || !isfinite(p->base_hi[k] + offset[k])) return;
    float shift = cell[k] - p->cell[k];
    if (!isfinite(shift) || fabsf(shift) >= p->res_now[k]) overlap = false;
    delta[k] = overlap ? (int)shift : 0;
    if (shift != 0) changed = true;
  }
  if (!p->clear_atlas && !changed) return;
  if (!p->clear_atlas && (!overlap || !slide_grid(ctx->renderer, p, delta))) restart_grid(p);
  for (int k = 0; k < 3; k++) {
    p->cell[k] = cell[k];
    p->lo[k] = p->base_lo[k] + offset[k];
    p->hi[k] = p->base_hi[k] + offset[k];
  }
}

static void grid_prepare(gi_tree *g, cw_pass_ctx *ctx, cw_node n, probe_grid *p) {
  p->grant = p->demand = 0;
  if (p->hidden) return; /* hidden: no captures; shown again its sweep goes on where it was */
  int res[3];
  grid_res(p, res);
  int total = res[0] * res[1] * res[2];
  int aw = res[0] * res[2], ah = res[1] * (p->depth_visibility ? 31 : 7);
  if (!p->atlas || p->atlas_w != aw || p->atlas_h != ah || p->res_now[0] != res[0] || p->res_now[1] != res[1] || p->res_now[2] != res[2]) {
    grid_free_gpu(p);
    p->atlas = half_rt(aw, ah, false, false, T3_LINEAR);
    p->atlas_w = aw, p->atlas_h = ah;
    memcpy(p->res_now, res, sizeof res);
    restart_grid(p);
  }
  if (p->following) {
    float previous[3];
    memcpy(previous, p->lo, sizeof previous);
    follow_view(ctx, p);
    if (memcmp(previous, p->lo, sizeof previous)) p->revision = ++g->grid_revision;
  }
  if (p->update_mode == 2 && p->track_lights && cw__gi_index_current(g, ctx->scene3d)) track_lights(g, n, p);
  if (!p->baked) {
    int sweeps = 1 + CW_MAX(0, p->bounces) - p->sweeps;
    int limit = p->bake_per_frame > 0 ? p->bake_per_frame : total;
    p->demand = CW_MIN(limit, CW_MAX(1, sweeps) * total - p->next);
  } else if (p->requested || p->rebaking) {
    if (!p->rebaking) {
      p->requested = false;
      p->rebaking = true;
      p->scrolling = false;
      p->next = 0; /* discard any partial incremental sweep */
      if (p->dirty_count) memset(p->dirty, 0, (size_t)total);
      p->dirty_count = 0;
    }
    p->demand = total - p->next;
  } else if (p->scrolling) {
    p->demand = CW_MIN(CW_MAX(1, refresh_budget(p)), p->dirty_count);
  } else if (p->update_mode == 1) {
    p->demand = CW_MIN(refresh_budget(p), total);
  } else if (p->update_mode == 2) {
    p->demand = CW_MIN(refresh_budget(p), p->dirty_count);
  }
}

/* Scan at most once per grid per frame, in atlas order for stable ties.
 * The cursor handles all other slots, even when a lamp moves every tick. */
static int nearest_dirty(const probe_grid *p, const t3_camera *camera) {
  t3_vec3 eye = t3_mat4_get_position(&camera->base.matrix_world);
  float step[3];
  const float *lo = p->lo, *hi = p->hi;
  const int *r = p->res_now;
  for (int k = 0; k < 3; k++) step[k] = (hi[k] - lo[k]) / (r[k] - 1);
  float best = 0;
  int nearest = -1, i = 0;
  for (int y = 0; y < r[1]; y++) {
    float dy = lo[1] + y * step[1] - eye.y;
    for (int z = 0; z < r[2]; z++) {
      float dz = lo[2] + z * step[2] - eye.z;
      for (int x = 0; x < r[0]; x++, i++) {
        if (!p->dirty[i]) continue;
        float dx = lo[0] + x * step[0] - eye.x;
        float d = dx * dx + dy * dy + dz * dz;
        if (nearest < 0 || d < best) nearest = i, best = d;
      }
    }
  }
  return nearest;
}

static void grid_exec(gi_tree *g, cw_pass_ctx *ctx, probe_grid *p, int fs, bool visibility) {
  t3_renderer *r = ctx->renderer;
  int *res = p->res_now;
  int total = res[0] * res[1] * res[2];
  int budget = p->grant;
  bool wgpu = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (wgpu) cw__gi_wgpu_order(), t3_renderer_set_external_encoder(r, 0);
  else t3_renderer_reset_bindings(r);
  cw__lighting_capture(ctx->tree, true);
  shared_ready(g, fs, visibility);
  if (g->proj_hook != r) {
    cw_shading_part(r, "giproj", proj_fill, g);
    cw_shading_part(r, "givis", vis_fill, g);
    g->proj_hook = r;
  }
  if (p->clear_atlas) {
    p->atlas->scissor_test = false;
    /* the atlas starts at zero (no light): the first sweep's surfaces see no bounce */
    t3_renderer_set_render_target(r, p->atlas);
    t3_renderer_set_clear_color(r, 0x000000, 0);
    t3_renderer_clear(r, true, false, false);
    t3_renderer_set_render_target(r, NULL);
    p->clear_atlas = false;
  }
  for (int k = 0; k < budget; k++) {
    if (p->baked && !p->rebaking && (p->scrolling || p->update_mode == 2)) {
      int i = -1;
      if (k == 0 && p->prioritize_camera && !p->fair_turn && ctx->camera && budget < p->dirty_count)
        i = nearest_dirty(p, ctx->camera);
      p->fair_turn = i >= 0;
      if (i < 0) {
        while (!p->dirty[p->dirty_cursor]) p->dirty_cursor = (p->dirty_cursor + 1) % total;
        i = p->dirty_cursor;
        p->dirty_cursor = (i + 1) % total;
      }
      p->dirty[i] = 0;
      if (--p->dirty_count == 0) p->scrolling = false;
      capture_probe(g, r, ctx->scene3d, p, res, i);
      g->stats.grid_updates++;
      continue;
    }
    capture_probe(g, r, ctx->scene3d, p, res, p->next);
    g->stats.grid_updates++;
    if (++p->next >= total) {
      p->next = 0;
      p->sweeps++;
      if (!p->baked && p->sweeps > (p->bounces < 0 ? 0 : p->bounces)) {
        p->baked = true;
        break;
      }
      if (p->rebaking) {
        p->rebaking = false;
        break;
      }
    }
  }
  cw__lighting_capture(ctx->tree, false);
  if (!wgpu) t3_renderer_reset_bindings(r);
}

static probe_grid *active_grid(gi_tree *g, int i) {
  probe_grid *p = cw_node_data_t(g->grids.data[i], grid_t);
  return p && (p->bounded || i == g->global_grid) ? p : NULL;
}

static void update_pair(t3_renderer *r, gi_tree *g, probe_grid *p);

void cw__gi_grids_exec(gi_tree *g, cw_pass_ctx *ctx) {
  int count = g->grids.count, active = 0;
  /* A deferred grid still needs its size next frame. Include its depth
   * requirement now so a later grant never upgrades a set mid-frame. */
  enum { COLOR = 1, DEPTH = 2 };
  unsigned char needs[CW_GI_FACE_MAX + 1] = {0};
  if (count || g->probes.count) track_regions(g);
  g->stats.grid_updates = g->stats.grid_deferred = 0;
  for (int i = 0; i < count; i++) {
    probe_grid *p = active_grid(g, i);
    if (!p) continue;
    if (!p->hidden) needs[face_size(p)] |= p->depth_visibility ? DEPTH : COLOR;
    grid_prepare(g, ctx, g->grids.data[i], p);
    if (p->demand > 0) active++;
    if (!g->grid_budget) p->grant = p->demand;
  }
  for (int fs = 4; fs <= CW_GI_FACE_MAX; fs++)
    if (!needs[fs] && g->face_pool[fs][0]) release_faces(g, fs);
  /* Divide whole probes evenly. Redistribute unused shares before drawing
   * so we bind each grid only once. Rotate any remainder across frames. */
  int left = g->grid_budget;
  while (active && left > 0) {
    int start = g->grid_cursor % count;
    int share = CW_MAX(1, left / active);
    for (int k = 0; k < count && left; k++) {
      int i = (start + k) % count;
      probe_grid *p = active_grid(g, i);
      if (!p || p->grant >= p->demand) continue;
      int give = CW_MIN(share, p->demand - p->grant);
      p->grant += give;
      left -= give;
      if (p->grant == p->demand) active--;
      g->grid_cursor = (i + 1) % count;
    }
  }
  for (int i = 0; i < count; i++) {
    probe_grid *p = active_grid(g, i);
    if (!p) continue;
    g->stats.grid_deferred += p->demand - p->grant;
    if (!p->grant) continue;
    /* During a sweep only this volume's previous light contributes.
     * Otherwise an earlier grid gives a later one an extra bounce. */
    g->capturing_grid = p;
    int fs = face_size(p);
    grid_exec(g, ctx, p, fs, (needs[fs] & DEPTH) != 0);
    g->capturing_grid = NULL;
    p->revision = ++g->grid_revision;
  }
  /* Both sweeps must finish before copying either side of a seam. */
  for (int i = 0; i < count; i++) {
    probe_grid *p = cw_node_data_t(g->grids.data[i], grid_t);
    if (p && (p->pair || (p->bounded && p->blend_distance > 0))) update_pair(ctx->renderer, g, p);
  }
}

int cw__gi_grids_visibility(gi_tree *g) {
  int n = 0;
  g->bounded_grids = false;
  g->global_grid = -1;
  for (int i = 0; i < g->grids.count; i++) {
    probe_grid *p = cw_node_data_t(g->grids.data[i], grid_t);
    if (!p) continue;
    if (!p->bounded && g->global_grid < 0) g->global_grid = i;
    p->hidden = !cw_node_visible_in_tree(g->grids.data[i]);
    if (p->hidden) { n++; continue; }
    if (p->bounded) g->bounded_grids = true;
    else if (i != g->global_grid) continue;
    float lo[3], hi[3];
    cw__grid_bounds(g->grids.data[i], p, lo, hi);
    if (!p->atlas || p->following != p->follow_camera ||
        memcmp(lo, p->base_lo, sizeof lo) || memcmp(hi, p->base_hi, sizeof hi)) {
      /* Explicit transform edits still start a new volume. Only camera
       * movement keeps the same world-space probe lattice. */
      restart_grid(p);
      p->following = p->follow_camera;
      memcpy(p->base_lo, lo, sizeof lo);
      memcpy(p->base_hi, hi, sizeof hi);
      memcpy(p->lo, lo, sizeof lo);
      memcpy(p->hi, hi, sizeof hi);
    }
    if (!p->bounded) continue;
    p->volume = 1;
    for (int k = 0; k < 3; k++) p->volume *= p->base_hi[k] - p->base_lo[k];
  }
  return n;
}

static bool encloses_grid(const probe_grid *p, const probe_grid *child) {
  if (p->volume <= child->volume) return false;
  for (int k = 0; k < 3; k++)
    if (p->lo[k] > child->lo[k] || p->hi[k] < child->hi[k]) return false;
  return true;
}

/* Keep hard rooms isolated. A soft box still influences pixels after the
 * center has left it, unless the center belongs to an unrelated room. */
int cw__gi_grid_at(gi_tree *g, const float center[3], float radius) {
  int best = g->global_grid, overlap = -1;
  probe_grid *room = NULL, *edge = NULL;
  float nearest = radius * radius;
  for (int i = 0; i < g->grids.count; i++) {
    probe_grid *p = cw_node_data_t(g->grids.data[i], grid_t);
    if (!p || !p->bounded || p->hidden || p->volume <= 0) continue;
    if (room && p->volume >= room->volume) continue;
    int k = 0;
    while (k < 3 && p->lo[k] <= center[k] && center[k] <= p->hi[k]) k++;
    if (k == 3) {
      room = p;
      best = i;
      continue;
    }
    if (g->capturing_grid || p->blend_distance <= 0) continue;
    float d2 = 0;
    for (; k < 3; k++) {
      float d = fmaxf(0, fmaxf(p->lo[k] - center[k], center[k] - p->hi[k]));
      d2 += d * d;
    }
    if (d2 > nearest || (edge && d2 == nearest && p->volume >= edge->volume)) continue;
    nearest = d2;
    edge = p;
    overlap = i;
  }
  return edge && (!room || encloses_grid(room, edge)) ? overlap : best;
}

/* Also called before the first view, when global_grid is not yet known. */
int cw__gi_grids_pending(gi_tree *g) {
  int n = 0;
  bool global = false;
  for (int i = 0; i < g->grids.count; i++) {
    probe_grid *p = cw_node_data_t(g->grids.data[i], grid_t);
    if (!p || (!p->bounded && global)) continue;
    if (!p->bounded) global = true;
    if (!p->hidden && (!p->baked || p->requested || p->rebaking || p->scrolling)) n++;
  }
  return n;
}

/* a new sky: a baked grid sweeps again (it holds the old sky's light) */
void cw__gi_grids_sky_changed(gi_tree *g) {
  for (int i = 0; i < g->grids.count; i++) {
    probe_grid *p = cw_node_data_t(g->grids.data[i], grid_t);
    if (p && p->baked) p->requested = true;
  }
}

/* Only a containing volume may light the border. An adjacent room
 * across a wall must not turn into an outdoor light source. */
static probe_grid *outer_grid(gi_tree *g, const probe_grid *inner) {
  probe_grid *best = NULL;
  for (int i = 0; i < g->grids.count; i++) {
    probe_grid *p = cw_node_data_t(g->grids.data[i], grid_t);
    if (!p || !p->bounded || p->hidden || (best && p->volume >= best->volume)) continue;
    if (encloses_grid(p, inner)) best = p;
  }
  if (!best && g->global_grid >= 0) best = cw_node_data_t(g->grids.data[g->global_grid], grid_t);
  return best;
}

static bool grid_ready(const probe_grid *p) {
  return p && !p->hidden && p->atlas && (p->baked || p->sweeps > 0);
}

/* Clustered terrain can already use 16 fragment textures. Cache the
 * two SH rectangles side by side instead of consuming another sampler.
 * Revisions are tree-wide so replacing a grid cannot reuse stale light. */
static void update_pair(t3_renderer *r, gi_tree *g, probe_grid *p) {
  probe_grid *q = p->bounded && p->blend_distance > 0 && grid_ready(p) ? outer_grid(g, p) : NULL;
  if (!grid_ready(q)) {
    if (p->pair) t3_release(p->pair), p->pair = NULL;
    p->pair_local = p->pair_outer = 0;
    return;
  }
  if (p->pair && p->pair_local == p->revision && p->pair_outer == q->revision) return;
  int w = p->atlas_w + q->atlas_w, h = CW_MAX(p->atlas_h, q->atlas_h);
  if (p->pair && (p->pair->width != w || p->pair->height != h)) t3_release(p->pair), p->pair = NULL;
  if (!p->pair) {
    p->pair = half_rt(w, h, false, false, T3_LINEAR);
    p->pair_local = p->pair_outer = 0;
  }
  bool wgpu = cw_gpu_backend() == CW_GPU_WEBGPU;
  if (wgpu) cw__gi_wgpu_order(), t3_renderer_set_external_encoder(r, 0);
  else t3_renderer_reset_bindings(r);
  /* The shader aligns both blocks at v=0. Render-target sampling
   * flips the GL lookup, so this is copy row zero on both backends. */
  t3_copy_rect local = { 0, 0, 0, 0, p->atlas_w, p->atlas_h };
  t3_copy_rect outer = { 0, 0, p->atlas_w, 0, q->atlas_w, q->atlas_h };
  if (p->pair_local != p->revision && t3_renderer_copy_rects(r, p->atlas, p->pair, &local, 1))
    p->pair_local = p->revision, p->blend_copies++;
  if (p->pair_outer != q->revision && t3_renderer_copy_rects(r, q->atlas, p->pair, &outer, 1))
    p->pair_outer = q->revision, p->blend_copies++;
  if (!wgpu) t3_renderer_reset_bindings(r);
}

static void bind_grid(t3_extension_ctx *c, const probe_grid *p, float fade, bool outer) {
  float lo[4] = {0}, hi[4] = {0}, res[4] = {0};
  if (p) {
    memcpy(lo, p->lo, sizeof p->lo);
    memcpy(hi, p->hi, sizeof p->hi);
    res[3] = fade;
    if (grid_ready(p)) {
      for (int k = 0; k < 3; k++) res[k] = (float)p->res_now[k];
      lo[3] = p->intensity;
      hi[3] = p->normal_offset;
    }
  }
  if (outer) {
    cw_ext_uniform(c, "giOuterMin", lo, 4);
    cw_ext_uniform(c, "giOuterMax", hi, 4);
    cw_ext_uniform(c, "giOuterRes", res, 4);
  } else {
    cw_ext_uniform(c, "giGridMin", lo, 4);
    cw_ext_uniform(c, "giGridMax", hi, 4);
    cw_ext_uniform(c, "giGridRes", res, 4);
  }
}

void cw__gi_fill_grid(t3_extension_ctx *c, gi_tree *g, int index) {
  probe_grid *p = index >= 0 && index < g->grids.count ? cw_node_data_t(g->grids.data[index], grid_t) : NULL;
  if (g->capturing_grid && (g->capturing_grid != p || (p->scrolling && !p->bounces))) p = NULL;
  float fade = p && p->bounded && !g->capturing_grid ? p->blend_distance : 0;
  probe_grid *q = fade > 0 ? outer_grid(g, p) : NULL;
  t3_render_target *atlas = grid_ready(p) ? p->atlas : NULL;
  if (grid_ready(q)) {
    if (!atlas) atlas = q->atlas; /* first local sweep, local width zero */
    else if (p->pair && p->pair_local == p->revision && p->pair_outer == q->revision) atlas = p->pair;
    else q = NULL;
  }
  bind_grid(c, p, fade, false);
  bind_grid(c, q, 0, true);
  float visibility[4] = {
    grid_ready(p) && p->depth_visibility ? p->visibility_bias : -1,
    grid_ready(q) && q->depth_visibility ? q->visibility_bias : -1,
    atlas ? (float)atlas->width : 1, atlas ? (float)atlas->height : 1
  };
  cw_ext_uniform(c, "giVisibility", visibility, 4);
  cw_ext_texture(c, "giGrid", atlas ? atlas->texture : cw__gi_dummy(g));
}

/* ── the node ───────────────────────────────────────────────────────── */

void cw_light_probe_grid_rebake(cw_node grid) {
  probe_grid *p = cw_node_data_t(grid, grid_t);
  if (p) p->requested = true;
}

static bool m_rebake(cw_node self, const cw_value *args, int argc, cw_value *ret, void *user) {
  (void)args, (void)argc, (void)ret, (void)user;
  cw_light_probe_grid_rebake(self);
  return true;
}

static void grid_init(cw_node n, void *data) {
  (void)n;
  probe_grid *p = data;
  p->size = (t3_vec3){ 8, 4, 8 };
  p->visibility_bias = 0.05f;
  p->cube_size = 8;
  p->last_probe = -1;
  p->bounces = 1;
  p->probes_per_frame = 8;
  p->intensity = 1;
  p->normal_offset = 0.5f;
  p->near = 0.05f;
  p->far = 100;
}

static void grid_enter(cw_node n, void *data) {
  (void)data;
  cw_tree *t = cw_node_tree(n);
  gi_tree *g = cw__gi_tree(t);
  cw_array_push(&g->grids, n);
}

static void grid_exit(cw_node n, void *data) {
  probe_grid *p = data;
  cw_tree *t = cw_node_tree(n);
  gi_tree *g = t ? cw_tree_slot(t, "gi") : NULL;
  if (g)
    for (int i = 0; i < g->grids.count; i++)
      if (g->grids.data[i].id == n.id) {
        memmove(&g->grids.data[i], &g->grids.data[i + 1], sizeof g->grids.data[0] * (size_t)(g->grids.count - i - 1));
        if (--g->grids.count == 0) shared_free(g);
        break;
      }
  if (g) cw__gi_untag_if_idle(g);
  grid_free_gpu(p);
}

static void grid_destroy(cw_node n, void *data) {
  (void)n;
  grid_free_gpu(data);
}

static void ro_dirty(cw_node n, void *d, cw_value *o) { (void)n; *o = cw_val_int(((probe_grid *)d)->dirty_count); }
static void ro_last(cw_node n, void *d, cw_value *o) { (void)n; *o = cw_val_int(((probe_grid *)d)->last_probe); }
static void ro_updates(cw_node n, void *d, cw_value *o) { (void)n; *o = cw_val_int(((probe_grid *)d)->updates); }
static void ro_baked(cw_node n, void *d, cw_value *o) { (void)n; *o = cw_val_bool(((probe_grid *)d)->baked); }
static void ro_count(cw_node n, void *d, cw_value *o) {
  (void)n;
  int r[3];
  grid_res(d, r);
  *o = cw_val_int(r[0] * r[1] * r[2]);
}

static const cw_prop grid_props[] = {
  CW_PROP_FIELD(probe_grid, size, CW_T_VEC3, CW_PROP_DEFAULT, "The grid's box (world units, axis aligned; the node's scale applies)."),
  CW_PROP_FIELD(probe_grid, follow_camera, CW_T_BOOL, CW_PROP_DEFAULT,
                "Add the first camera position snapped to probe spacings. Reuse overlapping probes on a move."),
  CW_PROP_FIELD_RANGE(probe_grid, follow_hysteresis, CW_T_FLOAT, 0, 0.5f,
                "Extra fraction of a cell to travel past the midpoint before moving a camera-following grid. Zero snaps to the nearest cell."),
  CW_PROP_FIELD(probe_grid, bounded, CW_T_BOOL, CW_PROP_DEFAULT,
                "Limit bounce light to this room. With zero blend distance, select by draw center."),
  CW_PROP_FIELD(probe_grid, depth_visibility, CW_T_BOOL, CW_PROP_DEFAULT,
                "Reject probes hidden behind surfaces using a 4x4 depth map per face. Changing this restarts the bake."),
  CW_PROP_FIELD_RANGE(probe_grid, visibility_bias, CW_T_FLOAT, 0, 100000,
                "Depth tolerance in world units for depth_visibility. Larger values allow more light through walls."),
  CW_PROP_FIELD_RANGE(probe_grid, blend_distance, CW_T_FLOAT, 0, 100000,
                      "Fade bounded bounce light to the enclosing grid over this many world units inside each face. Zero keeps hard boundaries."),
  CW_PROP_FIELD(probe_grid, probes, CW_T_VEC3, CW_PROP_DEFAULT,
                "Probes along x, y, z (2 .. 32 each; 0 = one a metre plus one, as r187)."),
  CW_PROP_FIELD_RANGE(probe_grid, cube_size, CW_T_INT, 4, 32, "Each probe's capture face size in pixels (r187: 8)."),
  CW_PROP_FIELD_RANGE(probe_grid, bounces, CW_T_INT, 0, 8, "Extra sweeps of the bake, each adding a bounce."),
  { .name = "update_mode", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(probe_grid, update_mode), .size = sizeof(int),
    .enum_names = grid_update_names, .doc = "BAKED at load, INCREMENTAL for continuous updates, DIRTY for queued regions." },
  CW_PROP_FIELD(probe_grid, prioritize_camera, CW_T_BOOL, CW_PROP_DEFAULT,
                "Give the closest queued probe one slot while preserving round-robin progress."),
  CW_PROP_FIELD(probe_grid, track_lights, CW_T_BOOL, CW_PROP_DEFAULT,
                "DIRTY: queue old and new influence boxes when point and spot lights change."),
  CW_PROP_FIELD_RANGE(probe_grid, probes_per_frame, CW_T_INT, 1, 4096, "INCREMENTAL, DIRTY and camera steps: probes refreshed a frame (the quality preset scales it)."),
  CW_PROP_FIELD_RANGE(probe_grid, bake_per_frame, CW_T_INT, 0, 1 << 20, "Probes captured a frame while baking (0 = the whole grid in one frame)."),
  CW_PROP_FIELD_RANGE(probe_grid, intensity, CW_T_FLOAT, 0, 100, "Multiplier of the grid's light."),
  CW_PROP_FIELD_RANGE(probe_grid, normal_offset, CW_T_FLOAT, 0, 4, "Sample offset along the surface normal, in probe spacings (r187: 0.5)."),
  CW_PROP_FIELD_RANGE(probe_grid, near, CW_T_FLOAT, 0.001, 1000, "Capture near clip."),
  CW_PROP_FIELD_RANGE(probe_grid, far, CW_T_FLOAT, 0.01, 100000, "Capture far clip."),
  CW_PROP_ACCESSOR("probe_count", CW_T_INT, CW_PROP_EDITOR | CW_PROP_READONLY, ro_count, NULL, "Probes in the grid."),
  CW_PROP_ACCESSOR("last_probe", CW_T_INT, CW_PROP_EDITOR | CW_PROP_READONLY, ro_last, NULL, "Last captured index (x then z then y), -1 before capture."),
  CW_PROP_FIELD(probe_grid, blend_copies, CW_T_INT, CW_PROP_EDITOR | CW_PROP_READONLY, "Atlas regions copied for boundary blending so far."),
  CW_PROP_FIELD(probe_grid, reused_probes, CW_T_INT, CW_PROP_EDITOR | CW_PROP_READONLY, "Clean probes retained on the last camera step."),
  CW_PROP_ACCESSOR("dirty_probes", CW_T_INT, CW_PROP_EDITOR | CW_PROP_READONLY, ro_dirty, NULL, "Probes queued for local refresh."),
  CW_PROP_ACCESSOR("updates", CW_T_INT, CW_PROP_EDITOR | CW_PROP_READONLY, ro_updates, NULL, "Probe captures so far."),
  CW_PROP_ACCESSOR("baked", CW_T_BOOL, CW_PROP_EDITOR | CW_PROP_READONLY, ro_baked, NULL, "The bake's sweeps are done."),
  CW_PROP_END,
};

static cw_node_type grid_type = {
  .name = "LightProbeGrid3D", .parent = "Node3D", .data_size = sizeof(probe_grid), .props = grid_props,
  .doc = "Bounce light: a grid of L2 spherical-harmonic probes captured from the scene (three.js r187 LightProbeGrid; gi.h).",
  .init = grid_init, .enter_tree = grid_enter, .exit_tree = grid_exit, .destroy = grid_destroy,
};

void cw__register_probe_grid(void) {
  cw_node_type_register(&grid_type);
  grid_t = &grid_type;
  cw_node_type_register(&region_type);
  cw_node_type_add_method("LightProbeRegion3D", "invalidate", NULL, region_invalidate, NULL,
                          "Refresh the visible region after a material or emission change without motion.");
  cw_node_type_add_method("LightProbeGrid3D", "rebake", NULL, m_rebake, NULL, "Capture every probe again (one sweep).");
}
