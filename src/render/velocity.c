/* Object motion in the velocity target (cartwheel/pipeline.h, CW_RES_VELOCITY).
 *
 * The velocity pass first writes the camera's motion, rebuilt from depth: exact for everything that stood
 * still. Then this file draws the meshes that moved since the last frame over it, with the scene's depth
 * for the depth test, each through a material carrying velbuf or velmorph
 * (src/motion/extensions/velmorph.mjs): the vertex as it is now through this frame's view-projection, minus the same
 * vertex as it was posed a frame ago through the last frame's.
 *
 * What counts as moved (compared bit for bit, once a frame):
 *   a mesh           its world matrix changed
 *   dynamic positions  opted-in CPU positions changed at a stable vertex index
 *   a morph target  its influence changed (also when combined with bones)
 *   a skinned mesh   its world matrix, its bind matrices or any bone matrix changed
 *   an instanced mesh  its world matrix changed, or its instance matrices were written (the attribute's
 *                    version) this frame
 * A mesh seen for the first time, or again after frames it was not looked at (hidden, the pass off), has
 * no previous pose and counts as still. Nothing is copied or uploaded for a mesh that stood still: the
 * previous pose is kept by swapping two buffers when the pose changed, and the bone and instance textures
 * are written only for the meshes drawn. Blended materials are left to the camera's motion (they write no
 * depth); so are sprites, points and lines.
 *
 * GL: previous bone and instance matrices share one texture the engine owns (the atlas: each mesh's texels
 * from an offset the program reads in ext.velInfo, three.c binds it as it is), written with one upload a frame
 * before the draws: an upload is a GPU copy with a wait around it on radeonsi, and one a mesh (86 a frame in
 * Ember Throne's wood) cost the Steam Machine's 7600 0.19 of the pass's 0.37 ms. The framebuffer of the
 * velocity target with the scene's depth is made once per pair of textures and kept. CW_TEST_VELOCITY_LEGACY=1 (a gate control) draws
 * the way it did before both: three.c's data textures, uploaded as each mesh is drawn, and the framebuffer
 * attached and checked every frame. CW_TEST_VELOCITY_HASH=1 reads the velocity target back after the pass
 * (GL) into cw.velocity.hash, so a gate can hold the two ways to the same bits. */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "pipeline_internal.h"
#include "scene/render3d_internal.h"
#include "render/ext_slots.h"
#if CW_WGPU
#include "pipeline_wgpu.h"
#endif

#define VEL_INST_W 1024 /* texels a row of the previous instance matrices (256 instances), and of the GL atlas */
#define VEL_MAX_BONES 1024

typedef struct vel_morph {
  int targets;
  uint32_t geom_id, geom_version;
  float *positions; /* optional packed xyz snapshot from the last rendered frame */
  int vertices;
  uint32_t attr_id, attr_version;
  bool shape_stale;
  t3_texture *shape;
  t3_mat4 prev_bind;
  float weights[]; /* previous frame, followed by the weights baked into shape */
} vel_morph;

static void morph_free(vel_morph *m) {
  if (m && m->shape) t3_release(m->shape);
  if (m) cw_free(m->positions);
  cw_free(m);
}

typedef struct vel_obj {
  uint32_t id;
  uint64_t seen;       /* the pipeline frame `now` was taken on (+ 1; 0 = never) */
  t3_mat4 now, before; /* object to world (a skinned mesh: world x bindMatrixInverse) */
  t3_mat4 bind;
  vel_morph *morph;
  bool moved;
  /* skinned: bone matrices, [0] this frame's and [1] the last frame's (swapped when they change) */
  float *bones[2];
  int nb;
  t3_texture *bone_tex;
  /* instanced: the instance matrices this frame and the last */
  float *inst[2];
  int inst_n, inst_cap;
  int *order, order_n, order_cap; /* optional per-frame correspondence to the last rendered pose */
  uint32_t inst_ver;
  bool inst_live; /* scale only (cw__velocity_scale_only): the previous matrices are the attribute's as they are now */
  bool inst_same; /* inst[1] was not written: the last frame's matrices are inst[0]'s */
  t3_texture *inst_tex;
  uint64_t inst_tex_frame; /* the frame the texture holds the previous matrices of (+ 1) */
  /* GL: the mesh's first texel in the atlas this frame (skinned: this frame's bones, then the last frame's) */
  int atlas_base;
} vel_obj;

/* a framebuffer of a velocity target's colour with the scene's depth (GL), kept while both textures live */
typedef struct vel_fbo { unsigned fbo, color, depth, gen; int w, h; bool ok; } vel_fbo;

typedef struct vel_state {
  bool track_positions;
  cw_map objs; /* object id -> vel_obj* */
  t3_material *mat, *morph_mat;
  t3_renderer *hook;
  uint64_t frame; /* the pipeline frame being drawn (+ 1) */
  t3_mat4 view_proj, prev_view_proj;
  unsigned fbo; /* GL (CW_TEST_VELOCITY_LEGACY): the velocity colour with the scene's depth, attached each frame */
  vel_fbo fbos[2]; /* GL: one per velocity target (they alternate by frame parity), with the depth attached */
  unsigned fbo_cur; /* (the one gl_fbo picked) */
  int fbo_last;     /* (its slot) */
  /* GL: the atlas (one RGBA32F texture VEL_INST_W texels wide, every drawn mesh's previous pose), its rows, the
   * texels written this frame (staged in atlas_up) and what was last uploaded (atlas_last, atlas_last_n texels) */
  unsigned atlas_gl;
  t3_texture *atlas_tex;
  int atlas_rows, atlas_cap_rows, atlas_used, atlas_last_n;
  float *atlas_up, *atlas_last;
  bool atlas_on; /* this frame's draws read the atlas (not CW_TEST_VELOCITY_LEGACY; WebGPU: not CW_TEST_VELOCITY_ATLAS=0) */
  bool atlas_t3;  /* the atlas is a three.c data texture (WebGPU), its texels written into its pixels */
  bool atlas_shift; /* CW_TEST_VELOCITY_ATLAS_SHIFT=1 (a gate control): each mesh reads from 4 texels past its own */
  int32_t drawn, tracked;
  /* the scene in tree order without the subtrees that hold nothing the pass draws (a figure's bones, empty groups):
   * each entry's object and the entry past its subtree (a hidden object skips it), kept while the graph is
   * (t3_graph_version); the walk reads these instead of every object */
  const t3_scene *flat_scene;
  uint32_t flat_ver;
  bool flat_have;
  CW_ARRAY(t3_object *) flat_obj;
  CW_ARRAY(int) flat_end;
  uint32_t hash; /* CW_TEST_VELOCITY_HASH: the velocity target's bits after the pass */
  bool fields, hash_field;
} vel_state;

