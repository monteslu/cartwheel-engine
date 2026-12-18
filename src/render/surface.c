/* Surfaces of the game's own (cartwheel/surface.h): the registry, each
 * material's values, the fill hook that sends them with a draw, and the node
 * type a surface can be. The generator side is tools/lib/surface-part.mjs,
 * which turns a module's `params` and `surface()` into a shading part. */
#define CW_SHADING_GUARDED 1 /* (cw_surface_register registers a game's part: the guarded names, cartwheel/shading.h) */
#include "material_follow.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/resource.h"
#include "cartwheel/scene.h"
#include "cartwheel/shading.h"
#include "cartwheel/surface.h"
#include "pipeline_internal.h"
#include "render/ext_slots.h"

enum { MAX_PARAMS = 32, MAX_COUNT = 32, NAME_MAX_ = 11 };

typedef struct sparam {
  char name[32];
  char uname[48]; /* "<surface>_<param>": the uniform or texture after "ext." (its address is three.c's lookup key) */
  cw_surface_type type;
  bool direct_only;
  int n;   /* floats (0 for a texture) */
  int off; /* into a value block; a texture's index into the texture list */
  int count; /* elements of an array (1 otherwise) */
  char (*enames)[48]; /* an array: each element's uniform, "<surface>_<param>_<i>" (a program holds each as a vec4 of its own) */
  int uslot, *eslots; /* their extension slots (src/render/ext_slots.h; 0 until first set) */
} sparam;

typedef struct srec {
  t3_material *m; /* retained */
  const t3_material *node_source; /* borrowed from the surface node pair */
  float *vals;
  uint32_t set; /* bit per parameter: the material has its own value */
  t3_texture **tex; /* retained, NULL = the surface's */
} srec;

typedef struct surface {
  char name[NAME_MAX_ + 1];
  char inv_name[48]; /* "<surface>_objinv" */
  int inv_slot;
  sparam p[MAX_PARAMS];
  int np, nfloats, ntex;
  bool moves;
  float *defaults, *globals;
  uint32_t gset;
  t3_texture **gtex; /* retained */
  CW_ARRAY(srec) recs;
  cw_map index_of; /* material -> index + 1 */
  cw_node_type *node_type;
  cw_prop *node_props;
  char said[256]; /* the last complaint (each said once in a row) */
  cw__fill_memo *memo; /* (fill: a program's values per material in a render, for a surface with no texture that moves nothing) */
} surface;

static surface **S;
static int nS, capS;
static t3_texture *white, *white3d;

static surface *find_surface(const char *name) {
  for (int i = 0; name && i < nS; i++)
    if (!strcmp(S[i]->name, name)) return S[i];
  return NULL;
}
static int find_param(const surface *s, const char *name) {
  for (int i = 0; name && i < s->np; i++)
    if (!strcmp(s->p[i].name, name)) return i;
  return -1;
}
static int find_rec(const surface *s, const t3_material *m) {
  uint64_t v;
  if (!m || !cw_map_get(&s->index_of, (uint64_t)(uintptr_t)m, &v)) return -1;
  return (int)v - 1;
}
static void complain(surface *s, const char *fmt, const char *a, const char *b) {
  char msg[256];
  snprintf(msg, sizeof msg, fmt, a ? a : "", b ? b : "");
  if (s && !strcmp(s->said, msg)) return;
  if (s) snprintf(s->said, sizeof s->said, "%s", msg);
  cw_error("%s", msg);
}

static t3_texture *white_texture(void) {
  if (!white) {
    static const uint8_t px[16] = { 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255 };
    white = t3_texture_new(2, 2, px);
    white->wrap_s = white->wrap_t = T3_REPEAT;
  }
  return white;
}
/* a TEXTURE3D parameter's default: a white volume, 2 x 2 x 2 */
static t3_texture *white_volume(void) {
  if (!white3d) {
    uint8_t px[32];
    memset(px, 255, sizeof px);
    white3d = t3_data3d_texture_new(2, 2, 2, px, T3_RGBA_FORMAT, T3_UNSIGNED_BYTE_TYPE);
    white3d->wrap_s = white3d->wrap_t = white3d->wrap_r = T3_REPEAT;
  }
  return white3d;
}
static bool is_tex(cw_surface_type t) { return t == CW_SURFACE_TEXTURE || t == CW_SURFACE_TEXTURE3D; }

