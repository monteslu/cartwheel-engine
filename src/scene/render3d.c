/* The tree's 3D scene and the 3D render node types. */
#include "../debug/perf_internal.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "cartwheel/debug.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/profile.h"
#include "cartwheel/csg.h"
#include "cartwheel/resource.h"
#include "scene_internal.h"
#include "render3d_internal.h"
#include "render/lighting_internal.h"
#include "render/quality_internal.h"
#include "cartwheel/render2d.h"
#include "cartwheel/render3d.h"
#include "render/bake_internal.h"
#include "cartwheel/gpu.h"
#include "cartwheel/shading.h"
#include "cartwheel/toon.h"
#include "render/static_batch_internal.h"
#include "render/material_follow.h"
#include "procedural_lod.h"
#include "visibility/lod_projection.h"
#include "cartwheel/gl.h"
#include "render/gl_cache.h"
#if CW_WGPU
#include "platform/wgpu.h"
#include "render/pipeline_wgpu.h"
#endif

void cw__programs_register(void); /* src/render/programs.c */
void cw__decals_renderer_init(t3_renderer *r); /* src/fx/decals.c: mesh decals' extension hook */
void cw__skin_shading_renderer_init(t3_renderer *r); /* src/render/skin_shading.c: the skin part's hook */
void cw__skin_shading_frame(void);                   /* follow the quality setting */
void cw__rim_light_renderer_init(t3_renderer *r);   /* src/render/rim_light.c: the rim part's hook */
void cw__waterline_renderer_init(t3_renderer *r);   /* src/waterline/waterline.c: the waterline part's hook */
void cw__foliage_renderer_init(t3_renderer *r);     /* src/render/foliage.c: the foliage parts' hooks */
void cw__shading_renderer_init(t3_renderer *r);     /* src/render/shading.c: the parts registered for every renderer */
void cw__fog_renderer_init(t3_renderer *r);         /* src/render/fog.c: the hfog part's hook */

typedef struct render3d_state {
  t3_scene *scene;
  t3_renderer *renderer;
  cw_node camera; /* explicit; else the first current Camera3D in tree order */
  t3_light *ambient, *hemi;
  int w, h;
  bool shadows_enabled;
  bool shadows_keep; /* cw__render3d_keep_shadows: the next prepare reuses the maps */
  bool shadows_partial; /* cw__render3d_set_shadows_partial: the maps were last drawn by a render of part of the scene */
  /* cw_render3d_set_world_static: Node3Ds (anywhere in the tree) whose subtrees the engine's world update leaves alone */
  CW_ARRAY(cw_node) world_static;
  /* the walk's scratch: the static objects and their ancestors (the path to them), sorted by address */
  CW_ARRAY(const t3_object *) ws_objs;
  CW_ARRAY(const t3_object *) ws_path;
  /* the frame's draws over every pipeline render of the scene (splitscreen:
   * each view's), cw__render3d_count; frame_counted: some were */
  unsigned frame_calls, frame_triangles;
  bool frame_counted;
  /* draws three.c could not make (a state the program table lacks, a program
   * refused as incomplete, an extension with no hook), since the tree began;
   * the first of each reason is logged */
  unsigned skipped_total;
  char skipped_said[160];
  float cpu_ms;
  /* the unit primitives (MeshInstance3D) this tree's meshes share: per tree,
   * because three.c keeps one renderer's GL state in a geometry, so two
   * renderers must not share one */
  t3_geometry *prim_cache[5][4];
  /* the materials MeshInstance3D primitives share: one per distinct look
   * (mesh_look), so identical meshes batch into instanced draws */
  struct look_mat *looks;
  int look_count, look_cap;
  /* three.c's light cap: when the scene was last counted, causes warned */
  uint32_t light_check_frame;
  uint8_t light_warned;
} render3d_state;

typedef struct mesh_look {
  int physical;
  int toon, bands; /* shading TOON: a MeshToonMaterial with the ramp of that many tones */
  int shadow_dither; /* keep the look free of padding for memcmp */
  t3_texture *vp_tex; /* a SubViewport's picture (viewport_texture), NULL: none */
  int vp_slot;        /* 0 emissive map, 1 colour map */
  t3_color color, emissive, sheen_color;
  float metalness, roughness, ior, specular_intensity, clearcoat, clearcoat_roughness, sheen, sheen_roughness, iridescence,
      iridescence_ior, iridescence_thickness, anisotropy, anisotropy_rotation, diffuse_roughness;
  float transmission, thickness, attenuation_distance;
  t3_color attenuation_color;
  float opacity; /* below 1: a transparent material (opacity) */
  float pad2_;   /* explicit, so a look has no tail padding on 64-bit hosts (memcmp) */
} mesh_look;
_Static_assert(offsetof(mesh_look, vp_tex) == 4 * sizeof(int) && sizeof(mesh_look) == offsetof(mesh_look, pad2_) + sizeof(float),
               "mesh_look must have no padding (looks are compared with memcmp)");
struct look_mat { mesh_look look; t3_material *mat; };

static void state_free(void *p) {
  render3d_state *s = p;
  for (int k = 0; k < 5; k++)
    for (int l = 0; l < 4; l++)
      if (s->prim_cache[k][l]) t3_release(s->prim_cache[k][l]);
  for (int i = 0; i < s->look_count; i++) t3_release(s->looks[i].mat);
  cw_free(s->looks);
  cw_array_free(&s->world_static), cw_array_free(&s->ws_objs), cw_array_free(&s->ws_path);
  if (s->renderer) cw_shading_forget(s->renderer), t3_renderer_destroy(s->renderer);
  if (s->scene) t3_release(s->scene);
  cw_free(s);
}

static render3d_state *state(cw_tree *t) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (!s) {
    s = cw_calloc(1, sizeof *s, CW_MEM_RENDER);
    s->scene = t3_scene_new();
    cw_tree_set_slot(t, "render3d", s, state_free);
  }
  return s;
}

t3_scene *cw_render3d_scene(cw_tree *t) { return state(t)->scene; }

static uint32_t cw__world_static_skipped; /* (debug field render.world_static_skipped: subtrees left alone, last update) */
/* the scene o's object is under (walking up its parents), NULL: none */
static const t3_object *scene_of(const t3_object *o) {
  while (o && o->parent) o = o->parent;
  return o && o->type == T3_SCENE ? o : NULL;
}
bool cw_render3d_set_world_static(cw_node n, bool on) {
  static bool field;
  if (!field) field = true, cw_debug_u32("render.world_static_skipped", &cw__world_static_skipped);
  cw_tree *t = cw_node_tree(n);
  t3_object *o = cw_node3d_object(n);
  if (!t || !o || o->type == T3_SCENE || scene_of(o) != &cw_render3d_scene(t)->base) {
    cw_error("cw_render3d_set_world_static: the node must be a Node3D in a tree (its object under the tree's scene)");
    return false;
  }
  render3d_state *s = state(t);
  int k = 0;
  while (k < s->world_static.count && s->world_static.data[k].id != n.id) k++;
  extern int cw__world_static_any; /* (src/scene/nodes.c: moved nodes update their own world matrices) */
  if (!on) {
    if (k < s->world_static.count) cw_array_remove_swap(&s->world_static, k), cw__world_static_any--;
    return true;
  }
  if (k == s->world_static.count) {
    cw_array_push(&s->world_static, n);
    cw__world_static_any++;
  }
  if (o->parent) t3_object_update_world_matrix(o->parent, true, false); /* (its parents first: it may sit anywhere) */
  t3_object_update_matrix_world(o, true);
  return true;
}

static int ptr_cmp(const void *a, const void *b) {
  uintptr_t x = (uintptr_t)*(const t3_object *const *)a, y = (uintptr_t)*(const t3_object *const *)b;
  return x < y ? -1 : x > y;
}
static bool ptr_in(const t3_object *const *v, int n, const t3_object *o) {
  return n && bsearch(&o, v, (size_t)n, sizeof *v, ptr_cmp) != NULL;
}
/* the children of o brought up to date: a static one left alone, one on the path to a static one updated by itself and
 * walked, any other updated with all below it. force: o's world may have changed in this update (below the scene: a
 * child recomputes when its parent's world version moved; t3's update skips the work otherwise, so the matrices are
 * the ones the whole walk computes) */
static void ws_walk(render3d_state *s, t3_object *o, bool force) {
  for (int i = 0; i < o->child_count; i++) {
    t3_object *c = o->children[i];
    if (ptr_in(s->ws_objs.data, s->ws_objs.count, c)) { cw__world_static_skipped++; continue; }
    if (ptr_in(s->ws_path.data, s->ws_path.count, c)) {
      if (c->on_update_matrix_world) c->on_update_matrix_world(c);
      t3_object_update_world_matrix(c, false, false);
      ws_walk(s, c, true);
    } else t3_object_update_matrix_world(c, force);
  }
}

/* the scene's world matrices brought up to date (the pipeline's once-a-view update): all of it, or all but the
 * subtrees the game keeps itself (cw_render3d_set_world_static) */
void cw__render3d_update_world(cw_tree *t, t3_scene *sc) {
  render3d_state *s = t ? cw_tree_slot(t, "render3d") : NULL;
  int n = 0;
  if (s)
    for (int k = 0; k < s->world_static.count; k++)
      if (cw_node_valid(s->world_static.data[k])) s->world_static.data[n++] = s->world_static.data[k];
  if (s && n < s->world_static.count) {
    extern int cw__world_static_any;
    cw__world_static_any -= s->world_static.count - n; /* (freed nodes) */
    s->world_static.count = n;
  }
  /* CW_TEST_WORLD_STATIC_OFF=1: the whole scene, as before (a control) */
  static int off = -1;
  if (off < 0) { const char *e = getenv("CW_TEST_WORLD_STATIC_OFF"); off = e && atoi(e); }
  cw__world_static_skipped = 0;
  if (!n || off) { t3_object_update_matrix_world(sc, false); return; }
  /* the static objects under this scene, and every object between one and the scene */
  cw_array_clear(&s->ws_objs), cw_array_clear(&s->ws_path);
  for (int k = 0; k < n; k++) {
    const t3_object *o = cw_node3d_object(s->world_static.data[k]);
    if (!o || scene_of(o) != &sc->base) continue; /* (out of the scene for now: nothing to leave alone) */
    cw_array_push(&s->ws_objs, o);
    for (const t3_object *p = o->parent; p && p != &sc->base; p = p->parent) cw_array_push(&s->ws_path, p);
  }
  qsort(s->ws_objs.data, (size_t)s->ws_objs.count, sizeof *s->ws_objs.data, ptr_cmp);
  qsort(s->ws_path.data, (size_t)s->ws_path.count, sizeof *s->ws_path.data, ptr_cmp);
  t3_object_update_world_matrix(&sc->base, false, false);
  ws_walk(s, &sc->base, false);
}
t3_renderer *cw_render3d_renderer(cw_tree *t) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  return s ? s->renderer : NULL;
}
void cw_render3d_set_camera(cw_tree *t, cw_node c) { state(t)->camera = c; }
/* the camera set with cw_render3d_set_camera (a null handle when the tree searches for its current one) */
cw_node cw__render3d_explicit_camera(cw_tree *t) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  return s ? s->camera : (cw_node){ 0 };
}

t3_renderer *cw_render3d_window_renderer(int w, int h) {
  cw__programs_register();
  t3_renderer *r = t3_renderer_new(w, h);
  cw__gl_cache_renderer(r);
  t3_renderer_set_sort_bounds(r, !getenv("CW_SORT_ORIGINS"));
  cw__decals_renderer_init(r);
  cw__skin_shading_renderer_init(r);
  cw__rim_light_renderer_init(r);
  cw__waterline_renderer_init(r);
  cw__foliage_renderer_init(r);
  cw__shading_renderer_init(r);
  cw__fog_renderer_init(r);
#if CW_WGPU
  if (r && cw_gpu_backend() == CW_GPU_WEBGPU)
    t3_renderer_use_wgpu(r, cw__wgpu_device(), cw__wgpu_queue(), (int)cw__wgpu_frame_format());
  if (r && cw_gpu_backend() == CW_GPU_WEBGPU) t3_renderer_set_encoder_hook(r, cw__pw_encoder_hook, NULL);
  if (r && cw_gpu_reversed_depth()) t3_renderer_set_forward_shadows(r, true), t3_renderer_set_reversed_depth(r, true);
#endif
  return r;
}

void cw_render3d_window_target(t3_renderer *r) {
  cw__skin_shading_frame();
#if CW_WGPU
  if (r && cw_gpu_backend() == CW_GPU_WEBGPU) {
    t3_renderer_wgpu_set_output(r, cw__wgpu_frame_view(), (int)cw__wgpu_frame_format());
    return;
  }
#endif
  if (r) t3_renderer_set_framebuffer(r, cw__gl_window_fbo); /* the window (pixel.c may stand in) */
}

void *cw__r2d_target_three_view(cw_texture h, int *w, int *hh); /* render2d/texture.c */
void cw_render3d_texture_target(t3_renderer *r, cw_texture target) {
  if (!r) return;
  if (CW_HANDLE_IS_NULL(target)) {
    cw_render3d_window_target(r);
    return;
  }
#if CW_WGPU
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
    void *v = cw__r2d_target_three_view(target, NULL, NULL);
    if (v) t3_renderer_wgpu_set_output(r, v, (int)WGPUTextureFormat_RGBA8Unorm);
    return;
  }
#endif
  t3_renderer_set_framebuffer(r, cw_target_fbo(target));
}

/* ── Camera3D ───────────────────────────────────────────────────────── */