static void obj_free(vel_obj *e) {
  morph_free(e->morph);
  cw_free(e->bones[0]);
  cw_free(e->bones[1]);
  cw_free(e->inst[0]);
  cw_free(e->inst[1]);
  cw_free(e->order);
  if (e->bone_tex) t3_release(e->bone_tex); /* (an adopted texture deletes its GL texture) */
  if (e->inst_tex) t3_release(e->inst_tex);
  cw_free(e);
}

static void state_free(void *p) {
  vel_state *v = p;
  for (int i = 0; i < v->objs.count; i++)
    if (cw_map_live(&v->objs, i)) obj_free((vel_obj *)(uintptr_t)v->objs.vals[i]);
  cw_map_free(&v->objs);
  cw_array_free(&v->flat_obj), cw_array_free(&v->flat_end);
  if (v->mat) t3_release(v->mat);
  if (v->morph_mat) t3_release(v->morph_mat);
  if (v->atlas_tex) t3_release(v->atlas_tex); /* (adopted: deletes its GL texture) */
  cw_free(v->atlas_up);
  cw_free(v->atlas_last);
  if (cw_gpu_backend() != CW_GPU_WEBGPU) {
    if (v->fbo) glDeleteFramebuffers(1, &v->fbo);
    for (int i = 0; i < 2; i++)
      if (v->fbos[i].fbo) glDeleteFramebuffers(1, &v->fbos[i].fbo);
  }
  cw_free(v);
}

static vel_state *state_of(cw_tree *t) {
  vel_state *v = cw_tree_slot(t, "velocity");
  if (v) return v;
  v = cw_calloc(1, sizeof *v, CW_MEM_RENDER);
  cw_map_init(&v->objs, CW_MEM_RENDER);
  cw_tree_set_slot(t, "velocity", v, state_free);
  return v;
}

void cw_velocity_track_dynamic_positions(cw_tree *tree, bool enabled) {
  if (tree) state_of(tree)->track_positions = enabled;
}

/* the instanced meshes cw__velocity_scale_only names (object ids) */
static cw_map scale_only;
static bool scale_only_init;
void cw__velocity_scale_only(const t3_object *o, bool on) {
  if (!o) return;
  if (!scale_only_init) cw_map_init(&scale_only, CW_MEM_RENDER), scale_only_init = true;
  if (on) cw_map_set(&scale_only, o->id, 1);
  else cw_map_remove(&scale_only, o->id);
}
/* CW_TEST_VELOCITY_SCALE_ONLY=0 (a gate control): such meshes count as moved whenever their matrices are written,
 * as before */
static bool is_scale_only(const t3_object *o) {
  if (!scale_only_init || !cw_map_size(&scale_only)) return false;
  uint64_t val;
  if (!cw_map_get(&scale_only, o->id, &val)) return false;
  const char *e = cw_test_env("CW_TEST_VELOCITY_SCALE_ONLY");
  return !(e && *e == '0');
}

bool cw_velocity_remap_instances(cw_tree *tree, const t3_object *mesh, const int *previous, int count) {
  if (!tree || !mesh || mesh->type != T3_INSTANCED_MESH || !previous || count <= 0) return false;
  const t3_instanced_mesh *im = (const t3_instanced_mesh *)mesh;
  if (count != im->count || !im->instance_matrix || count > im->instance_matrix->count || is_scale_only(mesh)) return false;
  vel_state *v = cw_tree_slot(tree, "velocity");
  uint64_t val;
  if (!v || !cw_map_get(&v->objs, mesh->id, &val)) return false;
  vel_obj *e = (vel_obj *)(uintptr_t)val;
  if (e->seen != v->frame || e->inst_live) return false;
  for (int i = 0; i < count; i++) if (previous[i] < -1 || previous[i] >= e->inst_n) return false;
  if (e->order_cap < count) {
    e->order = cw_realloc(e->order, (size_t)count * sizeof(int), CW_MEM_RENDER);
    e->order_cap = count;
  }
  memcpy(e->order, previous, (size_t)count * sizeof(int));
  e->order_n = count;
  return true;
}

/* CW_TEST_VELOCITY_OBJECTS=0 (a gate control, read as cw_test_env reads on every host): only the camera's
 * motion, as before this file */
static bool objects_off(void) {
  const char *e = cw_test_env("CW_TEST_VELOCITY_OBJECTS");
  return e && *e == '0';
}
static bool test_on(const char *name) {
  const char *e = cw_test_env(name);
  return e && *e == '1';
}

/* Store the previous local position at the vertex index. The standard
 * morph shader still places the current vertex, including its depth.
 * New or replaced geometry has no valid vertex correspondence. */
