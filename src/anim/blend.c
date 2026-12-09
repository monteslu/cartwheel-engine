/* The mixer: binds tracks to node properties and bones, accumulates
 * weighted samples (blends, cross-fades, additive layers), writes the result
 * and extracts root motion. Shared by AnimationPlayer and AnimationTree.
 * Everything iterates arrays in insertion order: deterministic. */
#include <stdio.h>
#include <stdlib.h>

#include "anim_internal.h"
#include "scene/scene_internal.h"

void cw__amix_init(cw__amix *m, cw_node owner) {
  memset(m, 0, sizeof *m);
  m->owner = owner;
  cw_map_init(&m->index, CW_MEM_ANIM);
  m->hash = CW_HASH32_INIT;
  m->rm_lock = 7;
  m->rm_binding = -1;
}

static void drop_caches(cw__amix *m) {
  for (int i = 0; i < m->caches.count; i++) cw_free(m->caches.data[i].idx);
  cw_array_clear(&m->caches);
}

void cw__amix_free(cw__amix *m) {
  drop_caches(m);
  cw_array_free(&m->caches);
  cw_array_free(&m->b);
  cw_map_free(&m->index);
  for (int i = 0; i < CW__AMIX_MAX_LEVELS; i++) {
    cw_array_free(&m->lv[i].s);
    cw_array_free(&m->lv[i].touched);
  }
}

void cw__amix_set_root(cw__amix *m, cw_node root) {
  if (m->root.id == root.id) return;
  m->root = root;
  drop_caches(m);
}

/* ── binding ────────────────────────────────────────────────────────── */

static int comp_of(const char *suffix) {
  static const char *names[] = { "x", "y", "z", "w", "r", "g", "b", "a" };
  for (int i = 0; i < 8; i++)
    if (!strcmp(suffix, names[i])) return i & 3;
  return -1;
}

static uint64_t bkey(int kind, uint64_t a, const void *b, int c) {
  struct { uint64_t kind, a, b, c; } k = { (uint64_t)kind, a, (uint64_t)(uintptr_t)b, (uint64_t)(int64_t)c };
  return cw_hash_bytes(&k, sizeof k, 0x616e696d);
}

/* a morph target binding's meshes: the object itself when it is a mesh with
 * that target, else its child meshes (a glTF mesh of several primitives is a
 * Group of them), as three.js binds a node's morphTargetInfluences track */
static t3_mesh *morph_mesh(t3_object *o, int i, int idx) {
  int k = 0;
  if ((o->type == T3_MESH || o->type == T3_SKINNED_MESH) && ((t3_mesh *)o)->morph_influence_count > idx)
    return i == 0 ? (t3_mesh *)o : NULL;
  for (int c = 0; c < o->child_count; c++) {
    t3_object *ch = o->children[c];
    if ((ch->type == T3_MESH || ch->type == T3_SKINNED_MESH) && ((t3_mesh *)ch)->morph_influence_count > idx && k++ == i)
      return (t3_mesh *)ch;
  }
  return NULL;
}
/* "morphTargetInfluences[3]" or "morphTargetInfluences[smile]": the target's
 * index on o (by name through the meshes' morph target names), -1 if none */
static int morph_index(t3_object *o, const char *prop) {
  static const char pre[] = "morphTargetInfluences[";
  size_t n = strlen(prop);
  if (strncmp(prop, pre, sizeof pre - 1) || n <= sizeof pre || prop[n - 1] != ']') return -1;
  char key[96];
  size_t kl = n - sizeof pre; /* between the brackets */
  if (kl >= sizeof key) return -1;
  memcpy(key, prop + sizeof pre - 1, kl);
  key[kl] = 0;
  char *end;
  long v = strtol(key, &end, 10);
  if (*key && !*end) return v >= 0 && morph_mesh(o, 0, (int)v) ? (int)v : -1;
  for (int i = 0; i < 64; i++) {
    t3_mesh *m = morph_mesh(o, i, 0);
    if (!m) break;
    int k = t3_mesh_get_morph_target_index(m, key);
    if (k >= 0) return k;
  }
  return -1;
}

