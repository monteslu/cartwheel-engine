/* ReflectionProbe3D (cartwheel/gi.h): live captures of the scene into
 * PMREMs, and the "gi" shading part's fill hook that binds up to two of them
 * per draw (src/gi/extensions/gi_shading.mjs). */
#include "../debug/perf_internal.h"
#include <math.h>
#include <stdio.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/gi.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/quality.h"
#include "cartwheel/render3d.h"
#include "cartwheel/shading.h"
#include "gi_internal.h"
#include "render/lighting_internal.h"
#include "scene/render3d_internal.h"
#include "render/pipeline_internal.h"
#include "render/quality_internal.h"
#include "render/pipeline_wgpu.h"
#include "render/ext_slots.h"

static const char *const update_names[] = { "ONCE", "ON_DEMAND", "EVERY_N_FRAMES", NULL };
static const char *const filter_names[] = { "GGX", "FAST", "MIRROR", NULL };

static const cw_node_type *probe_t;

/* ── per tree ─────────────────────────────────────────────────────────── */

void cw__gi_wgpu_order(void) {
  static int skip = -1;
  if (skip < 0) { const char *e = getenv("CW_TEST_GI_NO_FLUSH"); skip = e && atoi(e); }
  if (!skip) cw__pw_flush();
}

static void mrtn_strip(gi_tree *g);
static void untag_all(gi_tree *g) {
  mrtn_strip(g);
  for (int i = 0; i < g->mats.count; i++) {
    cw_shading_remove(g->mats.data[i], "gimrt");
    cw_shading_remove(g->mats.data[i], "gimrta");
    cw_shading_remove(g->mats.data[i], "gi");
    t3_release(g->mats.data[i]);
  }
  g->mats.count = 0;
  g->warned_mats = 0;
}
/* with no probe and no grid left the part has nothing to bind: it comes off, so the materials batch (auto-instance)
 * again as they did before the first one entered. A probe or grid entering later tags them again (cw__gi_tag, each
 * frame of the gi pass); SSR and SSGI, which also read the part, tag them again too.
 * CW_TEST_GI_KEEP_PART=1 leaves it on, as before (the control of tests/gi-probe.mjs's leave check) */
void cw__gi_untag_if_idle(gi_tree *g) {
  if (g->probes.count || g->grids.count || !g->mats.count) return;
  const char *keep = getenv("CW_TEST_GI_KEEP_PART");
  if (keep && atoi(keep)) return;
  untag_all(g);
  g->hook_ready = false; /* (three.c's material hook tags nothing more until the gi pass runs again) */
}

static void gtree_free(void *p) {
  gi_tree *g = p;
  if (g->hook_r) cw__material_hook_bind(g->hook_r, CW__MH_GI, NULL);
  untag_all(g);
  cw_array_free(&g->mats);
  cw_array_free(&g->mrtn_mats);
  cw_array_free(&g->ix);
  cw_array_free(&g->ix_other);
  cw_array_free(&g->ix_lights);
  cw_array_free(&g->probes);
  cw_array_free(&g->grids);
  cw__gi_grid_tree_free(g);
  for (int k = 0; k < CW_MAX_VIEWS; k++) cw__rt_destroy(&g->gbuf[k]), cw__rt_destroy(&g->albedo[k]), cw__rt_destroy(&g->object_id[k]);
  for (int a = 0; a < 3; a++) cw__rt_destroy(&g->mrt_full[a]);
  if (g->mirror) t3_release(g->mirror);
  for (int k = 0; k < CW_MAX_VIEWS; k++) cw__rt_destroy(&g->planar[k]);
  if (g->dummy) t3_release(g->dummy);
  if (g->dummy_cube) t3_release(g->dummy_cube);
  if (g->pmrem) t3_pmrem_generator_destroy(g->pmrem);
  cw_free(g);
}

gi_tree *cw__gi_tree(cw_tree *t) {
  gi_tree *g = cw_tree_slot(t, "gi");
  if (!g) {
    g = cw_calloc(1, sizeof *g, CW_MEM_RENDER);
    cw_tree_set_slot(t, "gi", g, gtree_free);
  }
  return g;
}

/* the post prewarm (pipeline.c): the materials it tagged taken off again when nothing the frame runs keeps them */
int cw__gi_tagged(cw_tree *t) {
  gi_tree *g = t ? cw_tree_slot(t, "gi") : NULL;
  return g ? g->mats.count : 0;
}
int cw__gi_tag_scene(cw_tree *t, t3_renderer *r, t3_scene *sc) {
  gi_tree *g = cw__gi_tree(t);
  int n0 = g->mats.count;
  if (g->hook_renderer != r) {
    cw__gi_hooks(r, g);
    g->hook_renderer = r;
  }
  cw__gi_tag(g, &sc->base);
  return n0;
}
void cw__gi_untag_from(cw_tree *t, int n0) {
  gi_tree *g = t ? cw_tree_slot(t, "gi") : NULL;
  if (!g || n0 < 0) return;
  for (int i = n0; i < g->mats.count; i++) {
    cw_shading_remove(g->mats.data[i], "gimrt");
    cw_shading_remove(g->mats.data[i], "gimrta");
    cw_shading_remove(g->mats.data[i], "gi");
    t3_release(g->mats.data[i]);
  }
  if (g->mats.count > n0) g->mats.count = n0;
}

void cw_gi_get_stats(cw_tree *t, cw_gi_stats *out) {
  gi_tree *g = t ? cw_tree_slot(t, "gi") : NULL;
  memset(out, 0, sizeof *out);
  if (!g) return;
  *out = g->stats;
  out->grid_budget = g->grid_budget;
  out->reflection_probes = g->probes.count;
  out->materials = g->mats.count;
}

/* ── quality ──────────────────────────────────────────────────────────── */

static int effects(void) { return cw__quality_effects(); } /* src/render/quality.c */

static int probe_size(const refl_probe *p) {
  int r = p->resolution, e = effects();
  if (e <= CW_QUALITY_VERY_LOW) r /= 4;
  else if (e <= CW_QUALITY_MEDIUM) r /= 2;
  else if (e >= CW_QUALITY_ULTRA) r *= 2;
  int lo = e <= CW_QUALITY_MEDIUM ? 32 : 16, hi = e >= CW_QUALITY_ULTRA ? 512 : 1024;
  if (r < lo) r = lo;
  if (r > hi) r = hi;
  int p2 = 16;
  while (p2 * 2 <= r) p2 *= 2;
  return p2;
}
static int every_scale(void) { int e = effects(); return e <= CW_QUALITY_VERY_LOW ? 8 : e == CW_QUALITY_LOW ? 4 : e == CW_QUALITY_MEDIUM ? 2 : 1; }
enum { MAX_CAPTURES = 4 };
static int capture_budget(void) { int e = effects(); return e <= CW_QUALITY_MEDIUM ? 1 : e == CW_QUALITY_HIGH ? 2 : MAX_CAPTURES; }

/* ── the probe's box ─────────────────────────────────────────────────── */

static void probe_box(cw_node n, const refl_probe *p, float c[3], float h[3], float o[3]) {
  const t3_mat4 *m = cw_node3d_global_transform(n);
  float s[3] = { 1, 1, 1 }, pos[3] = { 0, 0, 0 };
  if (m) {
    for (int k = 0; k < 3; k++) {
      const float *col = &m->e[k * 4];
      s[k] = sqrtf(col[0] * col[0] + col[1] * col[1] + col[2] * col[2]);
    }
    pos[0] = m->e[12], pos[1] = m->e[13], pos[2] = m->e[14];
  }
  float off[3] = { p->origin_offset.x, p->origin_offset.y, p->origin_offset.z };
  for (int k = 0; k < 3; k++) {
    c[k] = pos[k];
    h[k] = 0.5f * fabsf((&p->size.x)[k]) * s[k];
    o[k] = pos[k] + off[k] * s[k];
  }
}

/* ── capture ─────────────────────────────────────────────────────────── */

/* a probe's cull_mask for one capture: what it leaves out is hidden, and what
 * it keeps is put on layer 1 too (the capture's camera draws layer 1, as
 * three.js's CubeCamera does), so a stand-in on a layer the view camera skips
 * is captured. Restored after. */
typedef struct masked { t3_object *o; uint32_t layers; bool visible; } masked;
typedef CW_ARRAY(masked) mask_list;
static void mask_walk(t3_object *o, uint32_t mask, mask_list *changed) {
  bool drawable = o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_BATCHED_MESH ||
                  o->type == T3_SPRITE || o->type == T3_POINTS || o->type == T3_LINE || o->type == T3_LINE_SEGMENTS || o->type == T3_LINE_LOOP;
  if (drawable && o->visible) {
    if ((o->layers & mask) == 0) {
      cw_array_push(changed, (masked){ o, o->layers, true });
      o->visible = false;
      return;
    }
    if (!(o->layers & 1u)) {
      cw_array_push(changed, (masked){ o, o->layers, true });
      o->layers |= 1u;
    }
  }
  for (int i = 0; i < o->child_count; i++) mask_walk(o->children[i], mask, changed);
}