/* ── the fill hook ────────────────────────────────────────────────────── */
static void fill(t3_extension_ctx *c, void *u) {
  surface *s = u;
  const t3_material *mat = t3_extension_material(c);
  /* (a surface's values are the material's, else its globals and defaults, all the same for the whole render: a program
   * that met this material in the render has them already. Not with a texture, cleared between draws, nor with the
   * object's inverse matrix) */
  if (!s->moves && !s->ntex) {
    if (!s->memo) s->memo = cw_calloc(CW_FILL_MEMO, sizeof *s->memo, CW_MEM_RENDER);
    if (cw__fill_memo_hit(s->memo, c, (uint64_t)(uintptr_t)mat)) return;
  }
  int ri = find_rec(s, mat);
  const srec *r = ri >= 0 ? &s->recs.data[ri] : NULL; /* (a material copied with the part on it draws the surface's values) */
  for (int i = 0; i < s->np; i++) {
    sparam *p = &s->p[i];
    bool own = r && (r->set >> i & 1);
    bool saved = cw__ext_miss_direct_only;
    if (p->direct_only) cw__ext_miss_direct_only = true;
    if (is_tex(p->type)) {
      t3_texture *t = r && r->tex[p->off] ? r->tex[p->off] : s->gtex[p->off] ? s->gtex[p->off]
                    : p->type == CW_SURFACE_TEXTURE3D ? white_volume() : white_texture();
      cw_ext_texture_at(c, &p->uslot, p->uname, t);
    } else {
      const float *v = own ? r->vals + p->off : (s->gset >> i & 1) ? s->globals + p->off : s->defaults + p->off;
      if (p->count > 1) {
        for (int k = 0; k < p->count; k++) cw_ext_uniform_at(c, &p->eslots[k], p->enames[k], v + 4 * k, 4);
      } else {
        cw_ext_uniform_at(c, &p->uslot, p->uname, v, p->n);
      }
    }
    cw__ext_miss_direct_only = saved;
  }
  if (s->moves) {
    /* world to the mesh's own space, for a displacement given in metres (surface-part.mjs toLocal; an instanced
     * program does not have it) */
    const t3_object *o = t3_extension_object(c);
    t3_mat4 inv;
    t3_mat4_invert(&inv, &o->matrix_world);
    /* (an instanced program has none: its instances are placed in the mesh's space already; tools/lib/surface-part.mjs) */
    cw__ext_miss_quiet = true;
    cw_ext_uniform_at(c, &s->inv_slot, s->inv_name, inv.e, 16);
    cw__ext_miss_quiet = false;
  }
}

/* ── registration ─────────────────────────────────────────────────────── */
static bool ident_ok(const char *s, bool lower_only, size_t max) {
  if (!s || !*s || strlen(s) > max) return false;
  for (const char *c = s; *c; c++)
    if (!((*c >= 'a' && *c <= 'z') || (*c >= '0' && *c <= '9') || (!lower_only && *c >= 'A' && *c <= 'Z'))) return false;
  return true;
}

static void node_type_make(surface *s, const char *type_name);

bool cw__shading_name_collides(const char *fn, const char *name); /* src/render/shading.c */
static bool register_surface(const cw_surface_desc *d, bool builtin) {
  if (!d || !ident_ok(d->name, true, NAME_MAX_ - 1)) {
    cw_error("cw_surface_register: '%s' is not a surface name ([a-z0-9], at most %d characters)", d && d->name ? d->name : "(null)", NAME_MAX_ - 1);
    return false;
  }
  if (!builtin && cw__shading_name_collides("cw_surface_register", d->name)) return false; /* a part name the engine owns: refused, loudly */
  if (d->param_count < 0 || d->param_count > MAX_PARAMS || (d->param_count && !d->params)) {
    cw_error("cw_surface_register: surface %s: %d parameters (at most %d)", d->name, d->param_count, MAX_PARAMS);
    return false;
  }
  for (int i = 0; i < d->param_count; i++) {
    const cw_surface_param *p = &d->params[i];
    bool ok = ident_ok(p->name, false, 31) && p->type >= CW_SURFACE_FLOAT && p->type <= CW_SURFACE_TEXTURE3D && p->count >= 0 &&
              p->count <= MAX_COUNT && (p->count <= 1 || p->type == CW_SURFACE_VEC4);
    for (int j = 0; ok && j < i; j++) ok = strcmp(p->name, d->params[j].name) != 0;
    if (!ok) {
      cw_error("cw_surface_register: surface %s: parameter %d ('%s') is not valid (a name of [a-zA-Z0-9] used once; count only on a "
               "VEC4, at most %d)", d->name, i, p->name ? p->name : "(null)", MAX_COUNT);
      return false;
    }
  }
  surface *s = find_surface(d->name);
  bool fresh = !s;
  if (fresh) {
    s = cw_calloc(1, sizeof *s, CW_MEM_RENDER);
    snprintf(s->name, sizeof s->name, "%s", d->name);
    snprintf(s->inv_name, sizeof s->inv_name, "%s_objinv", d->name);
    s->inv_slot = 0;
    cw_map_init(&s->index_of, CW_MEM_RENDER);
  } else if (s->recs.count) {
    /* materials hold value blocks of the old layout: only the defaults may change */
    bool same = s->np == d->param_count;
    for (int i = 0; same && i < s->np; i++)
      same = !strcmp(s->p[i].name, d->params[i].name) && s->p[i].type == d->params[i].type;
    if (!same) {
      cw_error("cw_surface_register: surface %s is on %d material(s): its parameter list cannot change now", d->name, s->recs.count);
      return false;
    }
  }
  s->np = d->param_count;
  s->nfloats = s->ntex = 0;
  s->moves = d->moves_vertices;
  for (int i = 0; i < s->np; i++) {
    const cw_surface_param *p = &d->params[i];
    sparam *q = &s->p[i];
    snprintf(q->name, sizeof q->name, "%s", p->name);
    snprintf(q->uname, sizeof q->uname, "%s_%s", s->name, p->name);
    q->uslot = 0;
    q->type = p->type;
    q->direct_only = p->direct_only;
    static const int width[] = { 1, 2, 3, 4, 4, 16, 0, 0 };
    q->count = p->type == CW_SURFACE_VEC4 && p->count > 1 ? p->count : 1;
    q->n = width[p->type] * q->count;
    if (q->count > 1 && !q->enames) {
      q->enames = cw_calloc((size_t)q->count, sizeof *q->enames, CW_MEM_RENDER);
      q->eslots = cw_calloc((size_t)q->count, sizeof *q->eslots, CW_MEM_RENDER);
      for (int k = 0; k < q->count; k++) snprintf(q->enames[k], sizeof q->enames[k], "%s_%s_%d", s->name, p->name, k);
    }
    q->off = is_tex(p->type) ? s->ntex++ : s->nfloats;
    s->nfloats += q->n;
  }
  s->defaults = cw_realloc(s->defaults, (size_t)CW_MAX(s->nfloats, 1) * sizeof(float), CW_MEM_RENDER);
  if (fresh) {
    s->globals = cw_calloc((size_t)CW_MAX(s->nfloats, 1), sizeof(float), CW_MEM_RENDER);
    s->gtex = cw_calloc((size_t)CW_MAX(s->ntex, 1), sizeof *s->gtex, CW_MEM_RENDER);
  }
  for (int i = 0; i < s->np; i++) {
    const cw_surface_param *p = &d->params[i];
    const sparam *q = &s->p[i];
    float *v = s->defaults + q->off;
    if (is_tex(p->type)) continue;
    if (p->type == CW_SURFACE_MAT4) {
      for (int k = 0; k < 16; k++) v[k] = k % 5 == 0;
    } else {
      int w = p->type == CW_SURFACE_COLOR ? 4 : p->type == CW_SURFACE_VEC4 ? 4 : (int)p->type + 1;
      for (int k = 0; k < q->n; k++) v[k] = p->value[k % w];
    }
  }
  if (fresh) {
    if (nS == capS) {
      capS = capS ? capS * 2 : 8;
      S = cw_realloc(S, (size_t)capS * sizeof *S, CW_MEM_RENDER);
    }
    S[nS++] = s;
  }
  cw__shading_part_traits_own(s->name, CW_PART_SURFACE | (s->moves ? CW_PART_MOVES_VERTICES : 0));
  /* a batch shares its material, and the one value of the object (the inverse world matrix) is not in an
   * instanced program: meshes with a surface may be auto-instanced */
  cw__shading_part_everywhere_own(s->name, fill, s, true);
  if (fresh && d->node_type && *d->node_type) node_type_make(s, d->node_type);
  return true;
}