typedef struct camera3d {
  float fov, near, far;
  int projection; /* PERSPECTIVE, ORTHOGONAL */
  float size;     /* ORTHOGONAL: the view's height, metres */
  bool current;
  int32_t cull_layers;      /* the layers the camera's main picture draws (1) */
  int32_t viewmodel_layers; /* layers drawn after it, on top, with viewmodel_fov (0 = none) */
  float viewmodel_fov;
  t3_camera *cam;
  t3_camera *vm;            /* the viewmodel pass's camera: this one's pose, its own lens */
} camera3d;
static const cw_node_type *camera3d_t;

static void camera_init(cw_node n, void *data) {
  camera3d *c = data;
  c->fov = 70;
  c->size = 10;
  c->near = 0.05f;
  c->far = 1000;
  c->current = true;
  c->cull_layers = 1;
  c->viewmodel_fov = 55;
  c->cam = t3_perspective_camera_new(c->fov, 16.0f / 9.0f, c->near, c->far);
  cw_node3d_set_object(n, &c->cam->base);
  t3_release(c->cam); /* the node's Node3D holds it */
}

static void camera_destroy(cw_node n, void *data) {
  (void)n;
  camera3d *c = data;
  if (c->vm) t3_release(c->vm);
  c->vm = NULL;
}

static const char *const projection_names[] = { "PERSPECTIVE", "ORTHOGONAL", NULL };
static const cw_prop camera_props[] = {
  CW_PROP_FIELD_RANGE(camera3d, fov, CW_T_FLOAT, 1, 179, "Vertical field of view, degrees (PERSPECTIVE)."),
  { .name = "projection", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(camera3d, projection), .size = sizeof(int),
    .enum_names = projection_names,
    .doc = "PERSPECTIVE (fov) or ORTHOGONAL (size): an orthographic view draws things the same size at every distance (a board seen square on, a map)." },
  CW_PROP_FIELD_RANGE(camera3d, size, CW_T_FLOAT, 0.001, 1e6, "ORTHOGONAL: the view's height in metres (its width is size times the aspect)."),
  CW_PROP_FIELD_RANGE(camera3d, near, CW_T_FLOAT, 0.001, 1000, "Near clip distance."),
  CW_PROP_FIELD_RANGE(camera3d, far, CW_T_FLOAT, 0.01, 1e7, "Far clip distance."),
  CW_PROP_FIELD(camera3d, current, CW_T_BOOL, CW_PROP_DEFAULT, "The first current camera in tree order renders."),
  CW_PROP_FIELD(camera3d, cull_layers, CW_T_INT, CW_PROP_DEFAULT, "Layers (Node3D layers) the camera's main picture draws; 1 = the default layer."),
  CW_PROP_FIELD(camera3d, viewmodel_layers, CW_T_INT, CW_PROP_DEFAULT, "Layers drawn after the main picture on top of it, depth cleared, with viewmodel_fov (a first person weapon: it neither clips into walls nor stretches at a wide field of view). 0 = none."),
  CW_PROP_FIELD_RANGE(camera3d, viewmodel_fov, CW_T_FLOAT, 1, 179, "Vertical field of view of the viewmodel layers, degrees."),
  CW_PROP_END,
};

static cw_node_type camera3d_type = {
  .name = "Camera3D", .parent = "Node3D", .data_size = sizeof(camera3d), .props = camera_props,
  .doc = "A camera: perspective, or orthographic (projection).", .init = camera_init, .destroy = camera_destroy,
};

t3_camera *cw_camera3d_t3(cw_node n) {
  camera3d *c = cw_node_data_t(n, camera3d_t);
  return c ? c->cam : NULL;
}

/* the camera's lens from its properties at this aspect (w / h): fov or the orthographic box, near, far */
static void camera_lens(camera3d *c, float aspect) {
  t3_camera *k = c->cam;
  k->fov = c->fov;
  k->near = c->near;
  k->far = c->far;
  k->aspect = aspect;
  if (c->projection == 1) {
    float hh = c->size * 0.5f, hw = hh * aspect;
    k->base.type = T3_ORTHOGRAPHIC_CAMERA;
    k->left = -hw, k->right = hw, k->top = hh, k->bottom = -hh;
  } else k->base.type = T3_PERSPECTIVE_CAMERA;
  t3_camera_update_projection_matrix(k);
}
/* the lens of a Camera3D at an aspect, as the renderer will draw it (cartwheel/pick3d.h); false when not a Camera3D */
bool cw__camera3d_lens(cw_node n, float aspect, bool *ortho, float *fov, float *size, float *near, float *far) {
  camera3d *c = cw_node_data_t(n, camera3d_t);
  if (!c) return false;
  (void)aspect;
  if (ortho) *ortho = c->projection == 1;
  if (fov) *fov = c->fov;
  if (size) *size = c->size;
  if (near) *near = c->near;
  if (far) *far = c->far;
  return true;
}

static bool find_camera(cw_node n, void *u) {
  cw_node *out = u;
  if (!CW_HANDLE_IS_NULL(*out)) return false;
  camera3d *c = cw_node_data_t(n, camera3d_t);
  if (c && c->current) *out = n;
  return true;
}

cw_node cw_render3d_camera(cw_tree *t) {
  render3d_state *s = state(t);
  if (cw_node_valid(s->camera)) return s->camera;
  cw_node found = { 0 };
  cw_node_walk(cw_tree_root(t), find_camera, &found);
  return found;
}

/* ── MeshInstance3D ─────────────────────────────────────────────────── */

typedef enum { PRIM_NONE, PRIM_BOX, PRIM_SPHERE, PRIM_PLANE, PRIM_CYLINDER } prim_kind;
static const char *const prim_names[] = { "NONE", "BOX", "SPHERE", "PLANE", "CYLINDER", NULL };

typedef struct mesh3d {
  int primitive;
  t3_vec3 size;
  t3_color color;
  float metalness, roughness;
  t3_color emissive;
  /* MeshPhysicalMaterial's lobes (three.js r187): any in use makes the mesh's
   * material a MeshPhysicalMaterial, otherwise it is a MeshStandardMaterial */
  float ior, specular_intensity;
  float clearcoat, clearcoat_roughness;
  float sheen, sheen_roughness;
  t3_color sheen_color;
  float iridescence, iridescence_ior, iridescence_thickness;
  float transmission, thickness, attenuation_distance;
  t3_color attenuation_color;
  float anisotropy, anisotropy_rotation;
  float diffuse_roughness;
  bool batch;     /* draws through the tree's static batches (cartwheel/static_batch.h) */
  cw__sbatch_rec *batch_rec;
  int shading;    /* STANDARD, TOON (cartwheel/toon.h) */
  int toon_bands; /* TOON: tones of the light ramp (below 2: three.js's two) */
  bool cast_shadow, receive_shadow, shadow_dither;
  uint64_t mesh; /* resource uid (resource.h); 0 = use the primitive */
  cw__mesh_vis vis; /* culling, LOD, impostors (visibility.h) */
  /* built */
  bool procedural; /* caller-owned geometry/materials, retained by node group */
  struct cw__plod *plod; /* cw_mesh3d_set_procedural_lod: the chunks drawn in the procedural mesh's place */
  int built_primitive;
  t3_mesh *t3;
  t3_material *mat;
  int lod; /* level the primitive or resource mesh draws */
  /* the mesh resource drawn instead of the primitive */
  uint64_t built_mesh;
  uint32_t built_version;
  int built_shading, built_bands; /* what the resource's materials were last made for */
  cw_res res;
  t3_object *res_obj;
  /* baked lighting (cartwheel/lightmap.h) */
  int gi_mode;              /* DYNAMIC, STATIC */
  float lightmap_scale;
  int lightmap_uv;          /* GENERATED, UV0 */
  mesh_look look;           /* what m->mat draws (a primitive's material, shared by look) */
  const char *viewport_texture; /* "viewport://Name" or Name: a SubViewport's picture on the primitive */
  float opacity;            /* 1 opaque; below 1 see-through (a ghost preview): primitives by look, others by clones */
  struct ghost_rec *ghost;  /* a mesh resource's or a procedural mesh's materials swapped for transparent clones */
  int ghost_n, ghost_cap;
  t3_object *ghost_obj;     /* the object the clones are in */
  float ghost_built;        /* the opacity the clones carry (1: none) */
  int viewport_slot;        /* EMISSIVE, COLOR */
  t3_material *lm_mat;      /* the mesh's material, cloned to carry its own lightmap */
  t3_material *lm_src;      /* the material lm_mat was made from (a LightmapGI shading change remakes it from this) */
  bool lm_baked;            /* lm_mat is the unlit BAKED form */
  bool lightmapped;         /* its geometry is the lightmap's uv2 copy: no LOD switching */
} mesh3d;
static const char *const gi_names[] = { "DYNAMIC", "STATIC", NULL };
enum { SHADING_STANDARD, SHADING_TOON };
static const char *const shading_names[] = { "STANDARD", "TOON", NULL };
static const char *const vp_slot_names[] = { "EMISSIVE", "COLOR", NULL };
static const char *const lmuv_names[] = { "GENERATED", "UV0", NULL };
static const cw_node_type *mesh3d_t;

/* Primitives are unit shapes shared by every MeshInstance3D (the mesh
 * object's scale carries `size`), so same-shaped meshes batch into instanced
 * draws, and SPHERE / CYLINDER have coarser tessellations as LOD levels. */
#define PRIM_LODS 4
static const int sphere_ws[PRIM_LODS] = { 32, 16, 10, 6 }, sphere_hs[PRIM_LODS] = { 16, 10, 7, 4 };
static const int cyl_rs[PRIM_LODS] = { 24, 12, 8, 5 };
static t3_geometry *prim_cache_orphan[5][PRIM_LODS]; /* for meshes outside any tree */

static int prim_lod_count(int kind) { return kind == PRIM_SPHERE || kind == PRIM_CYLINDER ? PRIM_LODS : 1; }

static t3_geometry *prim_geometry(cw_tree *t, int kind, int lod) {
  lod = CW_CLAMP(lod, 0, prim_lod_count(kind) - 1);
  if (kind <= PRIM_NONE || kind > PRIM_CYLINDER) return NULL;
  t3_geometry **slot = t ? &state(t)->prim_cache[kind][lod] : &prim_cache_orphan[kind][lod];
  if (!*slot) {
    switch (kind) {
    case PRIM_BOX: *slot = t3_box_geometry_new(1, 1, 1, 1, 1, 1); break;
    case PRIM_SPHERE: *slot = t3_sphere_geometry_new(0.5f, sphere_ws[lod], sphere_hs[lod]); break;
    case PRIM_PLANE: *slot = t3_plane_geometry_new(1, 1, 1, 1); break;
    case PRIM_CYLINDER: *slot = t3_cylinder_geometry_new(0.5f, 0.5f, 1, cyl_rs[lod], 1, false); break;
    default: break;
    }
  }
  return *slot;
}

/* how far a level's surface strays from the round shape: the chord error of
 * its segments (unit shapes: radius 0.5) */
static float prim_lod_error(int kind, int lod) {
  if (lod <= 0) return 0;
  int n = kind == PRIM_SPHERE ? CW_MIN(sphere_ws[lod], 2 * sphere_hs[lod]) : kind == PRIM_CYLINDER ? cyl_rs[lod] : 0;
  return n ? 0.5f * (1.0f - cosf(CW_PI / (float)n)) : 0;
}

static void mesh_init(cw_node n, void *data) {
  (void)n;
  mesh3d *m = data;
  m->primitive = PRIM_BOX;
  m->size = (t3_vec3){ 1, 1, 1 };
  m->color = (t3_color){ 0.8f, 0.8f, 0.8f };
  m->roughness = 1;
  m->ior = 1.5f;
  m->specular_intensity = 1;
  m->sheen_roughness = 1;
  m->iridescence_ior = 1.3f;
  m->iridescence_thickness = 400;
  m->attenuation_color = (t3_color){ 1, 1, 1 };
  m->built_primitive = -1;
  m->vis.lod_bias = 1;
  m->vis.occlusion_cull = true;
  m->vis.impostor_distance = 50;
  m->vis.impostor_fade = 5;
  m->lightmap_scale = 1;
  m->toon_bands = 3;
  m->opacity = 1;
  m->ghost_built = 1;
}

/* ── opacity on a mesh resource or a procedural mesh: each material it draws with is swapped for a clone of the node's
 * own, transparent with the source's opacity times the node's; back to the sources at 1 (a primitive's opacity is part
 * of its look instead, so ghosts with the same look share a material). ── */
typedef struct ghost_rec { t3_mesh *mesh; int slot; t3_material *src, *clone; } ghost_rec;

/* the sources back where clones are, every reference dropped */
static void ghost_restore(mesh3d *m) {
  for (int i = 0; i < m->ghost_n; i++) {
    ghost_rec *g = &m->ghost[i];
    if (m->ghost_obj && g->slot < g->mesh->material_count && g->mesh->materials[g->slot] == g->clone) {
      t3_retain(g->src);
      t3_release(g->mesh->materials[g->slot]);
      g->mesh->materials[g->slot] = g->src;
    }
    t3_release(g->src);
    t3_release(g->clone);
    t3_release(g->mesh);
  }
  m->ghost_n = 0;
  m->ghost_obj = NULL;
  m->ghost_built = 1;
}