/* around three.c's drawing for a probe: its own command buffers (WebGPU) or its own GL state, so the cached state is
 * forgotten either way; the probe's cull_mask applied, and put back after. The shadow maps are held: the faces use
 * the maps as the last frame drew them (with every caster, where a map drawn here would miss what cull_mask hides)
 * and the frame's own render draws this frame's, so a capture costs no shadow pass of its own */
static bool held_before; /* the hold a capture found (an app's), put back after it */
static cw_node hook_node;
static void capture_begin(gi_tree *g, cw_pass_ctx *ctx, refl_probe *p, mask_list *changed) {
  t3_renderer *r = ctx->renderer;
  if (p->hook) p->hook(hook_node, true, p->hook_user);
  held_before = t3_renderer_get_shadow_hold(r);
  t3_renderer_set_shadow_hold(r, true);
  cw__lighting_capture(ctx->tree, true);
  if (cw_gpu_backend() == CW_GPU_WEBGPU) cw__gi_wgpu_order(), t3_renderer_set_external_encoder(r, 0);
  else t3_renderer_reset_bindings(r);
  if (!g->pmrem) g->pmrem = t3_pmrem_generator_new(r);
  if (p->cull_mask != -1) mask_walk(&ctx->scene3d->base, (uint32_t)p->cull_mask, changed);
}
static void capture_end(cw_pass_ctx *ctx, refl_probe *p, mask_list *changed) {
  for (int i = 0; i < changed->count; i++) changed->data[i].o->layers = changed->data[i].layers, changed->data[i].o->visible = changed->data[i].visible;
  cw_array_free(changed);
  t3_renderer_set_shadow_hold(ctx->renderer, held_before);
  cw__lighting_capture(ctx->tree, false);
  if (cw_gpu_backend() != CW_GPU_WEBGPU) t3_renderer_reset_bindings(ctx->renderer);
  if (p->hook) p->hook(hook_node, false, p->hook_user);
}
/* a finished PMREM becomes the front target (the scene sampled the old one while it was drawn) */
static void capture_done(refl_probe *p, t3_render_target *next, int size) {
  int back = p->front ^ 1;
  if (p->rt[back]) t3_release(p->rt[back]);
  p->rt[back] = next;
  p->front = back;
  p->size_now = size;
  p->captures++;
}
/* the cube below 256 too: the probe's resolution (as its quality preset scales it) is the size drawn. The filter
 * (gi.h): GGX is r187's; FAST GGX-samples the sharp levels 32 times a texel (r187: 256) and integrates the rough ones
 * over an 8-texel source (r187: 16); MIRROR copies the faces' own mip chain into the sharp levels, the rough ones as
 * FAST's */
static t3_pmrem_scene_options capture_options(cw_node n, refl_probe *p, int size) {
  float c[3], h[3], o[3];
  probe_box(n, p, c, h, o);
  t3_pmrem_scene_options so = { .size = size, .position = { o[0], o[1], o[2] }, .render_target = p->rt[p->front ^ 1], .min_size = 16 };
  /* (CW_TEST_PROBE_FILTER_GGX=1: every probe filtered as GGX, the control of tests/gi-probe.mjs's filter checks) */
  static int ggx_only = -1;
  if (ggx_only < 0) { const char *e = getenv("CW_TEST_PROBE_FILTER_GGX"); ggx_only = e && atoi(e); }
  if (ggx_only) return so;
  if (p->filter == CW_PROBE_FILTER_FAST) so.ggx_samples = 32, so.integration_size = 8;
  else if (p->filter == CW_PROBE_FILTER_MIRROR) so.filter = T3_PMREM_FILTER_MIRROR, so.integration_size = 8;
  return so;
}

/* a whole capture in this frame */
static bool capture(gi_tree *g, cw_pass_ctx *ctx, cw_node n, refl_probe *p) {
  mask_list changed = { 0 };
  hook_node = n;
  capture_begin(g, ctx, p, &changed);
  int size = probe_size(p);
  /* drawn into the back target while the scene samples the front one */
  t3_pmrem_scene_options so = capture_options(n, p, size);
  t3_render_target *next = t3_pmrem_from_scene_ex(g->pmrem, ctx->scene3d, 0, p->near, p->far, &so);
  capture_end(ctx, p, &changed);
  g->faces_drawn = true;
  g->stats.filter_share = 1;
  if (!next) return false;
  capture_done(p, next, size);
  return true;
}

/* a capture spread over the frames until the probe is due again (EVERY_N_FRAMES): a face or a few of the scene a
 * frame, then the filtered levels in a frame of their own, so no frame carries the whole capture. The faces are
 * drawn in the frames of their steps; the scene samples the last finished capture until the new one is done.
 * spread_filter: the six faces in the first frame and the filter split over all the frames (three.c's filter_steps:
 * pieces of about equal work), so no frame carries the whole filter either. */
static void job_start(gi_tree *g, cw_pass_ctx *ctx, cw_node n, refl_probe *p, int frames) {
  if (!g->pmrem) g->pmrem = t3_pmrem_generator_new(ctx->renderer);
  if (!p->job) p->job = t3_pmrem_scene_job_new(g->pmrem);
  p->job_size = probe_size(p);
  p->job_age = p->age;
  t3_pmrem_scene_options so = capture_options(n, p, p->job_size);
  if (p->spread_filter) so.filter_steps = frames;
  t3_pmrem_scene_job_start(p->job, 0, p->near, p->far, &so);
  int steps = t3_pmrem_scene_job_steps_left(p->job);
  p->job_pieces = p->spread_filter ? steps - 6 : 1;
  if (p->spread_filter) {
    /* the faces and the first piece now, a piece a frame after (fewer pieces than frames: finished early) */
    p->job_first = 6 + 1;
    p->job_per_frame = 1;
    return;
  }
  if (frames > steps) frames = steps;
  p->job_per_frame = p->job_first = (steps + frames - 1) / frames;
}
/* this frame's steps of a probe's job; true when it finished the capture */
static bool job_step(gi_tree *g, cw_pass_ctx *ctx, cw_node node, refl_probe *p) {
  mask_list changed = { 0 };
  hook_node = node;
  capture_begin(g, ctx, p, &changed);
  /* the faces' steps come first: a step with any of them draws the scene */
  if (t3_pmrem_scene_job_steps_left(p->job) > p->job_pieces) g->faces_drawn = true;
  int n = p->job_first ? p->job_first : p->job_per_frame;
  p->job_first = 0;
  int left = t3_pmrem_scene_job_steps_left(p->job);
  t3_render_target *next = t3_pmrem_scene_job_step(p->job, ctx->scene3d, n);
  /* the filter's pieces this step ran (they are the job's last steps), as a share of the filter */
  int after = next ? 0 : t3_pmrem_scene_job_steps_left(p->job);
  int ran = (left < p->job_pieces ? left : p->job_pieces) - (after < p->job_pieces ? after : p->job_pieces);
  float share = (float)ran / (float)(p->job_pieces > 0 ? p->job_pieces : 1);
  if (share > g->stats.filter_share) g->stats.filter_share = share;
  capture_end(ctx, p, &changed);
  if (!next) return false;
  capture_done(p, next, p->job_size);
  return true;
}
static void job_free(refl_probe *p) {
  if (p->job) t3_pmrem_scene_job_free(p->job), p->job = NULL;
}

typedef struct due { cw_node n; refl_probe *p; int overdue; float dist2; } due;

static int due_cmp(const due *x, const due *y) {
  if (x->overdue != y->overdue) return y->overdue - x->overdue;
  if (x->dist2 != y->dist2) return x->dist2 < y->dist2 ? -1 : 1;
  return x->n.id < y->n.id ? -1 : x->n.id > y->n.id;
}

/* every part of an extension is a surface of the game's own (cartwheel/surface.h, CW_PART_SURFACE): gi composes
 * with it as it does with the lighting parts */
static bool surface_only(const char *ext, bool allow_rim) {
  for (const char *p = ext; p && *p;) {
    const char *e = strchr(p, '_');
    size_t len = e ? (size_t)(e - p) : strlen(p);
    char part[16];
    if (len >= sizeof part) return false;
    memcpy(part, p, len);
    part[len] = 0;
    if (!(cw_shading_part_traits_of(part) & CW_PART_SURFACE) && !(allow_rim && !strcmp(part, "rim"))) return false;
    if (!e) break;
    p = e + 1;
  }
  return true;
}

/* a part of ext is one of the engine's lighting parts (cw__shading_part_lights, the one list shading.c keeps) */
static bool lights_any(const char *ext) {
  for (const char *p = ext; p && *p;) {
    const char *e = strchr(p, '_');
    size_t len = e ? (size_t)(e - p) : strlen(p);
    if (cw__shading_part_lights(p, len)) return true;
    if (!e) break;
    p = e + 1;
  }
  return false;
}

/* What tagging does with a Standard / Physical material is a function of its extension (and of the parts' traits, for
 * surface_only): it already carries gi, it takes it, or its extension does not compose with it (warn: said when a probe
 * is there, unless a terrain or water surface). Kept by extension id, as lighting.c's mark_one keeps its own: the tens of
 * thousands of meshes of a city then cost an array read a material each frame, not a dozen splits of the name.
 * (CW_TEST_GI_TAG_NO_MEMO=1: every material decided again each frame, as before; the control of the tag-cost check in
 * tests/unit/test_shading_names.c) */