bool cw_surface_register(const cw_surface_desc *d) { return register_surface(d, false); }

void cw__register_builtin_surfaces(void);
void cw__register_builtin_surfaces(void) {
  static const cw_surface_param params[] = {
    { "amount", CW_SURFACE_FLOAT }, { "tint", CW_SURFACE_COLOR, .value = { 1, 1, 1, 1 } },
    { "rough", CW_SURFACE_FLOAT, .value = { 0.6f } }, { "metal", CW_SURFACE_FLOAT },
    { "scale", CW_SURFACE_VEC2, .value = { 1, 1 } }, { "detailScale", CW_SURFACE_VEC2, .value = { 1, 1 } },
    { "strength", CW_SURFACE_FLOAT }, { "albedo", CW_SURFACE_TEXTURE },
    { "mask", CW_SURFACE_TEXTURE }, { "detail", CW_SURFACE_TEXTURE },
    { "depth", CW_SURFACE_FLOAT }, { "steps", CW_SURFACE_FLOAT, .value = { 12 } },
    { "fadeDistance", CW_SURFACE_FLOAT, .value = { 30 } }, { "variation", CW_SURFACE_FLOAT }
  };
  register_surface(&(cw_surface_desc){ .name = "cwlayers", .params = params,
    .param_count = sizeof params / sizeof params[0], .node_type = "LayeredSurface3D" }, true);
  static const cw_surface_param fiber[] = {
    { "angle", CW_SURFACE_FLOAT }, { "nap", CW_SURFACE_FLOAT, .value = { 0.8f } },
    { "fuzz", CW_SURFACE_COLOR, .value = { 1, 1, 1, 1 } }, { "softness", CW_SURFACE_FLOAT, .value = { 0.65f } },
    { "stretch", CW_SURFACE_FLOAT, .value = { 0.7f } }, { "flow", CW_SURFACE_FLOAT }, { "fibers", CW_SURFACE_TEXTURE }
  };
  register_surface(&(cw_surface_desc){ .name = "cwfiber", .params = fiber,
    .param_count = sizeof fiber / sizeof fiber[0], .node_type = "FabricSurface3D" }, true);
  static const cw_surface_param virtual_params[] = {
    { "atlas", CW_SURFACE_TEXTURE }, { "pages", CW_SURFACE_TEXTURE }, { "layout", CW_SURFACE_VEC3 }
  };
  register_surface(&(cw_surface_desc){ .name = "cwvirtual", .params = virtual_params, .param_count = 3 }, true);
  static const cw_surface_param weather[] = {
    { "mask", CW_SURFACE_TEXTURE }, { "grain", CW_SURFACE_TEXTURE },
    { "scale", CW_SURFACE_VEC2, .value = { 1, 1 } }, { "variation", CW_SURFACE_FLOAT },
    { "scatter", CW_SURFACE_FLOAT, .value = { 1 } }, { "wear", CW_SURFACE_FLOAT },
    { "exposed", CW_SURFACE_COLOR, .value = { 0.65f, 0.6f, 0.5f, 1 } }, { "dirt", CW_SURFACE_FLOAT },
    { "soil", CW_SURFACE_COLOR, .value = { 0.07f, 0.04f, 0.02f, 1 } },
    { "rain", CW_SURFACE_FLOAT }, { "pools", CW_SURFACE_FLOAT }
  };
  register_surface(&(cw_surface_desc){ .name = "cwweather", .params = weather,
    .param_count = sizeof weather / sizeof weather[0], .node_type = "WeatheredSurface3D" }, true);
  static const cw_surface_param optics[] = {
    { "mask", CW_SURFACE_TEXTURE }, { "amount", CW_SURFACE_FLOAT, .value = { 1 } }
  };
  register_surface(&(cw_surface_desc){ .name = "cwoptics", .params = optics,
    .param_count = sizeof optics / sizeof optics[0], .node_type = "OpticalSurface3D" }, true);
  static const cw_surface_param hair[] = {
    { "angle", CW_SURFACE_FLOAT }, { "stretch", CW_SURFACE_FLOAT, .value = { 0.85f } },
    { "flow", CW_SURFACE_FLOAT }, { "strands", CW_SURFACE_TEXTURE },
    { "glint", CW_SURFACE_COLOR, .value = { 0.16f, 0.16f, 0.16f, 1 }, .direct_only = true },
    { "scatter", CW_SURFACE_COLOR, .value = { 0.45f, 0.35f, 0.25f, 1 }, .direct_only = true },
    { "shift", CW_SURFACE_VEC2, .value = { -0.06f, 0.14f }, .direct_only = true },
    { "width", CW_SURFACE_VEC2, .value = { 0.045f, 0.12f }, .direct_only = true }
  };
  register_surface(&(cw_surface_desc){ .name = "cwhair", .params = hair,
    .param_count = sizeof hair / sizeof hair[0], .node_type = "HairSurface3D" }, true);
}

