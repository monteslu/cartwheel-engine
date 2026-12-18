/* Lighting modes (cartwheel/lighting.h): clustered omni and spot lights.
 *
 * A SHADOW-phase pass ("lights") runs before the scene draws: it gives back
 * the lights it took last frame, walks the three.c scene, takes this frame's
 * clustered lights out of three.c's light list (layers 0: three.c skips the
 * light, its children still draw), writes them into the light texture in
 * view space, nearest first, bins them into the froxel
 * grid and marks every lit material with the "cluster" shading part. The
 * part's fill hook (fill below) hands the textures and the grid to each
 * draw. */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/shading.h"
#include "cartwheel/lighting.h"
#include "cartwheel/math.h"
#include "cartwheel/profile.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/quality.h"
#include "cartwheel/render3d.h"
#include "lighting_internal.h"
#include "../debug/perf_internal.h"
#include "pipeline_internal.h"
#include "quality_internal.h"
#include "render/ext_slots.h"
#if CW_WGPU
#include "pipeline_wgpu.h"
#endif

/* Texture uploads bump version. UV transforms and sampler edits can
 * change the sampled value without changing either version counter. */
uint64_t cw__lighting_texture_key(const t3_texture *t, uint64_t h) {
  if (!t) return cw_hash_bytes("none", 4, h);
  uint32_t state[] = { t->id, t->version, t->channel, t->wrap_s, t->wrap_t, t->min_filter, t->mag_filter,
                       t->flip_y, t->generate_mipmaps, t->color_space };
  float uv[] = { t->offset.x, t->offset.y, t->repeat.x, t->repeat.y, t->center.x, t->center.y, t->rotation, t->anisotropy };
  return cw_hash_bytes(uv, sizeof uv, cw_hash_bytes(state, sizeof state, h));
}

uint64_t cw__caster_material_key(const t3_material *m) {
  uint64_t h = ((uint64_t)m->id << 32) | m->version;
  unsigned flags = (unsigned)m->visible | (unsigned)m->side << 1 | (unsigned)(m->shadow_side + 1) << 3;
  h = (h ^ ((uint64_t)flags * 0x9e3779b97f4a7c15ull)) * 1099511628211ull;
  if (m->extension) h ^= cw__foliage_shadow_key(m);
  if (m->shadow_dither) h = cw_hash_bytes(&m->opacity, sizeof m->opacity, h ^ 0xd174u);
  if (m->shadow_dither || (m->alpha_test > 0 && (m->map || m->alpha_map))) {
    h = cw_hash_bytes(&m->alpha_test, sizeof m->alpha_test, h);
    h = cw__lighting_texture_key(m->alpha_map, cw__lighting_texture_key(m->map, h));
  }
  return h;
}

/* WebGPU: the shadow passes recorded on the frame's encoder, timed as the
 * lights pass (GL times the pass itself) */
static void shadow_span(bool end) {
#if CW_WGPU
  if (cw_gpu_backend() == CW_GPU_WEBGPU) cw__pw_timing_span((void *)cw__pw_encoder(), end);
#else
  (void)end;
#endif
}

#define ROWS 12 /* texels a light (cluster_part.mjs LIGHT_ROWS, and the two an IES profile adds) */
#define PART "cluster" /* the clustered lights' shading part; the sun's is "csm" (cartwheel/shading.h) */
/* the parts a material is marked with: the clustered lights, the cascaded sun, and the plain lighting model
 * (effects detail Very Low: cw_quality_scale("shading") 0; src/render/extensions/plain.mjs) */
enum { ON_CLUSTER = 1, ON_CSM = 2, ON_PLAIN = 4, ON_IES = 8, ON_SHADOW = 16 };
/* the clustered lights' part when a clustered light has an IES profile: the same loop, and a light's shape read
 * from the profile atlas (src/render/extensions/clusteries.mjs). Scenes without a profile keep the cheaper program. */
#define PART_IES "clusteries"
/* the clustered lights' part when no clustered light of the scene casts a shadow: the same loop without the shadow
 * lookup (src/render/extensions/clusterns.mjs), a program holding fewer registers. A scene that has one keeps "cluster". */
#define PART_NS "clusterns"
static bool plain_wanted(void) { return cw_quality_scale("shading") < 0.5f; }

typedef struct taken { t3_light *light; uint32_t layers; } taken;

typedef struct cl_light {
  t3_light *l;
  bool shadowed;  /* casts shadows: a tile of the atlas */
  float vz;       /* view z (sort key) */
  uint32_t id;    /* tie break */
} cl_light;

/* a mesh of the scene index: its material slots as last marked (a swapped
 * material or a changed extension changes the sum) */
typedef struct ix_mesh {
  t3_mesh *m;
  uint64_t sum;
  int counts; /* its slots that draw with a part */
} ix_mesh;

/* an IES profile's place in the atlas: columns of 180 texels (the tilt), IES_COL_ROWS rows; a 2D profile (360 rows
 * of twist and a copy of the first after them, so the filter wraps) takes a column, one-row profiles stack in one */
enum { IES_W = 180, IES_COL_ROWS = 361 };
typedef struct ies_slot { const t3_texture *tex; uint32_t version; int x, y, rows; } ies_slot;

typedef struct lighting {
  cw_tree *tree;
  cw_lighting_settings s;
  cw_froxel_grid *grid;
  /* the omni and spot lights out of three.c's list this frame (layers 0 until
   * given back), with their own layers */
  CW_ARRAY(taken) taken;
  CW_ARRAY(cl_light) lights;
  /* The scene index: every omni and spot light and every mesh under the
   * scene, from one walk, so a pass reads arrays instead of walking the
   * scene. Built again only when the scene's structure moves (frame_part). */
  t3_scene *ix_scene;
  uint32_t ix_graph;  /* t3_graph_version() when the index was built */
  unsigned long ix_builds; /* indexes built (lighting.index_builds in the lighting command's reply) */
  CW_ARRAY(t3_light *) ix_lights;  /* in scene order */
  CW_ARRAY(ix_mesh) ix_meshes;
  int ix_on;                       /* the parts the meshes are marked with (ON_CLUSTER | ON_CSM | ON_PLAIN), -1 unmarked */
  t3_renderer *hook_r;             /* the renderer whose material hook marks the materials as they are drawn (material_hook.c) */
  /* the frame part ran for this pipeline frame (frames + 1; 0 none) */
  uint64_t frame_done;
  const cw_pipeline *frame_pipe;
  const t3_scene *frame_scene;
  /* this frame's cascaded sun, its own layers, and whether it is out of three.c's list */
  t3_light *sun;
  uint32_t sun_layers;
  bool sun_taken;
  cw__csm_cfg cfg;
  int materials;                   /* lit material slots marked this frame */
  cw_froxel_volume *vols;
  int vols_cap;
  t3_texture *light_tex;
  t3_renderer *hooked;
  t3_renderer *plain_hooked; /* the renderer the plain part's (empty) hook is on */
  int batching; /* the batching last handed to the hooked renderer (-1: none yet) */
  bool marked;  /* materials may carry the parts */
  bool warned_max;
  float grid_u[4], depth_u[4];
  t3_texture *rec_tex, *item_tex;
  int n_tex; /* the lights in light_tex (its first columns) */
  /* the froxel binning still running on a worker when the lights pass returned (one view): its grid is taken
   * (lights_join) by the first draw that reads it, or whatever reads the grid or the stats first */
  cw_job *bin_job;
  bool bin_pending;
  int pend_n, pend_spots;
  double pend_t0, pend_tg, pend_tb;
  /* one-pass split screen: views after the first keep their clustered lights here (the first uses the fields above),
   * swapped in while the pass runs for that view; the scene's draws pick a view's by the draw's camera */
  struct lview { cw_froxel_grid *grid; t3_texture *light_tex, *rec_tex, *item_tex; float grid_u[4], depth_u[4]; int n_tex;
                 const t3_camera *cam; } lv[CW_MAX_VIEWS];
  const t3_camera *lv0_cam;
  uint64_t lv_frame; /* the pipeline frame (+ 1) the slots were filled for */
  int lv_n;
  /* one-pass split screen: each view's shadowed lights and their columns in its light texture, so an earlier view's
   * rows follow the shadow atlas when a later view's update moves or redraws its tiles (every view draws after all
   * of them) */
  struct vshadow { int n, cap; const t3_light **l; int *col; uint64_t casters; } vsh[CW_MAX_VIEWS];
  int cur_view;
  /* capture mode (cw__lighting_capture): a light texture per capture camera, made from light_tex for the version it
   * had (cap_src, cap_ver); the one record and the item list every capture draw reads */
  bool capture;
  struct capv { float view[16]; t3_texture *tex; } *capv;
  int capv_n, capv_cap;
  const t3_texture *cap_src;
  unsigned cap_ver;
  t3_texture *cap_rec, *cap_items;
  int cap_items_w;
  /* the cascaded sun: the one its node registered this frame (render3d.c) */
  t3_light *sun_next;
  cw__csm_cfg cfg_next;
  cw__csm *csm;
  cw__atlas *atlas;
  t3_texture *shadow_tex;
  float atlas_px;
  /* IES profiles (cartwheel/lighting.h): the distinct iesMap textures of the scene's clustered lights, side by side
   * in one atlas the clusteries part samples; made again when the set changes */
  CW_ARRAY(ies_slot) ies_slots;
  t3_texture *ies_tex;
  bool ies_on; /* a clustered light of the scene has a profile this frame */
  bool shadow_on; /* a clustered light of the scene casts a shadow this frame (else the materials carry PART_NS) */
  cw__shadow_req *reqs;
  cw__shadow_out *outs;
  int *req_light;
  int reqs_cap;
  cw_lighting_stats stats;
} lighting;