enum { TAG_UNKNOWN = 0, TAG_HAS, TAG_ADD, TAG_ALONE, TAG_ALONE_WARN, TAG_MRT_FIX };
/* (the verdict with the G-buffer as MRT outputs of the scene pass, none, one or two: [mrt]; gimrt.mjs, gimrta.mjs) */
typedef struct tag_memo { unsigned epoch[3]; uint8_t verdict[3]; } tag_memo;
static tag_memo *tmemo;
static int tmemo_cap;
static unsigned long tag_decisions; /* verdicts worked out from the name (cw__gi_tag_decisions) */
unsigned long cw__gi_tag_decisions(void) { return tag_decisions; }

/* the MRT part for n outputs */
static const char *const MRT_PART[3] = { NULL, "gimrt", "gimrta" };
static void mrt_part_set(t3_material *mat, int n) {
  for (int i = 1; i < 3; i++)
    if (i != n) cw_shading_remove(mat, MRT_PART[i]);
  if (n) cw_shading_add(mat, MRT_PART[n]);
}
static int tag_verdict(const t3_material *mat, int mrt) {
  static int no_memo = -1;
  if (no_memo < 0) { const char *e = getenv("CW_TEST_GI_TAG_NO_MEMO"); no_memo = e && atoi(e); }
  uint16_t id = mat->extension;
  unsigned epoch = cw__shading_traits_epoch();
  if (!no_memo && id < tmemo_cap && tmemo[id].verdict[mrt] && tmemo[id].epoch[mrt] == epoch) return tmemo[id].verdict[mrt];
  tag_decisions++;
  int v;
  const char *ext = t3_material_get_extension(mat);
  /* (the G-buffer's MRT part, gimrt or gimrta, goes with gi while the scene pass writes the G-buffer, and comes off
   * after) */
  if (cw_shading_has(mat, "gi"))
    v = cw_shading_has(mat, "gimrt") == (mrt == 1) && cw_shading_has(mat, "gimrta") == (mrt == 2) ? TAG_HAS : TAG_MRT_FIX;
  /* a surface extension of its own (terrain) stays alone: only bare
   * materials, the engine's lighting parts (clustered lights, the forward
   * sun's cascades, the Very Low model, skin shading, a lit mesh decal:
   * cw__shading_part_lights) and surfaces compose with gi. */
  else if (ext && !lights_any(ext) && !surface_only(ext, false))
    v = !cw_shading_has(mat, "terrain") && !cw_shading_has(mat, "terrainlow") && !cw_shading_has(mat, "terrainfx") &&
                !cw_shading_has(mat, "terrainfxlow") && !cw_shading_has(mat, "terrainfxmin") &&
                !cw_shading_has(mat, "terrainfxuv") && !cw_shading_has(mat, "terrainfxlowuv") && !cw_shading_has(mat, "terrainfxminuv") &&
                !cw_shading_has(mat, "terrainfar") && !cw_shading_has(mat, "water") && !cw_shading_has(mat, "waterlow")
            ? TAG_ALONE_WARN
            : TAG_ALONE;
  else v = TAG_ADD;
  if (id >= tmemo_cap) {
    int cap = id * 2 + 1 > 64 ? id * 2 + 1 : 64;
    tag_memo *grown = cw_realloc(tmemo, (size_t)cap * sizeof *tmemo, CW_MEM_RENDER);
    memset(grown + tmemo_cap, 0, (size_t)(cap - tmemo_cap) * sizeof *tmemo);
    tmemo = grown, tmemo_cap = cap;
  }
  tmemo[id].epoch[mrt] = epoch, tmemo[id].verdict[mrt] = (uint8_t)v;
  return v;
}

/* Rim lighting only adds emission. ID and overdraw passes can discard
 * it while retaining vertex deformation and clipping from surfaces. */
bool cw__gi_rim_surface(const t3_material *m) {
  return (m->type == T3_MESH_STANDARD_MATERIAL || m->type == T3_MESH_PHYSICAL_MATERIAL) &&
         cw_shading_has(m, "rim") && surface_only(t3_material_get_extension(m), true);
}

bool cw__gi_composes(const t3_material *m) {
  /* (Lambert joins the G-buffer only with SSGI on, which draws it on its own pass, never as the scene pass's MRT) */
  int v = tag_verdict(m, false);
  return v == TAG_HAS || v == TAG_ADD || v == TAG_MRT_FIX;
}

/* CW_TEST_GI_NO_PART=1: no material gets the part (the control of tests/gi-probe.mjs's forward-cascades
 * check: the probe then reaches nothing)
 * (getenv, not cw_test_env: the switch must hold from the first frame, when the materials are first tagged;
 * the control runs natively) */
static bool no_part(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_GI_NO_PART"); v = e && atoi(e); }
  return v;
}
static bool mesh_kind(const t3_object *o) {
  return o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_BATCHED_MESH;
}

/* ── the G-buffer entry of the opaque surfaces without gi (gimrtn.mjs, gimrtna.mjs) ──────────────────────────
 * r187 sets mrt() on the whole scene pass, so every material of it writes the G-buffer attachment. Here the gi
 * materials write theirs (gimrt, gimrta); every other opaque material of a lit or unlit kind (Basic, Lambert, Phong,
 * Toon, and a Standard / Physical one whose extension keeps gi out) carries the part that writes a surface taking no
 * reflection (the view normal, roughness 0, metalness 0; with SSGI its diffuse colour) while the scene pass writes the
 * G-buffer, and loses it after. Without it such a surface (a shop sign over a facade) wrote nothing there, so the
 * G-buffer under it held whatever opaque surface was drawn before it at that pixel, or nothing: SSR's picture depended
 * on the draw order. Blended draws and those that write no colour stay out (r187 blends the attachment; nothing here
 * reads a blended G-buffer). Each material's verdict is kept by extension id, as tag_verdict's.
 * CW_TEST_GI_MRT_NONE=0: no material gets it, as before (the control of gate gi-mrt-order). */
static const char *const MRTN_PART[3] = { NULL, "gimrtn", "gimrtna" };
static bool mrtn_off(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_GI_MRT_NONE"); v = e && !atoi(e); }
  return v;
}
static bool mrtn_kind(t3_material_type t) {
  return t == T3_MESH_BASIC_MATERIAL || t == T3_MESH_LAMBERT_MATERIAL || t == T3_MESH_PHONG_MATERIAL || t == T3_MESH_TOON_MATERIAL ||
         t == T3_MESH_STANDARD_MATERIAL || t == T3_MESH_PHYSICAL_MATERIAL;
}
static void mrtn_set(t3_material *mat, int n) {
  for (int i = 1; i < 3; i++)
    if (i != n) cw_shading_remove(mat, MRTN_PART[i]);
  if (n) cw_shading_add(mat, MRTN_PART[n]);
}
/* every part of ext is a registered shading part (the engine's or a game's: cw_shading_part, cartwheel/shading.h), so
 * the G-buffer part composes with it; a plain extension of a game's own (t3_material_set_extension with a hook of its
 * own) is left alone, as the lighting parts leave it */
static bool mrtn_composes(const char *ext) {
  if (!ext) return true;
  for (const char *p = ext; *p;) {
    const char *e = strchr(p, '_');
    size_t len = e ? (size_t)(e - p) : strlen(p);
    char part[16];
    if (!len || len >= sizeof part) return false;
    memcpy(part, p, len);
    part[len] = 0;
    if (!cw_shading_part_known(part)) return false;
    /* (a pass's own material, the probe grid's projection or a G-buffer program, is not the scene's) */
    if (!strcmp(part, "givis") || !strcmp(part, "giproj") || !strcmp(part, "gibuf") || !strcmp(part, "velbuf")) return false;
    if (!e) break;
    p = e + 1;
  }
  return true;
}
/* [ext id]: the extension carries the part for mode k (bit k set when known, bit k + 4 when it is right as it is) */
static uint8_t *nmemo;
static unsigned *nmemo_epoch;
static int nmemo_cap;
static void mrtn_tag(gi_tree *g, t3_material *mat, bool scene) {
  int n = g->mrt_n;
  if (!n || !scene || mrtn_off() || !mat || mat->transparent || !mat->color_write || !mrtn_kind(mat->type)) return;
  /* (an opaque Lambert material with SSGI on is the G-buffer's own draw's, never the scene pass's: cw__gi_composes) */
  if (n == 2 && mat->type == T3_MESH_LAMBERT_MATERIAL && !cw__gi_no_lambert() && cw__gi_composes(mat)) return;
  uint16_t id = mat->extension;
  unsigned epoch = cw__shading_traits_epoch();
  if (id < nmemo_cap && nmemo_epoch[id] == epoch && (nmemo[id] >> n & 1)) {
    if (nmemo[id] >> (n + 4) & 1) return;
  } else {
    /* (an extension the part cannot compose with is looked at again each time: its parts may be registered later) */
    if (!mrtn_composes(t3_material_get_extension(mat))) return;
    bool right = cw_shading_has(mat, MRTN_PART[n]) && !cw_shading_has(mat, MRTN_PART[3 - n]);
    if (id >= nmemo_cap) {
      int cap = id * 2 + 1 > 64 ? id * 2 + 1 : 64;
      nmemo = cw_realloc(nmemo, (size_t)cap, CW_MEM_RENDER);
      nmemo_epoch = cw_realloc(nmemo_epoch, (size_t)cap * sizeof *nmemo_epoch, CW_MEM_RENDER);
      memset(nmemo + nmemo_cap, 0, (size_t)(cap - nmemo_cap));
      memset(nmemo_epoch + nmemo_cap, 0, (size_t)(cap - nmemo_cap) * sizeof *nmemo_epoch);
      nmemo_cap = cap;
    }
    if (nmemo_epoch[id] != epoch) nmemo[id] = 0, nmemo_epoch[id] = epoch;
    nmemo[id] |= (uint8_t)(1u << n | (right ? 1u << (n + 4) : 0));
    if (right) return;
  }
  bool listed = cw_shading_has(mat, MRTN_PART[1]) || cw_shading_has(mat, MRTN_PART[2]);
  mrtn_set(mat, n);
  if (!listed) {
    t3_retain(mat);
    cw_array_push(&g->mrtn_mats, mat);
  }
}
/* the part off every material that carries it (the scene pass no longer writes the G-buffer) */
static void mrtn_strip(gi_tree *g) {
  for (int i = 0; i < g->mrtn_mats.count; i++) {
    mrtn_set(g->mrtn_mats.data[i], 0);
    t3_release(g->mrtn_mats.data[i]);
  }
  g->mrtn_mats.count = 0;
}