bool cw_surface_known(const char *name) { return find_surface(name) != NULL; }

/* ── materials ────────────────────────────────────────────────────────── */
bool cw_surface_apply(t3_material *m, const char *name) {
  surface *s = find_surface(name);
  if (!m) return false;
  if (!s) {
    complain(NULL, "cw_surface_apply: no surface '%s' (cw_surface_register)%s", name, "");
    return false;
  }
  if (m->type != T3_MESH_STANDARD_MATERIAL && m->type != T3_MESH_PHYSICAL_MATERIAL && m->type != T3_MESH_LAMBERT_MATERIAL &&
      m->type != T3_MESH_PHONG_MATERIAL) {
    complain(s, "cw_surface_apply: surface %s: material '%s' is not a Standard, Physical, Lambert or Phong material", name, m->name);
    return false;
  }
  if ((!strcmp(name, "cwfiber") || !strcmp(name, "cwhair")) && m->type != T3_MESH_PHYSICAL_MATERIAL) {
    complain(s, "cw_surface_apply: surface %s needs a Physical material on '%s'", name, m->name);
    return false;
  }
  if (!strcmp(name, "cwoptics") && (m->type != T3_MESH_PHYSICAL_MATERIAL || (m->iridescence <= 0 && m->transmission <= 0))) {
    complain(s, "cw_surface_apply: surface %s needs iridescence or transmission on '%s'", name, m->name);
    return false;
  }
  if (find_rec(s, m) >= 0) return true;
  if (!cw_shading_add(m, s->name)) return false;
  srec r = { .m = t3_retain(m) };
  r.vals = cw_calloc((size_t)CW_MAX(s->nfloats, 1), sizeof(float), CW_MEM_RENDER);
  r.tex = cw_calloc((size_t)CW_MAX(s->ntex, 1), sizeof *r.tex, CW_MEM_RENDER);
  cw_array_push(&s->recs, r);
  cw_map_set(&s->index_of, (uint64_t)(uintptr_t)m, (uint64_t)s->recs.count);
  return true;
}

static void rec_free(surface *s, srec *r) {
  for (int i = 0; i < s->ntex; i++)
    if (r->tex[i]) t3_release(r->tex[i]);
  cw_free(r->tex);
  cw_free(r->vals);
  t3_release(r->m);
}

void cw_surface_remove(t3_material *m, const char *name) {
  surface *s = find_surface(name);
  int i = s ? find_rec(s, m) : -1;
  if (i < 0) return;
  cw_shading_remove(m, s->name);
  cw_map_remove(&s->index_of, (uint64_t)(uintptr_t)m);
  srec gone = s->recs.data[i];
  int last = s->recs.count - 1;
  if (i != last) {
    s->recs.data[i] = s->recs.data[last];
    cw_map_set(&s->index_of, (uint64_t)(uintptr_t)s->recs.data[i].m, (uint64_t)i + 1);
  }
  s->recs.count--;
  rec_free(s, &gone);
}

bool cw_surface_has(const t3_material *m, const char *name) {
  const surface *s = find_surface(name);
  return s && find_rec(s, m) >= 0;
}

int cw_surface_material_count(const char *name) {
  const surface *s = find_surface(name);
  return s ? s->recs.count : 0;
}