static void lights_join(lighting *L);
static void lighting_free(void *p) {
  lighting *L = p;
  lights_join(L);
  if (L->hook_r) cw__material_hook_bind(L->hook_r, CW__MH_LIGHTING, NULL);
  for (int i = 0; i < L->taken.count; i++) {
    L->taken.data[i].light->base.layers = L->taken.data[i].layers;
    t3_release(L->taken.data[i].light);
  }
  cw_array_free(&L->taken);
  if (L->sun_taken) {
    L->sun->base.layers = L->sun_layers;
    t3_release(L->sun);
  }
  cw_array_free(&L->lights);
  for (int i = 0; i < L->ix_lights.count; i++) t3_release(L->ix_lights.data[i]);
  cw_array_free(&L->ix_lights);
  cw_array_free(&L->ix_meshes);
  cw_free(L->vols);
  if (L->light_tex) t3_release(L->light_tex);
  for (int i = 0; i < L->capv_cap; i++)
    if (L->capv[i].tex) t3_release(L->capv[i].tex);
  cw_free(L->capv);
  if (L->cap_rec) t3_release(L->cap_rec);
  if (L->cap_items) t3_release(L->cap_items);
  cw_froxel_grid_free(L->grid);
  for (int i = 0; i < CW_MAX_VIEWS; i++) {
    if (L->lv[i].grid) cw_froxel_grid_free(L->lv[i].grid);
    if (L->lv[i].light_tex) t3_release(L->lv[i].light_tex);
  }
  for (int i = 0; i < CW_MAX_VIEWS; i++) cw_free(L->vsh[i].l), cw_free(L->vsh[i].col);
  cw__csm_free(L->csm);
  cw__atlas_free(L->atlas);
  cw_free(L->reqs);
  cw_free(L->outs);
  cw_free(L->req_light);
  cw_free(L);
}

static void pass_lights(cw_pass_ctx *ctx, void *user);
static void cmd_lighting(int argc, const char **argv, cw_reply *r);

static lighting *lighting_of(cw_tree *t) {
  lighting *L = cw_tree_slot(t, "lighting");
  if (L) return L;
  L = cw_calloc(1, sizeof *L, CW_MEM_RENDER);
  L->tree = t;
  L->s = (cw_lighting_settings){ .mode = CW_LIGHTING_FORWARD, .max_lights = 1024, .tile_px = 32, .z_slices = 24,
                                 .max_per_cluster = 64, .cluster_spot_lights = true, .cluster_far = 0,
                                 .light_cutoff = 0.005f, .shadow_atlas = true,
                                 .shadow_atlas_size = 4096, .shadow_updates_per_frame = 24, .shadow_cache = true,
                                 .batching = false };
  L->grid = cw_froxel_grid_new();
  L->ix_on = -1;
  cw_tree_set_slot(t, "lighting", L, lighting_free);
  cw_pipeline_add_pass(cw_pipeline_of(t), &(cw_pass_desc){ .name = "lights", .phase = CW_PHASE_SHADOW, .order = 0,
                                                           .execute = pass_lights, .user = L, .webgpu = true });
  static bool cmd_done;
  if (!cmd_done) {
    cmd_done = true;
    cw_debug_command("lighting", "lighting: the lighting mode, clustered light counts and the froxel grid this frame",
                     cmd_lighting);
  }
  return L;
}

cw_lighting_settings *cw_lighting_settings_of(cw_tree *t) { return &lighting_of(t)->s; }

void cw__lighting_frame_begin(cw_tree *t) {
  /* the plain part reaches every scene's materials, lit by the lighting pass or not */
  if (plain_wanted() && !cw_tree_slot(t, "lighting")) lighting_of(t);
}

void cw_lighting_get_stats(cw_tree *t, cw_lighting_stats *out) {
  lighting *L = cw_tree_slot(t, "lighting");
  if (L) lights_join(L);
  if (L) *out = L->stats;
  else memset(out, 0, sizeof *out);
}

cw_froxel_grid *cw_lighting_froxels(cw_tree *t) {
  lighting *L = cw_tree_slot(t, "lighting");
  if (L) lights_join(L);
  return L && L->s.mode == CW_LIGHTING_CLUSTERED && L->stats.grid.nx ? L->grid : NULL;
}

/* If no lit draw consumed the bin job, account for it before the work
 * snapshot closes. A joined view cannot contribute a second time. */
void cw__lighting_frame_end(cw_tree *t) {
  lighting *L = cw_tree_slot(t, "lighting");
  if (L && L->bin_pending) lights_join(L);
}

static void cmd_lighting(int argc, const char **argv, cw_reply *r) {
  (void)argc;
  (void)argv;
  cw_tree *t = cw_current_tree();
  lighting *L = t ? cw_tree_slot(t, "lighting") : NULL;
  if (L) lights_join(L);
  if (!L) {
    cw_reply_printf(r, "{\"mode\":\"FORWARD\",\"clustered\":0}");
    return;
  }
  const cw_lighting_stats *s = &L->stats;
  cw_reply_printf(r,
                  "{\"mode\":\"%s\",\"clustered\":%d,\"clustered_spots\":%d,\"forward\":%d,\"dropped\":%d,"
                  "\"materials\":%d,\"grid\":[%d,%d,%d],\"references\":%d,\"max_in_cluster\":%d,"
                  "\"overflowed\":%d,\"overflow_dropped\":%d,\"bin_ms\":%.3f,\"cascades\":%d,\"cascades_rendered\":%d,\"index_builds\":%lu}",
                  L->s.mode == CW_LIGHTING_CLUSTERED ? "CLUSTERED" : "FORWARD", s->clustered, s->clustered_spots,
                  s->forward, s->dropped, s->materials, s->grid.nx, s->grid.ny, s->grid.nz, s->grid.references,
                  s->grid.max_in_froxel, s->grid.overflowed, s->grid.dropped, s->grid.bin_ms, s->cascades, s->cascades_rendered,
                  L->ix_builds);
}

/* ── materials ──────────────────────────────────────────────────────── */

static bool lit_type(t3_material_type t) {
  return t == T3_MESH_LAMBERT_MATERIAL || t == T3_MESH_PHONG_MATERIAL || t == T3_MESH_STANDARD_MATERIAL ||
         t == T3_MESH_PHYSICAL_MATERIAL || t == T3_MESH_TOON_MATERIAL;
}

/* every lit material in the scene carries the parts that are on (cluster,
 * csm) and not the others, composed with the parts it already has
 * (cartwheel/shading.h): terrain's surface parts and the GI parts compose
 * with them; a material with any other extension of its own keeps it alone */
static bool composes(const char *ext) {
  static const char *const ok[] = { "terrain", "terrainlow", "terrainmin", "terrainfx", "terrainfxlow", "terrainfxmin", "terrainfxuv", "terrainfxlowuv", "terrainfxminuv", "terrainfar", PART, PART_IES, PART_NS, "csm", "plain", "gi", "gimrt", "gimrta", "gimrtn", "gimrtna", "meshdecal", "foliage" };
  if (!ext) return true;
  for (const char *p = ext; *p;) {
    const char *e = strchr(p, '_');
    size_t len = e ? (size_t)(e - p) : strlen(p);
    bool known = false;
    for (size_t i = 0; i < sizeof ok / sizeof ok[0] && !known; i++) known = strlen(ok[i]) == len && !strncmp(ok[i], p, len);
    if (!known && len < 16) { /* a project part (cartwheel/shading.h) registered with the renderer composes too */
      char part[16];
      memcpy(part, p, len);
      part[len] = 0;
      known = cw_shading_part_known(part);
    }
    if (!known) return false;
    if (!e) break;
    p = e + 1;
  }
  return true;
}

/* What marking does to a material is a function of its extension and the
 * parts that are on, so it is remembered: an extension id that marking (with
 * these parts on) leaves as it is, and whether it counts, indexed by the id.
 * A city's thousands of materials then cost an array read each, not a
 * composed name each. (Extension ids are small: three.c numbers them as
 * they are first named.) */
typedef struct mark_memo { uint32_t known, counts; } mark_memo; /* known, counts: bit `on` (ON_CLUSTER | ON_CSM | ON_PLAIN | ON_IES | ON_SHADOW) */
static mark_memo *memo;
static int memo_cap;

