/* Shading parts (cartwheel/shading.h): several three.c generator extensions
 * on one material, by a composed extension name and a hook that calls each
 * part's hook in order. */
#define CW_SHADING_GUARDED 1 /* (the public names here are the guarded ones; cartwheel/shading.h) */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/shading.h"

enum { NAME_MAX_ = 64, PART_MAX_ = 16 };

/* the fixed order: surface, lighting, (others by name), indirect */
static int rank_of(const char *p) {
  static const char *const surface[] = { "terrain", "terrainlow", "terrainmin", "terrainfx", "terrainfxlow", "terrainfxmin",
                                         "terrainfxuv", "terrainfxlowuv", "terrainfxminuv", "terrainfar", "water", "waterlow" };
  for (size_t i = 0; i < sizeof surface / sizeof surface[0]; i++)
    if (!strcmp(p, surface[i])) return 0;
  if (!strcmp(p, "cluster") || !strcmp(p, "clusteries") || !strcmp(p, "clusterns")) return 1;
  if (!strcmp(p, "gi") || !strcmp(p, "gibuf") || !strcmp(p, "gimrt") || !strcmp(p, "gimrta") || !strcmp(p, "gimrtn") ||
      !strcmp(p, "gimrtna"))
    return 3;
  return 2;
}
static int part_cmp(const void *a, const void *b) {
  const char *x = a, *y = b;
  int rx = rank_of(x), ry = rank_of(y);
  return rx != ry ? rx - ry : strcmp(x, y);
}

/* split an extension name into parts; returns the count */
static int split(const char *ext, char parts[CW_SHADING_MAX_PARTS + 1][PART_MAX_]) {
  int n = 0;
  if (!ext || !ext[0]) return 0;
  const char *p = ext;
  while (*p && n <= CW_SHADING_MAX_PARTS) {
    const char *e = strchr(p, '_');
    size_t len = e ? (size_t)(e - p) : strlen(p);
    if (len && len < PART_MAX_) {
      memcpy(parts[n], p, len);
      parts[n][len] = 0;
      n++;
    }
    if (!e) break;
    p = e + 1;
  }
  return n;
}

/* ── the run-time hooks ───────────────────────────────────────────────── */

typedef struct part_reg {
  t3_renderer *r;
  char name[PART_MAX_];
  t3_extension_fill fill;
  void *user;
  bool batching; /* cw_shading_part_batching: the hook reads nothing of the object */
  t3_extension_fill rfill; /* cw__shading_part_render: its values the same for every draw of a render */
  void *ruser;
} part_reg;

typedef struct composite {
  t3_renderer *r;
  char name[NAME_MAX_];
  int n;
  t3_extension_fill fill[CW_SHADING_MAX_PARTS];
  void *user[CW_SHADING_MAX_PARTS];
  t3_extension_fill rfill[CW_SHADING_MAX_PARTS];
  void *ruser[CW_SHADING_MAX_PARTS];
} composite;

static struct {
  part_reg *parts;
  int nparts, cap_parts;
  composite **comps; /* per (renderer, composed name); stable pointers (hook user data) */
  int ncomps, cap_comps;
  char (*names)[NAME_MAX_]; /* every composed name a material carried */
  int nnames, cap_names;
} S;

static void note_name_fwd(const char *name);
static const part_reg *find_part(t3_renderer *r, const char *name) {
  for (int i = 0; i < S.nparts; i++)
    if (S.parts[i].r == r && !strcmp(S.parts[i].name, name)) return &S.parts[i];
  return NULL;
}

static void composite_fill(t3_extension_ctx *c, void *user) {
  composite *k = user;
  for (int i = 0; i < k->n; i++)
    if (k->fill[i]) k->fill[i](c, k->user[i]);
}

static void composite_render_fill(t3_extension_ctx *c, void *user) {
  composite *k = user;
  for (int i = 0; i < k->n; i++)
    if (k->rfill[i]) k->rfill[i](c, k->ruser[i]);
}