typedef struct { const char *name; int n; CW_ARRAY(t3_material *) seen; } tree_ctx;
static void tree_visit(t3_object *o, void *u) {
  tree_ctx *c = u;
  if (o->type != T3_MESH && o->type != T3_SKINNED_MESH && o->type != T3_INSTANCED_MESH) return;
  t3_mesh *m = (t3_mesh *)o;
  for (int k = 0; k < m->material_count; k++) {
    t3_material *mt = m->materials[k];
    if (!mt || cw_shading_has(mt, "meshdecal")) continue; /* (a decal clipped onto the mesh keeps its own look) */
    bool dup = false;
    for (int j = 0; j < c->seen.count; j++) dup |= c->seen.data[j] == mt;
    if (dup) continue;
    cw_array_push(&c->seen, mt);
    if (cw_surface_apply(mt, c->name)) c->n++;
  }
}
int cw_surface_apply_tree(t3_object *root, const char *name) {
  if (!root) return 0;
  tree_ctx c = { name, 0, { 0 } };
  t3_object_traverse(root, tree_visit, &c);
  cw_array_free(&c.seen);
  return c.n;
}

/* the parameter and the material's record, or why not (said once) */
static bool locate(const char *fn, const t3_material *m, const char *name, const char *param, surface **s, int *pi, int *ri) {
  *s = find_surface(name);
  if (!*s) {
    complain(NULL, "%s: no surface '%s' (cw_surface_register)", fn, name);
    return false;
  }
  *pi = find_param(*s, param);
  if (*pi < 0) {
    char what[96];
    snprintf(what, sizeof what, "%s: surface %s", fn, name);
    complain(*s, "%s has no parameter '%s'", what, param);
    return false;
  }
  if (!ri) return true;
  *ri = find_rec(*s, m);
  if (*ri < 0) {
    char what[96];
    snprintf(what, sizeof what, "%s: surface %s", fn, name);
    complain(*s, "%s is not on material '%s' (cw_surface_apply)", what, m && m->name ? m->name : "");
    return false;
  }
  return true;
}
static bool width_ok(const char *fn, surface *s, const sparam *p, int n) {
  if (!is_tex(p->type) && n == p->n) return true;
  char what[128];
  snprintf(what, sizeof what, "%s: surface %s parameter %s takes %d float(s), not %d", fn, s->name, p->name, p->n, n);
  complain(s, "%s%s", what, is_tex(p->type) ? " (a texture: cw_surface_set_texture)" : "");
  return false;
}

bool cw_surface_set(t3_material *m, const char *name, const char *param, const float *v, int n) {
  surface *s;
  int pi, ri;
  if (!v || !locate("cw_surface_set", m, name, param, &s, &pi, &ri) || !width_ok("cw_surface_set", s, &s->p[pi], n)) return false;
  srec *r = &s->recs.data[ri];
  memcpy(r->vals + s->p[pi].off, v, (size_t)n * sizeof(float));
  r->set |= 1u << pi;
  return true;
}
bool cw_surface_set_float(t3_material *m, const char *name, const char *param, float v) { return cw_surface_set(m, name, param, &v, 1); }

bool cw_surface_set_at(t3_material *m, const char *name, const char *param, int index, const float v[4]) {
  surface *s;
  int pi, ri;
  if (!v || !locate("cw_surface_set_at", m, name, param, &s, &pi, &ri)) return false;
  const sparam *p = &s->p[pi];
  if (p->type != CW_SURFACE_VEC4 || index < 0 || index * 4 >= p->n) {
    complain(s, "cw_surface_set_at: surface %s parameter %s has no such element", name, param);
    return false;
  }
  srec *r = &s->recs.data[ri];
  /* the first element set: the rest start from what the material drew with */
  if (!(r->set >> pi & 1)) memcpy(r->vals + p->off, ((s->gset >> pi & 1) ? s->globals : s->defaults) + p->off, (size_t)p->n * sizeof(float));
  memcpy(r->vals + p->off + index * 4, v, 4 * sizeof(float));
  r->set |= 1u << pi;
  return true;
}

static bool texture_param(const char *fn, surface *s, int pi, const t3_texture *t) {
  if (!is_tex(s->p[pi].type)) {
    complain(s, "%s: surface parameter %s is not a texture", fn, s->p[pi].uname);
    return false;
  }
  /* a volume where the module reads texture3D, and only there: the program's binding has that dimension */
  bool vol = s->p[pi].type == CW_SURFACE_TEXTURE3D;
  if (t && t->is_3d != vol) {
    complain(s, vol ? "%s: surface parameter %s is a volume (CW_SURFACE_TEXTURE3D): give it a t3_data3d_texture_new texture"
                    : "%s: surface parameter %s is a 2D texture: a volume (t3_data3d_texture_new) goes in a CW_SURFACE_TEXTURE3D one",
             fn, s->p[pi].uname);
    return false;
  }
  return true;
}
bool cw_surface_set_texture(t3_material *m, const char *name, const char *param, t3_texture *t) {
  surface *s;
  int pi, ri;
  if (!locate("cw_surface_set_texture", m, name, param, &s, &pi, &ri) || !texture_param("cw_surface_set_texture", s, pi, t)) return false;
  t3_texture **slot = &s->recs.data[ri].tex[s->p[pi].off];
  if (t) t3_retain(t);
  if (*slot) t3_release(*slot);
  *slot = t;
  return true;
}