static int mark_one(t3_material *mt, int on) {
  bool ies = (on & ON_CLUSTER) && (on & ON_IES), cluster = (on & ON_CLUSTER) && !ies && (on & ON_SHADOW),
       ns = (on & ON_CLUSTER) && !ies && !(on & ON_SHADOW), csm = on & ON_CSM;
  /* the plain part (effects detail Very Low): the physically based materials only, whose model it replaces */
  bool plain = (on & ON_PLAIN) && (mt->type == T3_MESH_STANDARD_MATERIAL || mt->type == T3_MESH_PHYSICAL_MATERIAL);
  uint16_t from = mt->extension;
  if (from < memo_cap && memo[from].known >> on & 1) return memo[from].counts >> on & 1;
  int counts = 0;
  const char *ext = t3_material_get_extension(mt);
  if (composes(ext)) {
    /* (the one going first: a material holds a bounded number of parts) */
    if (!cluster) cw_shading_remove(mt, PART);
    if (!ies) cw_shading_remove(mt, PART_IES);
    if (!ns) cw_shading_remove(mt, PART_NS);
    if (cluster) cw_shading_add(mt, PART);
    if (ns) cw_shading_add(mt, PART_NS);
    if (ies) cw_shading_add(mt, PART_IES);
    if (csm) cw_shading_add(mt, "csm");
    else cw_shading_remove(mt, "csm");
    if (plain) cw_shading_add(mt, "plain");
    else cw_shading_remove(mt, "plain");
    counts = cluster || ies || ns || csm;
  }
  /* (only a fixed point is remembered: one that marking leaves as it is) */
  if (mt->extension == from) {
    if (from >= memo_cap) {
      int cap = CW_MAX(64, from * 2 + 1);
      memo = cw_realloc(memo, (size_t)cap * sizeof *memo, CW_MEM_RENDER);
      memset(memo + memo_cap, 0, (size_t)(cap - memo_cap) * sizeof *memo);
      memo_cap = cap;
    }
    memo[from].known |= 1u << on;
    memo[from].counts |= (uint32_t)counts << on;
  }
  return counts;
}

/* ── the fill hook ──────────────────────────────────────────────────── */

static bool capture_mode_off(void) {
  static int off = -1;
  if (off < 0) { const char *e = getenv("CW_TEST_LIGHTING_NO_CAPTURE_MODE"); off = e && atoi(e); }
  return off;
}
void cw__lighting_capture(cw_tree *t, bool on) {
  lighting *L = t ? cw_tree_slot(t, "lighting") : NULL;
  if (L) L->capture = on && !capture_mode_off();
}
/* the capture's lights: one record of every light in light_tex (at most 255, a record's count), their items in order */
static int pow2_at_least(int v);
static void capture_lists(lighting *L) {
  int m = CW_MIN(L->n_tex, 255), texels = CW_MAX((m + 1) / 2, 1), iw = pow2_at_least(texels);
  if (!L->cap_rec) L->cap_rec = t3_data_texture_new_format(1, 1, NULL, T3_RED_INTEGER_FORMAT, T3_UNSIGNED_INT_TYPE);
  ((uint32_t *)L->cap_rec->pixels)[0] = (uint32_t)m; /* first item 0, count m */
  L->cap_rec->version++;
  if (!L->cap_items || L->cap_items->width != iw) {
    if (L->cap_items) t3_release(L->cap_items);
    L->cap_items = t3_data_texture_new_format(iw, 1, NULL, T3_RED_INTEGER_FORMAT, T3_UNSIGNED_INT_TYPE);
  }
  uint16_t *it = (uint16_t *)L->cap_items->pixels;
  memset(it, 0, (size_t)iw * 4);
  for (int k = 0; k < m; k++) it[k] = (uint16_t)k; /* (two a texel, the even one in the low half) */
  L->cap_items->version++;
  L->cap_items_w = iw;
}
/* light_tex as seen from cam: the view-space rows (position; spot direction or an IES profile's axes) again */
static t3_texture *capture_lights(lighting *L, const t3_camera *cam) {
  if (L->cap_src != L->light_tex || L->cap_ver != L->light_tex->version) {
    L->capv_n = 0;
    L->cap_src = L->light_tex;
    L->cap_ver = L->light_tex->version;
    capture_lists(L);
  }
  const t3_mat4 *v = &cam->matrix_world_inverse;
  for (int i = 0; i < L->capv_n; i++)
    if (!memcmp(L->capv[i].view, v->e, sizeof L->capv[i].view)) return L->capv[i].tex;
  if (L->capv_n == L->capv_cap) {
    int cap = L->capv_cap ? L->capv_cap * 2 : 8;
    L->capv = cw_realloc(L->capv, (size_t)cap * sizeof *L->capv, CW_MEM_RENDER);
    memset(L->capv + L->capv_cap, 0, (size_t)(cap - L->capv_cap) * sizeof *L->capv);
    L->capv_cap = cap;
  }
  struct capv *e = &L->capv[L->capv_n++];
  memcpy(e->view, v->e, sizeof e->view);
  int w = L->light_tex->width, h = L->light_tex->height;
  if (!e->tex || e->tex->width != w || e->tex->height != h) {
    if (e->tex) t3_release(e->tex);
    e->tex = t3_data_texture_new_typed(w, h, NULL, T3_FLOAT_TYPE);
  }
  float *px = (float *)e->tex->pixels;
  memcpy(px, L->light_tex->pixels, (size_t)w * h * 4 * sizeof(float));
  for (int i = 0; i < L->n_tex && i < L->lights.count; i++) {
    const t3_light *l = L->lights.data[i].l;
    t3_vec3 wp = t3_mat4_get_position(&l->base.matrix_world), vp = t3_vec3_apply_mat4(wp, v);
    float *t0 = px + 4 * (size_t)i, *t2 = t0 + 8 * (size_t)w, *t10 = t0 + 40 * (size_t)w;
    t0[0] = vp.x, t0[1] = vp.y, t0[2] = vp.z;
    if (t2[3] == -3) { /* an IES profile: the light's -Z and +Y axes */
      const float *m = l->base.matrix_world.e;
      t3_vec3 z = t3_vec3_normalize(t3_vec3_transform_direction(t3_v3(m[8], m[9], m[10]), v));
      t3_vec3 y = t3_vec3_normalize(t3_vec3_transform_direction(t3_v3(m[4], m[5], m[6]), v));
      t2[0] = z.x, t2[1] = z.y, t2[2] = z.z;
      t10[0] = y.x, t10[1] = y.y, t10[2] = y.z;
    } else if (t2[3] >= -1.5f && l->target) { /* a spot light: from its target to it */
      t3_vec3 tp = t3_mat4_get_position(&l->target->matrix_world);
      t3_vec3 d = t3_vec3_normalize(t3_vec3_transform_direction(t3_vec3_sub(wp, tp), v));
      t2[0] = d.x, t2[1] = d.y, t2[2] = d.z;
    }
  }
  e->tex->version++;
  return e->tex;
}
static void fill_cluster_part(t3_extension_ctx *c, lighting *L, bool shadows) {
  lights_join(L);
  const t3_camera *cam = L->capture && L->light_tex ? t3_extension_camera(c) : NULL;
  if (cam) {
    /* a capture's camera: its own view space, every light in one cluster */
    static const float grid1[4] = { 1, 1, 1, 1 };
    t3_texture *lt = capture_lights(L, cam);
    float depth1[4] = { 0, 0, (float)L->cap_items_w, L->atlas_px };
    cw_ext_uniform(c, "clusterGrid", grid1, 4);
    cw_ext_uniform(c, "clusterDepth", depth1, 4);
    cw_ext_texture(c, "clusterLights", lt);
    cw_ext_texture(c, "clusterRecords", L->cap_rec);
    cw_ext_texture(c, "clusterItems", L->cap_items);
    if (shadows) cw_ext_texture(c, "clusterShadows", L->shadow_tex);
    return;
  }
  if (L->lv_n > 1) { /* one-pass split screen: the draw's view */
    const t3_camera *dc = t3_extension_camera(c);
    /* (a render of a view's own pass with a camera of its own, a planar water's, say: that view's, as a view drawn on its
     * own lights it) */
    int cur = cw__array_view_now;
    bool own = dc && dc != L->lv0_cam && cur > 0 && cur < L->lv_n;
    for (int k = 1; k < L->lv_n && own; k++) own = dc != L->lv[k].cam;
    for (int k = 1; k < L->lv_n; k++)
      if (((dc && dc == L->lv[k].cam) || (own && k == cur)) && L->lv[k].light_tex) {
        const struct lview *v = &L->lv[k];
        cw_ext_uniform(c, "clusterGrid", v->grid_u, 4);
        cw_ext_uniform(c, "clusterDepth", v->depth_u, 4);
        cw_ext_texture(c, "clusterLights", v->light_tex);
        cw_ext_texture(c, "clusterRecords", v->rec_tex);
        cw_ext_texture(c, "clusterItems", v->item_tex);
        if (shadows) cw_ext_texture(c, "clusterShadows", L->shadow_tex);
        if (L->ies_tex) cw_ext_texture(c, "clusterIes", L->ies_tex);
        return;
      }
  }
  cw_ext_uniform(c, "clusterGrid", L->grid_u, 4);
  cw_ext_uniform(c, "clusterDepth", L->depth_u, 4);
  cw_ext_texture(c, "clusterLights", L->light_tex);
  cw_ext_texture(c, "clusterRecords", L->rec_tex);
  cw_ext_texture(c, "clusterItems", L->item_tex);
  if (shadows) cw_ext_texture(c, "clusterShadows", L->shadow_tex);
  if (L->ies_tex) cw_ext_texture(c, "clusterIes", L->ies_tex); /* (the clusteries program alone samples it) */
}

static void fill_cluster(t3_extension_ctx *c, void *user) { fill_cluster_part(c, user, true); }
/* clusterns: the same values without the shadow atlas, which its programs do not read */
static void fill_clusterns(t3_extension_ctx *c, void *user) { fill_cluster_part(c, user, false); }
static void fill_plain(t3_extension_ctx *c, void *user) {
  (void)c;
  (void)user;
}
static void fill_csm(t3_extension_ctx *c, void *user) {
  lighting *L = user;
  if (L->csm) cw__csm_fill(L->csm, c, L->capture ? t3_extension_camera(c) : NULL);
}
/* the cluster and csm parts' values are the render's (its camera, the frame's lights and cascades) but csmReceive:
 * set once a render a program (three.c's render hook) where three.c has it; CW_TEST_RENDER_FILL=0 sets them every draw */