static void read_binding(mix_binding *b, cw_value *out) {
  if (b->kind == 1 && b->bprop == 3) {
    t3_mesh *m = morph_mesh(b->obj, 0, b->comp);
    *out = cw_val_float(m ? m->morph_influences[b->comp] : 0);
    return;
  }
  if (b->kind == 1) {
    t3_object *o = b->obj;
    if (b->bprop == 1) { *out = (cw_value){ CW_T_QUAT }; memcpy(out->v, &o->quaternion, 16); }
    else { t3_vec3 p = b->bprop == 0 ? o->position : o->scale; *out = cw_val_vec3(p.x, p.y, p.z); }
    return;
  }
  cw_value v;
  if (!cw_node_get_prop(b->node, b->prop, &v)) { *out = (cw_value){ b->type }; return; }
  if (b->comp >= 0) { float f = v.v[b->comp]; *out = cw_val_float(f); }
  else *out = v;
}

static int bind_track(cw__amix *m, const anim_track *t, const char *anim_name) {
  if (t->kind != CW_TRACK_VALUE || !t->prop) return -1;
  cw_node node = t->node[0] ? cw_node_get(m->root, t->node) : m->root;
  if (!cw_node_valid(node)) {
    cw_warn("animation '%s': track '%s': no node at '%s' from '%s'", anim_name, t->path, t->node, cw_node_name(m->root));
    return -1;
  }
  mix_binding b = { 0 };
  b.node = node;
  b.rot = t->rot;
  uint64_t key;
  if (t->bone) {
    t3_object *root = cw__skeleton_bone_root(node, NULL); /* a Skeleton3D: its model's bones */
    t3_object *bone = root ? t3_object_get_by_name(root, t->bone) : NULL;
    if (!bone) {
      cw_warn("animation '%s': track '%s': '%s' has no three.c object named '%s'", anim_name, t->path, t->node, t->bone);
      return -1;
    }
    b.kind = 1;
    b.obj = bone;
    b.bprop = !strcmp(t->prop, "position") ? 0 : !strcmp(t->prop, "quaternion") ? 1 : !strcmp(t->prop, "scale") ? 2 : -1;
    b.comp = -1;
    if (b.bprop < 0 && !strncmp(t->prop, "morphTargetInfluences[", 22)) {
      /* a morph target weight (blend shape) of a mesh in the model */
      b.comp = morph_index(bone, t->prop);
      if (b.comp < 0) {
        cw_warn("animation '%s': track '%s': '%s' has no such morph target", anim_name, t->path, t->bone);
        return -1;
      }
      b.bprop = 3;
    }
    if (b.bprop < 0) {
      cw_warn("animation '%s': bone track '%s': bones animate position, quaternion, scale or morphTargetInfluences[i]", anim_name, t->path);
      return -1;
    }
    b.type = b.bprop == 1 ? CW_T_QUAT : b.bprop == 3 ? CW_T_FLOAT : CW_T_VEC3;
    key = bkey(1, b.bprop == 3 ? (uint64_t)b.comp : 0, bone, b.bprop);
  } else {
    const cw_prop *p = cw_node_find_prop(node, t->prop, NULL);
    b.comp = -1;
    b.prop = t->prop;
    if (!p) {
      const char *dot = strrchr(t->prop, '.');
      if (dot && comp_of(dot + 1) >= 0) {
        b.prop = cw_intern_n(t->prop, (size_t)(dot - t->prop));
        p = cw_node_find_prop(node, b.prop, NULL);
        b.comp = comp_of(dot + 1);
        if (p && b.comp >= cw__value_ncomp(p->type)) p = NULL;
        if (p && cw__value_ncomp(p->type) < 2) p = NULL;
      }
    }
    if (!p) {
      cw_warn("animation '%s': track '%s': '%s' (%s) has no property '%s'", anim_name, t->path, cw_node_name(node),
              cw_node_get_type(node)->name, t->prop);
      return -1;
    }
    if (p->flags & CW_PROP_READONLY) {
      cw_warn("animation '%s': track '%s': '%s' is read-only", anim_name, t->path, t->prop);
      return -1;
    }
    b.type = b.comp >= 0 ? CW_T_FLOAT : p->type;
    key = bkey(0, node.id, b.prop, b.comp);
  }
  uint64_t idx;
  if (cw_map_get(&m->index, key, &idx)) return (int)idx - 1;
  read_binding(&b, &b.base);
  cw_array_push(&m->b, b);
  cw_map_set(&m->index, key, (uint64_t)m->b.count);
  return m->b.count - 1;
}