typedef struct { mesh3d *m; float opacity; } ghost_ctx;
static void ghost_visit(t3_object *o, void *u) {
  ghost_ctx *c = u;
  if (o->type != T3_MESH && o->type != T3_SKINNED_MESH && o->type != T3_INSTANCED_MESH) return;
  t3_mesh *me = (t3_mesh *)o;
  mesh3d *m = c->m;
  for (int k = 0; k < me->material_count; k++) {
    t3_material *cur = me->materials[k];
    if (!cur) continue;
    ghost_rec *g = NULL;
    for (int i = 0; i < m->ghost_n && !g; i++)
      if (m->ghost[i].mesh == me && m->ghost[i].slot == k) g = &m->ghost[i];
    if (g && cur != g->clone) { /* the slot was given another material since: that one is the source now */
      t3_release(g->src);
      t3_release(g->clone);
      g->src = t3_retain(cur);
      g->clone = NULL;
    }
    if (!g) {
      if (m->ghost_n == m->ghost_cap) {
        m->ghost_cap = m->ghost_cap ? m->ghost_cap * 2 : 8;
        m->ghost = cw_realloc(m->ghost, (size_t)m->ghost_cap * sizeof *m->ghost, CW_MEM_RENDER);
      }
      g = &m->ghost[m->ghost_n++];
      *g = (ghost_rec){ t3_retain(me), k, t3_retain(cur), NULL };
    }
    if (!g->clone) {
      g->clone = t3_material_clone(g->src);
      t3_release(me->materials[k]);
      me->materials[k] = t3_retain(g->clone);
    }
    /* Preserve source blending when only the shadow changes. */
    cw__material_follow(g->clone, g->src, &(cw__material_override){
      .opacity = c->opacity, .transparent = c->opacity < 1, .shadow_dither = m->shadow_dither
    });
  }
}

/* the drawn object's materials as the node's opacity says */
static void ghost_sync(mesh3d *m, t3_object *obj) {
  if ((m->opacity >= 1 && !m->shadow_dither) || !obj) {
    if (m->ghost_n) ghost_restore(m);
    return;
  }
  if (m->ghost_obj != obj) {
    if (m->ghost_n) ghost_restore(m);
    m->ghost_obj = obj;
  }
  ghost_ctx c = { m, CW_CLAMP(m->opacity, 0.0f, 1.0f) };
  t3_object_traverse(obj, ghost_visit, &c);
  m->ghost_built = m->opacity;
}

/* A mesh resource by UID: a glTF scene (instanced: geometry, materials and
 * textures shared with every other user) or one primitive of one
 * ("file.glb#mesh/0/0", drawn with its glTF material). Rebuilt when the UID
 * changes or the resource reloads. */
static bool mesh_res_rebuild(cw_node n, mesh3d *m) {
  if (!m->mesh) {
    if (m->res_obj) { t3_object_remove(cw_node3d_object(n), m->res_obj); m->res_obj = NULL; }
    cw_res_release(m->res);
    m->res = (cw_res){ 0 };
    m->built_mesh = 0;
    return false;
  }
  if (m->built_mesh == m->mesh && m->built_version == cw_res_version(m->res)) {
    /* shading or toon_bands changed: the instance's materials are made again from the resource's */
    if (m->res_obj && (m->built_shading != m->shading || m->built_bands != m->toon_bands)) {
      if (m->ghost_n) ghost_restore(m); /* the sources back first: the toon swap works on them (opacity clones again after) */
      cw_toon_restore_tree(m->res_obj);
      if (m->shading == SHADING_TOON) cw_toon_apply_tree(m->res_obj, m->toon_bands);
      m->built_shading = m->shading;
      m->built_bands = m->toon_bands;
    }
    return true;
  }
  if (m->built_mesh != m->mesh) {
    cw_res_release(m->res);
    m->res = cw_res_load_uid(m->mesh, 0);
    m->built_mesh = m->mesh;
  }
  m->built_version = cw_res_version(m->res);
  t3_object *group = cw_node3d_object(n);
  if (m->res_obj) { t3_object_remove(group, m->res_obj); m->res_obj = NULL; }
  if (m->t3) { t3_object_remove(group, m->t3); m->t3 = NULL; m->built_primitive = -1; }
  t3_object *o = NULL;
  const cw_mesh *cm = cw_res_mesh(m->res);
  m->lod = 0;
  if (cm) o = (t3_object *)t3_mesh_new(cm->lod[0], cm->material);
  else if (cw_res_gltf(m->res)) o = cw_gltf_instantiate(m->res);
  else if (cw_res_get_state(m->res) != CW_RES_STATE_LOADING)
    cw_warn("MeshInstance3D: resource %016llx is not a mesh or glTF scene", (unsigned long long)m->mesh);
  if (o) {
    if (m->shading == SHADING_TOON) cw_toon_apply_tree(o, m->toon_bands);
    m->built_shading = m->shading;
    m->built_bands = m->toon_bands;
    t3_object_add(group, o);
    t3_release(o);
    m->res_obj = o;
  }
  return true;
}

/* the mesh object's own transform: the unit primitive scaled to `size` (a
 * plane lies in XZ facing +Y) */
static void prim_transform(mesh3d *m) {
  t3_mesh *t = m->t3;
  switch (m->primitive) {
  case PRIM_BOX: t->base.scale = m->size; break;
  case PRIM_SPHERE: t->base.scale = (t3_vec3){ m->size.x, m->size.x, m->size.x }; break;
  case PRIM_PLANE: t->base.scale = (t3_vec3){ m->size.x, m->size.z, 1 }; break;
  case PRIM_CYLINDER: t->base.scale = (t3_vec3){ m->size.x, m->size.y, m->size.x }; break;
  default: break;
  }
}

static bool mesh_physical(const mesh3d *m);

/* the material a primitive draws with, from its properties: a
 * MeshPhysicalMaterial as soon as one of the physical lobes is in use */
static mesh_look look_of(const mesh3d *m) {
  mesh_look k;
  memset(&k, 0, sizeof k); /* padding too: looks compare with memcmp */
  k.toon = m->shading == SHADING_TOON;
  k.bands = k.toon ? (m->toon_bands < 2 ? 0 : CW_MIN(m->toon_bands, CW_TOON_MAX_BANDS)) : 0;
  k.physical = !k.toon && mesh_physical(m);
  k.color = m->color;
  k.emissive = m->emissive;
  k.shadow_dither = m->shadow_dither;
  k.opacity = m->opacity < 1 ? CW_MAX(m->opacity, 0.0f) : 1.0f;
  if (k.toon) return k; /* a toon surface has no roughness, metalness or lobes */
  k.metalness = m->metalness;
  k.roughness = m->roughness;
  if (k.physical) {
    k.ior = m->ior;
    k.specular_intensity = m->specular_intensity;
    k.clearcoat = m->clearcoat;
    k.clearcoat_roughness = m->clearcoat_roughness;
    k.sheen = m->sheen;
    k.sheen_roughness = m->sheen_roughness;
    k.sheen_color = m->sheen_color;
    k.iridescence = m->iridescence;
    k.iridescence_ior = m->iridescence_ior;
    k.iridescence_thickness = m->iridescence_thickness;
    k.anisotropy = m->anisotropy;
    k.anisotropy_rotation = m->anisotropy_rotation;
    k.transmission = m->transmission;
    k.thickness = m->thickness;
    k.attenuation_distance = m->attenuation_distance;
    k.attenuation_color = m->attenuation_color;
    k.diffuse_roughness = m->diffuse_roughness;
  }
  return k;
}

static void look_apply(t3_material *t, const mesh_look *k) {
  t->color = k->color;
  t->shadow_dither = k->shadow_dither;
  t->opacity = k->opacity;
  if (t->transparent != (k->opacity < 1)) t->transparent = k->opacity < 1, t->version++; /* a program state of its own ("trans") */
  if (t->type == T3_MESH_TOON_MATERIAL) {
    t->emissive = k->emissive;
    return;
  }
  t->metalness = k->metalness;
  t->roughness = k->roughness;
  t->emissive = k->emissive;
  /* a SubViewport's picture: the emissive map of a screen that glows by itself (emissive white unless the node
   * sets a tint or a brightness), or the colour map of a surface the scene's lights shade */
  t3_texture *em = k->vp_tex && k->vp_slot == 0 ? k->vp_tex : NULL, *cm = k->vp_tex && k->vp_slot == 1 ? k->vp_tex : NULL;
  if (t->emissive_map != em) t3_material_set_texture(t, T3_EMISSIVE_MAP, em);
  if (t->map != cm) t3_material_set_texture(t, T3_MAP, cm);
  if (em && k->emissive.r == 0 && k->emissive.g == 0 && k->emissive.b == 0) t->emissive = (t3_color){ 1, 1, 1 };
  if (t->type == T3_MESH_PHYSICAL_MATERIAL) {
    t->ior = k->ior;
    t->specular_intensity = k->specular_intensity;
    t->clearcoat = k->clearcoat;
    t->clearcoat_roughness = k->clearcoat_roughness;
    t->sheen = k->sheen;
    t->sheen_roughness = k->sheen_roughness;
    t->sheen_color = k->sheen_color;
    t->iridescence = k->iridescence;
    t->iridescence_ior = k->iridescence_ior;
    t->iridescence_thickness_range[1] = k->iridescence_thickness;
    t->anisotropy = k->anisotropy;
    t->anisotropy_rotation = k->anisotropy_rotation;
    if ((t->transmission > 0) != (k->transmission > 0)) t->version++;
    t->transmission = k->transmission;
    t->thickness = k->thickness;
    t->attenuation_distance = k->attenuation_distance;
    /* The shader takes log(color). Avoid infinity times zero on a thin pane. */
    t->attenuation_color = (t3_color){ CW_CLAMP(k->attenuation_color.r, 1e-6f, 1),
                                       CW_CLAMP(k->attenuation_color.g, 1e-6f, 1),
                                       CW_CLAMP(k->attenuation_color.b, 1e-6f, 1) };
    t->diffuse_roughness = k->diffuse_roughness;
  }
}

static t3_material *look_new(const mesh_look *k) {
  t3_material *t = k->toon ? cw_toon_material(NULL, k->bands)
                   : k->physical ? t3_mesh_physical_material_new(0xffffff) : t3_mesh_standard_material_new(0xffffff);
  look_apply(t, k);
  return t;
}

/* A new reference to the tree's material for look k: every primitive in the
 * tree with the same look draws with one material (one batch, one material
 * upload). Materials no mesh uses any more (only the cache holds them) go
 * when a new look is added. Outside a tree, a material of its own. */
static t3_material *look_material(cw_tree *t, const mesh_look *k) {
  if (!t) return look_new(k);
  render3d_state *s = state(t);
  for (int i = 0; i < s->look_count; i++)
    if (!memcmp(&s->looks[i].look, k, sizeof *k)) return t3_retain(s->looks[i].mat);
  for (int i = 0; i < s->look_count;)
    if (s->looks[i].mat->_refs == 1) {
      t3_release(s->looks[i].mat);
      s->looks[i] = s->looks[--s->look_count];
    } else {
      i++;
    }
  if (s->look_count == s->look_cap) {
    s->look_cap = s->look_cap ? s->look_cap * 2 : 16;
    s->looks = cw_realloc(s->looks, (size_t)s->look_cap * sizeof *s->looks, CW_MEM_RENDER);
  }
  struct look_mat *e = &s->looks[s->look_count++];
  e->look = *k;
  e->mat = look_new(k);
  return t3_retain(e->mat);
}

bool cw__surface_follows(const t3_material *clone, const t3_material *source);
/* point the mesh at the material for its current look (a property changed) */
static void mesh_set_look(cw_node n, mesh3d *m, const mesh_look *k) {
  t3_material *nm = look_material(cw_node_tree(n), k);
  if (m->t3 && m->t3->material_count &&
      (m->t3->materials[0] == m->mat || cw__surface_follows(m->t3->materials[0], m->mat))) {
    t3_retain(nm);
    t3_release(m->t3->materials[0]);
    m->t3->materials[0] = nm;
  }
  if (m->mat) t3_release(m->mat);
  m->mat = nm;
  m->look = *k;
}

t3_texture *cw__subviewport_t3_by_ref(const char *ref, cw_node user, float radius); /* src/render/subviewport.c */

/* look_of plus what needs the node: the viewport texture its property names (and that this mesh shows it) */
static mesh_look look_of_node(cw_node n, const mesh3d *m) {
  mesh_look k = look_of(m);
  if (m->viewport_texture && m->viewport_texture[0]) {
    float r = 0.5f * sqrtf(m->size.x * m->size.x + m->size.y * m->size.y + m->size.z * m->size.z);
    k.vp_tex = cw__subviewport_t3_by_ref(m->viewport_texture, n, r);
    k.vp_slot = k.vp_tex ? m->viewport_slot : 0;
  }
  return k;
}

static void mesh_rebuild(cw_node n, mesh3d *m) {
  if (m->procedural) return;
  if (mesh_res_rebuild(n, m)) return;
  if (m->built_primitive != m->primitive) {
    m->built_primitive = m->primitive;
    m->lod = 0;
    t3_geometry *g = prim_geometry(cw_node_tree(n), m->primitive, 0);
    if (!m->mat) {
      mesh_look k = look_of_node(n, m);
      mesh_set_look(n, m, &k);
    }
    t3_object *group = cw_node3d_object(n);
    if (m->t3) {
      t3_object_remove(group, m->t3);
      m->t3 = NULL;
    }
    if (!g) return;
    t3_mesh *mesh = t3_mesh_new(g, m->mat);
    if (m->primitive == PRIM_PLANE) t3_object_set_rotation(mesh, -CW_PI / 2, 0, 0); /* lies in XZ, faces +Y */
    /* the mesh is a child of the node's group, so the plane's own rotation and
     * the node's transform compose */
    t3_object_add(group, mesh);
    t3_release(mesh);
    m->t3 = mesh;
  }
  if (m->t3) prim_transform(m);
}

static bool mesh_physical(const mesh3d *m) {
  return m->transmission > 0 || m->clearcoat > 0 || m->sheen > 0 || m->iridescence > 0 || m->anisotropy > 0 || m->diffuse_roughness > 0 || m->ior != 1.5f ||
         m->specular_intensity != 1;
}