/* a mesh's Standard / Physical materials carry the gi part */
static unsigned long meshes_tagged; /* tag_mesh calls (cw__gi_meshes_tagged: the index's test) */
unsigned long cw__gi_meshes_tagged(void) { return meshes_tagged; }
/* (scene: mat is one of the scene's own, met by the walk of its meshes or drawn by the scene pass that writes the
 * G-buffer; a material another render draws, a pass's or a probe's own, never takes the G-buffer part) */
static void tag_material(gi_tree *g, t3_material *mat, bool scene) {
  {
    {
      if (mat && mat->type == T3_MESH_LAMBERT_MATERIAL && !mat->transparent && cw__gi_composes(mat)) g->lambert_seen = true;
      if (!mat) return;
      if (mat->type != T3_MESH_STANDARD_MATERIAL && mat->type != T3_MESH_PHYSICAL_MATERIAL) {
        mrtn_tag(g, mat, scene);
        return;
      }
      int v = tag_verdict(mat, g->mrt_n);
      if (v == TAG_HAS) return;
      if (v == TAG_MRT_FIX) {
        mrt_part_set(mat, g->mrt_n);
        return;
      }
      if (v == TAG_ALONE || v == TAG_ALONE_WARN) {
        /* said once per material: reflection probes and the probe grid have no effect on it */
        if (v == TAG_ALONE_WARN && (g->probes.count || g->grids.count) && g->warned_mats < 8) {
          bool said = false;
          for (int k = 0; k < g->warned_mats; k++) said |= g->warned[k] == mat;
          if (!said) {
            const char *ext = t3_material_get_extension(mat);
            g->warned[g->warned_mats++] = mat;
            cw_error("gi: material%s%s%s (extension x%s) gets no reflections or probe-grid light: the gi shading part does not "
                     "compose with its extension, so ReflectionProbe3D and LightProbeGrid3D have no effect on it. Fix: use a "
                     "plain MeshStandardMaterial / MeshPhysicalMaterial, or register the part as a surface "
                     "(cw_surface_register, cartwheel/surface.h; or cw_shading_part_traits CW_PART_SURFACE); cw_gi_get_stats(tree, &s) counts the materials that carry it in s.materials",
                     mat->name && *mat->name ? " \"" : "", mat->name && *mat->name ? mat->name : "", mat->name && *mat->name ? "\"" : "", ext);
          }
        }
        mrtn_tag(g, mat, scene);
        return;
      }
      if (!cw_shading_add(mat, "gi")) {
        mrtn_tag(g, mat, scene);
        return;
      }
      if (g->mrt_n) cw_shading_add(mat, MRT_PART[g->mrt_n]);
      t3_retain(mat);
      cw_array_push(&g->mats, mat);
    }
  }
}
static void tag_mesh(gi_tree *g, t3_mesh *m) {
  meshes_tagged++;
  for (int i = 0; i < m->material_count; i++) tag_material(g, m->materials[i], true);
}
/* a material three.c is about to draw (src/render/material_hook.c) */
void cw__gi_material(void *p, t3_material *m) {
  gi_tree *g = p;
  if (!no_part() && g->hook_ready) tag_material(g, m, g->mrt_live);
}

/* every Standard / Physical material under o carries the gi part */
void cw__gi_tag(gi_tree *g, t3_object *o) {
  if (no_part()) return;
  if (mesh_kind(o)) tag_mesh(g, (t3_mesh *)o);
  for (int i = 0; i < o->child_count; i++) cw__gi_tag(g, o->children[i]);
}

/* what a mesh's slots are now: their materials and extensions (as lighting.c's index reads them) */
static uint64_t slots_sum(const t3_mesh *m) {
  uint64_t h = (uint64_t)m->material_count * 0x9E3779B97F4A7C15ull;
  for (int i = 0; i < m->material_count; i++) {
    const t3_material *mt = m->materials[i];
    h = (h ^ (uint64_t)(uintptr_t)mt) * 0xBF58476D1CE4E5B9ull;
    h = (h ^ (mt ? (uint64_t)mt->extension << 1 | 1 : 0)) * 0x94D049BB133111EBull;
  }
  return h;
}
static void ix_walk(gi_tree *g, t3_object *o) {
  if (o->type == T3_POINT_LIGHT || o->type == T3_SPOT_LIGHT) cw_array_push(&g->ix_lights, (t3_light *)o);
  else if (mesh_kind(o)) cw_array_push(&g->ix, ((gi_ix){ (t3_mesh *)o, 0 }));
  else if (o->type == T3_SPRITE || o->type == T3_POINTS || o->type == T3_LINE || o->type == T3_LINE_SEGMENTS || o->type == T3_LINE_LOOP)
    cw_array_push(&g->ix_other, o);
  for (int i = 0; i < o->child_count; i++) ix_walk(g, o->children[i]);
}
/* Each frame of the gi pass: the scene's meshes are listed once, and again only when the scene's structure moves
 * (t3_graph_version: an object added, removed or reparented anywhere); each frame a mesh is tagged again only when
 * its slots changed (a material swapped by a plain write, an extension changed, the part taken off), which a sum of
 * its material pointers and extension ids shows. The walk of every node of a city each frame cost more than the
 * frame's lighting. CW_TEST_GI_TAG_WALK=1 walks and tags the whole scene every frame, as before (a control). */
bool cw__gi_index_current(const gi_tree *g, const t3_scene *sc) {
  return sc && g->ix_scene == sc && g->ix_graph == t3_graph_version();
}
void cw__gi_tag_indexed(gi_tree *g, t3_scene *sc) {
  if (no_part()) return;
  static int walk = -1;
  if (walk < 0) { const char *e = getenv("CW_TEST_GI_TAG_WALK"); walk = e && atoi(e); }
  if (walk) {
    g->ix_scene = NULL; /* (the G-buffer walks the scene too) */
    cw__gi_tag(g, &sc->base);
    return;
  }
  /* (a probe or grid entering: every material looked at again, so one the part cannot join is said) */
  bool lit = g->probes.count || g->grids.count;
  /* (the G-buffer moving between the scene pass's MRT output and a draw of its own: every material again) */
  if (g->ix_scene != sc || g->ix_graph != t3_graph_version() || lit != g->ix_lit || g->mrt_n != g->ix_mrt) {
    g->ix_lit = lit;
    g->ix_mrt = g->mrt_n;
    g->lambert_seen = false;
    cw_array_clear(&g->ix);
    cw_array_clear(&g->ix_other);
    cw_array_clear(&g->ix_lights);
    ix_walk(g, &sc->base);
    g->ix_scene = sc;
    g->ix_graph = t3_graph_version();
    g->ix_builds++;
    for (int i = 0; i < g->ix.count; i++) tag_mesh(g, g->ix.data[i].m), g->ix.data[i].sum = slots_sum(g->ix.data[i].m);
    return;
  }
  /* (three.c's material hook tags what it draws as it draws it: no walk of the meshes, src/render/material_hook.c) */
  if (g->hooked) return;
  for (int i = 0; i < g->ix.count; i++) {
    gi_ix *x = &g->ix.data[i];
    if (slots_sum(x->m) == x->sum) continue;
    tag_mesh(g, x->m);
    x->sum = slots_sum(x->m);
  }
}

static void captures(gi_tree *g, cw_pass_ctx *ctx);
static void mrt_fill(t3_extension_ctx *c, void *user) { (void)c, (void)user; }