static bool morph_update(vel_obj *e, const t3_mesh *mesh, bool *fresh, bool moving, bool track) {
  const t3_geometry *g = mesh->geometry;
  int count = g->morph_position ? g->morph_count : 0;
  const t3_attribute *attr = g->attributes[T3_ATTR_POSITION];
  bool dynamic = track && attr && attr->usage == T3_DYNAMIC_DRAW && attr->type == T3_FLOAT32 &&
                 attr->item_size == 3 && attr->count > 0 && attr->array;
  vel_morph *m = e->morph;
  if (!m && !dynamic && !count) return false;
  if (!m || count != m->targets || m->geom_id != g->id || m->geom_version != g->version ||
      dynamic != (m->positions != NULL) || (dynamic && (attr->id != m->attr_id || attr->count != m->vertices))) {
    morph_free(m);
    e->morph = NULL;
    *fresh = true;
    if (!count && !dynamic) return false;
    m = e->morph = cw_calloc(1, sizeof *m + (size_t)count * 2 * sizeof(float), CW_MEM_RENDER);
    m->targets = count;
    m->geom_id = g->id;
    m->geom_version = g->version;
    if (dynamic) {
      m->vertices = attr->count;
      m->attr_id = attr->id;
      m->positions = cw_calloc((size_t)attr->count, 3 * sizeof(float), CW_MEM_RENDER);
    }
  }
  float *prior = m->weights, *baked = prior + count;
  const float *weights = mesh->morph_influences;
  bool changed = false;
  for (int k = 0; k < count; k++)
    if (prior[k] != (weights && k < mesh->morph_influence_count ? weights[k] : 0)) { changed = true; break; }
  size_t bytes = (size_t)m->vertices * 3 * sizeof(float);
  bool rewritten = dynamic && (*fresh || attr->version != m->attr_version);
  bool deformed = rewritten && (*fresh || memcmp(m->positions, attr->array, bytes) != 0);
  if (rewritten) m->attr_version = attr->version;
  if (!changed && !moving && !deformed) return false;
  if (!*fresh && (!m->shape || m->shape_stale || memcmp(prior, baked, (size_t)count * sizeof(float)))) {
    int n = attr->count;
    if (!m->shape) m->shape = t3_data_texture_new_typed(CW_MIN(n, VEL_INST_W), (n + VEL_INST_W - 1) / VEL_INST_W, NULL, T3_FLOAT_TYPE);
    float *dst = (float *)m->shape->pixels;
    float base = 1;
    if (!g->morph_relative) for (int k = 0; k < count; k++) base -= prior[k];
    for (int i = 0; i < n; i++) {
      const float *src = (dynamic ? m->positions : (const float *)attr->array) + (size_t)i * attr->item_size;
      for (int j = 0; j < 3; j++) dst[4*i+j] = base * src[j];
    }
    for (int k = 0; k < count; k++) {
      if (!prior[k]) continue;
      const t3_attribute *target = g->morph_position[k];
      for (int i = 0; i < n; i++) {
        const float *src = (const float *)target->array + (size_t)i * target->item_size;
        for (int j = 0; j < 3; j++) dst[4*i+j] += prior[k] * src[j];
      }
    }
    memcpy(baked, prior, (size_t)count * sizeof(float));
    m->shape->version++;
    m->shape_stale = false;
  }
  if (deformed) {
    memcpy(m->positions, attr->array, bytes);
    m->shape_stale = true;
  }
  if (changed) for (int k = 0; k < count; k++) prior[k] = weights && k < mesh->morph_influence_count ? weights[k] : 0;
  return changed || deformed;
}