/* a static batch draws it (cartwheel/static_batch.h); a mesh with a lightmap of its own keeps its own draw */
static void mesh_batch(cw_node n, mesh3d *m) {
  if (m->batch && !m->plod && !m->lm_mat && !m->lightmapped && m->opacity >= 1) { /* a see-through mesh draws on its own, sorted */
    t3_object *drawn = m->res_obj ? m->res_obj : m->t3 ? &m->t3->base : NULL;
    bool cast = m->procedural && m->t3 ? m->t3->base.cast_shadow : m->cast_shadow;
    bool receive = m->procedural && m->t3 ? m->t3->base.receive_shadow : m->receive_shadow;
    cw__sbatch_sync(cw_node_tree(n), &m->batch_rec, drawn, cast, receive);
  } else if (m->batch_rec) {
    cw__sbatch_remove(&m->batch_rec);
  }
}

static void mesh_pre_render(cw_node n, void *data, double alpha) {
  (void)alpha;
  mesh3d *m = data;
  if (m->procedural) {
    if (m->plod) cw__plod_sync(m->plod);
    if (m->opacity < 1 || m->shadow_dither || m->ghost_n) ghost_sync(m, m->plod ? m->plod->root : m->t3 ? &m->t3->base : NULL);
    mesh_batch(n, m);
    return;
  }
  mesh_rebuild(n, m);
  if (m->opacity < 1 || m->shadow_dither || m->ghost_n) ghost_sync(m, m->res_obj);
  if (m->mat) {
    mesh_look k = look_of_node(n, m);
    /* a lightmapped primitive draws with a material of its own (it carries
     * the mesh's lightmap): the properties go straight to it */
    if (m->lm_mat && !m->res_obj && m->t3 && m->t3->material_count && m->t3->materials[0] == m->lm_mat) {
      look_apply(m->lm_mat, &k);
    } else if (memcmp(&k, &m->look, sizeof k)) {
      mesh_set_look(n, m, &k);
    }
  }
  if (m->t3) {
    m->t3->base.cast_shadow = m->cast_shadow;
    m->t3->base.receive_shadow = m->receive_shadow;
  }
  mesh_batch(n, m);
}

static void mesh_destroy(cw_node n, void *data) {
  (void)n;
  mesh3d *m = data;
  cw__sbatch_remove(&m->batch_rec);
  ghost_restore(m);
  if (m->plod) { cw__plod_free(m->plod); m->plod = NULL; } /* (the node's object, and the chunks with it, go with the node) */
  cw_free(m->ghost);
  m->ghost = NULL;
  m->ghost_cap = 0;
  if (m->mat) t3_release(m->mat);
  m->mat = NULL;
  if (m->lm_mat) t3_release(m->lm_mat);
  m->lm_mat = NULL;
  if (m->lm_src) t3_release(m->lm_src);
  m->lm_src = NULL;
  cw_res_release(m->res);
  m->res = (cw_res){ 0 };
}

static const cw_prop mesh_props[] = {
  { .name = "primitive", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, primitive),
    .size = sizeof(int), .enum_names = prim_names, .doc = "Built-in shape when no mesh resource is set." },
  CW_PROP_FIELD(mesh3d, size, CW_T_VEC3, CW_PROP_DEFAULT, "Primitive size (sphere/cylinder: x = diameter)."),
  CW_PROP_FIELD(mesh3d, color, CW_T_COLOR, CW_PROP_DEFAULT, "Albedo (linear)."),
  CW_PROP_FIELD_RANGE(mesh3d, metalness, CW_T_FLOAT, 0, 1, "PBR metalness."),
  CW_PROP_FIELD_RANGE(mesh3d, roughness, CW_T_FLOAT, 0, 1, "PBR roughness."),
  CW_PROP_FIELD_RANGE(mesh3d, clearcoat, CW_T_FLOAT, 0, 1, "Physical: a clear lacquer layer over the surface (0 = none)."),
  CW_PROP_FIELD_RANGE(mesh3d, clearcoat_roughness, CW_T_FLOAT, 0, 1, "Physical: roughness of the clearcoat layer."),
  CW_PROP_FIELD_RANGE(mesh3d, sheen, CW_T_FLOAT, 0, 1, "Physical: a soft velvet / fabric / fur sheen (0 = none)."),
  CW_PROP_FIELD(mesh3d, sheen_color, CW_T_COLOR, CW_PROP_DEFAULT, "Physical: the sheen's colour (linear)."),
  CW_PROP_FIELD_RANGE(mesh3d, sheen_roughness, CW_T_FLOAT, 0, 1, "Physical: roughness of the sheen."),
  CW_PROP_FIELD_RANGE(mesh3d, iridescence, CW_T_FLOAT, 0, 1, "Physical: thin-film iridescence, soap bubble / beetle shell (0 = none)."),
  CW_PROP_FIELD_RANGE(mesh3d, iridescence_ior, CW_T_FLOAT, 1, 2.333, "Physical: index of refraction of the iridescent film."),
  CW_PROP_FIELD_RANGE(mesh3d, ior, CW_T_FLOAT, 1, 2.333, "Physical: index of refraction (1.5 = glass-like dielectric)."),
  CW_PROP_FIELD_RANGE(mesh3d, specular_intensity, CW_T_FLOAT, 0, 1, "Physical: strength of the dielectric specular reflection."),
  CW_PROP_FIELD_RANGE(mesh3d, iridescence_thickness, CW_T_FLOAT, 0, 10000, "Physical: thin-film thickness in nanometres. Requires iridescence above zero."),
  CW_PROP_FIELD_RANGE(mesh3d, transmission, CW_T_FLOAT, 0, 1, "Physical: fraction of light transmitted through glass. Keep opacity at one."),
  CW_PROP_FIELD_RANGE(mesh3d, thickness, CW_T_FLOAT, 0, 1e6, "Physical: local volume thickness before object scaling. Zero is a thin sheet."),
  CW_PROP_FIELD_RANGE(mesh3d, attenuation_distance, CW_T_FLOAT, 0, 1e6, "Physical: world distance at which transmitted white light reaches attenuation_color. Zero disables absorption."),
  CW_PROP_FIELD(mesh3d, attenuation_color, CW_T_COLOR, CW_PROP_DEFAULT, "Physical: linear transmittance per RGB channel at attenuation_distance."),
  CW_PROP_FIELD(mesh3d, anisotropy_rotation, CW_T_FLOAT, CW_PROP_DEFAULT, "Physical: angle of the anisotropic highlight in radians."),
  CW_PROP_FIELD_RANGE(mesh3d, anisotropy, CW_T_FLOAT, 0, 1, "Physical: stretched highlights, brushed metal (0 = none)."),
  CW_PROP_FIELD_RANGE(mesh3d, diffuse_roughness, CW_T_FLOAT, 0, 1, "Physical: rough diffuse, dusty or chalky surfaces that look flat at grazing angles (0 = smooth, plastic-like)."),
  CW_PROP_FIELD(mesh3d, emissive, CW_T_COLOR, CW_PROP_DEFAULT, "Emitted light colour."),
  CW_PROP_FIELD_RANGE(mesh3d, opacity, CW_T_FLOAT, 0, 1, "1 opaque; below 1 see-through (a ghost preview of a move): the material turns transparent at this opacity, one program state per material state drawn so (\"+trans\"). A mesh resource's or a procedural mesh's materials are cloned for the node, times their own opacity; primitives with the same look share one. Leaves static batches; set cast_shadow false for no shadow."),
  { .name = "shading", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, shading), .size = sizeof(int),
    .enum_names = shading_names,
    .doc = "STANDARD: physically based. TOON: flat tones with hard edges between them (three.js MeshToonMaterial); the primitive, "
           "or every material of the mesh resource, keeps its colour, maps and emissive and loses roughness, metalness and reflections." },
  CW_PROP_FIELD_RANGE(mesh3d, toon_bands, CW_T_INT, 0, 16, "TOON: tones of the light ramp, 2 to 16 (below 2: two soft-edged tones, 0.7 and 1 of the light)."),
  CW_PROP_FIELD(mesh3d, viewport_texture, CW_T_STRING, CW_PROP_DEFAULT, "A SubViewport's picture on the primitive (\"viewport://Name\" or Name; cartwheel/subviewport.h)."),
  { .name = "viewport_slot", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, viewport_slot), .size = sizeof(int),
    .enum_names = vp_slot_names,
    .doc = "Where viewport_texture goes: EMISSIVE, a screen that glows by itself (times `emissive`, white when that is black), or COLOR, the surface colour the scene's lights shade." },
  CW_PROP_FIELD(mesh3d, shadow_dither, CW_T_BOOL, CW_PROP_DEFAULT,
                "Use opacity and texture masks for fractional shadow coverage. Requires cast_shadow."),
  CW_PROP_FIELD(mesh3d, cast_shadow, CW_T_BOOL, CW_PROP_DEFAULT, "Casts shadows."),
  CW_PROP_FIELD(mesh3d, receive_shadow, CW_T_BOOL, CW_PROP_DEFAULT, "Receives shadows."),
  CW_PROP_FIELD(mesh3d, mesh, CW_T_RES, CW_PROP_DEFAULT, "Mesh resource (overrides the primitive)."),
  CW_PROP_FIELD(mesh3d, batch, CW_T_BOOL, CW_PROP_DEFAULT,
                "Draw through the tree's static batches: every batched mesh sharing a material is one three.js BatchedMesh, and props in view that follow each other in it are one draw, whatever their geometry (cartwheel/static_batch.h). For props that stay put. Still frustum culled one by one; gives up LOD, occlusion culling, impostors and visibility_range."),
  { .name = "static", .type = CW_T_BOOL, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, vis.is_static),
    .size = sizeof(bool), .doc = "Does not move: joins the visibility BVH (visibility.h)." },
  { .name = "lod_bias", .type = CW_T_FLOAT, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, vis.lod_bias),
    .size = sizeof(float), .min = 0.01, .max = 100, .doc = "Scales the LOD error budget (2 = coarser sooner)." },
  { .name = "visibility_range", .type = CW_T_FLOAT, .flags = CW_PROP_DEFAULT,
    .offset = offsetof(mesh3d, vis.visibility_range), .size = sizeof(float), .min = 0, .max = 1e9,
    .doc = "Hidden beyond this camera distance (0 = no limit)." },
  { .name = "occlusion_cull", .type = CW_T_BOOL, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, vis.occlusion_cull),
    .size = sizeof(bool), .doc = "May be hidden by GPU occlusion queries." },
  { .name = "impostor", .type = CW_T_BOOL, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, vis.impostor),
    .size = sizeof(bool), .doc = "Beyond impostor_distance, draw an octahedral impostor instead of the mesh." },
  { .name = "impostor_distance", .type = CW_T_FLOAT, .flags = CW_PROP_DEFAULT,
    .offset = offsetof(mesh3d, vis.impostor_distance), .size = sizeof(float), .min = 0, .max = 1e9,
    .doc = "Camera distance where the impostor is fully in." },
  { .name = "impostor_fade", .type = CW_T_FLOAT, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, vis.impostor_fade),
    .size = sizeof(float), .min = 0, .max = 1e9, .doc = "Distance over which the impostor fades in over the mesh." },
  { .name = "lod", .type = CW_T_INT, .flags = CW_PROP_EDITOR | CW_PROP_READONLY, .offset = offsetof(mesh3d, vis.lod),
    .size = sizeof(int), .doc = "Level drawn last frame (-1 culled, 100 impostor; needs a VisibilityManager)." },
  { .name = "gi_mode", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, gi_mode), .size = sizeof(int),
    .enum_names = gi_names,
    .doc = "STATIC: baked geometry (a lightmap of its own; occludes and bounces light in the bake). DYNAMIC: lit by the "
           "baked probe grid (cartwheel/lightmap.h)." },
  CW_PROP_FIELD_RANGE(mesh3d, lightmap_scale, CW_T_FLOAT, 0.01, 100, "Multiplier of LightmapGI.texel_density for this mesh."),
  { .name = "lightmap_uv", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(mesh3d, lightmap_uv), .size = sizeof(int),
    .enum_names = lmuv_names,
    .doc = "GENERATED: the bake lays out charts of its own (uv1). UV0: the lightmap is laid out on the mesh's own uv0, which "
           "must cover [0, 1] without overlapping (a ground plane, a terrain): three.c's programs read the lightmap through "
           "uv0, so this is the layout that lines up today (cartwheel/lightmap.h)." },
  CW_PROP_END,
};

static cw_node_type mesh3d_type = {
  .name = "MeshInstance3D", .parent = "Node3D", .data_size = sizeof(mesh3d), .props = mesh_props,
  .doc = "Draws a mesh: a built-in primitive or a mesh resource.",
  .init = mesh_init, .destroy = mesh_destroy, .pre_render = mesh_pre_render,
};

const cw_node_type *cw__mesh3d_type(void) { return mesh3d_t; }

/* procedural LOD off: the chunks out of the node; restore = the source mesh drawn again in their place */
static void plod_drop(cw_node n, mesh3d *m, bool restore) {
  if (!m->plod) return;
  if (m->ghost_n) ghost_restore(m); /* the clones were the chunks' */
  t3_object *group = cw_node3d_object(n);
  t3_object_remove(group, m->plod->root);
  if (restore && m->plod->src) t3_object_add(group, m->plod->src);
  cw__plod_free(m->plod);
  m->plod = NULL;
}

bool cw_mesh3d_set_procedural(cw_node n, t3_mesh *mesh) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m) return false;
  if (m->procedural && m->t3 == mesh) return true;
  if (mesh && mesh->base.parent) return false;
  t3_object *group = cw_node3d_object(n);
  plod_drop(n, m, true); /* the source back in its place first */
  if (m->t3) { t3_object_remove(group, m->t3); m->t3 = NULL; }
  if (m->res_obj) { t3_object_remove(group, m->res_obj); m->res_obj = NULL; }
  cw_res_release(m->res); m->res = (cw_res){0};
  /* The previous geometry's bake does not belong to its replacement.
   * Release the node's private material reference and restore normal LOD
   * selection when the caller later clears the procedural mesh. */
  if (m->lm_mat) t3_release(m->lm_mat);
  m->lm_mat = NULL;
  if (m->lm_src) t3_release(m->lm_src);
  m->lm_src = NULL;
  m->lightmapped = false;
  m->built_mesh = 0; m->built_version = 0;
  m->built_primitive = -1; m->lod = 0;
  m->procedural = mesh != NULL;
  if (m->ghost_n) ghost_restore(m); /* the clones belonged to the old object */
  if (mesh) { t3_object_add(group, mesh); m->t3 = mesh; }
  return true;
}