static mix_cache *cache_for(cw__amix *m, cw_anim anim, anim_rec *a) {
  cw_tree *t = cw_node_tree(m->owner);
  uint64_t sv = t ? t->structure_version : 0;
  if (sv != m->struct_ver) {
    m->struct_ver = sv;
    drop_caches(m);
  }
  for (int i = 0; i < m->caches.count; i++) {
    mix_cache *c = &m->caches.data[i];
    if (c->anim != anim.id) continue;
    if (c->version == a->version) return c;
    cw_free(c->idx);
    c->idx = NULL;
    cw_array_remove_swap(&m->caches, i);
    break;
  }
  mix_cache c = { anim.id, a->version, NULL, a->tracks.count };
  c.idx = cw_alloc(sizeof(int) * 2 * (size_t)(c.n ? c.n : 1), CW_MEM_ANIM);
  for (int i = 0; i < c.n; i++) c.idx[i] = bind_track(m, &a->tracks.data[i], a->name), c.idx[c.n + i] = 0;
  cw_array_push(&m->caches, c);
  return &m->caches.data[m->caches.count - 1];
}

/* ── accumulation ───────────────────────────────────────────────────── */

static void quat_mul(float o[4], const float a[4], const float b[4]) {
  float r[4] = {
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  };
  memcpy(o, r, sizeof r);
}

static void value_floats(const cw_value *v, float f[4]) {
  if (v->type == CW_T_FLOAT) { f[0] = (float)v->f; f[1] = f[2] = f[3] = 0; }
  else if (v->type == CW_T_INT || v->type == CW_T_ENUM) { f[0] = (float)v->i; f[1] = f[2] = f[3] = 0; }
  else memcpy(f, v->v, 16);
}

static void accumulate_additive(mix_binding *b, const cw_value *s, float w) {
  if (!cw__value_interpolable(b->type)) return;
  if (!b->has_add) {
    memset(b->add, 0, sizeof b->add);
    if (b->type == CW_T_QUAT) b->add[3] = 1;
    b->has_add = true;
  }
  float base[4], smp[4];
  value_floats(&b->base, base);
  value_floats(s, smp);
  if (b->type == CW_T_QUAT) {
    float inv[4] = { -base[0], -base[1], -base[2], base[3] }, d[4], id[4] = { 0, 0, 0, 1 };
    quat_mul(d, inv, smp);
    cw_quat_slerp_det(d, id, d, w);
    quat_mul(b->add, b->add, d);
  } else {
    for (int k = 0; k < 4; k++) b->add[k] += (smp[k] - base[k]) * w;
  }
}

static bool allowed(const cw_map *filter, const anim_track *t) {
  if (!filter) return true;
  uint64_t v;
  return cw_map_get(filter, (uint64_t)(uintptr_t)(t->bone ? t->bone : t->node), &v);
}