void cw__shading_part_render(t3_renderer *r, const char *name, t3_extension_fill fill, void *user);
static bool render_fill_on(void) {
#ifdef T3_EXTENSION_RENDER
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_RENDER_FILL"); v = !(e && !strcmp(e, "0")); }
  return v;
#else
  return false;
#endif
}
static void fill_none(t3_extension_ctx *c, void *user) { (void)c, (void)user; }
static void fill_csm_render(t3_extension_ctx *c, void *user) {
  lighting *L = user;
  if (L->csm) cw__csm_fill_render(L->csm, c, L->capture ? t3_extension_camera(c) : NULL);
}
static void fill_csm_draw(t3_extension_ctx *c, void *user) {
  lighting *L = user;
  if (L->csm) cw__csm_fill_draw(L->csm, c);
}

void cw__lighting_csm_light(cw_tree *t, t3_light *sun, const cw__csm_cfg *cfg) {
  lighting *L = lighting_of(t);
  if (L->sun_next) return;
  L->sun_next = sun;
  L->cfg_next = *cfg;
}

int cw__lighting_csm_texels(cw_tree *t, float *depth_end, float *texel) {
  lighting *L = t ? cw_tree_slot(t, "lighting") : NULL;
  return L && L->csm ? cw__csm_texels(L->csm, depth_end, texel) : 0;
}

bool cw__lighting_takes(cw_tree *t, const t3_object *light) {
  lighting *L = t ? cw_tree_slot(t, "lighting") : NULL;
  if (!L) return false;
  for (int i = 0; i < L->taken.count; i++)
    if (&L->taken.data[i].light->base == light) return true;
  if (L->sun_taken && &L->sun->base == light) return true;
  return L->sun_next && &L->sun_next->base == light;
}

/* ── the scene index ────────────────────────────────────────────────── */

/* the taken lights back on their layers (a light whose layers the game set
 * while it was out keeps the game's) */
static void give_back(lighting *L) {
  for (int i = 0; i < L->taken.count; i++) {
    t3_object *o = &L->taken.data[i].light->base;
    if (!o->layers) o->layers = L->taken.data[i].layers;
    t3_release(L->taken.data[i].light);
  }
  cw_array_clear(&L->taken);
  if (L->sun_taken) {
    if (!L->sun->base.layers) L->sun->base.layers = L->sun_layers;
    t3_release(L->sun);
    L->sun_taken = false;
  }
}

static bool mesh_kind(const t3_object *o) {
  return o->type == T3_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_SKINNED_MESH || o->type == T3_BATCHED_MESH;
}

/* what a mesh's slots are now: their materials and extensions */
static uint64_t slots_sum(const t3_mesh *m) {
  uint64_t h = (uint64_t)m->material_count * 0x9E3779B97F4A7C15ull;
  for (int i = 0; i < m->material_count; i++) {
    const t3_material *mt = m->materials[i];
    h = (h ^ (uint64_t)(uintptr_t)mt) * 0xBF58476D1CE4E5B9ull;
    h = (h ^ (mt ? (uint64_t)mt->extension << 1 | 1 : 0)) * 0x94D049BB133111EBull;
  }
  return h;
}

static int mark_mesh(t3_mesh *m, int on) {
  int n = 0;
  for (int i = 0; i < m->material_count; i++) {
    t3_material *mt = m->materials[i];
    if (mt && lit_type(mt->type)) n += mark_one(mt, on);
  }
  return n;
}

/* every omni and spot light and every mesh, in scene order (invisible ones
 * too: a view's visibility is read when the view draws) */
static void index_walk(lighting *L, t3_object *o) {
  if (o->type == T3_POINT_LIGHT || o->type == T3_SPOT_LIGHT) {
    t3_retain(o); /* (read again by each view: one a view hook removes stays alive) */
    cw_array_push(&L->ix_lights, (t3_light *)o);
  }
  else if (mesh_kind(o)) cw_array_push(&L->ix_meshes, ((ix_mesh){ (t3_mesh *)o, 0, -1 }));
  for (int i = 0; i < o->child_count; i++) index_walk(L, o->children[i]);
}
static void index_build(lighting *L, t3_scene *sc) {
  CW_PROFILE_SCOPE("lighting.index");
  for (int i = 0; i < L->ix_lights.count; i++) t3_release(L->ix_lights.data[i]);
  cw_array_clear(&L->ix_lights);
  cw_array_clear(&L->ix_meshes);
  index_walk(L, &sc->base);
  L->ix_scene = sc;
  L->ix_graph = t3_graph_version();
  L->ix_builds++;
}

/* every lit material of the index carries the parts that are on: a mesh is
 * looked at again only when its slots changed (a material swapped, an
 * extension changed) or the parts did. The count of lit slots that draw
 * with a part. */
static int index_mark(lighting *L, int on) {
  CW_PROFILE_SCOPE("lighting.materials");
  int n = 0;
  bool all = on != L->ix_on;
  /* CW_TEST_NO_REMARK=1 (a test control): materials are not marked again (cw_test_env: from frame 2 on every host) */
  bool once = cw_test_env("CW_TEST_NO_REMARK") != NULL;
  if (once && L->marked && on == L->ix_on) return L->materials;
  for (int i = 0; i < L->ix_meshes.count; i++) {
    ix_mesh *x = &L->ix_meshes.data[i];
    uint64_t sum = slots_sum(x->m);
    if (all || x->counts < 0 || sum != x->sum) {
      x->counts = mark_mesh(x->m, on);
      x->sum = slots_sum(x->m); /* (marking changed the extensions) */
    }
    n += x->counts;
  }
  L->ix_on = on;
  return n;
}

/* the same, walking the scene: for a view whose parts differ from the
 * frame's (a sun on other layers), where the index may be out of date */
static int mark_walk(t3_object *o, int on) {
  int n = mesh_kind(o) ? mark_mesh((t3_mesh *)o, on) : 0;
  for (int i = 0; i < o->child_count; i++) n += mark_walk(o->children[i], on);
  return n;
}

/* the light is under the scene with every ancestor visible */
static bool shown_in(const t3_object *o, const t3_scene *sc) {
  for (; o; o = o->parent) {
    if (!o->visible) return false;
    if (o == &sc->base) return true;
  }
  return false;
}

/* the clustered lights leave three.c's list for the frame: the shadowless
 * omni (and spot) lights, and with shadow_atlas the shadowed ones too; the
 * rest stay three.c's (forward) */
static bool clusters(const lighting *L, const t3_light *l) {
  if (l->base.type == T3_SPOT_LIGHT && !L->s.cluster_spot_lights) return false;
  return !(l->base.cast_shadow && l->shadow) || L->s.shadow_atlas;
}
/* does a light the clustered lights take cast a shadow (a tile of the atlas)? the scene's lights, whether shown or not,
 * so the materials keep one program while a shadowed light comes and goes from view */
static bool shadows_clustered(const lighting *L) {
  for (int i = 0; i < L->ix_lights.count; i++) {
    const t3_light *l = L->ix_lights.data[i];
    if (l->base.cast_shadow && l->shadow && clusters(L, l)) return true;
  }
  return false;
}
static void take_lights(lighting *L) {
  for (int i = 0; i < L->ix_lights.count; i++) {
    t3_light *l = L->ix_lights.data[i];
    if (!clusters(L, l)) continue;
    taken t = { l, l->base.layers };
    t3_retain(l);
    cw_array_push(&L->taken, t);
    l->base.layers = 0;
  }
}

/* a material three.c is about to draw (material_hook.c): the parts that are on this frame */
void cw__lighting_material(void *p, t3_material *m) {
  lighting *L = p;
  if (L->marked && L->ix_on >= 0 && lit_type(m->type)) mark_one(m, L->ix_on);
}

static int cmp_light(const void *a, const void *b) {
  const cl_light *x = a, *y = b;
  /* nearest first (descending view z), ties by id: a full cluster keeps its nearest lights
   * (r187 sorts the other way for its z-range culling, which binning here does not need) */
  if (x->vz != y->vz) return x->vz > y->vz ? -1 : 1;
  return x->id < y->id ? -1 : x->id > y->id;
}

static int pow2_at_least(int v) {
  int p = 1;
  while (p < v) p <<= 1;
  return p;
}

static double wall_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec * 1e-6;
}

/* The IES atlas: the distinct profile textures (three.c IESLoader textures: RGBA half floats, 180 wide, 1 or 360
 * rows) of the scene's clustered lights. True when there is one. */