static uint64_t mix_key(uint64_t h, uint64_t v) {
  h ^= v + 0x9E3779B97F4A7C15ull + (h << 6) + (h >> 2);
  return h * 0xBF58476D1CE4E5B9ull;
}
static uint64_t float_bits(float f) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return u;
}

int cw__mesh3d_draw_lod(cw_node n, const t3_mesh *mesh) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (m && !m->batch_rec) {
    if (m->plod) {
      for (int i = 0; i < m->plod->count; i++)
        if (m->plod->chunks[i].mesh == mesh) return m->plod->chunks[i].lod;
    } else if (!m->procedural && (m->t3 == mesh || (m->res_obj == &mesh->base && cw_res_mesh(m->res)))) {
      return m->lod;
    }
  }
  return cw__gltf_geometry_lod(mesh->geometry);
}

bool cw__mesh3d_info(cw_node n, cw__mesh_info *out) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m) return false;
  if (m->batch_rec) return false; /* a static batch draws it: no LOD, occlusion or impostor of its own */
  if (!cw_node_visible_in_tree(n)) return false; /* hidden by itself or an ancestor: no culling, query or impostor */
  mesh_rebuild(n, m);
  memset(out, 0, sizeof *out);
  out->vis = &m->vis;
  out->cast_shadow = m->cast_shadow;
  uint64_t k = 1469598103934665603ull;
  if (m->procedural && m->t3) {
    /* Cached mission scenery is parented into raw three.c groups. Do not
     * classify or report a procedural cell whose authored ancestors hide it. */
    t3_object *drawn = m->plod ? m->plod->root : &m->t3->base;
    for (t3_object *p = drawn->parent; p; p = p->parent) if (!p->visible) return false;
    out->obj = drawn;
    out->cast_shadow = m->t3->base.cast_shadow;
    out->kind = CW__MESH_PRIMITIVE;
    out->lod_levels = 1;
    out->look_key = m->t3->base.id;
    return true;
  }
  if (m->res_obj) {
    out->obj = m->res_obj;
    const cw_mesh *cm = cw_res_mesh(m->res);
    const cw_gltf *gl = cw_res_gltf(m->res);
    out->kind = cm ? CW__MESH_RESOURCE : CW__MESH_GLTF;
    out->lod_levels = m->lightmapped ? 1 : cm ? CW_MAX(cm->lod_count, 1) : gl ? CW_MAX(gl->lod_levels, 1) : 1;
    k = mix_key(k, m->mesh);
    k = mix_key(k, 7);
    if (m->opacity < 1) k = mix_key(k, float_bits(m->opacity));
    if (m->shading) k = mix_key(k, (uint64_t)(m->shading * 32 + m->toon_bands));
  } else if (m->t3) {
    out->obj = &m->t3->base;
    out->kind = CW__MESH_PRIMITIVE;
    out->lod_levels = m->lightmapped ? 1 : prim_lod_count(m->primitive);
    k = mix_key(k, (uint64_t)m->primitive);
    k = mix_key(k, float_bits(m->color.r));
    k = mix_key(k, float_bits(m->color.g));
    k = mix_key(k, float_bits(m->color.b));
    k = mix_key(k, float_bits(m->metalness));
    k = mix_key(k, float_bits(m->roughness));
    k = mix_key(k, float_bits(m->clearcoat));
    k = mix_key(k, float_bits(m->sheen));
    k = mix_key(k, float_bits(m->diffuse_roughness));
    k = mix_key(k, float_bits(m->iridescence));
    k = mix_key(k, float_bits(m->iridescence_ior));
    k = mix_key(k, float_bits(m->iridescence_thickness));
    k = mix_key(k, float_bits(m->anisotropy));
    k = mix_key(k, float_bits(m->anisotropy_rotation));
    k = mix_key(k, float_bits(m->ior));
    k = mix_key(k, float_bits(m->transmission));
    k = mix_key(k, float_bits(m->thickness));
    k = mix_key(k, float_bits(m->attenuation_distance));
    k = mix_key(k, float_bits(m->attenuation_color.r));
    k = mix_key(k, float_bits(m->attenuation_color.g));
    k = mix_key(k, float_bits(m->attenuation_color.b));
    k = mix_key(k, float_bits(m->emissive.r));
    k = mix_key(k, float_bits(m->emissive.g));
    k = mix_key(k, float_bits(m->emissive.b));
    if (m->opacity < 1) k = mix_key(k, float_bits(m->opacity));
    if (m->shading) k = mix_key(k, (uint64_t)(m->shading * 32 + m->toon_bands));
  }
  if (m->shadow_dither) k = mix_key(k, 0xd174u);
  out->look_key = k;
  return true;
}

float cw__mesh3d_lod_error(cw_node n, int level) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m || m->procedural || level <= 0) return 0;
  if (m->res_obj) {
    const cw_mesh *cm = cw_res_mesh(m->res);
    if (!cm || level >= cm->lod_count) return 0;
    return cm->lod_error[level] * cm->extent;
  }
  return prim_lod_error(m->primitive, level);
}

void cw__mesh3d_set_lod(cw_node n, int level) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m || m->procedural || m->lightmapped) return;
  if (m->res_obj) {
    const cw_mesh *cm = cw_res_mesh(m->res);
    if (cm && m->res_obj->type == T3_MESH) {
      level = CW_CLAMP(level, 0, CW_MAX(cm->lod_count, 1) - 1);
      if (level == m->lod || !cm->lod[level]) return;
      t3_mesh *t = (t3_mesh *)m->res_obj;
      t3_retain(cm->lod[level]);
      t3_release(t->geometry);
      t->geometry = cm->lod[level];
      m->lod = level;
    } else if (cw_res_gltf(m->res)) {
      cw_gltf_instance_set_lod(m->res_obj, level);
      m->lod = level;
    }
    return;
  }
  if (!m->t3) return;
  level = CW_CLAMP(level, 0, prim_lod_count(m->primitive) - 1);
  if (level == m->lod) return;
  t3_geometry *g = prim_geometry(cw_node_tree(n), m->primitive, level);
  t3_retain(g);
  t3_release(m->t3->geometry);
  m->t3->geometry = g;
  m->lod = level;
}

/* ── procedural LOD (cw_mesh3d_set_procedural_lod; the chunks: procedural_lod.c) ── */

static void structure_changed(cw_node n) {
  cw_tree *t = cw_node_tree(n);
  if (t) t->structure_version++;
}

bool cw_mesh3d_set_procedural_lod(cw_node n, const cw_procedural_lod_desc *desc) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m || !m->procedural || !m->t3) return false;
  if (!desc) {
    if (m->plod) {
      plod_drop(n, m, true);
      structure_changed(n); /* the VisibilityManager's records: one again, not one a chunk */
    }
    return true;
  }
  if (m->batch || m->lm_mat || m->lightmapped || m->gi_mode != 0) return false;
  t3_mesh *src = m->plod ? m->plod->src : m->t3;
  cw__plod *pl = cw__plod_build(src, desc);
  if (!pl) return false;
  if (m->plod) plod_drop(n, m, true);
  if (m->ghost_n) ghost_restore(m);
  t3_object *group = cw_node3d_object(n);
  t3_object_remove(group, src); /* (pl holds it) */
  t3_object_add(group, pl->root);
  m->plod = pl;
  structure_changed(n);
  return true;
}

int cw_mesh3d_procedural_lod_info(cw_node n, cw_procedural_lod_info *out) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  memset(out, 0, sizeof *out);
  if (!m || !m->plod) return 0;
  for (int l = 0; l < 8; l++) out->min_error[l] = l ? 1e30f : 0;
  for (int i = 0; i < m->plod->count; i++) {
    const cw__plod_chunk *c = &m->plod->chunks[i];
    for (int l = 0; l < 8; l++) {
      out->tris[l] += c->tris[l < c->levels ? l : CW_MAX(c->levels - 1, 0)];
      if (l < c->levels) {
        out->min_error[l] = fminf(out->min_error[l], c->error[l]);
        out->max_error[l] = fmaxf(out->max_error[l], c->error[l]);
      }
    }
    out->drawn_tris += c->tris[c->lod];
  }
  for (int l = 0; l < 8; l++)
    if (out->min_error[l] > 1e29f) out->min_error[l] = 0;
  out->chunks = m->plod->count;
  return out->chunks;
}

int cw__mesh3d_chunks(cw_node n) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  return m && m->procedural && m->plod ? m->plod->count : 0;
}

bool cw__mesh3d_chunk_info(cw_node n, int chunk, cw__mesh_info *out) {
  cw__mesh_info whole;
  if (!cw__mesh3d_info(n, &whole)) return false;
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m->plod || chunk < 0 || chunk >= m->plod->count) return false;
  if (!m->plod->root->visible) return false;
  *out = whole;
  out->obj = &m->plod->chunks[chunk].mesh->base;
  out->lod_levels = m->plod->chunks[chunk].levels;
  out->look_key = out->obj->id;
  return true;
}

float cw__mesh3d_chunk_lod_error(cw_node n, int chunk, int level) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m || !m->plod || chunk < 0 || chunk >= m->plod->count) return 0;
  const cw__plod_chunk *c = &m->plod->chunks[chunk];
  return level <= 0 || level >= c->levels ? 0 : c->error[level];
}

void cw__mesh3d_set_chunk_lod(cw_node n, int chunk, int level) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (m && m->plod) cw__plod_set_level(m->plod, chunk, level);
}

void cw__mesh3d_set_shadow_lod(cw_node n, int chunk, int level) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m) return;
  if (chunk >= 0) {
    if (m->plod) cw__plod_set_shadow_level(m->plod, chunk, level);
    return;
  }
  if (m->procedural || m->lightmapped) return;
  t3_mesh *t = NULL;
  t3_geometry *g = NULL;
  if (m->res_obj) {
    const cw_mesh *cm = cw_res_mesh(m->res);
    if (!cm || m->res_obj->type != T3_MESH) return;
    t = (t3_mesh *)m->res_obj;
    if (level >= 0) g = cm->lod[CW_CLAMP(level, 0, CW_MAX(cm->lod_count, 1) - 1)];
  } else {
    if (!m->t3) return;
    t = m->t3;
    if (level >= 0) g = prim_geometry(cw_node_tree(n), m->primitive, level);
  }
  t3_mesh_set_shadow_geometry(t, g);
}

/* ── lights ─────────────────────────────────────────────────────────── */

typedef struct light3d {
  t3_color color;
  float energy, range, decay, angle, penumbra;
  bool shadow;
  int shadow_size;
  float shadow_extent, shadow_far, shadow_bias, shadow_normal_bias, shadow_radius, shadow_intensity;
  t3_light *light;
  int kind; /* 0 directional, 1 omni, 2 spot */
  bool bake;                /* contributes to baked lightmaps (LightmapGI) */
  bool bake_direct;         /* its direct light is baked too (for meshes LightmapGI draws BAKED) */
  bool realtime;            /* lights the scene in real time (false: only the bake has it) */
  int shadow_cascades;      /* directional: 0 = one shadow map (three.c), 1-4 = cascades (r187 CSMShadowNode) */
  float shadow_distance;    /* directional cascades: where the last ends (r187 maxFar; 0 = the camera's far) */
  float shadow_light_slope;
  int cascade_snap, shadow_filter_samples;
  float cascade_depth_snap;
  bool cascade_fade;        /* directional cascades: cross-fade between them (r187 CSMShadowNode.fade) */
  float fog_energy;         /* strength in volumetric fog (src/render/volumetric_fog.c) */
  uint64_t ies_profile;     /* omni / spot: an .ies resource (uid), the light's shape; 0 = none */
  uint64_t ies_built;       /* the uid ies_res was loaded for */
  uint32_t ies_version;
  bool ies_set, ies_warned;
  cw_res ies_res;
} light3d;
static const cw_node_type *light3d_t;

/* The reflected Light3D defaults must match every concrete light. */
static void light_defaults(cw_node n, void *data) {
  (void)n;
  light3d *l = data;
  l->color = (t3_color){ 1, 1, 1 };
  l->energy = 1;
  l->range = 0;
  l->decay = 2;
  l->angle = CW_PI / 4;
  l->penumbra = 0.2f;
  l->shadow_size = 1024;
  l->shadow_filter_samples = 5;
  l->shadow_radius = l->shadow_intensity = 1;
  l->shadow_extent = 5; /* three.js's DirectionalLightShadow camera: -5..5, near 0.5, far 500 */
  l->shadow_far = 500;
  l->bake = true;
  l->realtime = true;
  l->cascade_fade = true;
  l->fog_energy = 1;
}

static void light_common_init(cw_node n, light3d *l, int kind) {
  l->kind = kind;
  l->light = kind == 0 ? t3_directional_light_new(0xffffff, 1)
             : kind == 1 ? t3_point_light_new(0xffffff, 1, 0, 2)
                         : t3_spot_light_new(0xffffff, 1, 0, CW_PI / 4, 0.2f, 2);
  cw_node3d_set_object(n, &l->light->base);
  t3_release(l->light);
}
static void dir_init(cw_node n, void *d) { light_common_init(n, d, 0); }
static void omni_init(cw_node n, void *d) { light_common_init(n, d, 1); }
static void spot_init(cw_node n, void *d) { light_common_init(n, d, 2); }