static void probes_exec(cw_pass_ctx *ctx, void *user) {
  (void)user;
  gi_tree *g = cw__gi_tree(ctx->tree);
  /* a splitscreen frame runs this once per view: the probe grid and the probe captures are the world's, not a
   * view's, so only the frame's first view updates them (the others would spend the frame's budget again and age
   * EVERY_N_FRAMES probes once per view); the G-buffer below is each view's own */
  bool later_view = ctx->view_count > 0 ? ctx->view_index > 0 : ctx->pipeline && ctx->pipeline->view_i > 0;
  if (!later_view) {
    g->stats.captures = g->stats.planar_views = 0;
    g->stats.reflection_discarded = 0;
    g->stats.reflection_steps = g->stats.reflection_deferred = 0;
    g->stats.reflection_budget = capture_budget();
    if (g->reflection_budget > 0 && g->reflection_budget < g->stats.reflection_budget)
      g->stats.reflection_budget = g->reflection_budget;
    g->stats.grid_updates = g->stats.grid_deferred = 0;
    g->stats.grid_face_allocations = 0;
    g->stats.filter_share = 0;
    g->faces_drawn = false;
    g->stats.probes_bound_max = g->bound_max;
    g->bound_max = 0;
  }
  /* the visibility rule (cw_node_visible_in_tree), read once a view: the fill hook runs for every draw */
  g->stats.hidden = 0;
  for (int i = 0; i < g->probes.count; i++) {
    refl_probe *p = cw_node_data_t(g->probes.data[i], probe_t);
    if (p && (p->hidden = !cw_node_visible_in_tree(g->probes.data[i]))) g->stats.hidden++;
  }
  g->stats.hidden += cw__gi_grids_visibility(g);
  if (!ctx->renderer || !ctx->scene3d) return;
  if (g->hook_renderer != ctx->renderer) {
    cw__gi_hooks(ctx->renderer, g);
    g->hook_renderer = ctx->renderer;
  }
  /* the sky's environment changed (a new sky render): what was captured once
   * holds the old sky, so ONCE probes capture again */
  if (ctx->scene3d->environment != g->env_seen) {
    g->env_seen = ctx->scene3d->environment;
    for (int i = 0; i < g->probes.count; i++) {
      refl_probe *p = cw_node_data_t(g->probes.data[i], probe_t);
      if (p && p->update_mode == CW_PROBE_UPDATE_ONCE && p->captures) p->requested = true;
    }
    cw__gi_grids_sky_changed(g);
  }
  /* the G-buffer from the scene pass's MRT outputs where it can (gi_mrt.c), decided by the frame's first view: the
   * tagging below puts the gimrt part (with SSGI, gimrta: its diffuse colour too) on the gi materials while it is on,
   * and takes it off after */
  cw_debug_view debug = ctx->settings->debug_view;
  bool material_view = cw__material_view(debug);
  bool want = ctx->settings->ssr || ctx->settings->ssgi;
  /* (SSGI over Lambert materials: their G-buffer entries come only from the G-buffer's own draw, ssr.c) */
  bool lambert_gbuf = ctx->settings->ssgi && g->lambert_seen && !cw__gi_no_lambert();
  if (!later_view) g->mrt_n = want && !material_view && !lambert_gbuf && cw__gi_mrt_possible(ctx) ? (ctx->settings->ssgi ? 2 : 1) : 0;
  /* (the opaque surfaces without gi lose their G-buffer part when the scene pass stops writing it) */
  if (!g->mrt_n && g->mrtn_mats.count) mrtn_strip(g);
  if (g->mrt_n && g->mrt_hook != ctx->renderer) {
    for (int i = 1; i < 3; i++) {
      cw_shading_part(ctx->renderer, MRT_PART[i], mrt_fill, NULL); /* (no values: the part only adds the outputs) */
      cw_shading_part_batching(ctx->renderer, MRT_PART[i], true);
      cw_shading_part(ctx->renderer, MRTN_PART[i], mrt_fill, NULL);
      cw_shading_part_batching(ctx->renderer, MRTN_PART[i], true);
    }
    g->mrt_hook = ctx->renderer;
  }
  /* materials appear as nodes enter: tag what is new (cheap: a walk of the
   * scene's objects) */
  /* (three.c's material hook tags the gi materials as they are drawn, src/render/material_hook.c) */
  g->hooked = cw__material_hook_bind(ctx->renderer, CW__MH_GI, g);
  if (g->hooked) g->hook_r = ctx->renderer;
  g->hook_ready = true;
  cw__gi_tag_indexed(g, ctx->scene3d);
  /* the grid first: probes captured after it see its bounce light */
  /* (and while the shadow maps as last drawn hold part of the scene, a warm-up slice's: the faces would use them as
   * they stand, and a ONCE capture keep a few casters' shadows for good; they wait for the frame after a whole render,
   * cw__render3d_shadows_partial. CW_TEST_PARTIAL_HOLD=probe|both: they do not wait, the gate shadow-hold-warm's control) */
  bool partial_maps = cw__render3d_shadows_partial(ctx->tree) && !cw__partial_hold_probe_off();
  if (!later_view && !cw__warm_partial && !partial_maps) {
    cw__gi_grids_exec(g, ctx);
    captures(g, ctx);
    cw__perf_gi(g->stats.captures, g->stats.grid_updates, g->stats.grid_deferred);
  }
  /* the screen-space passes' G-buffer, after this frame's captures (ssr.c) */
  gi_view v = cw__gi_view(ctx);
  cw__gi_planar(ctx, g, &v);
  g->gbuf_ok[v.k] = g->albedo_ok[v.k] = g->object_id_ok[v.k] = false;
  if (!g->mrt_n && want && !material_view) {
    g->tagged_now = true;
    g->gbuf_ok[v.k] = cw__gi_gbuffer(ctx, g, &v, 1, ctx->settings->ssgi);
    g->albedo_ok[v.k] = ctx->settings->ssgi && g->gbuf_ok[v.k] && cw__gi_gbuffer(ctx, g, &v, 2, true);
    g->tagged_now = false;
  }
  /* The first render of a frame draws the sun's shadow maps (the view armed them). The probe faces and the G-buffer
   * hold them (their renders draw only a map never drawn before, the first frame's, with the objects a probe's cull_mask
   * hides or the surfaces the G-buffer leaves out missing): arm them again, so the frame's own render draws them with
   * everything in. (A later view of a split screen keeps the first view's maps.) */
  if (((!later_view && (g->faces_drawn || g->stats.grid_updates)) || g->gbuf_ok[v.k] || g->albedo_ok[v.k]) && !cw__render3d_shadows_kept(ctx->tree))
    t3_renderer_shadow_needs_update(ctx->renderer);
}

static void captures(gi_tree *g, cw_pass_ctx *ctx) {
  if (!g->probes.count) return;
  t3_vec3 cam = ctx->camera ? t3_mat4_get_position(&ctx->camera->base.matrix_world) : (t3_vec3){ 0, 0, 0 };
  int budget = g->stats.reflection_budget;
  /* captures in flight go on first, each one of the frame's budget */
  for (int i = 0; i < g->probes.count; i++) {
    refl_probe *p = cw_node_data_t(g->probes.data[i], probe_t);
    if (!p) continue;
    p->stepped = false;
    if (!p->job || !t3_pmrem_scene_job_steps_left(p->job) || p->hidden) continue; /* (a hidden probe's capture waits) */
    /* A request invalidates faces already drawn, even during filtering. Keep
     * the last complete map visible and queue a fresh capture below. */
    if (p->requested || p->job_size != probe_size(p)) {
      /* A discarded job never refreshed the front map. Preserve its place in the queue. */
      p->age += CW_MIN(p->job_age, INT_MAX - p->age);
      job_free(p);
      g->stats.reflection_discarded++;
      continue;
    }
    if (!budget) { g->stats.reflection_deferred++; continue; }
    budget--;
    g->stats.reflection_steps++;
    p->stepped = true;
    if (job_step(g, ctx, g->probes.data[i], p)) {
      g->stats.captures++;
      g->stats.captures_total++;
    }
  }
  due list[MAX_CAPTURES];
  int nd = 0;
  for (int i = 0; i < g->probes.count; i++) {
    cw_node n = g->probes.data[i];
    refl_probe *p = cw_node_data_t(n, probe_t);
    if (!p || p->hidden) continue; /* hidden: not aged, not due; shown again it goes on as it was */
    if (p->age < INT_MAX) p->age++;
    /* A delayed job may already be overdue when it finishes. Give the
     * remaining slots to other probes before starting its next capture. */
    if (p->stepped || (p->job && t3_pmrem_scene_job_steps_left(p->job))) continue;
    int over = 0;
    if (!p->rt[p->front] || p->size_now != probe_size(p)) over = 1 << 20;
    else if (p->requested) over = (1 << 19) + CW_MIN(p->age, (1 << 19) - 1);
    else if (p->update_mode == CW_PROBE_UPDATE_EVERY_N_FRAMES) {
      int every = (p->update_every < 1 ? 1 : p->update_every) * every_scale();
      if (p->age >= every) over = p->age - every + 1;
    }
    if (!over) continue;
    float c[3], h[3], o[3];
    probe_box(n, p, c, h, o);
    float dx = o[0] - cam.x, dy = o[1] - cam.y, dz = o[2] - cam.z;
    /* Keep only the best candidates but age and consider the entire tree. */
    due item = { n, p, over, dx * dx + dy * dy + dz * dz };
    if (nd == budget) g->stats.reflection_deferred++;
    int k = nd;
    while (k && due_cmp(&item, &list[k-1]) < 0) {
      if (k < budget) list[k] = list[k-1];
      k--;
    }
    if (k < budget) list[k] = item;
    if (nd < budget) nd++;
  }
  for (int i = 0; i < nd; i++) {
    g->stats.reflection_steps++;
    refl_probe *p = list[i].p;
    int every = (p->update_every < 1 ? 1 : p->update_every) * every_scale();
    /* a probe refreshed every few frames that has a capture to show spreads the next one over those frames (from
     * now, so it is due again as it finishes); a first capture, a new size or a request is made whole */
    if (p->update_mode == CW_PROBE_UPDATE_EVERY_N_FRAMES && every > 1 && !p->requested && p->rt[p->front] && p->size_now == probe_size(p)) {
      job_start(g, ctx, list[i].n, p, every);
      p->age = 0;
      if (job_step(g, ctx, list[i].n, p)) {
        g->stats.captures++;
        g->stats.captures_total++;
      }
      continue;
    }
    job_free(p);
    /* Consume only the request being serviced. Hooks can queue another. */
    bool requested = p->requested;
    p->requested = false;
    if (!capture(g, ctx, list[i].n, p)) {
      if (requested) p->requested = true;
      continue;
    }
    p->age = 0;
    g->stats.captures++;
    g->stats.captures_total++;
  }
}

