/* Morph target weights by name (cartwheel/morph.h). */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/jobs.h"
#include "cartwheel/morph.h"
#include "cartwheel/platform.h"

static bool morphed(const t3_object *o) {
  return (o->type == T3_MESH || o->type == T3_SKINNED_MESH) && ((const t3_mesh *)o)->morph_influence_count > 0;
}

typedef struct { const char *name; float w; int n; bool get; float out; } set_ctx;
static void set_rec(t3_object *o, set_ctx *c) {
  if (morphed(o)) {
    t3_mesh *m = (t3_mesh *)o;
    int i = t3_mesh_get_morph_target_index(m, c->name);
    if (i >= 0) {
      if (c->get) {
        if (!c->n) c->out = m->morph_influences[i];
      } else {
        m->morph_influences[i] = c->w;
      }
      c->n++;
      if (c->get) return;
    }
  }
  for (int k = 0; k < o->child_count; k++) {
    if (c->get && c->n) return;
    set_rec(o->children[k], c);
  }
}

/* the meshes of a subtree in walk order, kept by root while the graph stands (t3_graph_version: a subtree changes only
 * by objects added or removed): a figure's face set every frame, morph by morph, walked its whole skeleton for each.
 * Main thread only (a job walks, as before). Whether a mesh has morph targets is read at each call, as the walk does.
 * CW_TEST_MORPH_WALK=1: every call walks (a reference); =2: the kept list's first mesh alone (a control that must
 * draw other pictures) */
enum { MORPH_KEEP = 64 };
typedef struct morph_keep {
  const t3_object *root;
  uint32_t id, ver;
  CW_ARRAY(t3_mesh *) meshes;
} morph_keep;
static morph_keep keeps[MORPH_KEEP];
static int walk_mode(void) {
  static int m = -1;
  if (m < 0 && cw_frame_index() > 0) { const char *e = cw_test_env("CW_TEST_MORPH_WALK"); m = e ? atoi(e) : 0; }
  return m < 0 ? 0 : m;
}
static void keep_rec(morph_keep *k, t3_object *o) {
  if (o->type == T3_MESH || o->type == T3_SKINNED_MESH) cw_array_push(&k->meshes, (t3_mesh *)o);
  for (int i = 0; i < o->child_count; i++) keep_rec(k, o->children[i]);
}
static morph_keep *keep_of(t3_object *root) {
  if (walk_mode() == 1 || cw_jobs_worker_index() != 0) return NULL;
  morph_keep *k = &keeps[((uintptr_t)root >> 4 ^ (uintptr_t)root >> 11) & (MORPH_KEEP - 1)];
  uint32_t ver = t3_graph_version();
  if (k->root != root || k->id != root->id || k->ver != ver) {
    k->root = root, k->id = root->id, k->ver = ver;
    k->meshes.count = 0;
    keep_rec(k, root);
  }
  return k;
}
/* set_rec over the kept list: the same meshes in the same order */
static void set_kept(const morph_keep *k, set_ctx *c) {
  int n = walk_mode() == 2 && k->meshes.count ? 1 : k->meshes.count;
  for (int i = 0; i < n; i++) {
    t3_mesh *m = k->meshes.data[i];
    if (!morphed(&m->base)) continue;
    int j = t3_mesh_get_morph_target_index(m, c->name);
    if (j < 0) continue;
    if (c->get) {
      if (!c->n) c->out = m->morph_influences[j];
      c->n++;
      return;
    }
    m->morph_influences[j] = c->w;
    c->n++;
  }
}

int cw_morph_set(t3_object *root, const char *name, float weight) {
  if (!root || !name) return 0;
  set_ctx c = { name, weight, 0, false, 0 };
  morph_keep *k = keep_of(root);
  if (k) set_kept(k, &c);
  else set_rec(root, &c);
  return c.n;
}

float cw_morph_get(const t3_object *root, const char *name) {
  if (!root || !name) return 0;
  set_ctx c = { name, 0, 0, true, 0 };
  morph_keep *k = keep_of((t3_object *)root);
  if (k) set_kept(k, &c);
  else set_rec((t3_object *)root, &c);
  return c.out;
}

static int reset_rec(t3_object *o) {
  int n = 0;
  if (morphed(o)) {
    t3_mesh *m = (t3_mesh *)o;
    memset(m->morph_influences, 0, sizeof(float) * (size_t)m->morph_influence_count);
    n++;
  }
  for (int k = 0; k < o->child_count; k++) n += reset_rec(o->children[k]);
  return n;
}
int cw_morph_reset(t3_object *root) { return root ? reset_rec(root) : 0; }

typedef struct { const char *seen[256]; int n; } names_ctx;
static void names_rec(const t3_object *o, names_ctx *c) {
  if (morphed(o)) {
    const t3_mesh *m = (const t3_mesh *)o;
    for (int i = 0; m->morph_target_names && i < m->morph_influence_count; i++) {
      const char *nm = m->morph_target_names[i];
      if (!nm || !nm[0]) continue;
      bool dup = false;
      for (int j = 0; j < c->n && !dup; j++) dup = !strcmp(c->seen[j], nm);
      if (dup || c->n == 256) continue;
      c->seen[c->n++] = nm;
    }
  }
  for (int k = 0; k < o->child_count; k++) names_rec(o->children[k], c);
}
int cw_morph_names(const t3_object *root, const char **out, int cap) {
  if (!root) return 0;
  names_ctx c;
  c.n = 0;
  names_rec(root, &c);
  for (int i = 0; out && i < c.n && i < cap; i++) out[i] = c.seen[i];
  return c.n;
}