static void root_motion_sample(cw__amix *m, const anim_track *t, const anim_cursor *c, float w, cw_type type, cw_value *v) {
  /* the value with the locked axes held at the clip's start ... */
  cw_value start;
  cw__track_sample(t, 0, type, &start);
  for (int k = 0; k < 3; k++)
    if (m->rm_lock & (1 << k)) v->v[k] = start.v[k];
  /* ... and the motion they made this tick goes to the target */
  if (!c) return;
  t3_vec3 d = { 0, 0, 0 };
  for (int s = 0; s < c->seg_count; s++) {
    cw_value a, b;
    cw__track_sample(t, c->seg[s][0], type, &a);
    cw__track_sample(t, c->seg[s][1], type, &b);
    d.x += b.v[0] - a.v[0];
    d.y += b.v[1] - a.v[1];
    d.z += b.v[2] - a.v[2];
  }
  m->rm_acc.x += (m->rm_lock & 1 ? d.x : 0) * w;
  m->rm_acc.y += (m->rm_lock & 2 ? d.y : 0) * w;
  m->rm_acc.z += (m->rm_lock & 4 ? d.z : 0) * w;
  m->rm_weight += w;
}

/* ── overlay levels ─────────────────────────────────────────────────── */

static mix_scratch *scratch_at(cw__amix *m, int level, int bi) {
  mix_level *l = &m->lv[level];
  if (l->s.count <= bi) {
    cw_array_reserve(&l->s, m->b.count > bi ? m->b.count : bi + 1);
    int n = m->b.count > bi ? m->b.count : bi + 1;
    memset(l->s.data + l->s.count, 0, sizeof *l->s.data * (size_t)(n - l->s.count));
    l->s.count = n;
  }
  return &l->s.data[bi];
}

/* weighted running average into (acc, weight, touched), as the main level does */
static void accumulate(cw_value *acc, float *weight, bool *touched, const cw_value *v, float w, cw_rot_mode rot) {
  if (!*touched) {
    *acc = *v;
    *weight = w;
    *touched = true;
  } else {
    *weight += w;
    cw__value_mix(acc, v, w / *weight, rot);
  }
}

bool cw__amix_layer_begin(cw__amix *m) {
  if (m->depth >= CW__AMIX_MAX_LEVELS) {
    static bool warned;
    if (!warned) cw_warn("AnimationTree: layers nest at most %d deep inside an overlay input; the deeper one is skipped", CW__AMIX_MAX_LEVELS);
    warned = true;
    return false;
  }
  m->depth++;
  return true;
}

void cw__amix_layer_end(cw__amix *m, float amount, float w) {
  if (m->depth <= 0) return;
  int d = --m->depth;
  mix_level *l = &m->lv[d];
  amount = amount < 0 ? 0 : amount > 1 ? 1 : amount;
  for (int i = 0; i < l->touched.count; i++) {
    int bi = l->touched.data[i];
    mix_scratch *s = &l->s.data[bi];
    mix_binding *b = &m->b.data[bi];
    cw_value v = s->acc;
    if (s->weight < 1) { /* part of the overlay's own weight: the rest is the rest value */
      cw_value tmp = b->base;
      cw__value_mix(&tmp, &v, s->weight, b->rot);
      v = tmp;
    }
    s->touched = false;
    s->weight = 0;
    if (amount <= 0) continue;
    cw_value *acc;
    float *weight;
    bool *touched;
    if (d == 0) { acc = &b->acc; weight = &b->weight; touched = &b->touched; }
    else {
      mix_scratch *o = scratch_at(m, d - 1, bi);
      if (!o->touched) cw_array_push(&m->lv[d - 1].touched, bi);
      acc = &o->acc; weight = &o->weight; touched = &o->touched;
    }
    if (!*touched) {
      *acc = v;
      *weight = w * amount;
      *touched = true;
    } else {
      /* the base input put w of the *weight below; the overlay replaces amount of that share */
      float share = *weight > w && *weight > 0 ? w / *weight : 1;
      cw__value_mix(acc, &v, amount * share, b->rot);
    }
  }
  cw_array_clear(&l->touched);
}