static const ies_slot *ies_find(const lighting *L, const t3_texture *t) {
  for (int i = 0; i < L->ies_slots.count; i++)
    if (L->ies_slots.data[i].tex == t) return &L->ies_slots.data[i];
  return NULL;
}
static bool ies_usable(const t3_texture *t) {
  return t && t->pixels && t->type == T3_HALF_FLOAT_TYPE && t->width == IES_W && (t->height == 1 || t->height == 360);
}
static bool ies_update(lighting *L) {
  const t3_texture *want[64];
  int n = 0;
  bool same = true;
  for (int i = 0; i < L->ix_lights.count; i++) {
    const t3_light *l = L->ix_lights.data[i];
    const t3_texture *t = l->ies_map;
    if (!ies_usable(t) || !clusters(L, l)) continue;
    bool dup = false;
    for (int k = 0; k < n; k++) dup |= want[k] == t;
    if (dup) continue;
    if (n == 64) {
      static bool said;
      if (!said) cw_warn("lighting: more than 64 different IES profiles in one scene: the rest light as plain lights");
      said = true;
      break;
    }
    const ies_slot *s = ies_find(L, t);
    same &= s && s->version == t->version;
    want[n++] = t;
  }
  if (!n) return false;
  if (same && n == L->ies_slots.count && L->ies_tex) return true;
  /* lay the profiles out again: the 2D ones a column each, then the one-row ones */
  cw_array_clear(&L->ies_slots);
  int cols = 0, ones = 0;
  for (int k = 0; k < n; k++) {
    if (want[k]->height > 1) cw_array_push(&L->ies_slots, ((ies_slot){ want[k], want[k]->version, IES_W * cols++, 0, 360 }));
  }
  for (int k = 0; k < n; k++) {
    if (want[k]->height > 1) continue;
    if (ones % IES_COL_ROWS == 0) cols++;
    cw_array_push(&L->ies_slots, ((ies_slot){ want[k], want[k]->version, IES_W * (cols - 1), ones % IES_COL_ROWS, 1 }));
    ones++;
  }
  if (L->ies_tex) t3_release(L->ies_tex);
  L->ies_tex = t3_data_texture_new_typed(IES_W * cols, IES_COL_ROWS, NULL, T3_HALF_FLOAT_TYPE);
  L->ies_tex->min_filter = L->ies_tex->mag_filter = T3_LINEAR;
  uint16_t *dst = (uint16_t *)L->ies_tex->pixels;
  int aw = IES_W * cols;
  for (int i = 0; i < L->ies_slots.count; i++) {
    const ies_slot *s = &L->ies_slots.data[i];
    const uint16_t *src = (const uint16_t *)s->tex->pixels;
    for (int r = 0; r < s->rows + (s->rows > 1); r++) /* (the row after a 2D profile's last is its first again) */
      memcpy(dst + 4 * ((size_t)(s->y + r) * aw + s->x), src + 4 * (size_t)IES_W * (r % s->rows), 4 * IES_W * sizeof *dst);
  }
  return true;
}

/* What does not depend on the view, once a frame (split screen runs the
 * pass once per view): the lights given back and taken again, the scene
 * index and the materials' parts. False: nothing to do this frame. */
static void frame_part(lighting *L, cw_pass_ctx *ctx) {
  CW_PROFILE_SCOPE("lighting.frame");
  give_back(L);
  L->sun = L->sun_next;
  L->cfg = L->cfg_next;
  L->sun_layers = L->sun ? L->sun->base.layers : 0;
  L->sun_next = NULL; /* (its node registers it again next frame) */
  bool clustered = L->s.mode == CW_LIGHTING_CLUSTERED, plain = plain_wanted();
  if (!clustered && !L->sun && !plain) {
    if (L->marked) mark_walk(&ctx->scene3d->base, 0);
    L->marked = false;
    L->ix_on = -1;
    L->ix_scene = NULL;
    return;
  }
  if (ctx->scene3d->auto_update) t3_object_update_matrix_world(ctx->scene3d, false);
  if (L->ix_scene != ctx->scene3d) L->ix_on = -1;
  /* the index is built again only when the scene's structure moved (t3_graph_version: an object added, removed or
   * reparented anywhere, a layers change): a city's tens of thousands of meshes walked and listed every frame cost
   * more than the rest of the pass. Material swaps and extension changes are caught by index_mark's slot sums.
   * CW_TEST_LIGHTS_STALE=1 (a test control): the index is not rebuilt (read each frame through cw_test_env, so a cart
   * host's env request reaches it from frame 2); CW_TEST_LIGHTS_REINDEX=1: built every frame, as it was before (the
   * control of the index-builds check in tests/unit/lighting_changes.c) */
  bool stale = cw_test_env("CW_TEST_LIGHTS_STALE") != NULL, every = cw_test_env("CW_TEST_LIGHTS_REINDEX") != NULL;
  bool built = L->ix_scene != ctx->scene3d || (!stale && (every || L->ix_graph != t3_graph_version()));
  if (built) index_build(L, ctx->scene3d);
  /* the parts as most views want them: cluster, and csm with a sun (a view
   * whose sun is on other layers, or whose cascades cannot be made, marks
   * again for itself) */
  L->ies_on = clustered && ies_update(L);
  L->shadow_on = clustered && shadows_clustered(L);
  int on = (clustered ? ON_CLUSTER : 0) | (L->sun ? ON_CSM : 0) | (plain ? ON_PLAIN : 0) | (L->ies_on ? ON_IES : 0) |
           (L->shadow_on ? ON_SHADOW : 0);
  /* with three.c's material hook (material_hook.c) the materials are marked as they are drawn: the walk of every mesh
   * runs only when the index was built again (a new mesh, a material a hidden mesh holds) */
  bool hooked = cw__material_hook_bind(ctx->renderer, CW__MH_LIGHTING, L);
  if (hooked) L->hook_r = ctx->renderer;
  if (!hooked || built || !L->marked) L->materials = index_mark(L, on);
  else L->ix_on = on;
  L->marked = true;
  if (clustered) take_lights(L);
}

/* The cluster part's textures before this view's are made: the materials are marked
 * before the shadow draws now, so the casters' programs carry the part, and its
 * hook leaving a texture unset skips the draw (the first frame's cascades and
 * tiles were drawn with no casters, then kept as unchanged) */
static void first_inputs(lighting *L, cw_pass_ctx *ctx) {
  if (!L->light_tex) {
    L->light_tex = t3_data_texture_new_typed(16, ROWS, NULL, T3_FLOAT_TYPE);
    memset(L->light_tex->pixels, 0, (size_t)16 * ROWS * 4 * sizeof(float));
  }
  if (!L->rec_tex || !L->item_tex) {
    int rw, iw;
    cw_froxel_grid_textures(L->grid, &L->rec_tex, &rw, &L->item_tex, &iw);
  }
  if (!L->shadow_tex) {
    if (!L->atlas) L->atlas = cw__atlas_new();
    cw__atlas_update(L->atlas, ctx, NULL, 0, L->s.shadow_atlas_size, 0, true, NULL);
    L->shadow_tex = cw__atlas_texture(L->atlas);
    L->atlas_px = (float)(L->shadow_tex ? L->shadow_tex->width : 1);
  }
}

static void pass_lights_view(cw_pass_ctx *ctx, void *user);
static void lv_swap(lighting *L, struct lview *v) {
  lights_join(L);
  cw_froxel_grid *g = L->grid; L->grid = v->grid; v->grid = g;
  t3_texture *t = L->light_tex; L->light_tex = v->light_tex; v->light_tex = t;
  t = L->rec_tex; L->rec_tex = v->rec_tex; v->rec_tex = t;
  t = L->item_tex; L->item_tex = v->item_tex; v->item_tex = t;
  float f[4];
  memcpy(f, L->grid_u, sizeof f); memcpy(L->grid_u, v->grid_u, sizeof f); memcpy(v->grid_u, f, sizeof f);
  memcpy(f, L->depth_u, sizeof f); memcpy(L->depth_u, v->depth_u, sizeof f); memcpy(v->depth_u, f, sizeof f);
  int n = L->n_tex; L->n_tex = v->n_tex; v->n_tex = n;
}
/* One-pass split screen (ctx->view_count > 0): each view's clusters over its own rectangle, a view after the first in
 * its own slot. The cascaded sun is fitted to one camera and drawn by the csm part for every draw, so a frame that
 * uses it cannot be drawn in one pass: the pass says so for the next frame (and starts out saying it cannot). */
/* one-pass split screen: view j's shadowed lights' rows as the atlas holds them now (a later view laid the tiles out
 * again or drew some anew); false when one of them lost its tile */
static bool vshadow_follow(lighting *L, int j) {
  t3_texture *tex = j ? L->lv[j].light_tex : L->light_tex;
  if (!tex) return true;
  const struct vshadow *vs = &L->vsh[j];
  float *px = (float *)tex->pixels;
  int w = tex->width;
  bool soft = cw__quality_soft_shadows();
  for (int k = 0; k < vs->n; k++) {
    int i = vs->col[k];
    float *row[10];
    for (int r = 0; r < 10; r++) row[r] = px + 4 * ((size_t)i + (size_t)r * (size_t)w);
    cw__shadow_out o;
    if (!cw__atlas_lookup(L->atlas, vs->l[k], &o)) {
      if (row[3][1] != 0) return false;
      continue;
    }
    const t3_light_shadow *sh = vs->l[k]->shadow;
    row[3][1] = (float)o.type, row[3][2] = sh->bias, row[3][3] = sh->normal_bias;
    if (o.type == 1) memcpy(row[4], o.mat, 4 * sizeof(float)), memcpy(row[5], o.mat + 4, 4 * sizeof(float)),
                     memcpy(row[6], o.mat + 8, 4 * sizeof(float)), memcpy(row[7], o.mat + 12, 4 * sizeof(float));
    else {
      row[4][0] = o.pos.x, row[4][1] = o.pos.y, row[4][2] = o.pos.z, row[4][3] = o.near;
      row[5][0] = o.far;
    }
    row[8][0] = o.rect[0], row[8][1] = o.rect[1], row[8][2] = o.rect[2], row[8][3] = soft ? sh->radius : 0;
    row[9][0] = sh->intensity;
  }
  tex->version++;
  return true;
}