/* (re)install composed name `name` on r: resolved from r's current parts */
static void install(t3_renderer *r, const char *name) {
  char parts[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
  int n = split(name, parts);
  if (n < 2) return; /* a single part is its own hook */
  composite *k = NULL;
  for (int i = 0; i < S.ncomps; i++)
    if (S.comps[i]->r == r && !strcmp(S.comps[i]->name, name)) k = S.comps[i];
  if (!k) {
    if (S.ncomps == S.cap_comps) {
      S.cap_comps = S.cap_comps ? S.cap_comps * 2 : 8;
      S.comps = realloc(S.comps, sizeof *S.comps * (size_t)S.cap_comps);
    }
    k = calloc(1, sizeof *k);
    k->r = r;
    snprintf(k->name, sizeof k->name, "%s", name);
    S.comps[S.ncomps++] = k;
  }
  k->n = n;
  bool any = false, anyr = false, batching = true;
  for (int i = 0; i < n; i++) {
    const part_reg *p = find_part(r, parts[i]);
    k->fill[i] = p ? p->fill : NULL;
    k->user[i] = p ? p->user : NULL;
    k->rfill[i] = p ? p->rfill : NULL;
    k->ruser[i] = p ? p->ruser : NULL;
    anyr |= p != NULL && p->rfill;
    any |= p != NULL && p->fill;
    batching &= p != NULL && p->batching;
  }
  /* a composed draw batches when every part's hook allows it */
  t3_renderer_set_extension_batching(r, name, batching);
  /* a composed draw with a part nobody fills on this renderer still draws:
   * that part's values keep their last (or zero) values */
  t3_renderer_set_extension(r, name, any ? composite_fill : NULL, any ? k : NULL);
#ifdef T3_EXTENSION_RENDER
  t3_renderer_set_extension_render(r, name, any && anyr ? composite_render_fill : NULL, k);
#else
  (void)anyr;
#endif
}

static bool part_name_ok(const char *fn, const char *name) {
  if (name && name[0] && strlen(name) < PART_MAX_ && !strchr(name, '_')) return true;
  cw_warn("%s: '%s' is not a part name ([a-z0-9], under %d characters)", fn, name ? name : "(null)", PART_MAX_);
  return false;
}

static part_reg *add_part(t3_renderer *r, const char *name) {
  if (S.nparts == S.cap_parts) {
    S.cap_parts = S.cap_parts ? S.cap_parts * 2 : 8;
    S.parts = realloc(S.parts, sizeof *S.parts * (size_t)S.cap_parts);
  }
  part_reg *p = &S.parts[S.nparts++];
  memset(p, 0, sizeof *p);
  p->r = r;
  snprintf(p->name, sizeof p->name, "%s", name);
  return p;
}

/* re-install every composed name that includes part `name` */
static void reinstall(t3_renderer *r, const char *name) {
  for (int i = 0; i < S.nnames; i++) {
    char parts[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
    int n = split(S.names[i], parts);
    for (int j = 0; j < n; j++)
      if (!strcmp(parts[j], name)) {
        install(r, S.names[i]);
        break;
      }
  }
}

/* ── the engine's part names (cw_shading_part_engine_owned) ─────────────
 * Each is a module of the engine's (src/<module>/extensions/<part>.mjs; tests/shading-names.mjs holds the list to
 * those files). A game's registration of one is refused, loudly: one name is one program state and one hook, so the
 * game's part and the engine's replaced each other's shading without a word (two games named a part "foliage" before
 * the engine had one). */
/* lights: the part lights the surface and leaves it as it is (the lighting model, the lights, the sun's cascades, skin
 * shading, a lit mesh decal): gi composes with a Standard / Physical material carrying one (src/gi/reflection_probe.c),
 * and a mesh decal is clipped from its meshes (src/fx/decals.c). One list, so a lighting part the engine adds (plain,
 * the Very Low model, once missed from gi's own list: every Very Low material without lights or cascades lost its
 * probe light) is taken by each. */
static const struct { const char *part, *module; bool lights; } ENGINE_PARTS[] = {
  { "cluster", "render", true }, { "clusteries", "render", true }, { "clusterns", "render", true }, { "csm", "render", true }, { "plain", "render", true },
  { "cwfiber", "fibers" }, { "cwhair", "fibers" }, { "cwlayers", "materials" }, { "foliage", "render" }, { "folalpha", "render" }, { "rim", "render" }, { "skinshade", "render", true },
  { "skinsss", "subsurface", true }, { "cwoptics", "optics" }, { "cwweather", "weathering" }, { "cwvirtual", "stream" },
  { "velbuf", "render" }, { "velmorph", "motion" }, { "hfog", "fog" }, { "meshdecal", "fx", true }, { "gi", "gi" }, { "gibuf", "gi" },
  { "gimrt", "gi" }, { "gimrta", "gi" }, { "gimrtn", "gi" }, { "gimrtna", "gi" }, { "giproj", "gi" }, { "givis", "gi" }, { "terrain", "terrain" },
  { "terrainlow", "terrain" }, { "terrainmin", "terrain" }, { "terrainfx", "terrain" }, { "terrainfxlow", "terrain" },
  { "terrainfxmin", "terrain" }, { "terrainfxuv", "terrain" }, { "terrainfxlowuv", "terrain" }, { "terrainfxminuv", "terrain" },
  { "terrainfar", "terrain" }, { "water", "water" }, { "waterlow", "water" }, { "waterline", "waterline" },
};
static const char *engine_module(const char *name) {
  for (size_t i = 0; name && i < sizeof ENGINE_PARTS / sizeof ENGINE_PARTS[0]; i++)
    if (!strcmp(ENGINE_PARTS[i].part, name)) return ENGINE_PARTS[i].module;
  return NULL;
}
/* (CW_TEST_GI_PLAIN_ALONE=1: plain is not a lighting part, as before v0.99.1: the control of gate gi-plain) */
static bool plain_alone(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_GI_PLAIN_ALONE"); v = e && atoi(e); }
  return v;
}
bool cw__shading_part_lights(const char *name, size_t len) {
  for (size_t i = 0; name && i < sizeof ENGINE_PARTS / sizeof ENGINE_PARTS[0]; i++)
    if (ENGINE_PARTS[i].lights && strlen(ENGINE_PARTS[i].part) == len && !strncmp(ENGINE_PARTS[i].part, name, len))
      return !(len == 5 && !strncmp(name, "plain", 5) && plain_alone());
  return false;
}
bool cw_shading_part_engine_owned(const char *name) { return engine_module(name) != NULL; }
/* a game's call naming an engine part: an error once per name and function, and the call is refused */
bool cw__shading_name_collides(const char *fn, const char *name);
#define collides cw__shading_name_collides
bool cw__shading_name_collides(const char *fn, const char *name) {
  const char *mod = engine_module(name);
  if (!mod) return false;
  static char said[16][48];
  static int nsaid;
  char key[48];
  snprintf(key, sizeof key, "%s %s", fn, name);
  for (int i = 0; i < nsaid; i++)
    if (!strcmp(said[i], key)) return true;
  if (nsaid < 16) snprintf(said[nsaid++], sizeof said[0], "%s", key);
  cw_error("shading: %s(\"%s\") REFUSED: \"%s\" is a shading part the engine owns (src/%s/extensions/%s.mjs). One name is one "
           "program state and one hook, so the game's part and the engine's would replace each other's shading. Name the "
           "game's part something else (its module, its manifest's \"# extend:\" line and its cw_shading_add calls) and "
           "regenerate its program table (cartwheel/shading.h)",
           fn, name, name, mod, name);
  return true;
}

void cw_shading_part_batching(t3_renderer *r, const char *name, bool on) {
  if (collides("cw_shading_part_batching", name)) return;
  cw__shading_part_batching_own(r, name, on);
}
void cw__shading_part_batching_own(t3_renderer *r, const char *name, bool on) {
  if (!r || !part_name_ok("cw_shading_part_batching", name)) return;
  part_reg *p = (part_reg *)find_part(r, name);
  if (!p) p = add_part(r, name);
  p->batching = on;
  t3_renderer_set_extension_batching(r, name, on);
  reinstall(r, name);
}

/* a part's render hook (three.c t3_renderer_set_extension_render): its values that are the same for every draw of a
 * render, set once a render for each of its programs; the part's draw hook (cw_shading_part) sets the rest. Engine
 * parts only for now. */
void cw__shading_part_render(t3_renderer *r, const char *name, t3_extension_fill fill, void *user);
void cw__shading_part_render(t3_renderer *r, const char *name, t3_extension_fill fill, void *user) {
  if (!r || !part_name_ok("cw__shading_part_render", name)) return;
  part_reg *p = (part_reg *)find_part(r, name);
  if (!p) p = add_part(r, name);
  p->rfill = fill;
  p->ruser = user;
#ifdef T3_EXTENSION_RENDER
  t3_renderer_set_extension_render(r, name, fill, user);
#endif
  reinstall(r, name);
}

void cw_shading_part(t3_renderer *r, const char *name, t3_extension_fill fill, void *user) {
  if (collides("cw_shading_part", name)) return;
  cw__shading_part_own(r, name, fill, user);
}
void cw__shading_part_own(t3_renderer *r, const char *name, t3_extension_fill fill, void *user) {
  if (!r || !part_name_ok("cw_shading_part", name)) return;
  part_reg *p = (part_reg *)find_part(r, name);
  if (!p && fill) {
    if (S.nparts == S.cap_parts) {
      S.cap_parts = S.cap_parts ? S.cap_parts * 2 : 8;
      S.parts = realloc(S.parts, sizeof *S.parts * (size_t)S.cap_parts);
    }
    p = add_part(r, name);
  }
  if (p) {
    p->fill = fill;
    p->user = user;
  }
  t3_renderer_set_extension(r, name, fill, user);
  reinstall(r, name);
}

/* ── traits and parts for every renderer ──────────────────────────────── */
typedef struct global_part { char name[PART_MAX_]; unsigned traits; t3_extension_fill fill; void *user; bool batching, everywhere; } global_part;
static global_part *G;
static int nG, capG;
static t3_renderer **R; /* every renderer cw__shading_renderer_init saw */
static int nR, capR;

static global_part *global_of(const char *name, bool make) {
  for (int i = 0; i < nG; i++)
    if (!strcmp(G[i].name, name)) return &G[i];
  if (!make) return NULL;
  if (nG == capG) {
    capG = capG ? capG * 2 : 8;
    G = realloc(G, sizeof *G * (size_t)capG);
  }
  global_part *g = &G[nG++];
  memset(g, 0, sizeof *g);
  snprintf(g->name, sizeof g->name, "%s", name);
  return g;
}

/* CW_TEST_SURFACE_ALONE=1 (native test runs: the control of tests/custom-surface.mjs): a game's surface part
 * is treated as any part was before traits existed (no probes, no decals, dropped from the G-buffer), and a
 * material takes four parts at most */
static bool surfaces_alone(void) {
  static int v = -1;
  if (v < 0) {
    const char *e = getenv("CW_TEST_SURFACE_ALONE");
    v = e && atoi(e);
  }
  return v;
}
static int max_parts(void) { return surfaces_alone() ? 4 : CW_SHADING_MAX_PARTS; }

void cw_shading_part_traits(const char *name, unsigned traits) {
  if (collides("cw_shading_part_traits", name)) return;
  cw__shading_part_traits_own(name, traits);
}
static unsigned traits_epoch = 1;
void cw__shading_part_traits_own(const char *name, unsigned traits) {
  if (!part_name_ok("cw_shading_part_traits", name)) return;
  global_part *g = global_of(name, true);
  if (g->traits != traits) traits_epoch++;
  g->traits = traits;
}
unsigned cw__shading_traits_epoch(void) { return traits_epoch; }
unsigned cw_shading_part_traits_of(const char *name) {
  const global_part *g = name && !surfaces_alone() ? global_of(name, false) : NULL;
  return g ? g->traits : 0;
}

void cw_shading_part_everywhere(const char *name, t3_extension_fill fill, void *user, bool batching) {
  if (collides("cw_shading_part_everywhere", name)) return;
  cw__shading_part_everywhere_own(name, fill, user, batching);
}
void cw__shading_part_everywhere_own(const char *name, t3_extension_fill fill, void *user, bool batching) {
  if (!part_name_ok("cw_shading_part_everywhere", name)) return;
  global_part *g = global_of(name, true);
  g->fill = fill, g->user = user, g->batching = batching, g->everywhere = fill != NULL;
  for (int i = 0; i < nR; i++) {
    cw__shading_part_own(R[i], name, fill, user);
    cw__shading_part_batching_own(R[i], name, batching);
  }
}

/* a renderer was made (src/scene/render3d.c): it takes the parts registered for every renderer */
void cw__shading_renderer_init(t3_renderer *r);
void cw__shading_renderer_init(t3_renderer *r) {
  if (!r) return;
  for (int i = 0; i < nR; i++)
    if (R[i] == r) return;
  if (nR == capR) {
    capR = capR ? capR * 2 : 4;
    R = realloc(R, sizeof *R * (size_t)capR);
  }
  R[nR++] = r;
  for (int i = 0; i < nG; i++)
    if (G[i].everywhere) {
      cw__shading_part_own(r, G[i].name, G[i].fill, G[i].user);
      cw__shading_part_batching_own(r, G[i].name, G[i].batching);
    }
}

/* the G-buffer program of a material whose extension is `ext` (src/gi/ssr.c): its surface parts, then gibuf
 * ("dissolve_gibuf"; "gibuf" alone for a material with none) */
void cw__shading_gbuf_name(const char *ext, char out[64]);
void cw__shading_gbuf_name(const char *ext, char out[64]) {
  char parts[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
  int n = split(ext, parts);
  out[0] = 0;
  for (int i = 0; i < n; i++)
    if (cw_shading_part_traits_of(parts[i]) & CW_PART_SURFACE) strcat(out, parts[i]), strcat(out, "_");
  strcat(out, "gibuf");
  if (strlen(out) > 5) note_name_fwd(out);
}

bool cw_shading_part_known(const char *name) {
  if (!name || !name[0]) return false;
  for (int i = 0; i < S.nparts; i++)
    if (!strcmp(S.parts[i].name, name)) return true;
  return false;
}

void cw_shading_forget(t3_renderer *r) {
  int w = 0;
  for (int i = 0; i < S.nparts; i++)
    if (S.parts[i].r != r) S.parts[w++] = S.parts[i];
  S.nparts = w;
  w = 0;
  for (int i = 0; i < S.ncomps; i++) {
    if (S.comps[i]->r == r) free(S.comps[i]);
    else S.comps[w++] = S.comps[i];
  }
  S.ncomps = w;
  w = 0;
  for (int i = 0; i < nR; i++)
    if (R[i] != r) R[w++] = R[i];
  nR = w;
}

/* a composed name seen for the first time: install it on every renderer
 * with a part of it */
static void note_name(const char *name) {
  if (!strchr(name, '_')) return;
  for (int i = 0; i < S.nnames; i++)
    if (!strcmp(S.names[i], name)) return;
  if (S.nnames == S.cap_names) {
    S.cap_names = S.cap_names ? S.cap_names * 2 : 8;
    S.names = realloc(S.names, sizeof *S.names * (size_t)S.cap_names);
  }
  snprintf(S.names[S.nnames++], NAME_MAX_, "%s", name);
  /* (a name is made of the parts of some renderer: every renderer there is, and the parts' own) */
  for (int i = 0; i < nR; i++) install(R[i], name);
  t3_renderer *seen[64];
  int ns = 0;
  for (int i = 0; i < S.nparts; i++) {
    bool dup = false;
    for (int j = 0; j < ns; j++) dup |= seen[j] == S.parts[i].r;
    if (dup) continue;
    if (ns < 64) seen[ns++] = S.parts[i].r;
    install(S.parts[i].r, name);
  }
}

static void note_name_fwd(const char *name) { note_name(name); }

/* a material that cannot take a part says so once per composed name: it keeps the parts it had, so a
 * light, a probe or the game's own surface is missing from it */
static void refuse(const t3_material *m, char parts[][PART_MAX_], int k, const char *why) {
  static char said[16][NAME_MAX_ * 2];
  static int nsaid;
  char list[NAME_MAX_ * 2] = "";
  for (int i = 0; i < k && strlen(list) + PART_MAX_ + 2 < sizeof list; i++) strcat(list, i ? " " : ""), strcat(list, parts[i]);
  for (int i = 0; i < nsaid; i++)
    if (!strcmp(said[i], list)) return;
  if (nsaid < 16) snprintf(said[nsaid++], sizeof said[0], "%s", list);
  cw_error("shading: material%s%s%s cannot carry the parts [%s]: %s. It keeps the parts it had (x%s), so part of its "
           "shading is missing (cartwheel/shading.h)",
           m->name && *m->name ? " \"" : "", m->name && *m->name ? m->name : "", m->name && *m->name ? "\"" : "", list, why,
           t3_material_get_extension(m) ? t3_material_get_extension(m) : "");
}

/* ── materials ────────────────────────────────────────────────────────── */

bool cw_shading_set(t3_material *m, const char *const *names, int n) {
  if (!m) return false;
  char parts[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
  int k = 0;
  for (int i = 0; i < n; i++) {
    if (!names[i] || !names[i][0] || strlen(names[i]) >= PART_MAX_) return false;
    bool dup = false;
    for (int j = 0; j < k; j++) dup |= !strcmp(parts[j], names[i]);
    if (dup) continue;
    if (k == max_parts()) {
      snprintf(parts[k], PART_MAX_, "%s", names[i]);
      refuse(m, parts, k + 1, "a material takes at most CW_SHADING_MAX_PARTS parts");
      return false;
    }
    snprintf(parts[k++], PART_MAX_, "%s", names[i]);
  }
  qsort(parts, (size_t)k, PART_MAX_, part_cmp);
  char name[(CW_SHADING_MAX_PARTS + 1) * PART_MAX_] = "";
  for (int i = 0; i < k; i++) {
    if (i) strcat(name, "_");
    strcat(name, parts[i]);
  }
  if (strlen(name) >= NAME_MAX_) {
    refuse(m, parts, k, "the composed name passes 63 characters (shorter part names)");
    return false;
  }
  const char *cur = t3_material_get_extension(m);
  if (cur ? !strcmp(cur, name) : !name[0]) return true;
  if (!t3_material_set_extension(m, k ? name : NULL)) {
    refuse(m, parts, k, "three.c refused the name");
    return false;
  }
  if (k > 1) note_name(name);
  return true;
}

static int parts_of(const t3_material *m, const char *out[CW_SHADING_MAX_PARTS + 1], char store[CW_SHADING_MAX_PARTS + 1][PART_MAX_]) {
  int n = split(m ? t3_material_get_extension(m) : NULL, store);
  for (int i = 0; i < n; i++) out[i] = store[i];
  return n;
}

/* An extension's parts, split once: three.c numbers extension names as they are first used and a number never names
 * another string, so the split is kept by the number (m->extension). The thousands of materials of a big scene asked
 * for a part every frame (gi tagging, the G-buffer's walk) then cost a lookup each, not a split.
 * (cw__shading_split_count: the splits made, the test of tests/unit/test_shading_cache.c; CW_TEST_SHADING_NO_SPLIT_CACHE=1
 * splits the name on every question, as before, its control) */
typedef struct ext_split { uint8_t ready, n; char p[CW_SHADING_MAX_PARTS + 1][PART_MAX_]; } ext_split;
static ext_split *XS;
static int nXS;
static unsigned long split_count;
static const ext_split *split_of(const t3_material *m) {
  static const ext_split none = { 1, 0, { { 0 } } };
  uint16_t id = m ? m->extension : 0;
  if (!id) return &none;
  if (id >= nXS) {
    int cap = (int)id * 2 + 1 > 64 ? (int)id * 2 + 1 : 64;
    ext_split *grown = realloc(XS, sizeof *XS * (size_t)cap);
    if (!grown) return NULL;
    memset(grown + nXS, 0, sizeof *XS * (size_t)(cap - nXS));
    XS = grown, nXS = cap;
  }
  static int no_cache = -1;
  if (no_cache < 0) { const char *e = getenv("CW_TEST_SHADING_NO_SPLIT_CACHE"); no_cache = e && atoi(e); }
  ext_split *x = &XS[id];
  if (!x->ready || no_cache) {
    x->n = (uint8_t)split(t3_material_get_extension(m), x->p);
    x->ready = 1;
    split_count++;
  }
  return x;
}
unsigned long cw__shading_split_count(void) { return split_count; }

bool cw_shading_has(const t3_material *m, const char *name) {
  const ext_split *x = split_of(m);
  if (!x) {
    char store[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
    const char *p[CW_SHADING_MAX_PARTS + 1];
    int n = parts_of(m, p, store);
    for (int i = 0; i < n; i++)
      if (!strcmp(p[i], name)) return true;
    return false;
  }
  for (int i = 0; i < x->n; i++)
    if (!strcmp(x->p[i], name)) return true;
  return false;
}

bool cw_shading_add(t3_material *m, const char *name) {
  if (!m || cw_shading_has(m, name)) return m != NULL;
  char store[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
  const char *p[CW_SHADING_MAX_PARTS + 2];
  int n = parts_of(m, p, store);
  p[n++] = name;
  return cw_shading_set(m, p, n);
}

void cw_shading_remove(t3_material *m, const char *name) {
  char store[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
  const char *p[CW_SHADING_MAX_PARTS + 1];
  int n = parts_of(m, p, store), k = 0;
  for (int i = 0; i < n; i++)
    if (strcmp(p[i], name)) p[k++] = p[i];
  if (k != n) cw_shading_set(m, p, k);
}

/* ── covering a state no table has (three.c's t3_renderer_set_cover; src/render/pipeline.c) ──────────
 * A draw whose state is in none of the app's tables may draw with a program whose extension has fewer parts: the
 * parts it lacks must be ones the picture can do without. Exact (0) when nothing it lacks shows: a caster's depth
 * program keeps only what shapes the geometry, so a lighting part dropped from a caster is the same shadow. Otherwise
 * a cost a part (the lighting model, clustered lights, the sun's cascades, probe light, the height fog's part on a
 * blended surface, a rim or skin term): those draws lose that much of their look, never their geometry. A part that
 * decides the surface or moves vertices (terrain, water, foliage, a game's surface) is never dropped from a colour
 * program; from a caster, only when it moves nothing. A program with a part the material lacks is never taken. */
static int drop_cost(const char *p, bool caster) {
  static const struct { const char *part; int cost; } LOOK[] = {
    { "plain", 1 }, { "rim", 1 }, { "skinshade", 1 }, { "skinsss", 1 }, { "waterline", 1 }, { "cluster", 2 }, { "clusteries", 2 }, { "clusterns", 2 }, { "csm", 2 }, { "gi", 2 }, { "gimrt", 2 }, { "gimrta", 2 }, { "gimrtn", 2 }, { "gimrtna", 2 }, { "hfog", 2 },
  };
  for (size_t i = 0; i < sizeof LOOK / sizeof LOOK[0]; i++)
    if (!strcmp(LOOK[i].part, p)) return caster ? 0 : LOOK[i].cost;
  if (!caster) return -1;
  /* a caster: what does not move vertices or cut the shape keeps the same shadow */
  static const char *const SHAPE[] = { "foliage", "folalpha", "water", "waterlow", "terrain", "terrainlow", "terrainmin",
                                       "terrainfx", "terrainfxlow", "terrainfxmin", "terrainfxuv", "terrainfxlowuv",
                                       "terrainfxminuv", "terrainfar", "meshdecal" };
  for (size_t i = 0; i < sizeof SHAPE / sizeof SHAPE[0]; i++)
    if (!strcmp(SHAPE[i], p)) return -1;
  unsigned tr = cw_shading_part_traits_of(p);
  if (tr & CW_PART_MOVES_VERTICES) return -1;
  return tr & CW_PART_SURFACE ? 1 : -1; /* (a game's surface may cut its shape with alpha: approximate) */
}
int cw__shading_cover_ext(void *user, const char *want, const char *have, bool caster);
/* a surface part a program may carry in place of the material's: the near terrain's rotation blend program
 * (terrainfx*uv) drawn by the one without it, which reads every point's nearest texel (seams where a rotation changes:
 * approximate; the same shape, so exact for a caster) */
static const struct { const char *want, *have; } STAND_IN[] = {
  { "terrainfxuv", "terrainfx" }, { "terrainfxlowuv", "terrainfxlow" }, { "terrainfxminuv", "terrainfxmin" },
};
static bool stands_in(const char *have, const char *want) {
  for (size_t i = 0; i < sizeof STAND_IN / sizeof STAND_IN[0]; i++)
    if (!strcmp(STAND_IN[i].want, want) && !strcmp(STAND_IN[i].have, have)) return true;
  return false;
}
int cw__shading_cover_ext(void *user, const char *want, const char *have, bool caster) {
  (void)user;
  char w[CW_SHADING_MAX_PARTS + 1][PART_MAX_], h[CW_SHADING_MAX_PARTS + 1][PART_MAX_];
  int nw = split(want, w), nh = split(have, h), cost = 0;
  for (int i = 0; i < nh; i++) {
    bool in = false;
    for (int j = 0; j < nw && !in; j++) in = !strcmp(h[i], w[j]) || stands_in(h[i], w[j]);
    if (!in) return -1;
  }
  for (int j = 0; j < nw; j++) {
    bool in = false, sub = false;
    for (int i = 0; i < nh && !in; i++) in = !strcmp(h[i], w[j]), sub = sub || stands_in(h[i], w[j]);
    if (in) continue;
    if (sub) {
      cost += caster ? 0 : 1;
      continue;
    }
    int c = drop_cost(w[j], caster);
    if (c < 0) return -1;
    cost += c;
  }
  return cost;
}
/* the program a cover took runs its extension's hook: install the composed one (a single part's is its own) */
void cw__shading_cover_install(t3_renderer *r, const char *program_state);
void cw__shading_cover_install(t3_renderer *r, const char *program_state) {
  const char *x = program_state ? strstr(program_state, "+x") : NULL;
  if (!r || !x) return;
  char name[NAME_MAX_];
  snprintf(name, sizeof name, "%s", x + 2);
  if (strchr(name, '_')) {
    note_name(name);
    install(r, name);
  }
}