int cw_surface_get(const t3_material *m, const char *name, const char *param, float *out, int cap) {
  surface *s = find_surface(name);
  int pi = s ? find_param(s, param) : -1;
  if (pi < 0 || is_tex(s->p[pi].type)) return 0;
  const sparam *p = &s->p[pi];
  int ri = find_rec(s, m);
  const float *v = ri >= 0 && (s->recs.data[ri].set >> pi & 1) ? s->recs.data[ri].vals + p->off
                   : (s->gset >> pi & 1) ? s->globals + p->off : s->defaults + p->off;
  if (out) memcpy(out, v, (size_t)CW_MIN(cap, p->n) * sizeof(float));
  return p->n;
}

void cw_surface_unset(t3_material *m, const char *name, const char *param) {
  surface *s = find_surface(name);
  int pi = s ? find_param(s, param) : -1, ri = s ? find_rec(s, m) : -1;
  if (pi < 0 || ri < 0) return;
  srec *r = &s->recs.data[ri];
  r->set &= ~(1u << pi);
  if (is_tex(s->p[pi].type) && r->tex[s->p[pi].off]) t3_release(r->tex[s->p[pi].off]), r->tex[s->p[pi].off] = NULL;
}

bool cw_surface_set_global(const char *name, const char *param, const float *v, int n) {
  surface *s;
  int pi;
  if (!v || !locate("cw_surface_set_global", NULL, name, param, &s, &pi, NULL) || !width_ok("cw_surface_set_global", s, &s->p[pi], n)) return false;
  memcpy(s->globals + s->p[pi].off, v, (size_t)n * sizeof(float));
  s->gset |= 1u << pi;
  return true;
}
bool cw_surface_set_global_texture(const char *name, const char *param, t3_texture *t) {
  surface *s;
  int pi;
  if (!locate("cw_surface_set_global_texture", NULL, name, param, &s, &pi, NULL) || !texture_param("cw_surface_set_global_texture", s, pi, t)) return false;
  t3_texture **slot = &s->gtex[s->p[pi].off];
  if (t) t3_retain(t);
  if (*slot) t3_release(*slot);
  *slot = t;
  return true;
}

/* ── the node type ────────────────────────────────────────────────────────
 * A surface as a node: its properties are the parameters (a float, vector or
 * colour each; a texture is a resource). Under a Node3D, the meshes of that
 * node (its own object's subtree, not its child nodes') draw with clones of
 * their materials that carry the surface and the node's values. Shared
 * materials stay shared inside the node: one clone per source material. */
typedef struct snode_pair { t3_material *src, *clone; } snode_pair; /* both retained */
typedef struct snode {
  surface *s;
  CW_ARRAY(snode_pair) pairs;
  uint64_t *tex_uid; /* per texture parameter: the resource the clone textures came from */
  cw_res *tex_res;
  /* then one 16-byte slot per parameter: floats, or a texture's resource uid */
} snode;
#define SLOT(d, i) ((uint8_t *)(d) + sizeof(snode) + (size_t)(i) * 16)

static surface *surface_of_type(const cw_node_type *t) {
  for (; t; t = t->base)
    for (int i = 0; i < nS; i++)
      if (S[i]->node_type == t) return S[i];
  return NULL;
}

/* Primitive properties select a different shared material. A surface clone
 * tied to the old one must be rebound by its node on this pre-render pass. */
bool cw__surface_follows(const t3_material *clone, const t3_material *source);
bool cw__surface_follows(const t3_material *clone, const t3_material *source) {
  if (!source) return false;
  for (int i = 0; i < nS; i++) {
    int ri = find_rec(S[i], clone);
    if (ri >= 0 && S[i]->recs.data[ri].node_source == source) return true;
  }
  return false;
}

static void snode_init(cw_node n, void *data) {
  snode *d = data;
  d->s = surface_of_type(cw_node_get_type(n));
  if (!d->s) return;
  for (int i = 0; i < d->s->np; i++) {
    const sparam *p = &d->s->p[i];
    if (!is_tex(p->type) && p->n <= 4) memcpy(SLOT(d, i), d->s->defaults + p->off, (size_t)p->n * sizeof(float));
  }
  d->tex_uid = cw_calloc((size_t)CW_MAX(d->s->ntex, 1), sizeof *d->tex_uid, CW_MEM_RENDER);
  d->tex_res = cw_calloc((size_t)CW_MAX(d->s->ntex, 1), sizeof *d->tex_res, CW_MEM_RENDER);
}

typedef struct { snode *d; t3_object *root; } swalk;
/* the node's own meshes: its object's subtree, stopping at another node's object is not possible to tell here, so
 * every mesh below takes it (a child node with a surface node of its own replaces it again after) */
static void snode_visit(t3_object *o, void *u) {
  swalk *w = u;
  snode *d = w->d;
  if (o->type != T3_MESH && o->type != T3_SKINNED_MESH && o->type != T3_INSTANCED_MESH) return;
  t3_mesh *m = (t3_mesh *)o;
  for (int k = 0; k < m->material_count; k++) {
    t3_material *mt = m->materials[k];
    if (!mt || cw_shading_has(mt, "meshdecal")) continue; /* (a decal clipped onto the mesh keeps its own look) */
    t3_material *to = NULL;
    for (int j = 0; j < d->pairs.count && !to; j++) {
      if (d->pairs.data[j].clone == mt) {
        to = mt;
        /* the source's values as they stand (a colour the game writes every frame), with this node's surface */
        cw__material_follow(mt, d->pairs.data[j].src, &(cw__material_override){ .opacity = 1 });
      }
      else if (d->pairs.data[j].src == mt) to = d->pairs.data[j].clone;
    }
    if (!to) {
      to = t3_material_clone(mt);
      if (!cw_surface_apply(to, d->s->name)) {
        t3_release(to);
        continue;
      }
      d->s->recs.data[find_rec(d->s, to)].node_source = mt;
      cw_array_push(&d->pairs, ((snode_pair){ t3_retain(mt), to }));
    }
    if (to != mt) {
      t3_retain(to);
      t3_release(mt);
      m->materials[k] = to;
    }
  }
}