void cw__amix_sample(cw__amix *m, cw_anim anim, float time, float w, const cw_map *filter, bool additive,
                      const anim_cursor *cursor) {
  anim_rec *a = cw__anim(anim);
  if (!a || w <= 0 || CW_HANDLE_IS_NULL(m->root)) return;
  mix_cache *c = cache_for(m, anim, a);
  for (int i = 0; i < c->n && i < a->tracks.count; i++) {
    int bi = c->idx[i];
    const anim_track *t = &a->tracks.data[i];
    if (bi < 0 || !t->enabled || !allowed(filter, t)) continue;
    mix_binding *b = &m->b.data[bi];
    cw_value v;
    if (!cw__track_sample_hint(t, time, b->type, &v, &c->idx[c->n + i])) continue;
    if (m->rm_track && t->path == m->rm_track && b->type == CW_T_VEC3) {
      b->root_motion = true;
      m->rm_binding = bi;
      if (additive) continue;
      /* an overlay keeps the locked axes off the bone but moves nothing: the base layer owns the motion */
      root_motion_sample(m, t, m->depth ? NULL : cursor, w, b->type, &v);
    }
    if (additive) { accumulate_additive(b, &v, w); continue; }
    if (m->depth) {
      mix_scratch *s = scratch_at(m, m->depth - 1, bi);
      if (!s->touched) cw_array_push(&m->lv[m->depth - 1].touched, bi);
      accumulate(&s->acc, &s->weight, &s->touched, &v, w, b->rot);
      continue;
    }
    accumulate(&b->acc, &b->weight, &b->touched, &v, w, b->rot);
  }
}

/* ── writing ────────────────────────────────────────────────────────── */

static void hash_value(cw__amix *m, const cw_value *v) {
  switch (v->type) {
  case CW_T_FLOAT: { float f = (float)v->f; m->hash = cw_hash32(&f, 4, m->hash); break; }
  case CW_T_INT: case CW_T_ENUM: m->hash = cw_hash32(&v->i, 8, m->hash); break;
  case CW_T_BOOL: { uint8_t x = v->b; m->hash = cw_hash32(&x, 1, m->hash); break; }
  case CW_T_STRING: m->hash = cw_hash32(v->s ? v->s : "", v->s ? strlen(v->s) : 0, m->hash); break;
  default: m->hash = cw_hash32(v->v, sizeof(float) * (size_t)cw__value_ncomp(v->type), m->hash); break;
  }
}

static void write_binding(mix_binding *b, const cw_value *v) {
  if (b->kind == 1 && b->bprop == 3) {
    for (int i = 0; i < 64; i++) {
      t3_mesh *m = morph_mesh(b->obj, i, b->comp);
      if (!m) break;
      m->morph_influences[b->comp] = (float)v->f;
    }
    return;
  }
  if (b->kind == 1) {
    t3_object *o = b->obj;
    if (b->bprop == 0) o->position = (t3_vec3){ v->v[0], v->v[1], v->v[2] };
    else if (b->bprop == 2) o->scale = (t3_vec3){ v->v[0], v->v[1], v->v[2] };
    else t3_object_set_quaternion(o, (t3_quat){ v->v[0], v->v[1], v->v[2], v->v[3] });
    return;
  }
  if (b->comp >= 0) {
    cw_value full;
    if (!cw_node_get_prop(b->node, b->prop, &full)) return;
    full.v[b->comp] = (float)v->f;
    cw_node_set(b->node, b->prop, full);
  } else {
    cw_node_set(b->node, b->prop, *v);
  }
}