/* ── the fill hook: two probes per draw ──────────────────────────────── */

/* an empty slot's probe texture: a slot with intensity 0 never reads it */
static t3_texture *gi_dummy_cube(gi_tree *g) {
  if (!g->dummy_cube) g->dummy_cube = t3_cube_texture_new(4, NULL);
  return g->dummy_cube;
}
t3_texture *cw__gi_dummy(gi_tree *g) {
  if (!g->dummy) {
    uint16_t px[4 * 4 * 4] = { 0 };
    g->dummy = t3_data_texture_new_typed(4, 4, px, T3_HALF_FLOAT_TYPE);
    g->dummy->mag_filter = g->dummy->min_filter = T3_LINEAR;
    g->dummy->generate_mipmaps = false;
    g->dummy->wrap_s = g->dummy->wrap_t = T3_CLAMP_TO_EDGE;
  }
  return g->dummy;
}

/* the object's world bounding sphere (geometry bounds through its matrix) */
static void world_sphere(const t3_object *o, float c[3], float *rad) {
  const t3_mat4 *m = &o->matrix_world;
  float lc[3] = { 0, 0, 0 }, lr = 0;
  if (o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH) {
    t3_geometry *geo = ((const t3_mesh *)o)->geometry;
    if (geo) {
      if (!geo->has_bounding_sphere) t3_geometry_compute_bounding_sphere(geo);
      lc[0] = geo->bounding_sphere.center.x, lc[1] = geo->bounding_sphere.center.y, lc[2] = geo->bounding_sphere.center.z;
      lr = geo->bounding_sphere.radius;
    }
  }
  float s = 0;
  for (int k = 0; k < 3; k++) {
    c[k] = m->e[k] * lc[0] + m->e[4 + k] * lc[1] + m->e[8 + k] * lc[2] + m->e[12 + k];
    const float *col = &m->e[k * 4];
    float l = col[0] * col[0] + col[1] * col[1] + col[2] * col[2];
    if (l > s) s = l;
  }
  *rad = lr * sqrtf(s);
}

typedef struct cand { refl_probe *p; float c[3], h[3], o[3]; int inside; float vol; uint64_t id; } cand;

static int cand_cmp(const cand *x, const cand *y) {
  if (x->inside != y->inside) return y->inside - x->inside;
  if (x->vol != y->vol) return x->vol < y->vol ? -1 : 1;
  return x->id < y->id ? -1 : x->id > y->id;
}

static void set_slot(t3_extension_ctx *c, gi_tree *g, char k, const cand *q) {
  char nm[8] = "giA0";
  nm[2] = k;
  /* (slots: [probe][giX0..giX3, giProbeX]) */
  static int sl[2][5];
  int *ps = sl[k == 'B'];
  float v[4] = { 0, 0, 0, 0 };
  t3_texture *tex = gi_dummy_cube(g);
  float sz[4] = { 0, 0, 4, 0 };
  if (q) {
    const refl_probe *p = q->p;
    v[0] = q->c[0], v[1] = q->c[1], v[2] = q->c[2], v[3] = p->blend_distance;
    cw_ext_uniform_at(c, &ps[nm[3] - '0'], nm, v, 4);
    nm[3] = '1';
    v[0] = q->h[0], v[1] = q->h[1], v[2] = q->h[2], v[3] = p->intensity;
    cw_ext_uniform_at(c, &ps[nm[3] - '0'], nm, v, 4);
    nm[3] = '2';
    v[0] = q->o[0], v[1] = q->o[1], v[2] = q->o[2], v[3] = (float)((p->box_projection ? 1 : 0) | (p->ambient ? 2 : 0));
    cw_ext_uniform_at(c, &ps[nm[3] - '0'], nm, v, 4);
    tex = p->rt[p->front]->texture;
    sz[2] = (float)(tex->mip_levels - 1);   /* r187 PMREMNode's _maxLod */
  } else {
    cw_ext_uniform_at(c, &ps[nm[3] - '0'], nm, v, 4);
    nm[3] = '1';
    cw_ext_uniform_at(c, &ps[nm[3] - '0'], nm, v, 4); /* intensity 0: empty */
    nm[3] = '2';
    cw_ext_uniform_at(c, &ps[nm[3] - '0'], nm, v, 4);
  }
  nm[3] = '3';
  cw_ext_uniform_at(c, &ps[nm[3] - '0'], nm, sz, 4);
  char tn[16] = "giProbeA";
  tn[7] = k;
  cw_ext_texture_at(c, &ps[4], tn, tex);
}

/* The values a draw's program gets are the two probes its sphere reaches (or none) and one bounce grid.
 * A global grid alone is set once a render for each program (its render hook); each draw's two probes are set only when they are
 * not the two the program got for its last draw in the same render, the program keeps what was set (and its textures stay
 * set for the render, the part having a render hook). The many draws of one program near one probe then cost the
 * probe choice alone. CW_TEST_GI_FILL_EVERY=1: every value set on every draw, as before (a reference) */
static bool fill_every(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_GI_FILL_EVERY"); v = e && atoi(e); }
  return v;
}
enum { FILL_MEMO = 256 };
typedef struct fill_memo {
  const void *prog;
  const t3_renderer *r;
  uint32_t stamp;
  int nb;
  const refl_probe *p[2];
  const t3_texture *tex[2];
  int grid;
} fill_memo;
static fill_memo fmemo[FILL_MEMO];
static unsigned long fill_skips; /* draws whose probe values were the program's already (cw__gi_fill_skips) */
unsigned long cw__gi_fill_skips(void) { return fill_skips; }

static const t3_texture *cand_tex(const cand *q) { return q ? q->p->rt[q->p->front]->texture : NULL; }