/* this frame's pose of a mesh into its record; true when it differs from the last frame's */
static bool obj_update(vel_state *v, vel_obj *e, t3_object *o) {
  bool fresh = !e->seen || e->seen + 1 != v->frame; /* not looked at last frame: no previous pose */
  t3_mat4 m = o->matrix_world;
  bool moved = false;
  if (o->type == T3_SKINNED_MESH) {
    const t3_skinned_mesh *sm = (const t3_skinned_mesh *)o;
    const t3_skeleton *sk = sm->skeleton;
    int nb = sk ? sk->bone_count : 0;
    if (nb < 1 || nb > VEL_MAX_BONES || !sk->bone_matrices) return false;
    t3_mat4_multiply(&m, &o->matrix_world, &sm->bind_matrix_inverse);
    if (e->nb != nb) {
      for (int k = 0; k < 2; k++) {
        cw_free(e->bones[k]);
        e->bones[k] = cw_calloc((size_t)nb * 16, sizeof(float), CW_MEM_RENDER);
      }
      if (e->bone_tex) t3_release(e->bone_tex);
      e->bone_tex = NULL;
      e->nb = nb;
      fresh = true;
    }
    size_t bytes = (size_t)nb * 16 * sizeof(float);
    if (fresh) {
      memcpy(e->bones[0], sk->bone_matrices, bytes);
      memcpy(e->bones[1], sk->bone_matrices, bytes);
    } else if (memcmp(e->bones[0], sk->bone_matrices, bytes) != 0) {
      float *b = e->bones[1];
      e->bones[1] = e->bones[0];
      e->bones[0] = b;
      memcpy(b, sk->bone_matrices, bytes);
      moved = true;
    } else if (memcmp(e->bones[1], e->bones[0], bytes) != 0) {
      memcpy(e->bones[1], e->bones[0], bytes); /* it stopped: the last frame's pose is this one */
    }
    if (e->morph) e->morph->prev_bind = e->bind;
    if (memcmp(&e->bind, &sm->bind_matrix, sizeof e->bind) != 0) e->bind = sm->bind_matrix, moved = moved || !fresh;
  } else if (o->type == T3_INSTANCED_MESH) {
    const t3_instanced_mesh *im = (const t3_instanced_mesh *)o;
    const t3_attribute *a = im->instance_matrix;
    int n = a ? CW_MIN(im->count, a->count) : 0;
    if (n < 1 || a->item_size != 16 || a->type != T3_FLOAT32) return false;
    bool live = is_scale_only(o);
    if (!live && n > e->inst_cap) {
      /* Preserve the active prefix when a pool grows. Leave room for the
       * next spawn, but never reserve more than the attribute holds. */
      int cap = CW_MAX(n, CW_MIN((int64_t)e->inst_cap * 2, a->count));
      for (int k = 0; k < 2; k++)
        e->inst[k] = cw_realloc(e->inst[k], (size_t)cap * 16 * sizeof(float), CW_MEM_RENDER);
      e->inst_cap = cap;
    }
    e->inst_same = true;
    if (!live) {
      const float *now = a->array;
      size_t bytes = (size_t)n * 16 * sizeof(float);
      size_t prefix = (size_t)CW_MIN(n, e->inst_n) * 16;
      if (fresh || e->inst_live || (e->order_n && e->order_n != n)) {
        memcpy(e->inst[0], now, bytes);
      } else if (e->order_n) {
        /* Gather into the spare buffer first so cycles and swaps work. */
        for (int i = 0; i < n; i++) {
          int from = e->order[i];
          const float *src = from < 0 ? now + (size_t)i * 16 : e->inst[0] + (size_t)from * 16;
          memcpy(e->inst[1] + (size_t)i * 16, src, 16 * sizeof(float));
        }
        memcpy(e->inst[0], now, bytes);
        e->inst_same = false;
        moved = true;
      } else if (a->version != e->inst_ver) {
        float *b = e->inst[1];
        e->inst[1] = e->inst[0];
        e->inst[0] = b;
        memcpy(b, now, bytes);
        /* A newly active index has no previous local pose. It follows
         * the parent without streaking from an old occupant's position. */
        if (n > e->inst_n) memcpy(e->inst[1] + prefix, now + prefix, bytes - prefix * sizeof(float));
        e->inst_same = false;
        moved = true;
      } else if (n > e->inst_n) {
        /* The count can increase without writing the attribute. */
        memcpy(e->inst[0] + prefix, now + prefix, bytes - prefix * sizeof(float));
      }
    }
    e->order_n = 0;
    e->inst_live = live;
    e->inst_ver = a->version;
    e->inst_n = n;
  }
  if (fresh) e->before = m;
  else {
    e->before = e->now;
    if (memcmp(&e->now, &m, sizeof m) != 0) moved = true;
  }
  /* Per-instance morph weights cannot be represented by one shared shape. */
  bool targets = ((t3_mesh *)o)->geometry->morph_count != 0;
  if (o->type == T3_INSTANCED_MESH && targets) {
    if (e->morph) {
      morph_free(e->morph);
      e->morph = NULL;
      fresh = true;
    }
  } else if (v->track_positions || e->morph || targets)
    moved |= morph_update(e, (t3_mesh *)o, &fresh, moved, v->track_positions);
  e->now = m;
  e->seen = v->frame;
  return moved && !fresh;
}

typedef struct vel_draw { t3_mesh *m; t3_material **mats; int n; t3_material *one; } vel_draw;
typedef CW_ARRAY(vel_draw) draw_list;
typedef CW_ARRAY(t3_object *) hide_list;

static bool vel_drawable(const t3_object *o) {
  return o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_SPRITE ||
         o->type == T3_POINTS || o->type == T3_LINE || o->type == T3_LINE_SEGMENTS || o->type == T3_LINE_LOOP;
}
/* o and its subtree into the flat list unless nothing in it is drawable (then nothing is added; false) */
static bool flat_add(vel_state *v, t3_object *o) {
  int i = v->flat_obj.count;
  cw_array_push(&v->flat_obj, o);
  cw_array_push(&v->flat_end, 0);
  bool any = vel_drawable(o);
  for (int c = 0; c < o->child_count; c++) any |= flat_add(v, o->children[c]);
  if (!any) { v->flat_obj.count = v->flat_end.count = i; return false; }
  v->flat_end.data[i] = v->flat_obj.count;
  return true;
}
/* CW_TEST_VELOCITY_WALK=1: the recursive walk of every object, as before (a reference) */
static bool walk_old(void) { return test_on("CW_TEST_VELOCITY_WALK"); }