static void snode_restore_visit(t3_object *o, void *u) {
  snode *d = ((swalk *)u)->d;
  if (o->type != T3_MESH && o->type != T3_SKINNED_MESH && o->type != T3_INSTANCED_MESH) return;
  t3_mesh *m = (t3_mesh *)o;
  for (int k = 0; k < m->material_count; k++)
    for (int j = 0; j < d->pairs.count; j++)
      if (d->pairs.data[j].clone == m->materials[k]) {
        t3_retain(d->pairs.data[j].src);
        t3_release(m->materials[k]);
        m->materials[k] = d->pairs.data[j].src;
        break;
      }
}

static void snode_release(cw_node n, snode *d) {
  if (!d->s) return;
  t3_object *o = cw_node_valid(n) ? cw_node3d_object(cw_node_parent(n)) : NULL;
  swalk w = { d, o };
  if (o) t3_object_traverse(o, snode_restore_visit, &w);
  for (int j = 0; j < d->pairs.count; j++) {
    cw_surface_remove(d->pairs.data[j].clone, d->s->name);
    t3_release(d->pairs.data[j].clone);
    t3_release(d->pairs.data[j].src);
  }
  cw_array_free(&d->pairs);
}

static void snode_exit(cw_node n, void *data) { snode_release(n, data); }
static void snode_destroy(cw_node n, void *data) {
  snode *d = data;
  snode_release(n, d);
  for (int i = 0; d->s && i < d->s->ntex; i++) cw_res_release(d->tex_res[i]);
  cw_free(d->tex_uid);
  cw_free(d->tex_res);
}

static void snode_pre_render(cw_node n, void *data, double alpha) {
  (void)alpha;
  snode *d = data;
  if (!d->s) return;
  t3_object *o = cw_node3d_object(cw_node_parent(n));
  if (!o) return;
  swalk w = { d, o };
  t3_object_traverse(o, snode_visit, &w);
  /* The pair and surface record retain one reference each. Discard detached
   * copies so animating a primitive property doesn't keep every past look. */
  for (int j = d->pairs.count - 1; j >= 0; j--) {
    snode_pair pair = d->pairs.data[j];
    if (pair.clone->_refs != 2) continue;
    cw_surface_remove(pair.clone, d->s->name);
    t3_release(pair.clone);
    t3_release(pair.src);
    d->pairs.data[j] = d->pairs.data[--d->pairs.count];
  }
  for (int i = 0; i < d->s->np; i++) {
    const sparam *p = &d->s->p[i];
    if (p->type == CW_SURFACE_TEXTURE) {
      uint64_t uid;
      memcpy(&uid, SLOT(d, i), sizeof uid);
      if (uid != d->tex_uid[p->off]) {
        cw_res_release(d->tex_res[p->off]);
        d->tex_res[p->off] = uid ? cw_res_load_uid(uid, CW_RES_TEXTURE) : (cw_res){ 0 };
        d->tex_uid[p->off] = uid;
      }
      t3_texture *t = uid ? cw_res_texture(d->tex_res[p->off]) : NULL; /* (NULL while it loads: the surface's value) */
      for (int j = 0; j < d->pairs.count; j++) cw_surface_set_texture(d->pairs.data[j].clone, d->s->name, p->name, t);
    } else if (p->type != CW_SURFACE_TEXTURE3D && p->n <= 4) {
      for (int j = 0; j < d->pairs.count; j++) cw_surface_set(d->pairs.data[j].clone, d->s->name, p->name, (const float *)(void *)SLOT(d, i), p->n);
    }
  }
}