static void pass_lights(cw_pass_ctx *ctx, void *user) {
  lighting *L = user;
  int k = ctx->view_count > 0 ? ctx->view_index : -1;
  if (k < 0) {
    L->lv_n = 0;
    pass_lights_view(ctx, user);
  } else {
    int keep_w = ctx->width, keep_h = ctx->height;
    ctx->width = ctx->view_rect[2], ctx->height = ctx->view_rect[3];
    if (k > 0) {
      if (!L->lv[k].grid) L->lv[k].grid = cw_froxel_grid_new();
      lv_swap(L, &L->lv[k]);
    }
    uint64_t layout0 = cw__atlas_layout_key(L->atlas);
    L->cur_view = k;
    L->vsh[k].n = 0;
    pass_lights_view(ctx, user);
    if (k > 0) {
      lv_swap(L, &L->lv[k]);
      L->lv[k].cam = ctx->camera;
    } else L->lv0_cam = ctx->camera;
    L->lv_n = ctx->view_count;
    ctx->width = keep_w, ctx->height = keep_h;
    /* the atlas this view left is the one every view samples: the earlier views' rows follow it */
    cw__atlas_info ai = { 0 };
    if (L->atlas) cw__atlas_get_info(L->atlas, &ai);
    /* (drawn view by view, ctx->pipeline->arr_part, each view's scene samples the atlas as its own pass left it) */
    L->vsh[k].casters = L->vsh[k].n ? ai.casters : 0;
    /* (recorded together, one atlas for every view: a view whose shadow casters are not the first view's, its own
     * masked objects or small casters culled from its camera, cannot share it; drawn and sent view by view, each view's
     * scene samples the tiles its own casters drew) */
    if (k > 0 && !ctx->pipeline->arr_part && L->vsh[k].n && L->vsh[0].n && L->vsh[k].casters != L->vsh[0].casters)
      cw__pipeline_array_refuse(ctx, "lights");
    else if (k > 0 && !ctx->pipeline->arr_part && (ai.faces_rendered > 0 || cw__atlas_layout_key(L->atlas) != layout0))
      for (int j = 0; j < k; j++)
        if (!vshadow_follow(L, j)) {
          cw__pipeline_array_refuse(ctx, "lights");
          break;
        }
  }
  /* the cascaded sun is fitted to each view's camera and its maps drawn for it: a view's cascades would have to be
   * kept until the one scene render, a set of maps a view, for no saving in their drawing. A frame that uses it is
   * drawn view by view (this frame's views from the first that met it; the pass says so for the frames after it) */
  bool csm = L->stats.cascades > 0 || L->sun_taken;
  if (csm && k >= 0) cw__pipeline_array_refuse(ctx, "lights");
  cw__pipeline_set_pass_views(ctx->pipeline, "lights", csm ? CW_PASS_VIEWS_NONE : CW_PASS_VIEWS_EACH);
}
/* CW_LIGHTING_TRACE, read once (a getenv each frame was a scan of the environment) */
static bool lighting_trace(void) {
  static int v = -1;
  if (v < 0) v = getenv("CW_LIGHTING_TRACE") != NULL;
  return v;
}
static void pass_lights_view(cw_pass_ctx *ctx, void *user) {
  CW_PROFILE_SCOPE("lighting.pass");
  lighting *L = user;
  lights_join(L); /* (the last frame's, if nothing drew with it) */
  double t0 = wall_ms(), tg = 0, tb = 0;
  if (lighting_trace() && ctx->renderer) { const char *e = t3_renderer_last_error(ctx->renderer); if (e && *e) cw_info("three.c: %s", e); }
  memset(&L->stats, 0, sizeof L->stats);
  if (!ctx->renderer || !ctx->camera || !ctx->scene3d) {
    give_back(L);
    L->sun_next = NULL;
    return;
  }
  static int each_view = -1; /* CW_TEST_LIGHTS_EACH_VIEW=1 (a perf check's control): the frame's work again each view */
  if (each_view < 0) each_view = getenv("CW_TEST_LIGHTS_EACH_VIEW") != NULL;
  if (L->frame_done != ctx->frame + 1 || L->frame_pipe != ctx->pipeline || L->frame_scene != ctx->scene3d || each_view) {
    frame_part(L, ctx);
    L->frame_done = ctx->frame + 1;
    L->frame_pipe = ctx->pipeline;
    L->frame_scene = ctx->scene3d;
  }
  bool clustered = L->s.mode == CW_LIGHTING_CLUSTERED;
  t3_light *sun = L->sun;
  if (sun && !(L->sun_layers & ctx->camera->base.layers)) sun = NULL;
  if (L->plain_hooked != ctx->renderer) {
    /* the plain part has no values: an empty hook, so its draws are never skipped for want of one */
    cw_shading_part(ctx->renderer, "plain", fill_plain, NULL);
    cw_shading_part_batching(ctx->renderer, "plain", true);
    L->plain_hooked = ctx->renderer;
  }
  if (!clustered && !L->sun) return;
  if (L->hooked != ctx->renderer) {
    if (render_fill_on()) {
      cw_shading_part(ctx->renderer, PART, fill_none, L);
      cw_shading_part(ctx->renderer, PART_IES, fill_none, L);
      cw_shading_part(ctx->renderer, PART_NS, fill_none, L);
      cw_shading_part(ctx->renderer, "csm", fill_csm_draw, L);
      cw__shading_part_render(ctx->renderer, PART, fill_cluster, L);
      cw__shading_part_render(ctx->renderer, PART_IES, fill_cluster, L);
      cw__shading_part_render(ctx->renderer, PART_NS, fill_clusterns, L);
      cw__shading_part_render(ctx->renderer, "csm", fill_csm_render, L);
    } else {
      cw_shading_part(ctx->renderer, PART, fill_cluster, L);
      cw_shading_part(ctx->renderer, PART_IES, fill_cluster, L);
      cw_shading_part(ctx->renderer, PART_NS, fill_clusterns, L);
      cw_shading_part(ctx->renderer, "csm", fill_csm, L);
    }
    L->hooked = ctx->renderer;
    L->batching = -1;
  }
  if (L->batching != (int)L->s.batching) {
    /* neither hook reads the object beyond receive_shadow, which a batch shares */
    cw_shading_part_batching(ctx->renderer, PART, L->s.batching);
    cw_shading_part_batching(ctx->renderer, PART_IES, L->s.batching);
    cw_shading_part_batching(ctx->renderer, PART_NS, L->s.batching);
    cw_shading_part_batching(ctx->renderer, "csm", L->s.batching);
    L->batching = L->s.batching;
  }
  /* the cascaded sun: drawn by the csm part, so out of three.c's list (it
   * stays out for the frame's other views; a view without cascades gives it
   * back) */
  bool csm = false;
  /* GL: the engine's own passes ran since three.c last drew (in split screen the
   * previous view's post chain): three.c's idea of what is bound (its vertex
   * array, programs, textures) is stale before the cascades and the atlas draw.
   * The cascades of a second view drew with another pass's vertex array (no
   * index buffer: a crash in the driver). */
  if (cw_gpu_backend() != CW_GPU_WEBGPU) t3_renderer_reset_bindings(ctx->renderer);
  if (clustered) first_inputs(L, ctx);
  /* the clustered lights gathered and their binning started before the sun's cascades: a worker bins them while this
   * thread draws the cascades' casters (CW_TEST_FROXEL_BIN_INLINE=1 bins them on this thread, as before) */
  int n = 0, w = 0, spots = 0;
  float *px = NULL;
  uint32_t cam_layers = ctx->camera->base.layers;
  cw_job *bin_job = NULL;
  if (clustered) {
    /* this view's clustered lights: the taken ones shown here, on its layers;
     * the forward ones only counted */
    cw_array_clear(&L->lights);
    for (int i = 0; i < L->taken.count; i++) {
      const taken *tk = &L->taken.data[i];
      t3_light *l = tk->light;
      if (!(tk->layers & cam_layers) || !shown_in(&l->base, ctx->scene3d)) continue;
      /* a dark light lights nothing (and is out of three.c's list too) */
      if (!(l->intensity > 0 && (l->color.r > 0 || l->color.g > 0 || l->color.b > 0))) continue;
      cl_light c = { l, l->base.cast_shadow && l->shadow, 0, l->base.id };
      cw_array_push(&L->lights, c);
    }
    tg = wall_ms();
    n = L->lights.count;
    if (n > L->s.max_lights) {
      L->stats.dropped = n - L->s.max_lights;
      if (!L->warned_max) {
        L->warned_max = true;
        cw_warn("lighting: %d clustered lights, more than LightingSettings.max_lights (%d): the last %d in scene order "
                "light nothing; raise max_lights",
                n, L->s.max_lights, n - L->s.max_lights);
      }
      n = L->s.max_lights;
    }
    const t3_mat4 *view = &ctx->view;
    for (int i = 0; i < n; i++) {
      cl_light *c = &L->lights.data[i];
      c->vz = t3_vec3_apply_mat4(t3_mat4_get_position(&c->l->base.matrix_world), view).z;
    }
    qsort(L->lights.data, (size_t)n, sizeof *L->lights.data, cmp_light);
    L->n_tex = n;
    /* the light texture: view-space data, one column a light */
    /* (never narrower than it was: split screen views differ in light counts, and a
     * texture made again each view would cost WebGPU every bind group that samples it) */
    w = pow2_at_least(CW_MAX(n, 16));
    if (L->light_tex && L->light_tex->width > w) w = L->light_tex->width;
    if (!L->light_tex || L->light_tex->width != w) {
      if (L->light_tex) t3_release(L->light_tex);
      L->light_tex = t3_data_texture_new_typed(w, ROWS, NULL, T3_FLOAT_TYPE);
    }
    px = (float *)L->light_tex->pixels;
    memset(px, 0, (size_t)w * ROWS * 4 * sizeof(float));
    if (L->vols_cap < n) {
      L->vols_cap = n + 64;
      L->vols = cw_realloc(L->vols, (size_t)L->vols_cap * sizeof *L->vols, CW_MEM_RENDER);
    }
    spots = 0;
    for (int i = 0; i < n; i++) {
      const t3_light *l = L->lights.data[i].l;
      t3_vec3 wp = t3_mat4_get_position(&l->base.matrix_world);
      t3_vec3 vp = t3_vec3_apply_mat4(wp, view);
      float inten = l->intensity * CW_MAX(l->color.r, CW_MAX(l->color.g, l->color.b));
      float range = l->distance > 0 ? l->distance : sqrtf(inten / CW_MAX(L->s.light_cutoff, 1e-6f));
      float *t0 = px + 4 * (size_t)i, *t1 = t0 + 4 * (size_t)w, *t2 = t1 + 4 * (size_t)w, *t3 = t2 + 4 * (size_t)w;
      t0[0] = vp.x, t0[1] = vp.y, t0[2] = vp.z, t0[3] = range;
      t1[0] = l->color.r * l->intensity, t1[1] = l->color.g * l->intensity, t1[2] = l->color.b * l->intensity;
      t1[3] = l->decay;
      cw_froxel_volume *v = &L->vols[i];
      v->x = vp.x, v->y = vp.y, v->z = vp.z, v->radius = range;
      v->cos_angle = -2;
      t2[3] = -2;
      if (l->base.type == T3_SPOT_LIGHT && l->target) {
        t3_vec3 tp = t3_mat4_get_position(&l->target->matrix_world);
        /* r187 lightTargetDirection: from the target to the light, in view space */
        t3_vec3 d = t3_vec3_normalize(t3_vec3_transform_direction(t3_vec3_sub(wp, tp), view));
        float cc = cw_cos(l->angle), pc = cw_cos(l->angle * (1 - l->penumbra));
        t2[0] = d.x, t2[1] = d.y, t2[2] = d.z, t2[3] = cc;
        t3[0] = pc;
        v->dir[0] = -d.x, v->dir[1] = -d.y, v->dir[2] = -d.z;
        v->cos_angle = cc;
        v->sin_angle = cw_sin(l->angle);
        spots++;
      }
      /* an IES profile: the light's shape comes from the atlas (the cone test and the cone go), read around the light's
       * own axes: the tilt off its -Z, the twist around it from its +Y (three.js r187's IESSpotLightNode reads the
       * same angles from the shadow camera's axes, which are these when the light has no roll) */
      const ies_slot *ies = L->ies_on && l->ies_map ? ies_find(L, l->ies_map) : NULL;
      if (ies) {
        const float *m = l->base.matrix_world.e;
        t3_vec3 z = t3_vec3_normalize(t3_vec3_transform_direction(t3_v3(m[8], m[9], m[10]), view));
        t3_vec3 y = t3_vec3_normalize(t3_vec3_transform_direction(t3_v3(m[4], m[5], m[6]), view));
        float *t10 = t3 + 28 * (size_t)w, *t11 = t10 + 4 * (size_t)w;
        t2[0] = z.x, t2[1] = z.y, t2[2] = z.z, t2[3] = -3;
        t10[0] = y.x, t10[1] = y.y, t10[2] = y.z, t10[3] = (float)ies->x;
        t11[0] = (float)ies->y, t11[1] = ies->rows > 1 ? 360.0f : 0.0f;
        v->cos_angle = -2; /* binned as a sphere: a profile may light outside the cone */
        L->stats.ies++;
      }
    }
    /* the grid over this view (the unjittered projection) */
    /* effects detail keeps fewer lights a cluster on Low and Medium (cartwheel/quality.h) */
    int mpc = (int)((float)L->s.max_per_cluster * cw_quality_scale("lights") + 0.5f);
    cw_froxel_config fc = { L->s.tile_px, L->s.z_slices, CW_CLAMP(mpc, 1, 255) };
    t3_camera *cam = ctx->camera;
    float cn = cam->near, cf = L->s.cluster_far > 0 ? L->s.cluster_far : cam->far;
    cw_froxel_grid_setup(L->grid, &fc, ctx->width, ctx->height, ctx->proj.e, cn, cf);

    tb = wall_ms();
    bin_job = cw__froxel_grid_bin_start(L->grid, L->vols, n);
  }
  if (sun) {
    if (!L->csm) L->csm = cw__csm_new();
    shadow_span(false);
    csm = cw__csm_update(L->csm, ctx, sun, &L->cfg);
    shadow_span(true);
    if (csm) {
      if (!L->sun_taken) {
        t3_retain(sun);
        sun->base.layers = 0;
        L->sun_taken = true;
      }
      cw__csm_info st;
      cw__csm_stats(L->csm, &st);
      L->stats.cascades = st.cascades;
      L->stats.cascades_rendered = st.rendered;
    }
  }
  if (!csm && L->sun_taken) {
    L->sun->base.layers = L->sun_layers;
    t3_release(L->sun);
    L->sun_taken = false;
  }
  int on = (clustered ? ON_CLUSTER : 0) | (csm ? ON_CSM : 0) | (plain_wanted() ? ON_PLAIN : 0) | (L->ies_on ? ON_IES : 0) |
           (L->shadow_on ? ON_SHADOW : 0);
  if (on != L->ix_on) {
    /* this view's parts differ from the frame's: every material again (the
     * index may be out of date: a walk) */
    L->stats.materials = mark_walk(&ctx->scene3d->base, on);
    L->ix_on = -1;
  } else
    L->stats.materials = L->materials;
  if (!clustered) {
    L->stats.cpu_ms = (float)(wall_ms() - t0);
    cw__perf_lighting(&L->stats);
    return;
  }
  /* (the forward lights only counted, with the sun taken or given back above) */
  for (int i = 0; i < L->ix_lights.count; i++) {
    const t3_light *l = L->ix_lights.data[i];
    if (!clusters(L, l) && (l->base.layers & cam_layers) && shown_in(&l->base, ctx->scene3d)) L->stats.forward++;
  }
  tg = wall_ms();
  /* the shadowed ones: a tile each in the atlas, sized by how big the light
   * is on screen (at most its shadow_size, a power of two) */
  if (L->reqs_cap < n) {
    L->reqs_cap = n + 16;
    L->reqs = cw_realloc(L->reqs, (size_t)L->reqs_cap * sizeof *L->reqs, CW_MEM_RENDER);
    L->outs = cw_realloc(L->outs, (size_t)L->reqs_cap * sizeof *L->outs, CW_MEM_RENDER);
    L->req_light = cw_realloc(L->req_light, (size_t)L->reqs_cap * sizeof *L->req_light, CW_MEM_RENDER);
  }
  int nreq = 0;
  float focal = ctx->proj.e[5] * (float)ctx->height * 0.5f;
  for (int i = 0; i < n; i++) {
    if (!L->lights.data[i].shadowed) continue;
    const t3_light *l = L->lights.data[i].l;
    const float *t0 = px + 4 * (size_t)i;
    float range = t0[3], dist = sqrtf(t0[0] * t0[0] + t0[1] * t0[1] + t0[2] * t0[2]);
    /* the light's sphere on screen: its radius in pixels (inside it: as big as the screen) */
    float rpx = dist > range * 1.001f ? range / sqrtf(dist * dist - range * range) * focal : (float)ctx->height;
    int base = 64;
    while (base * 2 <= CW_MAX(l->shadow->map_width, 64)) base *= 2;
    int size = 64;
    while (size < base && (float)size < 2 * rpx) size *= 2;
    L->reqs[nreq] = (cw__shadow_req){ l, l->base.type == T3_POINT_LIGHT, size, rpx, range };
    L->req_light[nreq++] = i;
  }
  if (!L->atlas) L->atlas = cw__atlas_new();
  int asize = L->s.shadow_atlas_size;
  if (cw__quality_shadow_level() <= CW_GFX_SHADOWS_MEDIUM) asize = CW_MIN(asize, 2048); /* Shadows Minimal, Low, Medium */
  shadow_span(false);
  cw__atlas_update(L->atlas, ctx, L->reqs, nreq, asize, L->s.shadow_updates_per_frame, L->s.shadow_cache, L->outs);
  shadow_span(true);
  if (ctx->view_count > 0) { /* (one-pass split screen: this view's shadowed lights, for the later views' updates) */
    struct vshadow *vs = &L->vsh[CW_CLAMP(L->cur_view, 0, CW_MAX_VIEWS - 1)];
    if (vs->cap < nreq) {
      vs->cap = nreq + 16;
      vs->l = cw_realloc(vs->l, (size_t)vs->cap * sizeof *vs->l, CW_MEM_RENDER);
      vs->col = cw_realloc(vs->col, (size_t)vs->cap * sizeof *vs->col, CW_MEM_RENDER);
    }
    vs->n = nreq;
    for (int k = 0; k < nreq; k++) vs->l[k] = L->reqs[k].light, vs->col[k] = L->req_light[k];
  }
  bool soft = cw__quality_soft_shadows();
  for (int k = 0; k < nreq; k++) {
    const cw__shadow_out *o = &L->outs[k];
    if (!o->type) continue;
    int i = L->req_light[k];
    const t3_light_shadow *sh = L->reqs[k].light->shadow;
    float *row[10];
    for (int r = 0; r < 10; r++) row[r] = px + 4 * ((size_t)i + (size_t)r * w);
    row[3][1] = (float)o->type, row[3][2] = sh->bias, row[3][3] = sh->normal_bias;
    if (o->type == 1) memcpy(row[4], o->mat, 4 * sizeof(float)), memcpy(row[5], o->mat + 4, 4 * sizeof(float)),
                      memcpy(row[6], o->mat + 8, 4 * sizeof(float)), memcpy(row[7], o->mat + 12, 4 * sizeof(float));
    else {
      row[4][0] = o->pos.x, row[4][1] = o->pos.y, row[4][2] = o->pos.z, row[4][3] = o->near;
      row[5][0] = o->far;
    }
    row[8][0] = o->rect[0], row[8][1] = o->rect[1], row[8][2] = o->rect[2], row[8][3] = soft ? sh->radius : 0;
    row[9][0] = sh->intensity;
    L->stats.shadowed++;
  }
  {
    cw__atlas_info ai;
    cw__atlas_get_info(L->atlas, &ai);
    L->stats.shadow_faces_rendered = ai.faces_rendered;
    L->stats.shadow_faces_cached = ai.faces_cached;
  }
  L->shadow_tex = cw__atlas_texture(L->atlas);
  L->atlas_px = (float)(L->shadow_tex ? L->shadow_tex->width : 1);
  L->light_tex->version++;
  L->bin_job = bin_job, L->pend_n = n, L->pend_spots = spots, L->pend_t0 = t0, L->pend_tg = tg, L->pend_tb = tb;
  L->bin_pending = true;
  /* one view: the binning may go on while the frame goes on to the scene's lists; the scene's first lit draw takes
   * it (CW_TEST_LIGHTS_JOIN_NOW=1: taken here, as before) */
  static int now = -1;
  if (now < 0) { const char *e = getenv("CW_TEST_LIGHTS_JOIN_NOW"); now = e && atoi(e); }
  if (ctx->view_count > 0 || now || !bin_job) lights_join(L);
}
/* the froxel binning's grid taken: its textures, the shaders' values and the stats */
static void lights_join(lighting *L) {
  if (!L->bin_pending) return;
  L->bin_pending = false;
  cw__froxel_grid_bin_wait(L->bin_job);
  L->bin_job = NULL;
  int n = L->pend_n, spots = L->pend_spots;
  double t0 = L->pend_t0, tg = L->pend_tg, tb = L->pend_tb, tt = wall_ms();
  int nx, ny, nz, rw, iw;
  float zs, zb;
  cw_froxel_grid_dims(L->grid, &nx, &ny, &nz, &zs, &zb);
  cw_froxel_grid_textures(L->grid, &L->rec_tex, &rw, &L->item_tex, &iw);
  L->grid_u[0] = (float)nx, L->grid_u[1] = (float)ny, L->grid_u[2] = (float)nz, L->grid_u[3] = (float)rw;
  L->depth_u[0] = zs, L->depth_u[1] = zb, L->depth_u[2] = (float)iw, L->depth_u[3] = L->atlas_px;
  L->stats.clustered = n;
  L->stats.clustered_spots = spots;
  cw_froxel_grid_stats(L->grid, &L->stats.grid);
  cw__perf_lighting(&L->stats);
  L->stats.cpu_ms = (float)(wall_ms() - t0);
  if (lighting_trace())
    cw_info("lighting: gather %.3f, lights %.3f, bin %.3f, textures %.3f ms (%d lights, %d meshes indexed)", tg - t0, tb - tg,
            tt - tb, wall_ms() - tt, L->ix_lights.count, L->ix_meshes.count);
}