void cw__gi_fill(t3_extension_ctx *c, void *user) {
  gi_tree *g = user;
  const t3_object *o = t3_extension_object(c);
  cand best[2];
  int grid = g->global_grid;
  int nb = 0;
  if (o) {
    float oc[3], orad;
    world_sphere(o, oc, &orad);
    if (g->bounded_grids) grid = cw__gi_grid_at(g, oc, orad);
    for (int i = 0; i < g->probes.count; i++) {
      cw_node n = g->probes.data[i];
      refl_probe *p = cw_node_data_t(n, probe_t);
      if (!p || p->hidden || !p->rt[p->front] || p->intensity <= 0) continue;
      cand q = { .p = p, .id = n.id };
      probe_box(n, p, q.c, q.h, q.o);
      /* the sphere reaches the box */
      float d2 = 0;
      int inside = 1;
      for (int k = 0; k < 3; k++) {
        float d = fabsf(oc[k] - q.c[k]) - q.h[k];
        if (d > 0) d2 += d * d, inside = 0;
      }
      if (d2 > orad * orad) continue;
      q.inside = inside;
      q.vol = q.h[0] * q.h[1] * q.h[2];
      if (nb < 2) best[nb++] = q;
      else if (cand_cmp(&q, &best[1]) < 0) best[1] = q;
      if (nb == 2 && cand_cmp(&best[1], &best[0]) < 0) {
        cand t = best[0];
        best[0] = best[1], best[1] = t;
      }
    }
  }
  if (nb > g->bound_max) g->bound_max = nb;
  const cand *qa = nb > 0 ? &best[0] : NULL, *qb = nb > 1 ? &best[1] : NULL;
  if (fill_every()) {
    set_slot(c, g, 'A', qa);
    set_slot(c, g, 'B', qb);
    cw__gi_fill_grid(c, g, grid);
    return;
  }
  /* (what a probe's slot holds is the probe's box, blend, intensity, flags and texture: none of them changes during a
   * render, but its texture is compared too) */
  const void *prog = t3_extension_program(c);
  const t3_renderer *r = t3_extension_renderer(c);
  uint32_t stamp = t3_extension_render_stamp(c);
  fill_memo *m = &fmemo[((uintptr_t)prog >> 4 ^ (uintptr_t)prog >> 12) & (FILL_MEMO - 1)];
  const refl_probe *pa = qa ? qa->p : NULL, *pb = qb ? qb->p : NULL;
  const t3_texture *ta = cand_tex(qa), *tb = cand_tex(qb);
  if (m->prog == prog && m->r == r && m->stamp == stamp && m->grid == grid && m->nb == nb && m->p[0] == pa && m->p[1] == pb && m->tex[0] == ta && m->tex[1] == tb) {
    fill_skips++;
    return;
  }
  set_slot(c, g, 'A', qa);
  set_slot(c, g, 'B', qb);
  if (g->bounded_grids) cw__gi_fill_grid(c, g, grid);
  *m = (fill_memo){ prog, r, stamp, nb, { pa, pb }, { ta, tb }, grid };
}
/* With bounded grids the draw hook chooses the atlas per receiver. */
static void gi_fill_render(t3_extension_ctx *c, void *user) {
  gi_tree *g = user;
  /* (a program's first draw of the render sets its probes: its last render's are not this one's) */
  const void *prog = t3_extension_program(c);
  fill_memo *m = &fmemo[((uintptr_t)prog >> 4 ^ (uintptr_t)prog >> 12) & (FILL_MEMO - 1)];
  if (m->prog == prog) m->prog = NULL;
  if (!g->bounded_grids) cw__gi_fill_grid(c, g, g->global_grid);
}
void cw__gi_hooks(t3_renderer *r, gi_tree *g) {
  cw_shading_part(r, "gi", cw__gi_fill, g);
  cw__shading_part_render(r, "gi", gi_fill_render, g);
}

/* the G-buffer program's only value (ssr.c) */
void cw__gi_fill_gbuf(t3_extension_ctx *c, void *user) {
  gi_tree *g = user;
  float m[4] = { (float)g->mode, 0, 0, 0 };
  if (g->mode == 4) m[3] = 1.0f / 255.0f; /* one blue byte per fragment */
  else if (g->mode == 3 || g->mode == 5) {
    const t3_object *obj = t3_extension_object(c);
    const t3_material *mat = t3_extension_material(c);
    uint32_t id = g->mode == 5 ? (mat ? mat->id : 0) : (obj ? obj->id : 0);
    m[0] = 3; /* Both diagnostics use the same lossless RGB path. */
    if (!id || id > 0xffffffu) g->id_overflow = true;
    else {
      /* Odd multiplier spreads adjacent ids over RGB. Inverse mod 2^24
       * is 0x8b2f51. Keep black reserved for the cleared target. */
      uint32_t key = id * 0x3779b1u;
      for (int i = 0; i < 3; i++) m[i+1] = (float)((key >> (8*i)) & 255u) / 255.0f;
    }
  }
  cw_ext_uniform(c, "giMode", m, 4);
}

/* ── the node ───────────────────────────────────────────────────────── */

cw_node cw_reflection_probes_place(const cw_reflection_layout *l) {
  cw_node none = { 0 };
  if (!l || l->max_probes < 1 || l->max_probes > 4096 || !isfinite(l->spacing) || l->spacing <= 0 ||
      !isfinite(l->blend_distance) || l->blend_distance < 0) return none;
  float span[] = { l->size.x, l->size.y, l->size.z };
  float mid[] = { l->center.x, l->center.y, l->center.z };
  int count[] = { 1, 1, 1 }, total = 1;
  for (int a = 0; a < 3; a++)
    if (!(span[a] > 0) || !isfinite(fabsf(mid[a]) + span[a] + 2 * l->blend_distance)) return none;
  for (;;) {
    int axis = -1;
    float longest = l->spacing;
    for (int a = 0; a < 3; a++) {
      float width = span[a] / count[a];
      if (width > longest && total + total / count[a] <= l->max_probes) {
        longest = width;
        axis = a;
      }
    }
    if (axis < 0) break;
    total += total / count[axis];
    count[axis]++;
  }
  cw_node group = cw_node_new("Node3D", "Reflections");
  if (!group.id) return none;
  float width[3];
  for (int a = 0; a < 3; a++) width[a] = span[a] / count[a];
  for (int i = 0; i < total; i++) {
    float c[3], off[3] = { 0 };
    int index = i;
    for (int a = 0; a < 3; a++) {
      c[a] = mid[a] + ((index % count[a]) - 0.5f * (count[a] - 1)) * width[a];
      index /= count[a];
    }
    if (l->accept) {
      int j;
      for (j = 0; j < 7; j++) {
        if (j) off[(j-1)/2] = (j % 2 ? 0.25f : -0.25f) * width[(j-1)/2];
        if (l->accept((t3_vec3){ c[0]+off[0], c[1]+off[1], c[2]+off[2] }, l->user)) break;
        if (j) off[(j-1)/2] = 0;
      }
      if (j == 7) continue;
    }
    char name[32];
    snprintf(name, sizeof name, "Probe%d", i);
    cw_node n = cw_node_new("ReflectionProbe3D", name);
    if (!n.id) { cw_node_free(group); return none; }
    refl_probe *p = cw_node_data_t(n, probe_t);
    float pad = 2 * l->blend_distance;
    p->size = (t3_vec3){ width[0]+pad, width[1]+pad, width[2]+pad };
    p->origin_offset = (t3_vec3){ off[0], off[1], off[2] };
    p->box_projection = true;
    p->blend_distance = l->blend_distance;
    cw_node3d_set_position(n, (t3_vec3){ c[0], c[1], c[2] });
    cw_node_add_child(group, n);
  }
  return group;
}

void cw_gi_set_reflection_budget(cw_tree *tree, int limit) {
  if (tree) cw__gi_tree(tree)->reflection_budget = limit > 0 ? limit : 0;
}

int cw_reflection_probes_invalidate(cw_tree *tree, t3_vec3 lower, t3_vec3 upper) {
  gi_tree *g = tree ? cw_tree_slot(tree, "gi") : NULL;
  return g ? cw__gi_invalidate_reflections(g, lower, upper) : 0;
}

int cw__gi_invalidate_reflections(gi_tree *g, t3_vec3 lower, t3_vec3 upper) {
  float lo[] = { lower.x, lower.y, lower.z }, hi[] = { upper.x, upper.y, upper.z };
  for (int k = 0; k < 3; k++)
    if (!isfinite(lo[k]) || !isfinite(hi[k]) || lo[k] > hi[k]) return 0;
  int queued = 0;
  for (int i = 0; i < g->probes.count; i++) {
    cw_node n = g->probes.data[i];
    refl_probe *p = cw_node_data_t(n, probe_t);
    if (!p || p->requested) continue;
    float c[3], h[3], o[3];
    probe_box(n, p, c, h, o);
    int k;
    for (k = 0; k < 3; k++)
      if (c[k] + h[k] < lo[k] || c[k] - h[k] > hi[k]) break;
    if (k == 3) { p->requested = true; queued++; }
  }
  return queued;
}

void cw_reflection_probe_update(cw_node probe) {
  refl_probe *p = cw_node_data_t(probe, probe_t);
  if (p) p->requested = true;
}

void cw_reflection_probe_set_capture_hook(cw_node probe, cw_probe_capture_fn fn, void *user) {
  refl_probe *p = cw_node_data_t(probe, probe_t);
  if (p) p->hook = fn, p->hook_user = user;
}

int cw_gi_pending(cw_tree *t) {
  gi_tree *g = t ? cw_tree_slot(t, "gi") : NULL;
  if (!g) return 0;
  int n = 0;
  for (int i = 0; i < g->probes.count; i++) {
    refl_probe *p = cw_node_data_t(g->probes.data[i], probe_t);
    if (!p || p->hidden) continue;
    if (!p->rt[p->front] || p->size_now != probe_size(p) || p->requested) n++;
    else if (p->job && t3_pmrem_scene_job_steps_left(p->job) && p->update_mode != CW_PROBE_UPDATE_EVERY_N_FRAMES) n++;
  }
  return n + cw__gi_grids_pending(g);
}

static bool m_update(cw_node self, const cw_value *args, int argc, cw_value *ret, void *user) {
  (void)args, (void)argc, (void)ret, (void)user;
  cw_reflection_probe_update(self);
  return true;
}

static void probe_init(cw_node n, void *data) {
  (void)n;
  refl_probe *p = data;
  p->size = (t3_vec3){ 10, 10, 10 };
  p->blend_distance = 1;
  p->intensity = 1;
  p->ambient = true;
  p->resolution = 128;
  p->update_every = 1;
  p->near = 0.1f;
  p->far = 100;
  p->cull_mask = -1;
  p->job_pieces = 1;
}

static void probe_free_targets(refl_probe *p) {
  job_free(p);
  for (int k = 0; k < 2; k++)
    if (p->rt[k]) t3_release(p->rt[k]), p->rt[k] = NULL;
}