static void node_type_make(surface *s, const char *type_name) {
  static const cw_type types[] = { CW_T_FLOAT, CW_T_VEC2, CW_T_VEC3, CW_T_VEC4, CW_T_COLOR, CW_T_NONE, CW_T_RES, CW_T_NONE };
  cw_prop *props = cw_calloc((size_t)s->np + 1, sizeof *props, CW_MEM_RENDER);
  int k = 0;
  for (int i = 0; i < s->np; i++) {
    const sparam *p = &s->p[i];
    if (p->type == CW_SURFACE_MAT4 || p->type == CW_SURFACE_TEXTURE3D || p->n > 4) continue; /* a matrix, an array or a volume is set from code */
    props[k++] = (cw_prop){ .name = cw_intern(p->name), .type = types[p->type], .flags = CW_PROP_DEFAULT,
                            .offset = (int)(sizeof(snode) + (size_t)i * 16),
                            .size = p->type == CW_SURFACE_TEXTURE ? (int)sizeof(uint64_t) : p->n * (int)sizeof(float),
                            .min = -1e9, .max = 1e9,
                            .doc = p->type == CW_SURFACE_TEXTURE ? "Surface parameter (a texture)." : "Surface parameter." };
  }
  cw_scene_register_builtin_types(); /* (a game registers its surfaces in cw_main, before the runner has: "Node" must exist) */
  cw_node_type *t = cw_calloc(1, sizeof *t, CW_MEM_RENDER);
  char doc[160];
  if (!strcmp(s->name, "cwlayers")) {
    static const char *const descriptions[] = {
      "Coat weight multiplied by mask red. Zero preserves the base finish.",
      "Linear RGB multiplier for the coat albedo.", "Coat roughness multiplied by mask green.",
      "Coat metalness multiplied by mask blue.", "Coat UV scale.", "Tangent detail UV scale.",
      "Detail normal strength. Zero keeps the base normal.", "Coat color texture (sRGB).",
      "Linear RGBA coverage, roughness, metalness and height.", "Linear tangent normal map (RG, positive Z).",
      "Relief depth in metres. Zero disables the ray march.", "Parallax ray steps from 1 to 32.",
      "Distance in metres where parallax fades out. Zero keeps it at all distances.",
      "Offset and blend coat and detail samples to hide repeats. Cells per UV unit, zero disables."
    };
    for (int i = 0; i < k && i < (int)(sizeof descriptions / sizeof descriptions[0]); i++) props[i].doc = descriptions[i];
    snprintf(doc, sizeof doc, "Blends a masked coat and tangent detail normals over the parent meshes' materials.");
  } else if (!strcmp(s->name, "cwfiber")) {
    static const char *const descriptions[] = {
      "Fiber angle in radians from the U axis.", "Directional pile strength from zero to one.",
      "Linear sheen tint.", "Sheen roughness multiplier.", "Anisotropic strength multiplier.",
      "Influence of the fibers map from zero to one.", "Linear RG direction, B stretch and A pile mask."
    };
    for (int i = 0; i < k && i < (int)(sizeof descriptions / sizeof descriptions[0]); i++) props[i].doc = descriptions[i];
    snprintf(doc, sizeof doc, "Directional fabric and velvet on the parent's Physical materials.");
  } else if (!strcmp(s->name, "cwweather")) {
    static const char *const descriptions[] = {
      "Linear RGBA wear, dirt, elevation and porosity.", "Repeating sRGB grain multiplied into the material.",
      "Grain repeats per UV axis.", "Broad procedural colour variation.", "Stochastic grain blending. Zero repeats the tile.",
      "Wear strength.", "Colour beneath the worn finish.", "Dirt strength.", "Dirt colour.",
      "Current rain saturation from zero to one.", "Pool fill at maximum rain on upward faces."
    };
    for (int i = 0; i < k && i < (int)(sizeof descriptions / sizeof descriptions[0]); i++) props[i].doc = descriptions[i];
    snprintf(doc, sizeof doc, "Weather the parent mesh with wear, dirt and rain collecting in low spots.");
  } else if (!strcmp(s->name, "cwoptics")) {
    props[0].doc = "Linear RGBA multipliers for iridescence, film thickness, transmission and volume thickness.";
    props[1].doc = "Mask influence from zero to one. Zero leaves all four material factors unchanged.";
    snprintf(doc, sizeof doc, "Paint thin film and glass thickness on a Physical material with iridescence or transmission.");
  } else if (!strcmp(s->name, "cwhair")) {
    static const char *const descriptions[] = {
      "Strand angle in radians from the V axis.", "Physical anisotropic strength multiplier.",
      "Influence of the strand direction map.", "Linear RG direction, B highlight intensity and A shift.",
      "Primary reflection colour.", "Secondary reflection colour multiplied by the hair dye.",
      "Primary and secondary tangent offsets.", "Primary and secondary highlight widths from 0.01 to 1."
    };
    for (int i = 0; i < k && i < (int)(sizeof descriptions / sizeof descriptions[0]); i++) props[i].doc = descriptions[i];
    snprintf(doc, sizeof doc, "Anisotropic hair with two shifted highlights on the parent's Physical materials.");
  } else snprintf(doc, sizeof doc, "The game's '%s' surface on its parent's meshes (cartwheel/surface.h); the properties are its parameters.", s->name);
  *t = (cw_node_type){ .name = cw_intern(type_name), .parent = "Node", .data_size = sizeof(snode) + (size_t)s->np * 16, .props = props,
                       .doc = cw_intern(doc), .init = snode_init, .destroy = snode_destroy, .exit_tree = snode_exit,
                       .pre_render = snode_pre_render };
  s->node_type = t;
  s->node_props = props;
  cw_node_type_register(t);
}

/* a fresh engine (tests): forget every material; the surfaces stay registered */
void cw__surface_shutdown(void);
void cw__surface_shutdown(void) {
  for (int i = 0; i < nS; i++) {
    surface *s = S[i];
    for (int j = 0; j < s->recs.count; j++) rec_free(s, &s->recs.data[j]);
    cw_array_free(&s->recs);
    cw_map_free(&s->index_of);
    for (int j = 0; j < s->ntex; j++)
      if (s->gtex[j]) t3_release(s->gtex[j]), s->gtex[j] = NULL;
  }
  if (white) t3_release(white), white = NULL;
  if (white3d) t3_release(white3d), white3d = NULL;
}
