/* Distance LOD for procedural meshes (cw_mesh3d_set_procedural_lod, cartwheel/render3d.h).
 *
 * The mesh's triangles are cut into spatial chunks (a median split of their centroids along the longest axis, until a
 * chunk holds at most chunk_triangles), each chunk keeping its triangles in the order the mesh had them and its
 * vertices as they were, bit for bit: level 0 of every chunk draws exactly what the whole mesh drew there. Each chunk
 * then gets coarser levels from meshoptimizer's simplifier, every vertex on the chunk's open edges locked (the edges it
 * shares with the chunks round it and the mesh's own borders), so neighbouring chunks at different levels still meet
 * edge to edge: no cracks. A level's error is the simplifier's absolute error in the mesh's own units, summed over the
 * levels it was simplified through (each level is made from the one before), which the VisibilityManager turns into
 * pixels on screen as it does for a cwpack LOD chain.
 *
 * The chunks are three.c meshes of their own under one group that takes the source mesh's place under the node (the
 * source is kept, not drawn): three.c frustum-culls each one, the depth-grid occlusion (PostProcess occlusion_cull)
 * tests each one, and the VisibilityManager keeps a record of each (culling, occlusion queries, its level). */
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/jobs.h"
#include "cartwheel/render3d.h"
#include "meshoptimizer.h"
#include "procedural_lod.h"

#define PLOD_MAX_LEVELS 8

static size_t type_size(t3_attr_type t) { return t == T3_UINT16 ? 2 : 4; }

/* a vertex attribute the chunks copy: a fixed slot or a named one */
typedef struct src_attr {
  int slot;           /* T3_ATTR_* or -1 for a named one */
  const char *name;   /* named: the geometry's own name */
  t3_attribute *a;
} src_attr;

/* what a worker leaves for the main thread, which makes the three.c objects (their ids and reference counts are not
 * for threads) */
typedef struct chunk_tmp {
  uint32_t *verts; /* the source vertex of each of the chunk's */
  int nv;
  uint32_t *ix[8]; /* each level's indices (into the chunk's vertices) */
  int n[8];
} chunk_tmp;

typedef struct build_ctx {
  const t3_geometry *g;
  const uint32_t *idx;   /* the source's triangles (indices, made sequential for a non-indexed geometry) */
  const float *pos;      /* positions, xyz */
  int nverts;
  src_attr *attrs; int nattrs;
  const int32_t *tri_of; /* triangles, grouped by chunk */
  const int32_t *start;  /* chunk c: tri_of[start[c] .. start[c + 1]) */
  cw_procedural_lod_desc d;
  int normal_at, color_at; /* attrs indices of NORMAL and COLOR (float32) or -1 */
  float err_scale;         /* CW_TEST_PLOD_ERROR_SCALE (gate control) */
  chunk_tmp *tmp;
  cw__plod_chunk *chunks;
} build_ctx;

static int cmp_i32(const void *a, const void *b) {
  int32_t x = *(const int32_t *)a, y = *(const int32_t *)b;
  return (x > y) - (x < y);
}