static void probe_enter(cw_node n, void *data) {
  (void)data;
  cw_tree *t = cw_node_tree(n);
  gi_tree *g = cw__gi_tree(t);
  cw_array_push(&g->probes, n);
  (void)t;
}

static void probe_exit(cw_node n, void *data) {
  refl_probe *p = data;
  cw_tree *t = cw_node_tree(n);
  gi_tree *g = t ? cw_tree_slot(t, "gi") : NULL;
  if (g)
    for (int i = 0; i < g->probes.count; i++)
      if (g->probes.data[i].id == n.id) {
        memmove(&g->probes.data[i], &g->probes.data[i + 1], sizeof g->probes.data[0] * (size_t)(g->probes.count - i - 1));
        g->probes.count--;
        break;
      }
  if (g) cw__gi_untag_if_idle(g);
  probe_free_targets(p);
  p->size_now = 0;
}

static void probe_destroy(cw_node n, void *data) {
  (void)n;
  probe_free_targets(data);
}

static void ro_captures(cw_node n, void *d, cw_value *o) { (void)n; *o = cw_val_int(((refl_probe *)d)->captures); }

static const cw_prop probe_props[] = {
  CW_PROP_FIELD(refl_probe, size, CW_T_VEC3, CW_PROP_DEFAULT, "The box the probe affects (world units, axis aligned; the node's scale applies)."),
  CW_PROP_FIELD(refl_probe, origin_offset, CW_T_VEC3, CW_PROP_DEFAULT, "Where the capture is taken, from the box centre."),
  CW_PROP_FIELD(refl_probe, box_projection, CW_T_BOOL, CW_PROP_DEFAULT,
                "Trace reflections to the box's faces (rooms, corridors) instead of at infinity (outdoors)."),
  CW_PROP_FIELD_RANGE(refl_probe, blend_distance, CW_T_FLOAT, 0, 1000, "Distance inside the box over which the probe fades out at its faces."),
  CW_PROP_FIELD_RANGE(refl_probe, intensity, CW_T_FLOAT, 0, 100, "Multiplier of what the probe reflects."),
  CW_PROP_FIELD(refl_probe, ambient, CW_T_BOOL, CW_PROP_DEFAULT, "The probe also gives the diffuse ambient light, in place of the sky's."),
  CW_PROP_FIELD_RANGE(refl_probe, resolution, CW_T_INT, 16, 1024, "Capture face size in pixels (a power of two; the quality preset scales it)."),
  { .name = "update_mode", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(refl_probe, update_mode), .size = sizeof(int),
    .enum_names = update_names, .doc = "ONCE (first frame), ON_DEMAND (the update method) or EVERY_N_FRAMES (update_every)." },
  CW_PROP_FIELD_RANGE(refl_probe, update_every, CW_T_INT, 1, 100000, "EVERY_N_FRAMES: frames between captures (the quality preset scales it)."),
  CW_PROP_FIELD_RANGE(refl_probe, near, CW_T_FLOAT, 0.001, 1000, "Capture near clip."),
  CW_PROP_FIELD_RANGE(refl_probe, far, CW_T_FLOAT, 0.01, 100000, "Capture far clip."),
  CW_PROP_FIELD(refl_probe, cull_mask, CW_T_INT, CW_PROP_DEFAULT, "Layers the capture sees (three.c object layers; -1 = all)."),
  { .name = "filter", .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = offsetof(refl_probe, filter), .size = sizeof(int),
    .enum_names = filter_names,
    .doc = "How the capture's blurred levels are made: GGX (three.js r187's), FAST (about a seventh of GGX's work, nearly the same picture) or MIRROR (cheapest, for near-mirror surfaces)." },
  CW_PROP_FIELD(refl_probe, spread_filter, CW_T_BOOL, CW_PROP_DEFAULT,
                "EVERY_N_FRAMES spread captures: the faces in the first frame and the filter split over every frame (no frame carries the whole filter)."),
  CW_PROP_ACCESSOR("captures", CW_T_INT, CW_PROP_EDITOR | CW_PROP_READONLY, ro_captures, NULL, "Captures made so far."),
  CW_PROP_END,
};

static cw_node_type probe_type = {
  .name = "ReflectionProbe3D", .parent = "Node3D", .data_size = sizeof(refl_probe), .props = probe_props,
  .doc = "Reflections of the real surroundings inside a box: a live PMREM capture, box projected and blended (gi.h).",
  .init = probe_init, .enter_tree = probe_enter, .exit_tree = probe_exit, .destroy = probe_destroy,
};

void cw__register_reflection_probe(void) {
  cw_node_type_register(&probe_type);
  probe_t = &probe_type;
  cw_node_type_add_method("ReflectionProbe3D", "update", NULL, m_update, NULL, "Capture again at the next opportunity.");
}

/* the "gi" pass (every pipeline has it; it runs for a tree with a probe, a
 * grid or SSR) */
/* CW_TEST_GI_MRT_STALE=1 (gate gi-mrt-off's control): the pass stops at once when SSR and SSGI go off, as before
 * v0.102.2, leaving the scene pass writing the G-buffer that nothing reads from then on */
static bool mrt_stale_test(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_GI_MRT_STALE"); v = e && atoi(e); }
  return v;
}

unsigned cw__gi_material_view(const cw_pass_ctx *ctx) {
  const gi_tree *g = cw_tree_slot(ctx->tree, "gi");
  if (!g || !ctx->scene3d || !ctx->renderer) return 0;
  int k = cw__gi_view(ctx).k;
  if (cw__diagnostic_mask(ctx->settings->debug_view))
    return g->object_id_ok[k] ? g->object_id[k].tex : 0;
  if (ctx->settings->debug_view == CW_VIEW_DIFFUSE) return g->albedo_ok[k] ? g->albedo[k].tex : 0;
  return g->gbuf_ok[k] ? g->gbuf[k].tex : 0;
}

static bool gi_active(const cw_pass_ctx *ctx, void *user) {
  (void)user;
  if (cw__material_view(ctx->settings->debug_view)) return true;
  if (ctx->settings->ssr || ctx->settings->ssgi) return true;
  const gi_tree *g = cw_tree_slot(ctx->tree, "gi");
  if (!g) return false;
  if (g->probes.count || g->grids.count) return true;
  /* SSR and SSGI just went off while the scene pass writes their G-buffer (mrt_n, set by this pass's run): one more
   * run takes the attachments and the G-buffer parts off. Without it the scene pass kept writing the G-buffer every
   * frame for the rest of the run with nothing reading it (Beat Sync turns SSR on and off with its styles) */
  return g->mrt_n && !mrt_stale_test();
}

/* Probe captures need the whole world before camera culling. Debug
 * surfaces need this camera's selected geometry after visibility (2000).
 * Otherwise a level change reaches the ID mask one frame after color. */
static bool diagnostics_active(const cw_pass_ctx *ctx, void *user) {
  (void)user;
  return cw__material_view(ctx->settings->debug_view) && ctx->scene3d && ctx->renderer && ctx->camera;
}

static void diagnostics_exec(cw_pass_ctx *ctx, void *user) {
  (void)user;
  gi_tree *g = cw_tree_slot(ctx->tree, "gi");
  if (!g) return;
  gi_view v = cw__gi_view(ctx);
  cw_debug_view debug = ctx->settings->debug_view;
  bool mask = cw__diagnostic_mask(debug);
  g->tagged_now = true;
  if (!mask || ctx->settings->ssr || ctx->settings->ssgi) {
    g->gbuf_ok[v.k] = cw__gi_gbuffer(ctx, g, &v, 1, !mask || ctx->settings->ssgi);
    g->albedo_ok[v.k] = (ctx->settings->ssgi || debug == CW_VIEW_DIFFUSE) && g->gbuf_ok[v.k] && cw__gi_gbuffer(ctx, g, &v, 2, true);
  }
  if (mask) {
    int mode = debug == CW_VIEW_OVERDRAW ? 4 : debug == CW_VIEW_MATERIAL_ID ? 5 : 3;
    g->id_overflow = false;
    g->object_id_ok[v.k] = cw__gi_gbuffer(ctx, g, &v, mode, true) && !g->id_overflow;
  }
  g->tagged_now = false;
  if (!cw__render3d_shadows_kept(ctx->tree)) t3_renderer_shadow_needs_update(ctx->renderer);
}

void cw__gi_add_shadow_pass(cw_pipeline *p) {
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "diagnostics", .phase = CW_PHASE_SHADOW, .order = 2010,
                                           .active = diagnostics_active, .execute = diagnostics_exec, .webgpu = true,
                                           .views = CW_PASS_VIEWS_EACH });
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "gi", .phase = CW_PHASE_SHADOW, .order = 150,
                                           .writes = CW_RES_SHADOW, .active = gi_active, .execute = probes_exec, .webgpu = true,
                                           /* a split screen in one pass: the probes and the grid once (the first view's
                                            * run, as a frame drawn view by view does), each view's G-buffer in its own */
                                           .views = CW_PASS_VIEWS_EACH });
}

void cw__register_gi_types(void);
void cw__register_gi_types(void) {
  cw__register_reflection_probe();
  cw__register_probe_grid();
}