/* collect the meshes that moved; hidden: what the velocity draw leaves out is hidden (a whole-scene render) */
static void visit(vel_state *v, t3_object *o, draw_list *draws, hide_list *hidden);
static void walk(vel_state *v, t3_object *o, draw_list *draws, hide_list *hidden) {
  if (!o->visible) return;
  visit(v, o, draws, hidden);
  for (int i = 0; i < o->child_count; i++) walk(v, o->children[i], draws, hidden);
}
/* the scene's objects in tree order, a hidden one's subtree skipped, as walk visits them, from the flat list */
static void walk_scene(vel_state *v, t3_scene *sc, draw_list *draws, hide_list *hidden) {
  if (walk_old()) { walk(v, &sc->base, draws, hidden); return; }
  uint32_t ver = t3_graph_version();
  if (!v->flat_have || v->flat_scene != sc || v->flat_ver != ver) {
    cw_array_clear(&v->flat_obj), cw_array_clear(&v->flat_end);
    flat_add(v, &sc->base);
    v->flat_scene = sc, v->flat_ver = ver, v->flat_have = true;
  }
  for (int i = 0; i < v->flat_obj.count;) {
    t3_object *o = v->flat_obj.data[i];
    if (!o->visible) { i = v->flat_end.data[i]; continue; }
    visit(v, o, draws, hidden);
    i++;
  }
}
static void visit(vel_state *v, t3_object *o, draw_list *draws, hide_list *hidden) {
  bool drawable = o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_SPRITE ||
                  o->type == T3_POINTS || o->type == T3_LINE || o->type == T3_LINE_SEGMENTS || o->type == T3_LINE_LOOP;
  if (drawable) {
    bool mesh = o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH;
    bool moved = false;
    if (mesh) {
      t3_mesh *m = (t3_mesh *)o;
      bool solid = m->geometry && m->material_count > 0;
      for (int i = 0; i < m->material_count && solid; i++)
        solid = m->materials[i] && m->materials[i]->visible && !m->materials[i]->transparent && m->materials[i]->depth_write;
      if (solid) {
        uint64_t val = 0;
        vel_obj *e;
        if (cw_map_get(&v->objs, o->id, &val)) e = (vel_obj *)(uintptr_t)val;
        else {
          e = cw_calloc(1, sizeof *e, CW_MEM_RENDER);
          e->id = o->id;
          cw_map_set(&v->objs, o->id, (uint64_t)(uintptr_t)e);
        }
        if (e->seen == v->frame) moved = e->moved; /* a later view of the frame */
        else moved = e->moved = obj_update(v, e, o);
        if (moved) cw_array_push(draws, (vel_draw){ .m = m });
      }
    }
    if (!moved && hidden) {
      o->visible = false;
      cw_array_push(hidden, o);
    }
  }
}

static void fill(t3_extension_ctx *c, void *user) {
  vel_state *v = user;
  cw_ext_uniform(c, "velViewProj", v->view_proj.e, 16);
  cw_ext_uniform(c, "velPrevViewProj", v->prev_view_proj.e, 16);
  const t3_object *o = t3_extension_object(c);
  uint64_t val = 0;
  if (!o || !cw_map_get(&v->objs, o->id, &val)) return;
  vel_obj *e = (vel_obj *)(uintptr_t)val;
  if (e->morph) cw_ext_texture(c, "velMorph", e->morph->shape);
  cw_ext_uniform(c, "velModel", e->morph ? o->matrix_world.e : e->now.e, 16);
  cw_ext_uniform(c, "velPrevModel", e->before.e, 16);
  /* ext.velInfo: x the texture's width in texels, y the mesh's first texel, z (skinned) the texels from this frame's
   * bones to the last frame's */
  if (o->type == T3_SKINNED_MESH) {
    cw_ext_uniform(c, "velBind", e->morph ? e->morph->prev_bind.e : e->bind.e, 16);
    float info[4] = { (float)(e->nb * 4), 0, (float)(e->nb * 4), 0 };
    if (v->atlas_on) info[0] = VEL_INST_W, info[1] = (float)e->atlas_base;
    if (v->atlas_on && v->atlas_shift) info[1] += 4; /* (CW_TEST_VELOCITY_ATLAS_SHIFT: a control, the wrong texels) */
    cw_ext_uniform(c, "velInfo", info, 4);
    t3_texture *t = v->atlas_on ? v->atlas_tex : e->bone_tex;
    if (t) cw_ext_texture(c, "velBones", t);
  } else if (o->type == T3_INSTANCED_MESH) {
    float info[4] = { VEL_INST_W, v->atlas_on ? (float)e->atlas_base : 0, 0, 0 };
    if (v->atlas_on && v->atlas_shift) info[1] += 4;
    cw_ext_uniform(c, "velInfo", info, 4);
    t3_texture *t = v->atlas_on ? v->atlas_tex : e->inst_tex;
    if (t) cw_ext_texture(c, "velInst", t);
  }
}

/* the textures a mesh about to be drawn reads */
static void obj_textures(vel_state *v, vel_obj *e, const t3_object *o) {
  if (o->type == T3_SKINNED_MESH) {
    int w = e->nb * 4;
    if (!e->bone_tex) e->bone_tex = t3_data_texture_new_typed(w, 2, NULL, T3_FLOAT_TYPE);
    float *px = (float *)e->bone_tex->pixels;
    size_t bytes = (size_t)e->nb * 16 * sizeof(float);
    if (memcmp(px, e->bones[0], bytes) != 0 || memcmp(px + (size_t)w * 4, e->bones[1], bytes) != 0) {
      memcpy(px, e->bones[0], bytes);
      memcpy(px + (size_t)w * 4, e->bones[1], bytes);
      e->bone_tex->version++;
    }
  } else if (o->type == T3_INSTANCED_MESH) {
    int rows = (e->inst_n * 4 + VEL_INST_W - 1) / VEL_INST_W;
    if (e->inst_tex && e->inst_tex->height < rows) {
      t3_release(e->inst_tex);
      e->inst_tex = NULL;
    }
    if (!e->inst_tex) {
      e->inst_tex = t3_data_texture_new_typed(VEL_INST_W, rows, NULL, T3_FLOAT_TYPE);
      e->inst_tex_frame = 0;
    }
    if (e->inst_tex_frame != v->frame) {
      const float *prev = e->inst_live ? t3_attribute_f32(((const t3_instanced_mesh *)o)->instance_matrix) : e->inst_same ? e->inst[0] : e->inst[1];
      size_t bytes = (size_t)e->inst_n * 16 * sizeof(float);
      if (memcmp(e->inst_tex->pixels, prev, bytes) != 0) {
        memcpy(e->inst_tex->pixels, prev, bytes);
        e->inst_tex->version++;
      }
      e->inst_tex_frame = v->frame;
    }
  }
}