/* the k-th smallest of tris[0..n) by key along axis (quickselect, in place) */
static void select_k(int32_t *tris, int n, int k, const float *cen, int axis) {
  int lo = 0, hi = n - 1;
  while (lo < hi) {
    float pivot = cen[tris[(lo + hi) / 2] * 3 + axis];
    int i = lo, j = hi;
    while (i <= j) {
      while (cen[tris[i] * 3 + axis] < pivot) i++;
      while (cen[tris[j] * 3 + axis] > pivot) j--;
      if (i <= j) {
        int32_t t = tris[i];
        tris[i] = tris[j], tris[j] = t;
        i++, j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
}

/* split tris[0..n) into chunks of at most `max` triangles; appends each chunk's start to starts */
static void split(int32_t *tris, int n, int base, int max, const float *cen, int32_t *starts, int *nstarts) {
  if (n <= max) {
    starts[(*nstarts)++] = base;
    return;
  }
  float mn[3] = { FLT_MAX, FLT_MAX, FLT_MAX }, mx[3] = { -FLT_MAX, -FLT_MAX, -FLT_MAX };
  for (int i = 0; i < n; i++)
    for (int k = 0; k < 3; k++) {
      float v = cen[tris[i] * 3 + k];
      mn[k] = fminf(mn[k], v), mx[k] = fmaxf(mx[k], v);
    }
  int axis = 0;
  for (int k = 1; k < 3; k++)
    if (mx[k] - mn[k] > mx[axis] - mn[axis]) axis = k;
  int half = n / 2;
  select_k(tris, n, half, cen, axis);
  split(tris, half, base, max, cen, starts, nstarts);
  split(tris + half, n - half, base + half, max, cen, starts, nstarts);
}

static t3_attribute *copy_attr(const t3_attribute *a, const uint32_t *verts, int nv) {
  size_t es = type_size(a->type) * (size_t)a->item_size;
  uint8_t *buf = cw_alloc(es * (size_t)nv + 1, CW_MEM_RENDER);
  for (int v = 0; v < nv; v++) memcpy(buf + es * (size_t)v, (const uint8_t *)a->array + es * verts[v], es);
  t3_attribute *o = t3_attribute_new(a->type, buf, nv, a->item_size);
  o->normalized = a->normalized;
  o->usage = a->usage;
  cw_free(buf);
  return o;
}

static t3_attribute *index_attr(const uint32_t *ix, int n, int nv) {
  if (nv <= 65535) {
    uint16_t *s = cw_alloc(sizeof(uint16_t) * (size_t)n + 2, CW_MEM_RENDER);
    for (int i = 0; i < n; i++) s[i] = (uint16_t)ix[i];
    t3_attribute *a = t3_attribute_new(T3_UINT16, s, n, 1);
    cw_free(s);
    return a;
  }
  return t3_attribute_new(T3_UINT32, ix, n, 1);
}

static t3_geometry *level_geometry(build_ctx *c, t3_attribute **attrs, const uint32_t *ix, int n, int nv) {
  t3_geometry *g = t3_geometry_new();
  for (int k = 0; k < c->nattrs; k++) {
    if (c->attrs[k].slot >= 0) t3_geometry_set_attribute(g, (t3_attr_slot)c->attrs[k].slot, attrs[k]);
    else t3_geometry_set_named_attribute(g, c->attrs[k].name, attrs[k]);
  }
  t3_attribute *ia = index_attr(ix, n, nv);
  t3_geometry_set_index(g, ia);
  t3_release(ia);
  t3_geometry_compute_bounding_box(g);
  t3_geometry_compute_bounding_sphere(g);
  return g;
}

static void build_range(int begin, int end, int worker, void *u) {
  (void)worker;
  build_ctx *c = u;
  for (int ci = begin; ci < end; ci++) {
    cw__plod_chunk *ch = &c->chunks[ci];
    int t0 = c->start[ci], nt = c->start[ci + 1] - t0;
    /* the chunk's triangles in the mesh's order, its vertices in order of first use */
    int32_t *tris = cw_alloc(sizeof(int32_t) * (size_t)nt + 4, CW_MEM_RENDER);
    memcpy(tris, c->tri_of + t0, sizeof(int32_t) * (size_t)nt);
    qsort(tris, (size_t)nt, sizeof(int32_t), cmp_i32);
    uint32_t *ix = cw_alloc(sizeof(uint32_t) * 3 * (size_t)nt + 4, CW_MEM_RENDER);
    uint32_t *verts = cw_alloc(sizeof(uint32_t) * 3 * (size_t)nt + 4, CW_MEM_RENDER);
    /* the local number of each source vertex: an open-addressed table (source index -> local) */
    int cap = 16;
    while (cap < nt * 6) cap <<= 1;
    uint32_t *hk = cw_alloc(sizeof(uint32_t) * (size_t)cap, CW_MEM_RENDER), *hv = cw_alloc(sizeof(uint32_t) * (size_t)cap, CW_MEM_RENDER);
    memset(hk, 0xff, sizeof(uint32_t) * (size_t)cap);
    int nv = 0;
    for (int t = 0; t < nt; t++)
      for (int k = 0; k < 3; k++) {
        uint32_t s = c->idx[(size_t)tris[t] * 3 + k];
        uint32_t h = (s * 2654435761u) & (uint32_t)(cap - 1);
        while (hk[h] != 0xffffffffu && hk[h] != s) h = (h + 1) & (uint32_t)(cap - 1);
        if (hk[h] == 0xffffffffu) hk[h] = s, hv[h] = (uint32_t)nv, verts[nv++] = s;
        ix[t * 3 + k] = hv[h];
      }
    cw_free(hk), cw_free(hv), cw_free(tris);
    chunk_tmp *tm = &c->tmp[ci];
    tm->verts = verts, tm->nv = nv;
    tm->ix[0] = ix, tm->n[0] = nt * 3;
    ch->error[0] = 0;
    ch->tris[0] = nt;
    ch->levels = 1;
    /* coarser levels, each from the one before, the chunk's open edges locked */
    float *p = cw_alloc(sizeof(float) * 3 * (size_t)nv + 4, CW_MEM_RENDER);
    for (int v = 0; v < nv; v++) memcpy(p + v * 3, c->pos + (size_t)verts[v] * 3, 12);
    int na = 0;
    float weights[7];
    float *av = NULL;
    if (c->d.normal_weight > 0 && c->normal_at >= 0) na += 3;
    if (c->d.color_weight > 0 && c->color_at >= 0) na += c->attrs[c->color_at].a->item_size;
    if (na) {
      av = cw_alloc(sizeof(float) * (size_t)na * (size_t)nv + 4, CW_MEM_RENDER);
      int o = 0;
      if (c->d.normal_weight > 0 && c->normal_at >= 0) {
        const float *src = (const float *)c->attrs[c->normal_at].a->array;
        for (int v = 0; v < nv; v++) memcpy(av + (size_t)v * na + o, src + (size_t)verts[v] * 3, 12);
        for (int k = 0; k < 3; k++) weights[o + k] = c->d.normal_weight;
        o += 3;
      }
      if (c->d.color_weight > 0 && c->color_at >= 0) {
        int is = c->attrs[c->color_at].a->item_size;
        const float *src = (const float *)c->attrs[c->color_at].a->array;
        for (int v = 0; v < nv; v++) memcpy(av + (size_t)v * na + o, src + (size_t)verts[v] * is, sizeof(float) * (size_t)is);
        for (int k = 0; k < is; k++) weights[o + k] = c->d.color_weight;
        o += is;
      }
    }
    /* Every chunk has its own vertex numbering. A source vertex can
     * participate in multiple chunks, so remap the mask for each copy. */
    unsigned char *locks = NULL;
    if (c->d.vertex_locks) {
      locks = cw_alloc((size_t)nv, CW_MEM_RENDER);
      for (int v = 0; v < nv; v++) locks[v] = c->d.vertex_locks[verts[v]] ? meshopt_SimplifyVertex_Lock : 0;
    }
    uint32_t *cur = cw_alloc(sizeof(uint32_t) * 3 * (size_t)nt + 4, CW_MEM_RENDER);
    uint32_t *nxt = cw_alloc(sizeof(uint32_t) * 3 * (size_t)nt + 4, CW_MEM_RENDER);
    memcpy(cur, ix, sizeof(uint32_t) * 3 * (size_t)nt);
    size_t ncur = (size_t)nt * 3;
    float err_sum = 0;
    unsigned opts = meshopt_SimplifyLockBorder | meshopt_SimplifyErrorAbsolute;
    float limit = c->d.max_error > 0 ? c->d.max_error : FLT_MAX;
    while (ch->levels < c->d.levels) {
      size_t target = (size_t)((double)ncur * c->d.ratio) / 3 * 3;
      if (target < 3) break;
      float e = 0;
      size_t n = (na || locks) ? meshopt_simplifyWithAttributes(nxt, cur, ncur, p, (size_t)nv, 12, av, sizeof(float) * (size_t)na, weights, (size_t)na,
                                                     locks, target, limit - err_sum, opts, &e)
                    : meshopt_simplify(nxt, cur, ncur, p, (size_t)nv, 12, target, limit - err_sum, opts, &e);
      if (!n || n > ncur * 9 / 10) break; /* no real reduction left (the locked edges, or the error limit) */
      e *= c->err_scale;
      meshopt_optimizeVertexCache(nxt, nxt, n, (size_t)nv);
      err_sum += e;
      int l = ch->levels++;
      tm->ix[l] = cw_alloc(sizeof(uint32_t) * n + 4, CW_MEM_RENDER);
      memcpy(tm->ix[l], nxt, sizeof(uint32_t) * n);
      tm->n[l] = (int)n;
      ch->error[l] = err_sum;
      ch->tris[l] = (int)(n / 3);
      memcpy(cur, nxt, sizeof(uint32_t) * n);
      ncur = n;
    }
    cw_free(locks), cw_free(cur), cw_free(nxt), cw_free(av), cw_free(p);
  }
}

cw__plod *cw__plod_build(t3_mesh *src, const cw_procedural_lod_desc *desc) {
  if (!src || src->base.type != T3_MESH) return NULL;
  t3_geometry *g = src->geometry;
  if (!g || !g->attributes[T3_ATTR_POSITION] || g->morph_count > 0 || g->group_count > 1 || src->material_count != 1) return NULL;
  if (g->draw_start != 0 || (g->draw_count >= 0 && g->draw_count < (g->index ? g->index->count : g->attributes[T3_ATTR_POSITION]->count)))
    return NULL;
  t3_attribute *pa = g->attributes[T3_ATTR_POSITION];
  if (pa->type != T3_FLOAT32 || pa->item_size != 3) return NULL;
  int nverts = pa->count;
  build_ctx c = { 0 };
  c.g = g;
  c.nverts = nverts;
  c.pos = (const float *)pa->array;
  c.d = desc ? *desc : (cw_procedural_lod_desc){ 0 };
  if (c.d.vertex_lock_count != (c.d.vertex_locks ? nverts : 0)) return NULL;
  if (c.d.chunk_triangles <= 0) c.d.chunk_triangles = 8192;
  if (c.d.levels <= 0) c.d.levels = 4;
  c.d.levels = CW_MIN(c.d.levels, PLOD_MAX_LEVELS);
  if (!(c.d.ratio > 0 && c.d.ratio < 1)) c.d.ratio = 0.25f;
  src_attr attrs[24];
  int na = 0;
  c.normal_at = c.color_at = -1;
  for (int s = 0; s < T3_ATTR_COUNT; s++) {
    t3_attribute *a = g->attributes[s];
    if (!a) continue;
    if (a->count != nverts || a->mesh_per_attribute) return NULL; /* per instance: not a vertex attribute */
    if (s == T3_ATTR_NORMAL && a->type == T3_FLOAT32 && a->item_size == 3) c.normal_at = na;
    if (s == T3_ATTR_COLOR && a->type == T3_FLOAT32 && (a->item_size == 3 || a->item_size == 4)) c.color_at = na;
    attrs[na++] = (src_attr){ s, NULL, a };
  }
  for (int k = 0; k < g->named_count; k++) {
    t3_attribute *a = g->named[k].attribute;
    if (!a) continue;
    if (a->count != nverts || a->mesh_per_attribute || na >= 24) return NULL;
    attrs[na++] = (src_attr){ -1, g->named[k].name, a };
  }
  c.attrs = attrs, c.nattrs = na;
  /* the triangles */
  int nidx = g->index ? g->index->count : nverts;
  if (nidx < 3 || nidx % 3) return NULL;
  uint32_t *idx = cw_alloc(sizeof(uint32_t) * (size_t)nidx, CW_MEM_RENDER);
  for (int i = 0; i < nidx; i++) {
    idx[i] = !g->index ? (uint32_t)i : g->index->type == T3_UINT16 ? ((const uint16_t *)g->index->array)[i] : ((const uint32_t *)g->index->array)[i];
    if (idx[i] >= (uint32_t)nverts) { cw_free(idx); return NULL; }
  }
  int ntri = nidx / 3;
  float *cen = cw_alloc(sizeof(float) * 3 * (size_t)ntri, CW_MEM_RENDER);
  for (int t = 0; t < ntri; t++)
    for (int k = 0; k < 3; k++)
      cen[t * 3 + k] = (c.pos[idx[t * 3] * 3 + k] + c.pos[idx[t * 3 + 1] * 3 + k] + c.pos[idx[t * 3 + 2] * 3 + k]) * (1.0f / 3);
  int32_t *tris = cw_alloc(sizeof(int32_t) * (size_t)ntri, CW_MEM_RENDER);
  for (int t = 0; t < ntri; t++) tris[t] = t;
  int maxc = ntri / CW_MAX(c.d.chunk_triangles / 2, 1) + 2;
  int32_t *starts = cw_alloc(sizeof(int32_t) * (size_t)(maxc + 1), CW_MEM_RENDER);
  int nch = 0;
  split(tris, ntri, 0, c.d.chunk_triangles, cen, starts, &nch);
  starts[nch] = ntri;
  cw_free(cen);
  c.idx = idx, c.tri_of = tris, c.start = starts;
  cw__plod *pl = cw_calloc(1, sizeof *pl, CW_MEM_RENDER);
  pl->chunks = cw_calloc((size_t)nch, sizeof *pl->chunks, CW_MEM_RENDER);
  pl->count = nch;
  c.chunks = pl->chunks;
  /* CW_TEST_PLOD_ERROR_SCALE: the levels' errors reported this many times what they are (the gate's control: 0.1 must
   * break the screen-space bound) */
  const char *es = cw_test_env("CW_TEST_PLOD_ERROR_SCALE");
  c.err_scale = es && *es ? (float)atof(es) : 1;
  c.tmp = cw_calloc((size_t)nch, sizeof *c.tmp, CW_MEM_RENDER);
  cw_parallel_for(nch, 1, build_range, &c);
  for (int i = 0; i < nch; i++) { /* the three.c objects, here */
    chunk_tmp *tm = &c.tmp[i];
    t3_attribute *attrs[24];
    for (int k = 0; k < c.nattrs; k++) attrs[k] = copy_attr(c.attrs[k].a, tm->verts, tm->nv);
    for (int l = 0; l < pl->chunks[i].levels; l++) {
      pl->chunks[i].level[l] = level_geometry(&c, attrs, tm->ix[l], tm->n[l], tm->nv);
      cw_free(tm->ix[l]);
    }
    for (int k = 0; k < c.nattrs; k++) t3_release(attrs[k]);
    cw_free(tm->verts);
  }
  cw_free(c.tmp);
  cw_free(idx), cw_free(tris), cw_free(starts);
  pl->src = t3_retain(src);
  pl->root = t3_group_new();
  pl->root->name = "procedural_lod";
  for (int i = 0; i < nch; i++) {
    cw__plod_chunk *ch = &pl->chunks[i];
    ch->mesh = t3_mesh_new(ch->level[0], src->materials[0]);
    t3_object_add(pl->root, ch->mesh);
    t3_release(ch->mesh);
    ch->lod = 0;
    ch->shadow_lod = -1;
  }
  cw__plod_sync(pl);
  return pl;
}

void cw__plod_free(cw__plod *pl) {
  if (!pl) return;
  for (int i = 0; i < pl->count; i++)
    for (int l = 0; l < pl->chunks[i].levels; l++) t3_release(pl->chunks[i].level[l]);
  cw_free(pl->chunks);
  t3_release(pl->root); /* (the caller removed it from the node) */
  t3_release(pl->src);
  cw_free(pl);
}

/* the source's transform, flags and material, to the group and the chunks */
void cw__plod_sync(cw__plod *pl) {
  t3_mesh *s = pl->src;
  t3_object *r = pl->root;
  if (memcmp(&r->position, &s->base.position, sizeof r->position) || memcmp(&r->quaternion, &s->base.quaternion, sizeof r->quaternion) ||
      memcmp(&r->scale, &s->base.scale, sizeof r->scale) || memcmp(&r->rotation, &s->base.rotation, sizeof r->rotation) ||
      r->matrix_auto_update != s->base.matrix_auto_update || (!s->base.matrix_auto_update && memcmp(&r->matrix, &s->base.matrix, sizeof r->matrix))) {
    r->position = s->base.position, r->quaternion = s->base.quaternion, r->scale = s->base.scale, r->rotation = s->base.rotation;
    r->matrix_auto_update = s->base.matrix_auto_update;
    if (!r->matrix_auto_update) r->matrix = s->base.matrix;
    r->matrix_world_needs_update = true;
  }
  r->visible = s->base.visible;
  t3_material *mat = s->material_count ? s->materials[0] : NULL;
  bool mat_changed = mat != pl->mat_seen;
  pl->mat_seen = mat;
  for (int i = 0; i < pl->count; i++) {
    t3_mesh *m = pl->chunks[i].mesh;
    m->base.cast_shadow = s->base.cast_shadow;
    m->base.receive_shadow = s->base.receive_shadow;
    m->base.frustum_culled = s->base.frustum_culled;
    m->base.render_order = s->base.render_order;
    if (m->base.layers != s->base.layers) t3_object_set_layers(&m->base, s->base.layers);
    /* a material the game set on the source since (an opacity clone the node put on the chunk stays until then) */
    if (mat_changed && mat && m->material_count && m->materials[0] != mat) {
      t3_retain(mat);
      t3_release(m->materials[0]);
      m->materials[0] = mat;
    }
  }
}

void cw__plod_set_level(cw__plod *pl, int chunk, int level) {
  if (!pl || chunk < 0 || chunk >= pl->count) return;
  cw__plod_chunk *ch = &pl->chunks[chunk];
  level = CW_CLAMP(level, 0, ch->levels - 1);
  if (level == ch->lod) return;
  t3_retain(ch->level[level]);
  t3_release(ch->mesh->geometry);
  ch->mesh->geometry = ch->level[level];
  ch->lod = level;
}

void cw__plod_set_shadow_level(cw__plod *pl, int chunk, int level) {
  if (!pl || chunk < 0 || chunk >= pl->count) return;
  cw__plod_chunk *ch = &pl->chunks[chunk];
  level = level < 0 ? -1 : CW_CLAMP(level, 0, ch->levels - 1);
  if (level == ch->shadow_lod) return;
  t3_mesh_set_shadow_geometry(ch->mesh, level < 0 ? NULL : ch->level[level]);
  ch->shadow_lod = level;
}