static void light_enter(cw_node n, void *data) {
  light3d *l = data;
  /* directional and spot lights aim along their -Z: three.js aims at
   * light.target, which sits 1 unit down the light's local -Z here */
  if (!l->light) return;
  if (l->light->target && l->kind != 1) {
    t3_object *tg = l->light->target;
    if (!tg->parent) t3_object_add(&l->light->base, tg);
    tg->position = (t3_vec3){ 0, 0, -1 };
  }
  cw_tree *t = cw_node_tree(n);
  if (t && l->shadow) state(t)->shadows_enabled = true;
}

/* the IES profile (cartwheel/lighting.h): the .ies text resource parsed by three.c's IESLoader into the texture the
 * light carries (light.iesMap). Lights naming the same file share one texture. */
typedef struct ies_cached { uint64_t uid; uint32_t version; t3_texture *tex; } ies_cached;
static CW_ARRAY(ies_cached) ies_cache;
static t3_texture *ies_texture(uint64_t uid, uint32_t version, const cw_blob *b) {
  for (int i = 0; i < ies_cache.count; i++)
    if (ies_cache.data[i].uid == uid && ies_cache.data[i].version == version) return ies_cache.data[i].tex;
  t3_texture *t = t3_ies_texture_parse((const char *)b->data, b->len);
  if (!t) return NULL;
  for (int i = 0; i < ies_cache.count; i++)
    if (ies_cache.data[i].uid == uid) { /* reloaded: the new one takes its place */
      t3_release(ies_cache.data[i].tex);
      ies_cache.data[i] = (ies_cached){ uid, version, t };
      return t;
    }
  cw_array_push(&ies_cache, ((ies_cached){ uid, version, t }));
  return t;
}
static void light_ies(cw_node n, light3d *l) {
  if (l->kind == 0) return;
  if (l->ies_profile != l->ies_built) {
    cw_res_release(l->ies_res);
    l->ies_res = l->ies_profile ? cw_res_load_uid(l->ies_profile, 0) : (cw_res){ 0 };
    l->ies_built = l->ies_profile;
    l->ies_set = false;
    t3_light_set_ies_map(l->light, NULL);
  }
  if (!l->ies_profile) return;
  cw_res_state st = cw_res_get_state(l->ies_res);
  if (st == CW_RES_STATE_READY && (!l->ies_set || l->ies_version != cw_res_version(l->ies_res))) {
    const cw_blob *b = cw_res_blob(l->ies_res);
    t3_texture *t = b ? ies_texture(l->ies_profile, cw_res_version(l->ies_res), b) : NULL;
    if (!t && !l->ies_warned)
      cw_error("%s: ies_profile %016llx is not an IES photometric file (it needs a TILT line and the angle and candela lists); the light keeps its plain shape",
               cw_node_name(n), (unsigned long long)l->ies_profile);
    l->ies_warned |= !t;
    t3_light_set_ies_map(l->light, t);
    l->ies_set = true;
    l->ies_version = cw_res_version(l->ies_res);
  } else if (st == CW_RES_STATE_FAILED && !l->ies_warned) {
    cw_error("%s: ies_profile %016llx did not load (is the .ies file in the pack?)", cw_node_name(n), (unsigned long long)l->ies_profile);
    l->ies_warned = true;
  }
  /* an omni light's profile is drawn by the clustered lights alone (three.js has no IES point light) */
  cw_tree *t = cw_node_tree(n);
  if (l->kind == 1 && l->light->ies_map && t && !(cw__lighting_cluster_kinds(t) & 1) && !l->ies_warned) {
    cw_warn("%s: an OmniLight3D's ies_profile needs clustered lighting (LightingSettings mode = CLUSTERED); it lights as a plain omni light", cw_node_name(n));
    l->ies_warned = true;
  }
}
static void light_destroy(cw_node n, void *data) {
  (void)n;
  light3d *l = data;
  cw_res_release(l->ies_res);
  l->ies_res = (cw_res){ 0 };
}

static void light_pre_render(cw_node n, void *data, double alpha) {
  (void)alpha;
  light3d *l = data;
  if (!l->light) return;
  light_ies(n, l);
  l->light->color = l->color;
  l->light->intensity = l->realtime ? l->energy : 0; /* not real time: dark to three.c and the clusters, the bake still reads energy */
  l->light->distance = l->range;
  l->light->decay = l->decay;
  l->light->angle = l->angle;
  l->light->penumbra = l->penumbra;
  /* Shadows Minimal: the sun only (cartwheel/quality.h) */
#if !CW_CART
  /* CW_TEST_NO_SHADOWS=1: no light casts (the control of tests/quality-grounding.mjs) */
  static int no_shadows = -1;
  if (no_shadows < 0) no_shadows = getenv("CW_TEST_NO_SHADOWS") && atoi(getenv("CW_TEST_NO_SHADOWS")) > 0;
#else
  const int no_shadows = 0;
#endif
  /* hidden by itself or an ancestor: three.c and the clustered lights skip it (they walk the hierarchy); no shadow
   * map, no cascades and no fog light either */
  bool shown = cw_node_visible_in_tree(n);
  l->light->base.cast_shadow = l->shadow && shown && (l->kind == 0 || cw__quality_local_shadows()) && !no_shadows;
  if (l->light->shadow) {
    t3_light_shadow *sh = l->light->shadow;
    sh->map_width = sh->map_height = cw__quality_shadow_size(l->shadow_size); /* cartwheel/quality.h */
    sh->bias = l->shadow_bias;
    sh->normal_bias = l->shadow_normal_bias;
    sh->radius = CW_CLAMP(l->shadow_radius, 0, 8);
    sh->intensity = CW_CLAMP(l->shadow_intensity, 0, 1);
    t3_camera *sc = sh->camera;
    float ext = l->shadow_extent > 0 ? l->shadow_extent : 5, far = l->shadow_far > 0 ? l->shadow_far : 500;
    if (l->kind == 0 && (sc->right != ext || sc->far != far)) {
      sc->left = sc->bottom = -ext;
      sc->right = sc->top = ext;
      sc->far = far;
      t3_camera_update_projection_matrix(sc);
    }
  }
  if (l->shadow && shown && !no_shadows) {
    cw_tree *t = cw_node_tree(n);
    if (t) state(t)->shadows_enabled = true;
    /* a cascaded sun (cartwheel/lighting.h): the lighting pass draws its
     * shadows; the Shadows setting keeps 1 cascade on Minimal, 2 on Low, 3 on Medium, and scales the distance */
    if (t && l->kind == 0 && l->shadow_cascades > 0) {
      /* (each cascade at most 2048: the four share one map twice that wide) */
      cw__csm_cfg cfg = { cw__quality_cascades(CW_CLAMP(l->shadow_cascades, 1, 4)), l->shadow_distance * cw__quality_shadow_distance(),
                          l->cascade_fade, CW_MIN(cw__quality_shadow_size(l->shadow_size), 2048), CW_CLAMP(l->shadow_light_slope, 0, 1),
                          CW_CLAMP(l->cascade_snap, 0, 8), CW_CLAMP(l->cascade_depth_snap, 0, 100),
                          CW_CLAMP(l->shadow_filter_samples, 5, 32) };
      cw__lighting_csm_light(t, l->light, &cfg);
    }
  }
  /* Idle pooled lights (e.g. ExplosionFlash) must leave the finite fog slots
   * available for lights later in tree order. Recheck every frame on reuse. */
  if (shown && l->fog_energy > 0 && l->light->intensity != 0) {
    void cw__vfog_push_light(cw_tree *t, const t3_light *l, int kind, bool shadow, float fog_energy); /* src/render/volumetric_fog.c */
    cw_tree *t = cw_node_tree(n);
    if (t) cw__vfog_push_light(t, l->light, l->kind, l->shadow, l->fog_energy);
  }
}

uint64_t cw__light3d_shadow_key(cw_node n, bool *cascaded) {
  light3d *l = cw_node_data_t(n, light3d_t);
  if (cascaded) *cascaded = false;
  if (!l || !l->light || !l->light->base.cast_shadow) return 0;
  if (cascaded) *cascaded = l->kind == 0 && l->shadow_cascades > 0;
  uint64_t k = mix_key(1469598103934665603ull, n.id);
  k = mix_key(k, (uint64_t)l->kind);
  if (l->light->shadow) k = mix_key(k, (uint64_t)l->light->shadow->map_width << 20 | (uint64_t)l->light->shadow->map_height);
  return k | 1;
}

static const cw_prop light_props[] = {
  CW_PROP_FIELD(light3d, color, CW_T_COLOR, CW_PROP_DEFAULT, "Light colour."),
  CW_PROP_FIELD_RANGE(light3d, energy, CW_T_FLOAT, 0, 1e6,
                      "Intensity, 0 to 1000000 (a directional light's lux: a clear-sky sun is 100000 to 130000; a value outside is "
                      "clamped, with a warning)."),
  CW_PROP_FIELD(light3d, shadow, CW_T_BOOL, CW_PROP_DEFAULT, "Casts shadows."),
  CW_PROP_FIELD(light3d, shadow_size, CW_T_INT, CW_PROP_DEFAULT, "Shadow map resolution."),
  CW_PROP_FIELD_RANGE(light3d, shadow_radius, CW_T_FLOAT, 0, 8, "PCF filter radius in shadow map texels (default 1). Larger values soften the edge."),
  CW_PROP_FIELD_RANGE(light3d, shadow_intensity, CW_T_FLOAT, 0, 1, "Strength of the shadow on direct light (default 1, 0 leaves the light unshadowed)."),
  CW_PROP_FIELD_RANGE(light3d, shadow_extent, CW_T_FLOAT, 0, 1e5,
                      "Directional: half size of the square the shadow map covers, metres around the light's position "
                      "(move the light with the action to keep its shadows sharp); 0 = 5."),
  CW_PROP_FIELD_RANGE(light3d, shadow_far, CW_T_FLOAT, 0, 1e6, "Directional: shadow camera depth along -Z from the light; 0 = 500."),
  CW_PROP_FIELD_RANGE(light3d, shadow_bias, CW_T_FLOAT, -1, 1, "Depth bias of the shadow test (small negative values cure acne)."),
  CW_PROP_FIELD_RANGE(light3d, shadow_normal_bias, CW_T_FLOAT, 0, 10, "Offset along the surface normal for the shadow lookup (metres)."),
  CW_PROP_FIELD_RANGE(light3d, range, CW_T_FLOAT, 0, 1e6, "Omni/spot: distance where light reaches zero (0 = infinite)."),
  CW_PROP_FIELD_RANGE(light3d, decay, CW_T_FLOAT, 0, 10, "Omni/spot: falloff exponent."),
  CW_PROP_FIELD_RANGE(light3d, angle, CW_T_FLOAT, 0, 1.5707963, "Spot: cone half-angle, radians."),
  CW_PROP_FIELD_RANGE(light3d, penumbra, CW_T_FLOAT, 0, 1, "Spot: soft edge fraction."),
  CW_PROP_FIELD(light3d, ies_profile, CW_T_RES, CW_PROP_DEFAULT,
                "Omni/spot: an IES photometric file (.ies) that shapes the light: rings, hot spots and cut-offs of a real fixture, read around the light's -Z (the twist from its +Y). It replaces a spot's cone (angle still sizes its shadow). An omni light's needs clustered lighting."),
  CW_PROP_FIELD(light3d, bake, CW_T_BOOL, CW_PROP_DEFAULT, "Contributes to baked lightmaps and ambient probes (LightmapGI)."),
  CW_PROP_FIELD(light3d, realtime, CW_T_BOOL, CW_PROP_DEFAULT,
                "Lights the scene in real time (default). Off: only the bake has it (with bake_direct, the lightmaps "
                "carry its light; moving objects can take it from cw_lightmap_irradiance_below); it costs nothing a frame."),
  CW_PROP_FIELD(light3d, bake_direct, CW_T_BOOL, CW_PROP_DEFAULT,
                "With bake: its direct light (shadowed by the static geometry) goes into the lightmaps too, for meshes a "
                "LightmapGI with shading BAKED draws unlit; it still lights everything else in real time (cartwheel/lightmap.h)."),
  CW_PROP_FIELD_RANGE(light3d, shadow_cascades, CW_T_INT, 0, 4,
                      "Directional: 0 = one shadow map around the light; 1-4 = cascaded shadow maps that follow the camera "
                      "(r187 CSMShadowNode; shadow_size is each cascade's; cartwheel/lighting.h)."),
  CW_PROP_FIELD_RANGE(light3d, shadow_distance, CW_T_FLOAT, 0, 1e6, "Directional cascades: where the last ends (0 = the camera's far)."),
  CW_PROP_FIELD_RANGE(light3d, shadow_filter_samples, CW_T_INT, 5, 32,
                      "Directional cascades only. Filter taps per cascade, default 5. Increase to reduce grain on wide shadow edges."),
  CW_PROP_FIELD_RANGE(light3d, shadow_light_slope, CW_T_FLOAT, 0, 1, "Directional cascades only. Soft shadow radius per unit of blocker distance, capped by shadow_radius in texels. Zero uses fixed PCF."),
  CW_PROP_FIELD_RANGE(light3d, cascade_snap, CW_T_INT, 0, 8, "Stabilize each sun cascade on a three-axis grid in shadow texels. Zero keeps the standard fit."),
  CW_PROP_FIELD_RANGE(light3d, cascade_depth_snap, CW_T_FLOAT, 0, 100, "Minimum depth step in world units while cascade_snap is on. Zero follows the texel grid."),
  CW_PROP_FIELD(light3d, cascade_fade, CW_T_BOOL, CW_PROP_DEFAULT, "Directional cascades: cross-fade between neighbours."),
  CW_PROP_FIELD_RANGE(light3d, fog_energy, CW_T_FLOAT, 0, 100,
                      "Strength of this light in volumetric fog (HeightFog volumetric, FogVolume3D): its shafts and glow; 0 = none."),
  CW_PROP_END,
};