/* GL: a float texture the engine makes and three.c binds as it is (nearest, one level) */
static t3_texture *gl_float_texture(unsigned *name, int w, int h) {
  glGenTextures(1, name);
  glBindTexture(GL_TEXTURE_2D, *name);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, w, h, 0, GL_RGBA, GL_FLOAT, NULL);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
  t3_texture *t = t3_texture_from_gl(*name, w, h, 1, false, true);
  t->min_filter = t->mag_filter = T3_NEAREST;
  t->wrap_s = t->wrap_t = T3_CLAMP_TO_EDGE;
  t->generate_mipmaps = false;
  return t;
}

/* n texels of src staged in the atlas; returns their first texel */
static int atlas_put(vel_state *v, const float *src, int n) {
  int base = v->atlas_used;
  int rows = (base + n + VEL_INST_W - 1) / VEL_INST_W;
  if (rows > v->atlas_cap_rows) {
    int cap = v->atlas_cap_rows ? v->atlas_cap_rows : 4;
    while (cap < rows) cap *= 2;
    float *up = cw_calloc((size_t)cap * VEL_INST_W * 4, sizeof(float), CW_MEM_RENDER);
    if (base) memcpy(up, v->atlas_up, (size_t)base * 4 * sizeof(float));
    cw_free(v->atlas_up);
    v->atlas_up = up;
    v->atlas_cap_rows = cap;
  }
  memcpy(v->atlas_up + (size_t)base * 4, src, (size_t)n * 4 * sizeof(float));
  v->atlas_used = base + n;
  return base;
}

/* the previous pose a mesh about to be drawn reads, staged in the atlas */
static void obj_atlas_gl(vel_state *v, vel_obj *e, const t3_object *o) {
  e->atlas_base = 0;
  if (o->type == T3_SKINNED_MESH) {
    e->atlas_base = atlas_put(v, e->bones[0], e->nb * 4);
    atlas_put(v, e->bones[1], e->nb * 4);
  } else if (o->type == T3_INSTANCED_MESH) {
    const float *prev = e->inst_live ? t3_attribute_f32(((const t3_instanced_mesh *)o)->instance_matrix) : e->inst_same ? e->inst[0] : e->inst[1];
    e->atlas_base = atlas_put(v, prev, e->inst_n * 4);
  }
}

/* the frame's staged texels in one upload (none when they are the ones uploaded last); false when nothing was
 * staged */
static bool atlas_upload(vel_state *v) {
  if (!v->atlas_used) return false;
  int rows = (v->atlas_used + VEL_INST_W - 1) / VEL_INST_W;
  if (!v->atlas_tex || v->atlas_rows < rows) {
    if (v->atlas_tex) t3_release(v->atlas_tex);
    /* WebGPU: a three.c float data texture (nearest, one level, as the meshes' own were), uploaded by three.c when its
     * version moves: one upload a frame where each moved mesh's own texture was one (87 a frame in Ember Throne's wood) */
    v->atlas_tex = v->atlas_t3 ? t3_data_texture_new_typed(VEL_INST_W, v->atlas_cap_rows, NULL, T3_FLOAT_TYPE)
                               : gl_float_texture(&v->atlas_gl, VEL_INST_W, v->atlas_cap_rows);
    v->atlas_rows = v->atlas_cap_rows;
    v->atlas_last_n = 0;
    cw_free(v->atlas_last);
    v->atlas_last = cw_alloc((size_t)v->atlas_cap_rows * VEL_INST_W * 4 * sizeof(float), CW_MEM_RENDER);
  }
  size_t bytes = (size_t)v->atlas_used * 4 * sizeof(float);
  if (v->atlas_last_n == v->atlas_used && memcmp(v->atlas_last, v->atlas_up, bytes) == 0) return true;
  memcpy(v->atlas_last, v->atlas_up, bytes);
  v->atlas_last_n = v->atlas_used;
  if (v->atlas_t3) {
    memcpy(v->atlas_tex->pixels, v->atlas_up, bytes);
    v->atlas_tex->version++;
    return true;
  }
  /* (whole rows: the staging is whole rows, the texels past the last mesh's unread) */
  glBindTexture(GL_TEXTURE_2D, v->atlas_gl);
  glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, VEL_INST_W, rows, GL_RGBA, GL_FLOAT, v->atlas_up);
  return true;
}

/* GL: the framebuffer of this velocity target with the scene's depth (made once, kept: the targets alternate) */
static bool gl_fbo(vel_state *v, const cw_rt *vel, unsigned depth) {
  vel_fbo *f = NULL;
  for (int i = 0; i < 2 && !f; i++) {
    vel_fbo *c = &v->fbos[i];
    if (c->fbo && c->color == vel->tex && c->depth == depth && c->w == vel->w && c->h == vel->h && c->gen == cw__rt_gl_generation) {
      f = c;
      v->fbo_last = i;
    }
  }
  if (!f) { /* a new pair, or a target remade since: a free or stale slot, else the one not used last */
    int k = -1;
    for (int i = 0; i < 2 && k < 0; i++)
      if (!v->fbos[i].fbo || v->fbos[i].gen != cw__rt_gl_generation) k = i;
    if (k < 0) k = v->fbo_last ^ 1;
    v->fbo_last = k;
    f = &v->fbos[k];
    if (!f->fbo) glGenFramebuffers(1, &f->fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, f->fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, vel->tex, 0);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, depth, 0);
    f->ok = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    f->color = vel->tex, f->depth = depth, f->w = vel->w, f->h = vel->h, f->gen = cw__rt_gl_generation;
  }
  v->fbo_cur = f->fbo;
  return f->ok;
}