/* ── LightingSettings ───────────────────────────────────────────────── */

static const char *const mode_names[] = { "FORWARD", "CLUSTERED", NULL };

static void ls_init(cw_node n, void *data) {
  (void)n;
  cw_lighting_settings *s = data;
  *s = (cw_lighting_settings){ .mode = CW_LIGHTING_CLUSTERED, .max_lights = 1024, .tile_px = 32, .z_slices = 24,
                               .max_per_cluster = 64, .cluster_spot_lights = true, .cluster_far = 0,
                               .light_cutoff = 0.005f, .shadow_atlas = true,
                                 .shadow_atlas_size = 4096, .shadow_updates_per_frame = 24, .shadow_cache = true,
                                 .batching = false };
}

static void ls_pre_render(cw_node n, void *data, double alpha) {
  (void)alpha;
  cw_tree *t = cw_node_tree(n);
  if (t) *cw_lighting_settings_of(t) = *(cw_lighting_settings *)data;
}

static void ls_exit(cw_node n, void *data) {
  (void)data;
  cw_tree *t = cw_node_tree(n);
  lighting *L = t ? cw_tree_slot(t, "lighting") : NULL;
  if (L) L->s.mode = CW_LIGHTING_FORWARD;
}

static const cw_prop ls_props[] = {
  { .name = "mode", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(cw_lighting_settings, mode),
    .size = sizeof(int), .enum_names = mode_names,
    .doc = "FORWARD: every light is three.c's (8 of a kind at most). CLUSTERED: shadowless omni and spot lights "
           "are binned into clusters, hundreds at a time (r187 ClusteredLighting)." },
  CW_PROP_FIELD_RANGE(cw_lighting_settings, max_lights, CW_T_INT, 1, 65535, "Clustered lights a frame at most."),
  CW_PROP_FIELD_RANGE(cw_lighting_settings, tile_px, CW_T_INT, 4, 1024, "Cluster tile size in pixels."),
  CW_PROP_FIELD_RANGE(cw_lighting_settings, z_slices, CW_T_INT, 1, 256, "Exponential depth slices."),
  CW_PROP_FIELD_RANGE(cw_lighting_settings, max_per_cluster, CW_T_INT, 1, 255, "Lights one cluster keeps."),
  CW_PROP_FIELD(cw_lighting_settings, cluster_spot_lights, CW_T_BOOL, CW_PROP_DEFAULT,
                "Shadowless spot lights are clustered too (beyond r187, which clusters point lights only)."),
  CW_PROP_FIELD_RANGE(cw_lighting_settings, cluster_far, CW_T_FLOAT, 0, 1e6, "Where the last slice ends; 0 = the camera's far."),
  CW_PROP_FIELD_RANGE(cw_lighting_settings, light_cutoff, CW_T_FLOAT, 1e-6, 10,
                      "A clustered light with range 0 ends where intensity / distance^2 falls under this."),
  CW_PROP_FIELD(cw_lighting_settings, shadow_atlas, CW_T_BOOL, CW_PROP_DEFAULT,
                "Shadowed omni and spot lights are clustered too, their shadows tiles of one atlas (else three.c draws them)."),
  CW_PROP_FIELD_RANGE(cw_lighting_settings, shadow_atlas_size, CW_T_INT, 512, 16384, "The shadow atlas, texels a side."),
  CW_PROP_FIELD_RANGE(cw_lighting_settings, shadow_updates_per_frame, CW_T_INT, 0, 10000,
                      "Atlas faces redrawn a frame at most (an omni light is 6; 0 = no limit)."),
  CW_PROP_FIELD(cw_lighting_settings, shadow_cache, CW_T_BOOL, CW_PROP_DEFAULT,
                "A tile is redrawn only when its light or a shadow caster in its range changed."),
  CW_PROP_FIELD(cw_lighting_settings, batching, CW_T_BOOL, CW_PROP_DEFAULT,
                "Meshes sharing geometry and material are one instanced draw under clustered lights and cascades "
                "(off, the default: one draw a mesh, front to back, as three.c draws any extension material)."),
  CW_PROP_END,
};

static cw_node_type ls_type = {
  .name = "LightingSettings", .parent = "Node", .data_size = sizeof(cw_lighting_settings), .props = ls_props,
  .doc = "The tree's lighting mode and clustered-lighting settings (cartwheel/lighting.h); CLUSTERED by default.",
  .init = ls_init, .pre_render = ls_pre_render, .exit_tree = ls_exit,
};

void cw__register_lighting_types(void) { cw_node_type_register(&ls_type); }

int cw__lighting_cluster_kinds(cw_tree *t) {
  lighting *L = t ? cw_tree_slot(t, "lighting") : NULL;
  if (!L || L->s.mode != CW_LIGHTING_CLUSTERED) return 0;
  return 1 | (L->s.cluster_spot_lights ? 2 : 0) | (L->s.shadow_atlas ? 4 : 0);
}

/* the scene indexes built so far (the index-builds check of tests/unit/lighting_changes.c) */
unsigned long cw__lighting_index_builds(cw_tree *t) {
  lighting *L = t ? cw_tree_slot(t, "lighting") : NULL;
  return L ? L->ix_builds : 0;
}