static cw_node_type light3d_base = {
  .name = "Light3D", .parent = "Node3D", .data_size = sizeof(light3d), .props = light_props,
  .doc = "Base of the light types.", .init = light_defaults, .enter_tree = light_enter, .pre_render = light_pre_render, .destroy = light_destroy,
};

static cw_node_type dir_type = { .name = "DirectionalLight3D", .parent = "Light3D", .init = NULL, .doc = "Sun-like light along -Z." };
static cw_node_type omni_type = { .name = "OmniLight3D", .parent = "Light3D", .doc = "Point light." };
static cw_node_type spot_type = { .name = "SpotLight3D", .parent = "Light3D", .doc = "Cone light along -Z." };

/* The light kind is picked by the leaf type; Light3D's data is shared, so the
 * leaf's init (run after Light3D's) creates the right three.c light. */
/* lights shine on every layer: a camera's layers pick what it draws, not what is lit */
static void light_all_layers(cw_node n) {
  cw_node3d *d3 = cw_node_data(n, "Node3D");
  if (d3) d3->layers = -1;
}
static void dir_leaf_init(cw_node n, void *d) { (void)d; light_all_layers(n); dir_init(n, cw_node_data_t(n, light3d_t)); }
static void omni_leaf_init(cw_node n, void *d) { (void)d; light_all_layers(n); omni_init(n, cw_node_data_t(n, light3d_t)); }
static void spot_leaf_init(cw_node n, void *d) { (void)d; light_all_layers(n); spot_init(n, cw_node_data_t(n, light3d_t)); }

/* ── WorldEnvironment ───────────────────────────────────────────────── */

typedef struct world_env {
  t3_color background;
  bool use_background;
  t3_color ambient_color;
  float ambient_energy;
  t3_color sky_color, ground_color;
  float hemi_energy;
  int fog_mode; /* 0 none, 1 linear, 2 exp2 */
  t3_color fog_color;
  float fog_near, fog_far, fog_density;
} world_env;
static const char *const fog_names[] = { "NONE", "LINEAR", "EXP2", NULL };

static void env_init(cw_node n, void *data) {
  (void)n;
  world_env *e = data;
  e->background = (t3_color){ 0.1f, 0.12f, 0.15f };
  e->use_background = true;
  e->ambient_color = (t3_color){ 1, 1, 1 };
  e->ambient_energy = 0.2f;
  e->sky_color = (t3_color){ 0.6f, 0.7f, 0.9f };
  e->ground_color = (t3_color){ 0.3f, 0.25f, 0.2f };
  e->fog_color = (t3_color){ 0.5f, 0.6f, 0.7f };
  e->fog_near = 10;
  e->fog_far = 100;
  e->fog_density = 0.02f;
}

static void env_pre_render(cw_node n, void *data, double alpha) {
  (void)alpha;
  world_env *e = data;
  cw_tree *t = cw_node_tree(n);
  if (!t) return;
  render3d_state *s = state(t);
  s->scene->has_background = e->use_background;
  s->scene->background = e->background;
  if (!s->ambient) {
    s->ambient = t3_ambient_light_new(0xffffff, 0);
    t3_object_add(&s->scene->base, s->ambient);
    t3_release(s->ambient);
    s->hemi = t3_hemisphere_light_new(0xffffff, 0xffffff, 0);
    t3_object_add(&s->scene->base, s->hemi);
    t3_release(s->hemi);
  }
  s->ambient->color = e->ambient_color;
  s->ambient->intensity = e->ambient_energy;
  s->hemi->color = e->sky_color;
  s->hemi->ground_color = e->ground_color;
  s->hemi->intensity = e->hemi_energy;
  if (e->fog_mode == 1) {
    s->scene->fog.type = T3_FOG_LINEAR;
    s->scene->fog.near = e->fog_near;
    s->scene->fog.far = e->fog_far;
  } else if (e->fog_mode == 2) {
    s->scene->fog.type = T3_FOG_EXP2;
    s->scene->fog.density = e->fog_density;
  } else {
    s->scene->fog.type = T3_FOG_NONE;
  }
  s->scene->fog.color = e->fog_color;
}

static const cw_prop env_props[] = {
  CW_PROP_FIELD(world_env, background, CW_T_COLOR, CW_PROP_DEFAULT, "Clear colour behind the scene: a scene-linear HDR value like every lit pixel (exposure and the tone curve apply to it, so fogged objects fade exactly into it)."),
  CW_PROP_FIELD(world_env, use_background, CW_T_BOOL, CW_PROP_DEFAULT, "Clear to the background colour."),
  CW_PROP_FIELD(world_env, ambient_color, CW_T_COLOR, CW_PROP_DEFAULT, "Ambient light colour."),
  CW_PROP_FIELD_RANGE(world_env, ambient_energy, CW_T_FLOAT, 0, 100, "Ambient light intensity."),
  CW_PROP_FIELD(world_env, sky_color, CW_T_COLOR, CW_PROP_DEFAULT, "Hemisphere light: sky colour."),
  CW_PROP_FIELD(world_env, ground_color, CW_T_COLOR, CW_PROP_DEFAULT, "Hemisphere light: ground colour."),
  CW_PROP_FIELD_RANGE(world_env, hemi_energy, CW_T_FLOAT, 0, 100, "Hemisphere light intensity."),
  { .name = "fog_mode", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(world_env, fog_mode),
    .size = sizeof(int), .enum_names = fog_names, .doc = "Fog type." },
  CW_PROP_FIELD(world_env, fog_color, CW_T_COLOR, CW_PROP_DEFAULT, "Fog colour."),
  CW_PROP_FIELD(world_env, fog_near, CW_T_FLOAT, CW_PROP_DEFAULT, "Linear fog start."),
  CW_PROP_FIELD(world_env, fog_far, CW_T_FLOAT, CW_PROP_DEFAULT, "Linear fog end."),
  CW_PROP_FIELD(world_env, fog_density, CW_T_FLOAT, CW_PROP_DEFAULT, "Exp2 fog density."),
  CW_PROP_END,
};

static cw_node_type env_type = {
  .name = "WorldEnvironment", .parent = "Node", .data_size = sizeof(world_env), .props = env_props,
  .doc = "Background, ambient light and fog for the tree's 3D scene.",
  .init = env_init, .pre_render = env_pre_render,
};

/* ── three.c's light cap ────────────────────────────────────────────── */

/* three.c (renderer.c's T3_MAX_LIGHTS) lights a surface with at most this
 * many lights of each kind; the rest, in scene order, are silently dropped */
#define THREE_LIGHT_CAP 8
int cw__lighting_cluster_kinds(cw_tree *t); /* src/render/lighting.c: 1 omni, 2 spot lights are clustered */
enum { LK_DIR, LK_POINT, LK_SPOT, LK_HEMI, LK_COUNT };

/* the lights three.c would collect: visible, under visible parents, on the
 * camera's layers. Per kind: the count, the lowest id of a plain light and
 * the highest id of a shadow caster. */
typedef struct light_count { int n[LK_COUNT]; uint32_t plain_min[LK_COUNT], caster_max[LK_COUNT]; } light_count;
static void count_lights(const t3_object *o, uint32_t layers, int clustered, light_count *c) {
  if (!o->visible) return;
  int k = o->type == T3_DIRECTIONAL_LIGHT ? LK_DIR : o->type == T3_POINT_LIGHT ? LK_POINT : o->type == T3_SPOT_LIGHT ? LK_SPOT
        : o->type == T3_HEMISPHERE_LIGHT ? LK_HEMI : -1;
  /* clustered lights (cartwheel/lighting.h) leave three.c's list: shadowless omni (and spot) lights */
  bool caster = (k == LK_POINT || k == LK_SPOT) && o->cast_shadow && ((const t3_light *)o)->shadow;
  if ((!caster || (clustered & 4)) && ((k == LK_POINT && (clustered & 1)) || (k == LK_SPOT && (clustered & 2)))) k = -1;
  if (k >= 0 && (o->layers & layers)) {
    c->n[k]++;
    if (o->cast_shadow && ((const t3_light *)o)->shadow) {
      if (o->id > c->caster_max[k]) c->caster_max[k] = o->id;
    } else if (o->id < c->plain_min[k]) {
      c->plain_min[k] = o->id;
    }
  }
  for (int i = 0; i < o->child_count; i++) count_lights(o->children[i], layers, clustered, c);
}

/* Lights three.c cannot use fail silently: say so once per cause, the
 * first frame and then once a second (a scene walk) until every cause has
 * been warned about. The causes: more lights of a kind than the cap (the
 * rest light nothing), and a shadow-casting light made after a plain light
 * of its kind (three.c orders a kind's lights by id and needs the casters
 * first: no lit material has a program, so nothing lit is drawn). */
static void check_light_cap(cw_tree *t, render3d_state *s, const t3_camera *cam) {
  if (s->light_warned == (1u << (2 * LK_COUNT)) - 1 || s->light_check_frame++ % 60) return;
  light_count c;
  memset(&c, 0, sizeof c);
  for (int k = 0; k < LK_COUNT; k++) c.plain_min[k] = UINT32_MAX;
  count_lights(&s->scene->base, cam->base.layers, cw__lighting_cluster_kinds(t), &c);
  static const char *const names[LK_COUNT] = { "directional", "point (OmniLight3D)", "spot (SpotLight3D)", "hemisphere" };
  for (int k = 0; k < LK_COUNT; k++) {
    if (c.n[k] > THREE_LIGHT_CAP && !(s->light_warned & (1u << k))) {
      s->light_warned |= (uint8_t)(1u << k);
      cw_warn("render3d: LIGHT CAP EXCEEDED: %d %s lights are in the scene but three.c lights with at most %d of a kind: "
              "the other %d (the last in scene order) light nothing. Keep at most %d in the scene (move a few real lights "
              "to the ones that matter, show the rest as emissive)",
              c.n[k], names[k], THREE_LIGHT_CAP, c.n[k] - THREE_LIGHT_CAP, THREE_LIGHT_CAP);
    }
    if (c.caster_max[k] > c.plain_min[k] && !(s->light_warned & (1u << (LK_COUNT + k)))) {
      s->light_warned |= (uint8_t)(1u << (LK_COUNT + k));
      cw_warn("render3d: LIGHT ORDER: a shadow-casting %s light was made after a plain one: three.c needs a kind's shadow "
              "casters first (in creation order), so NO lit material is drawn. Create the shadowed lights before the plain "
              "ones of their kind",
              names[k]);
    }
  }
}

/* ── drawing ────────────────────────────────────────────────────────── */

/* The camera of the viewmodel pass, posed as the main camera with its own field of view, or NULL when the
 * current camera has no viewmodel layers. Call after cw_render3d_prepare (the main camera's matrices). */
t3_camera *cw__render3d_viewmodel_camera(cw_tree *t) { return cw__render3d_viewmodel_camera_of(cw_render3d_camera(t)); }
t3_camera *cw__render3d_viewmodel_camera_of(cw_node cam) {
  camera3d *c = cw_node_data_t(cam, camera3d_t);
  if (!c || !c->viewmodel_layers) return NULL;
  if (!c->vm) c->vm = t3_perspective_camera_new(c->viewmodel_fov, 1, c->near, c->far);
  t3_camera *m = c->cam, *v = c->vm;
  v->base.matrix_world = m->base.matrix_world;
  v->base.matrix_world_needs_update = false;
  v->matrix_world_inverse = m->matrix_world_inverse;
  memcpy(v->_mwid, m->_mwid, sizeof v->_mwid);
  v->base.position = m->base.position;
  v->base.quaternion = m->base.quaternion;
  v->fov = c->viewmodel_fov;
  v->near = c->near;
  v->far = c->far;
  v->aspect = m->aspect;
  v->base.layers = (uint32_t)c->viewmodel_layers;
  t3_camera_update_projection_matrix(v);
  return v;
}

t3_camera *cw_render3d_prepare(cw_tree *t, int w, int h) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (!s) return NULL; /* no Node3D ever entered this tree */
  cw__skin_shading_frame(); /* skin materials follow the quality setting */
  cw_node cam = cw_render3d_camera(t);
  camera3d *c = cw_node_data_t(cam, camera3d_t);
  if (!c) return NULL;
  if (!s->renderer) {
    cw__programs_register();
    s->renderer = t3_renderer_new(w, h);
    cw__gl_cache_renderer(s->renderer);
    t3_renderer_set_sort_bounds(s->renderer, !getenv("CW_SORT_ORIGINS"));
    cw__decals_renderer_init(s->renderer);
    cw__skin_shading_renderer_init(s->renderer);
    cw__rim_light_renderer_init(s->renderer);
    cw__waterline_renderer_init(s->renderer);
    cw__foliage_renderer_init(s->renderer);
    cw__shading_renderer_init(s->renderer);
    cw__fog_renderer_init(s->renderer);
#if CW_WGPU
    /* a WebGPU frame: three.c's WebGPU backend, drawing into the pipeline's
     * scene target on its frame encoder (the scene pass) */
    if (cw_gpu_backend() == CW_GPU_WEBGPU)
      t3_renderer_use_wgpu(s->renderer, cw__wgpu_device(), cw__wgpu_queue(), (int)WGPUTextureFormat_RGBA16Float);
    if (cw_gpu_backend() == CW_GPU_WEBGPU) t3_renderer_set_encoder_hook(s->renderer, cw__pw_encoder_hook, NULL); /* its own command buffers timed */
    if (cw_gpu_reversed_depth()) t3_renderer_set_forward_shadows(s->renderer, true), t3_renderer_set_reversed_depth(s->renderer, true);
#endif
    s->w = w;
    s->h = h;
    /* shadow maps once per view: the passes after the first (the scene after a
     * depth prepass, the visibility fade) reuse them (three.c shadowMap.autoUpdate) */
    t3_renderer_set_shadow_auto_update(s->renderer, false);
  } else if (w != s->w || h != s->h) {
    t3_renderer_set_size(s->renderer, w, h);
    s->w = w;
    s->h = h;
  }
  if (s->shadows_enabled) t3_renderer_set_shadow_map(s->renderer, true, cw__quality_soft_shadows() ? T3_PCF_SOFT_SHADOW_MAP : T3_PCF_SHADOW_MAP);
  /* this view's first render draws them; splitscreen's later views reuse the
   * first view's (a light's shadow camera is its own, not the view's) */
  if (!s->shadows_keep) t3_renderer_shadow_needs_update(s->renderer);
  /* likewise the world matrices: the frame's first view brings the scene's up
   * to date and the later views draw it as it stands (a view hook that moves
   * something updates what it moved) */
  t3_scene *sc = cw_render3d_scene(t);
  if (sc) sc->auto_update = !s->shadows_keep;
  c->cam->base.layers = (uint32_t)c->cull_layers;
  camera_lens(c, h > 0 ? (float)w / (float)h : 1);
  check_light_cap(t, s, c->cam);
  return c->cam;
}