/* world transform of the space a track's values live in */
static void track_parent_world(mix_binding *b, t3_mat4 *out) {
  t3_mat4_identity(out);
  if (b->kind == 1) {
    /* bone: objects between the node's own object and the bone's parent,
     * from their fields (glTF data), under the node's global transform */
    cw_node frame = b->node;
    t3_object *top = cw__skeleton_bone_root(b->node, &frame);
    t3_object *chain[32];
    int n = 0;
    for (t3_object *o = b->obj->parent; o && o != top && n < 32; o = o->parent) chain[n++] = o;
    const t3_mat4 *g = cw_node3d_global_transform(frame);
    if (g) *out = *g;
    for (int i = n - 1; i >= 0; i--) {
      t3_mat4 l, r;
      t3_mat4_compose(&l, chain[i]->position, chain[i]->quaternion, chain[i]->scale);
      t3_mat4_multiply(&r, out, &l);
      *out = r;
    }
  } else {
    for (cw_node p = cw_node_parent(b->node); !CW_HANDLE_IS_NULL(p); p = cw_node_parent(p)) {
      const t3_mat4 *g = cw_node3d_global_transform(p);
      if (g) { *out = *g; break; }
    }
  }
}

static void apply_root_motion(cw__amix *m) {
  m->rm_last = (t3_vec3){ 0, 0, 0 };
  if (!m->rm_track || m->rm_weight <= 0 || m->rm_binding < 0) { m->rm_acc = m->rm_last; m->rm_weight = 0; return; }
  float div = m->rm_weight > 1 ? m->rm_weight : 1;
  t3_vec3 d = { m->rm_acc.x / div, m->rm_acc.y / div, m->rm_acc.z / div };
  m->rm_acc = (t3_vec3){ 0, 0, 0 };
  m->rm_weight = 0;
  cw_node target = m->rm_target;
  if (!cw_node_valid(target) || !cw_node_is(target, "Node3D")) return;
  t3_mat4 src, dst = { 0 }, inv, rel;
  track_parent_world(&m->b.data[m->rm_binding], &src);
  t3_mat4_identity(&dst);
  for (cw_node p = cw_node_parent(target); !CW_HANDLE_IS_NULL(p); p = cw_node_parent(p)) {
    const t3_mat4 *g = cw_node3d_global_transform(p);
    if (g) { dst = *g; break; }
  }
  t3_mat4_invert(&inv, &dst);
  t3_mat4_multiply(&rel, &inv, &src);
  const float *e = rel.e;
  t3_vec3 o = { e[0] * d.x + e[4] * d.y + e[8] * d.z, e[1] * d.x + e[5] * d.y + e[9] * d.z, e[2] * d.x + e[6] * d.y + e[10] * d.z };
  m->rm_last = o;
  t3_vec3 p = cw_node3d_position(target);
  cw_node3d_snapshot(target);
  cw_node3d_set_position(target, (t3_vec3){ p.x + o.x, p.y + o.y, p.z + o.z });
  m->hash = cw_hash32(&o, sizeof o, m->hash);
}

void cw__amix_apply(cw__amix *m) {
  for (int i = 0; i < m->b.count; i++) {
    mix_binding *b = &m->b.data[i];
    if (!b->touched && !b->has_add) continue;
    bool live = cw_node_valid(b->node);
    if (live) {
      cw_value v = b->touched ? b->acc : b->base;
      if (b->touched && b->weight < 1) {
        cw_value base = b->base;
        cw_value tmp = base;
        /* acc * weight + base * (1 - weight) */
        cw__value_mix(&tmp, &v, b->weight, b->rot);
        v = tmp;
      }
      if (b->has_add) {
        float f[4];
        value_floats(&v, f);
        if (b->type == CW_T_QUAT) {
          quat_mul(f, f, b->add);
          memcpy(v.v, f, 16);
        } else if (b->type == CW_T_FLOAT) {
          v.f = (float)v.f + b->add[0];
        } else if (b->type == CW_T_INT) {
          v.i += (int64_t)floorf(b->add[0] + 0.5f);
        } else {
          for (int k = 0; k < 4; k++) v.v[k] = f[k] + b->add[k];
        }
      }
      hash_value(m, &v);
      write_binding(b, &v);
    }
    b->touched = false;
    b->has_add = false;
    b->weight = 0;
  }
  apply_root_motion(m);
}