/* CW_TEST_VELOCITY_HASH: the velocity target's texels (GL) */
static void read_hash(vel_state *v, const cw_rt *vel) {
  v->hash = 0;
  if (cw_gpu_backend() == CW_GPU_WEBGPU || !vel->fbo) return;
  size_t n = (size_t)vel->w * vel->h * 4;
  float *px = cw_alloc(n * sizeof(float), CW_MEM_RENDER);
  glBindFramebuffer(GL_FRAMEBUFFER, vel->fbo);
  glReadPixels(0, 0, vel->w, vel->h, GL_RGBA, GL_FLOAT, px);
  v->hash = cw_hash32(px, n * sizeof(float), 2166136261u);
  cw_free(px);
  cw__pass_state_reset();
}

/* records of meshes that are gone (not looked at for a while) */
static void sweep(vel_state *v) {
  if (v->frame % 256 != 0) return;
  for (int i = 0; i < v->objs.count; i++) {
    if (!cw_map_live(&v->objs, i)) continue;
    vel_obj *e = (vel_obj *)(uintptr_t)v->objs.vals[i];
    if (e->seen + 240 < v->frame) {
      cw_map_remove(&v->objs, v->objs.keys[i]);
      obj_free(e);
    }
  }
}

int cw__velocity_objects(cw_pass_ctx *ctx, const cw_rt *vel) {
  t3_renderer *r = ctx->renderer;
  if (!r || !ctx->scene3d || !ctx->camera || !ctx->scene || !ctx->scene->depth_tex) return 0;
  vel_state *v = state_of(ctx->tree);
  if (!v->fields) {
    v->fields = true;
    cw_debug_i32("cw.velocity.objects", &v->drawn);   /* meshes drawn into the velocity target last frame */
    cw_debug_i32("cw.velocity.tracked", &v->tracked); /* meshes whose pose is kept */
  }
  v->drawn = 0;
  bool hash = test_on("CW_TEST_VELOCITY_HASH");
  if (hash && !v->hash_field) {
    v->hash_field = true;
    cw_debug_u32("cw.velocity.hash", &v->hash); /* (CW_TEST_VELOCITY_HASH) the velocity target after the pass */
  }
  if (objects_off()) {
    if (hash) read_hash(v, vel);
    return 0;
  }
  bool legacy = test_on("CW_TEST_VELOCITY_LEGACY");
  bool gl = cw_gpu_backend() != CW_GPU_WEBGPU;
  /* the moved meshes alone (t3_renderer_render_objects; GL and, since v0.102.4, WebGPU, where the whole-scene render with
   * the rest hidden cost a 780M 0.96 ms against 0.24 in showcase), not a render of the whole scene with the rest hidden
   * (its scene walk, lights and shadow step for a few draws); CW_TEST_VELOCITY_SCENE_RENDER=1 (a control) draws the
   * whole-scene way */
  bool objs = !legacy && !test_on("CW_TEST_VELOCITY_SCENE_RENDER");
  v->frame = ctx->frame + 1;
  v->view_proj = ctx->view_proj;
  v->prev_view_proj = ctx->prev_view_proj;
  draw_list draws = { 0 };
  hide_list hidden = { 0 };
  walk_scene(v, ctx->scene3d, &draws, objs ? NULL : &hidden);
  v->tracked = cw_map_size(&v->objs);
  if (draws.count) {
    if (!v->mat) {
      v->mat = t3_mesh_basic_material_new(0xffffff);
      v->mat->side = T3_DOUBLE_SIDE;
      v->mat->fog = false;
      v->mat->depth_write = false; /* the scene's depth decides, and stays as it is */
      v->mat->tone_mapped = false;
      t3_material_set_extension(v->mat, "velbuf");
    }
    if (v->hook != r) {
      t3_renderer_set_extension(r, "velbuf", fill, v);
      t3_renderer_set_extension(r, "velmorph", fill, v);
      v->hook = r;
    }
    /* the previous poses in one texture (the atlas) on both backends; CW_TEST_VELOCITY_ATLAS=0 (WebGPU, a gate's
     * reference): each mesh its own texture, as before */
    const char *ae = cw_test_env("CW_TEST_VELOCITY_ATLAS");
    v->atlas_on = !legacy && (gl || !(ae && *ae == '0'));
    v->atlas_t3 = !gl;
    v->atlas_shift = test_on("CW_TEST_VELOCITY_ATLAS_SHIFT");
    v->atlas_used = 0;
    for (int i = 0; i < draws.count; i++) {
      vel_draw *d = &draws.data[i];
      uint64_t val = 0;
      cw_map_get(&v->objs, d->m->base.id, &val);
      vel_obj *e = (vel_obj *)(uintptr_t)val;
      if (v->atlas_on) obj_atlas_gl(v, e, &d->m->base);
      else obj_textures(v, e, &d->m->base);
      /* one material for every group of the mesh, its own put back after the draw */
      d->mats = d->m->materials;
      d->n = d->m->material_count;
      if (e->morph && !v->morph_mat) {
        v->morph_mat = t3_material_clone(v->mat);
        t3_material_set_extension(v->morph_mat, "velmorph");
      }
      d->one = e->morph ? v->morph_mat : v->mat;
      d->m->materials = &d->one;
      d->m->material_count = 1;
    }
    if (v->atlas_on) atlas_upload(v);
    t3_scene *sc = ctx->scene3d;
    t3_texture *bg = sc->background_texture;
    bool had_bg = sc->has_background;
    if (bg) t3_retain(bg), t3_scene_set_background_texture(sc, NULL);
    sc->has_background = false;
    bool held = t3_renderer_get_shadow_hold(r); /* (an app's hold, put back after) */
    t3_renderer_set_shadow_hold(r, true); /* the program reads no shadow map */
#if CW_WGPU
    if (cw_gpu_backend() == CW_GPU_WEBGPU) {
      t3_external_target et = { .samples = 1, .load_color = true, .load_depth = true, .clear_depth = cw_gpu_reversed_depth() ? 0.0f : 1.0f,
                                .x = 0, .y = 0, .w = vel->w, .h = vel->h, .flip_y = true };
      et.color = (uintptr_t)cw__pw_attach(vel->tex), et.depth = (uintptr_t)cw__pw_attach(ctx->scene->depth_tex);
      et.color_format = (int)cw__pw_format(vel->tex), et.depth_format = (int)cw__pw_format(ctx->scene->depth_tex);
      WGPUCommandEncoder enc = cw__pw_encoder();
      t3_renderer_set_external_encoder(r, (uintptr_t)enc);
      t3_renderer_set_external_target(r, &et);
      cw__pw_timing_span((void *)enc, false);
      if (objs) {
        t3_object **list = cw_alloc(sizeof *list * (size_t)draws.count, CW_MEM_RENDER);
        for (int i = 0; i < draws.count; i++) list[i] = &draws.data[i].m->base;
        t3_renderer_render_objects(r, sc, ctx->camera, list, draws.count);
        cw_free(list);
      } else
        t3_renderer_render(r, sc, ctx->camera);
      cw__pw_timing_span((void *)enc, true);
      t3_renderer_set_external_target(r, NULL);
    } else
#endif
    if (!legacy) {
      /* (the textures written above were bound on unit 0 by the engine: three.c binds its own) */
      t3_renderer_reset_bindings(r);
      if (gl_fbo(v, vel, ctx->scene->depth_tex)) {
        /* (the depth texture is attached, so no unit may still sample it) */
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, 0);
        glViewport(0, 0, vel->w, vel->h);
        int bw, bh, vx, vy, vw, vh, sx, sy, sw, sh;
        t3_renderer_get_size(r, &bw, &bh);
        t3_renderer_get_viewport(r, &vx, &vy, &vw, &vh);
        bool st = t3_renderer_get_scissor(r, &sx, &sy, &sw, &sh);
        bool auto_clear = t3_renderer_get_auto_clear(r);
        t3_renderer_set_framebuffer(r, v->fbo_cur);
        t3_renderer_set_viewport(r, 0, bh - vel->h, vel->w, vel->h);
        t3_renderer_set_scissor(r, 0, bh - vel->h, vel->w, vel->h);
        t3_renderer_set_scissor_test(r, true);
        t3_renderer_set_auto_clear(r, false);
        if (objs) {
          t3_object **list = cw_alloc(sizeof *list * (size_t)draws.count, CW_MEM_RENDER);
          for (int i = 0; i < draws.count; i++) list[i] = &draws.data[i].m->base;
          t3_renderer_render_objects(r, sc, ctx->camera, list, draws.count);
          cw_free(list);
        } else
          t3_renderer_render(r, sc, ctx->camera);
        t3_renderer_set_auto_clear(r, auto_clear);
        t3_renderer_set_viewport(r, vx, vy, vw, vh);
        t3_renderer_set_scissor(r, sx, sy, sw, sh);
        t3_renderer_set_scissor_test(r, st);
        t3_renderer_set_framebuffer(r, ctx->pipeline->bound_fbo);
        t3_renderer_reset_bindings(r);
      }
      /* the depth stays attached (to a framebuffer no pass binds): a later pass may sample it */
      cw__pass_state_reset();
    } else {
      if (!v->fbo) glGenFramebuffers(1, &v->fbo);
      glBindFramebuffer(GL_FRAMEBUFFER, v->fbo);
      glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, vel->tex, 0);
      glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, ctx->scene->depth_tex, 0);
      /* (the depth texture is attached, so no unit may still sample it) */
      glActiveTexture(GL_TEXTURE0);
      glBindTexture(GL_TEXTURE_2D, 0);
      if (glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE) {
        glViewport(0, 0, vel->w, vel->h);
        int bw, bh, vx, vy, vw, vh, sx, sy, sw, sh;
        t3_renderer_get_size(r, &bw, &bh);
        t3_renderer_get_viewport(r, &vx, &vy, &vw, &vh);
        bool st = t3_renderer_get_scissor(r, &sx, &sy, &sw, &sh);
        bool auto_clear = t3_renderer_get_auto_clear(r);
        t3_renderer_reset_bindings(r);
        t3_renderer_set_framebuffer(r, v->fbo);
        t3_renderer_set_viewport(r, 0, bh - vel->h, vel->w, vel->h);
        t3_renderer_set_scissor(r, 0, bh - vel->h, vel->w, vel->h);
        t3_renderer_set_scissor_test(r, true);
        t3_renderer_set_auto_clear(r, false);
        t3_renderer_render(r, sc, ctx->camera);
        t3_renderer_set_auto_clear(r, auto_clear);
        t3_renderer_set_viewport(r, vx, vy, vw, vh);
        t3_renderer_set_scissor(r, sx, sy, sw, sh);
        t3_renderer_set_scissor_test(r, st);
        t3_renderer_set_framebuffer(r, ctx->pipeline->bound_fbo);
        t3_renderer_reset_bindings(r);
      }
      glBindFramebuffer(GL_FRAMEBUFFER, v->fbo);
      glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, 0, 0);
      cw__pass_state_reset();
    }
    t3_renderer_set_shadow_hold(r, held);
    cw__render3d_count(ctx->tree);
    sc->has_background = had_bg;
    if (bg) t3_scene_set_background_texture(sc, bg), t3_release(bg);
    for (int i = 0; i < draws.count; i++) {
      vel_draw *d = &draws.data[i];
      d->m->materials = d->mats;
      d->m->material_count = d->n;
    }
    v->drawn = draws.count;
  }
  for (int i = 0; i < hidden.count; i++) hidden.data[i]->visible = true;
  cw_array_free(&hidden);
  cw_array_free(&draws);
  sweep(v);
  if (hash) read_hash(v, vel);
  return v->drawn;
}