/* a split screen view's camera at its own size, as cw_render3d_prepare sets the current one (the renderer keeps the
 * whole target's size: one-pass split screen, src/render/pipeline.c) */
t3_camera *cw__render3d_view_camera(cw_node cam, int w, int h) {
  camera3d *c = cw_node_data_t(cam, camera3d_t);
  if (!c) return NULL;
  c->cam->base.layers = (uint32_t)c->cull_layers;
  camera_lens(c, h > 0 ? (float)w / (float)h : 1);
  return c->cam;
}

void cw__render3d_frame_begin(cw_tree *t) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (s) s->frame_calls = s->frame_triangles = 0, s->frame_counted = false;
}
/* every tree's skipped draws, the debug field render.skipped: tools/run-cart.mjs
 * fails a run where it is not 0 (every host skipping the same draws would
 * agree with itself) */
static int32_t skipped_all;
const char *cw__programs_fix_command(void); /* "node tools/programs.mjs <the app>" (src/render/programs.c) */
static void note_skipped(render3d_state *s, const t3_render_info *i) {
  static bool registered;
  if (!registered) registered = true, cw_debug_i32("render.skipped", &skipped_all);
  if (!i->skipped) return;
  s->skipped_total += i->skipped;
  skipped_all += (int32_t)i->skipped;
  const char *e = t3_renderer_last_error(s->renderer);
  if (!e) e = "";
  if (strncmp(s->skipped_said, e, sizeof s->skipped_said - 1)) {
    snprintf(s->skipped_said, sizeof s->skipped_said, "%s", e);
    cw_warn("render3d: three.c skipped %u draw(s): %s", i->skipped, e);
  }
  /* once per run and kind, at error level (a scene that draws nothing looks like an empty scene), naming the cause
   * three.c gave: only a state missing from the table is fixed by regenerating the table */
  static bool said_table, said_ext, said_other;
  if (strstr(e, "no table state") || strstr(e, "the runtime builder failed")) {
    if (!said_table) {
      said_table = true;
      cw_error("render3d: draws are being skipped because this app's program table lacks a state it needs (the NOT DRAWN "
               "errors name each node and material). Regenerate it with: %s, then rebuild (guide: docs/guides/rendering-3d.md, "
               "\"Program tables\")", cw__programs_fix_command());
    }
  } else if (strstr(e, "left texture") || strstr(e, "no hook for extension")) {
    if (!said_ext) {
      said_ext = true;
      cw_error("render3d: draws are being skipped because a material extension's fill hook left a texture its program samples "
               "unset (%s). The table has the state: the node that owns the extension must bind every texture its program "
               "samples in its fill hook each frame (t3_extension_set_texture), or not set the extension on the material", e);
    }
  } else if (!said_other) {
    said_other = true;
    cw_error("render3d: draws are being skipped: three.c could not draw them (the reason is in the warning above)");
  }
}
void cw__render3d_count(cw_tree *t) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (!s || !s->renderer) return;
  const t3_render_info *i = t3_renderer_info(s->renderer);
  s->frame_calls += i->calls;
  cw__perf_draw(i->calls, i->triangles);
  s->frame_triangles += i->triangles;
  s->frame_counted = true;
  note_skipped(s, i);
}

bool cw__render3d_shadows_kept(cw_tree *t) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  return s && s->shadows_keep;
}

bool cw__render3d_shadows_partial(cw_tree *t) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  return s && s->shadows_partial;
}
void cw__render3d_set_shadows_partial(cw_tree *t, bool partial) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (s) s->shadows_partial = partial;
}

void cw__render3d_keep_shadows(cw_tree *t, bool keep) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (s) s->shadows_keep = keep;
}

/* the camera half of cw_render3d_prepare: matrices only, no t3_renderer
 * (WebGPU runs, where three.c has no backend yet) */
t3_camera *cw__render3d_camera_prepare(cw_tree *t, int w, int h) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (!s) return NULL;
  camera3d *c = cw_node_data_t(cw_render3d_camera(t), camera3d_t);
  if (!c) return NULL;
  camera_lens(c, h > 0 ? (float)w / (float)h : 1);
  return c->cam;
}

bool cw_render3d_draw(cw_tree *t, int w, int h) {
  t3_camera *cam = cw_render3d_prepare(t, w, h);
  if (!cam) return false;
  CW_PROFILE_SCOPE("render3d.draw");
  double t0 = cw__render3d_now_ms();
  render3d_state *s = state(t);
  t3_renderer_render(s->renderer, s->scene, cam);
  s->cpu_ms = (float)(cw__render3d_now_ms() - t0);
  const t3_render_info *i = t3_renderer_info(s->renderer);
  cw__perf_draw(i->calls, i->triangles);
  note_skipped(s, i);
  return true;
}

double cw__render3d_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec / 1e6;
}

void cw__render3d_set_cpu_ms(cw_tree *t, float ms) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (s) s->cpu_ms = ms;
}

void cw_render3d_get_stats(cw_tree *t, cw_render3d_stats *out) {
  memset(out, 0, sizeof *out);
  render3d_state *s = cw_tree_slot(t, "render3d");
  if (!s || !s->renderer) return;
  const t3_render_info *i = t3_renderer_info(s->renderer);
  /* the pipeline's frame (every view's renders), else the last render's */
  out->draw_calls = (int)(s->frame_counted ? s->frame_calls : i->calls);
  out->triangles = (int)(s->frame_counted ? s->frame_triangles : i->triangles);
  out->programs = (int)i->programs;
  out->cpu_ms = s->cpu_ms;
  out->skipped = (int)s->skipped_total;
}

void cw__register_node3d_types(void) {
  cw_node_type_register(&camera3d_type);
  camera3d_t = &camera3d_type;
  cw_node_type_register(&mesh3d_type);
  mesh3d_t = &mesh3d_type;
  cw_node_type_register(&light3d_base);
  light3d_t = &light3d_base;
  dir_type.init = dir_leaf_init;
  omni_type.init = omni_leaf_init;
  spot_type.init = spot_leaf_init;
  cw_node_type_register(&dir_type);
  cw_node_type_register(&omni_type);
  cw_node_type_register(&spot_type);
  cw_node_type_register(&env_type);
  void cw__register_pipeline_types(void); /* src/render/pipeline_nodes.c */
  cw__register_pipeline_types();
  void cw__register_sky_types(void); /* src/render/sky.c */
  cw__register_sky_types();
  void cw__register_weather_types(void); /* src/render/weather.c */
  cw__register_weather_types();
  void cw__register_fog_types(void); /* src/render/fog.c */
  cw__register_fog_types();
  void cw__register_fog_volume_types(void); /* src/render/volumetric_fog.c */
  cw__register_fog_volume_types();
  void cw__register_lightmap_types(void); /* src/render/lightmap.c */
  cw__register_lightmap_types();
  void cw__register_lighting_types(void); /* src/render/lighting.c */
  cw__register_lighting_types();
}


bool cw__mesh3d_bake_info(cw_node n, cw__mesh_bake *out) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m) return false;
  memset(out, 0, sizeof *out);
  out->is_static = m->gi_mode == 1;
  out->mesh = cw__mesh3d_t3(n);
  out->instanced = out->mesh && out->mesh->base.type == T3_INSTANCED_MESH;
  out->uv0 = m->lightmap_uv == 1;
  out->scale = m->lightmap_scale;
  t3_material *mat = out->mesh && out->mesh->material_count ? out->mesh->materials[0] : NULL;
  out->albedo = mat ? mat->color : m->color;
  out->emissive = mat ? mat->emissive : m->emissive;
  if (mat) {
    float k = mat->emissive_intensity;
    out->emissive = (t3_color){ out->emissive.r * k, out->emissive.g * k, out->emissive.b * k };
  }
  return out->mesh != NULL;
}

/* what a BAKED lightmapped mesh draws with: an unlit (Basic) copy of its material that keeps the surface (colour,
 * maps, vertex colours, transparency) and takes all its light from the lightmap: Basic with a lightMap is
 * albedo x irradiance / PI, the Lambert diffuse of the baked light, and no real-time light reaches it */
static t3_material *baked_material(const t3_material *src) {
  t3_material *b = t3_mesh_basic_material_new(0xffffff);
  b->color = src->color;
  b->vertex_colors = src->vertex_colors;
  b->opacity = src->opacity;
  b->transparent = src->transparent;
  b->alpha_test = src->alpha_test;
  b->side = src->side;
  b->fog = src->fog;
  b->depth_write = src->depth_write;
  b->depth_test = src->depth_test;
  b->blending = src->blending;
  b->ao_map_intensity = src->ao_map_intensity;
  if (src->map) t3_material_set_texture(b, T3_MAP, src->map);
  if (src->ao_map) t3_material_set_texture(b, T3_AO_MAP, src->ao_map);
  if (src->alpha_map) t3_material_set_texture(b, T3_ALPHA_MAP, src->alpha_map);
  return b;
}

void cw__mesh3d_set_lightmap(cw_node n, t3_geometry *g, t3_texture *lm, float intensity, bool baked) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  t3_mesh *mesh = m ? cw__mesh3d_t3(n) : NULL;
  if (!mesh || !mesh->material_count) return;
  if (g) m->lightmapped = true;
  if (g && mesh->geometry != g) {
    t3_retain(g);
    t3_release(mesh->geometry);
    mesh->geometry = g;
  }
  t3_material *mat = mesh->materials[0];
  if (mat != m->lm_mat || m->lm_baked != baked) {
    /* a resource's material is shared with its other users, a primitive's
     * with every primitive of the same look: this mesh gets its own, made
     * from the original (kept), so a shading change can remake it */
    if (mat != m->lm_mat) {
      t3_retain(mat);
      if (m->lm_src) t3_release(m->lm_src);
      m->lm_src = mat;
    }
    mat = m->lm_src;
    if (m->lm_mat) t3_release(m->lm_mat);
    m->lm_mat = baked ? baked_material(mat) : t3_material_clone(mat);
    m->lm_baked = baked;
    t3_retain(m->lm_mat);
    t3_release(mesh->materials[0]);
    mesh->materials[0] = m->lm_mat;
    mat = m->lm_mat;
  }
  t3_material_set_texture(mat, T3_LIGHT_MAP, lm);
  mat->light_map_intensity = intensity;
}

bool cw__light3d_bake_info(cw_node n, cw__light *out) {
  light3d *l = cw_node_data_t(n, light3d_t);
  if (!l || !l->bake || l->energy <= 0) return false;
  if (!cw_node_visible_in_tree(n)) return false;
  for (t3_object *o = l->light->base.parent; o; o = o->parent)
    if (!o->visible) return false;
  const t3_mat4 *m = &l->light->base.matrix_world;
  memset(out, 0, sizeof *out);
  out->node = n;
  out->kind = l->kind;
  out->pos = (t3_vec3){ m->e[12], m->e[13], m->e[14] };
  out->dir = t3_vec3_normalize((t3_vec3){ -m->e[8], -m->e[9], -m->e[10] });
  out->color = (t3_color){ l->color.r * l->energy, l->color.g * l->energy, l->color.b * l->energy };
  out->range = l->range;
  out->decay = l->decay;
  out->angle = l->angle;
  out->penumbra = l->penumbra;
  out->direct = l->bake_direct;
  out->realtime = l->realtime;
  return true;
}

void cw__world_env_bake(cw_tree *t, t3_color *ambient, t3_color *sky, t3_color *ground) {
  render3d_state *s = cw_tree_slot(t, "render3d");
  *ambient = *sky = *ground = (t3_color){ 0, 0, 0 };
  if (!s) return;
  if (s->ambient) *ambient = (t3_color){ s->ambient->color.r * s->ambient->intensity, s->ambient->color.g * s->ambient->intensity,
                                         s->ambient->color.b * s->ambient->intensity };
  if (s->hemi) {
    float k = s->hemi->intensity;
    *sky = (t3_color){ s->hemi->color.r * k, s->hemi->color.g * k, s->hemi->color.b * k };
    *ground = (t3_color){ s->hemi->ground_color.r * k, s->hemi->ground_color.g * k, s->hemi->ground_color.b * k };
  }
}

const t3_object *cw__mesh3d_content(cw_node n) {
  const mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m) return NULL;
  return m->res_obj ? m->res_obj : m->t3 ? &m->t3->base : NULL;
}

t3_mesh *cw__mesh3d_t3(cw_node n) {
  mesh3d *m = cw_node_data_t(n, mesh3d_t);
  if (!m) return cw_csg_baked_mesh(n); /* a baked CSG root (cartwheel/csg.h) serves too */
  mesh_rebuild(n, m);
  /* a mesh resource that is a single mesh serves too (a scene of several
   * meshes does not: give each its own MeshInstance3D) */
  if (m->res_obj) return m->res_obj->type == T3_MESH ? (t3_mesh *)m->res_obj : NULL;
  return m->t3;
}
