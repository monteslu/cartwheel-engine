/* Render pipeline internals shared by pipeline.c (graph, pool, timing) and
 * pipeline_post.c (the built-in passes). */
#ifndef CW_PIPELINE_INTERNAL_H
#define CW_PIPELINE_INTERNAL_H

#include "cartwheel/core.h"
#include "cartwheel/gpu.h"
#include "cartwheel/gl.h"
#include "cartwheel/pipeline.h"
#include "resolution_timer.h"

static inline bool cw__diagnostic_mask(cw_debug_view v) {
  return v == CW_VIEW_OBJECT_ID || v == CW_VIEW_MATERIAL_ID || v == CW_VIEW_OVERDRAW;
}
static inline bool cw__material_view(cw_debug_view v) {
  return (v >= CW_VIEW_ROUGHNESS && v <= CW_VIEW_DIFFUSE) || cw__diagnostic_mask(v);
}

/* program states no table had (src/render/programs.c) */
extern int32_t cw__missing_programs;
/* pass programs compiled and WebGPU pass pipelines made so far (cw_pipeline_pass_builds) */
extern int32_t cw__pass_builds;
/* A warm-up slice is rendering (src/scene/runner.c): only part of the scene is shown, so what the gi pass would capture
 * (the probe grid's bake, reflection probes) would keep a partial scene's light for good: it waits for a full render. */
extern bool cw__warm_partial;
/* Initial loading slice with every collected mesh hidden. Delay procedural
 * water meshes until the runner starts revealing scene objects. */
extern bool cw__warm_empty;
/* the app's scene exposure in any form (cw_pipeline_set_scene_exposure, its texture, the roll-off), and the GPU parts of it */
#define CW__SE_GPU(p) ((p)->se_tex != NULL || (p)->se_max > (p)->se_knee)
#define CW__SE_ANY(p) ((p)->se_on || CW__SE_GPU(p))
/* the local highlight compression (cw_pipeline_set_scene_highlight_compression) */
#define CW__HC_ON(p) ((p)->hc_pivot > 0 && (p)->hc_ratio < 1)
/* CW_TEST_PARTIAL_HOLD=probe|both: probe captures do not wait for shadow maps of the whole scene (src/render/pipeline.c) */
bool cw__partial_hold_probe_off(void);
const char *cw__programs_fix_command(void);
/* an extension hook setting a value one variant of its part lacks on purpose: on around those sets, the pipeline's
 * report of values a program lacks (a table older than its extension) leaves them out */
extern bool cw__ext_miss_quiet;
/* the shading parts put on the materials as three.c draws them (src/render/material_hook.c): lighting (kind
 * CW__MH_LIGHTING) and gi (CW__MH_GI) bind themselves to a renderer (who NULL: unbound); true when the hook is on (they
 * then skip their walks of the scene's meshes each frame). A pass that swaps materials' extensions for a draw of its
 * own holds it around the draw. */
enum { CW__MH_LIGHTING = 0, CW__MH_GI = 1 };
bool cw__material_hook_bind(t3_renderer *r, int kind, void *who);
void cw__material_hook_forget(t3_renderer *r);
void cw__material_hook_hold(bool on);
unsigned long cw__material_hook_calls(void);
/* an extension hook setting values only a program with a direct light has (a part whose terms all run in the lighting
 * model's direct(): skinshade, src/render/extensions/skinshade.mjs): on around those sets, a program without one (a
 * scene with no sun, lit by its hemisphere light) is left out of that report */
extern bool cw__ext_miss_direct_only;
bool cw__state_has_direct_light(const char *state);
const char *cw__app_target_name(void); /* the app's target (its generated <app>_programs.c), src/render/programs.c */

#define CW__QUERY_RING 64 /* a pass's queries in flight: up to four views a frame, many frames deep (a run flat out queues a lot) */

/* GPU pass timers (GL timer queries, WebGPU timestamps) are issued and polled
 * only when someone reads them: CW_GPU_TIMERS=1, or after the debug channel's
 * "pipeline" command. Natively every availability check is a full driver sync
 * (Mesa's glthread), which cost a frame 1-3 ms of main-thread CPU when the
 * timers ran unconditionally. pipeline.c. */
bool cw__gpu_timing_wanted(void);
void cw__gpu_timing_request(void); /* turn them on (Auto quality measures the GPU: quality.c) */

typedef struct pass_rec {
  cw_pass_desc d;
  const char *name; /* interned */
  int seq;          /* registration order (stable sort key) */
  bool enabled;     /* user switch */
  bool active;      /* this frame */
  bool wgpu_warned; /* skipped on WebGPU (no webgpu flag): logged once */
  bool warm_only;   /* this run: off, but on under the post prewarm settings (cw_post_prewarm): run once, its picture kept out */
  /* timing */
  unsigned q[CW__QUERY_RING];
  bool q_busy[CW__QUERY_RING];
  uint64_t q_frame[CW__QUERY_RING]; /* the frame each query timed */
  uint64_t q_eframe[CW__QUERY_RING]; /* the same as the engine's frame index (cw_frame_index, for the profiler) */
  const char *q_pname[CW__QUERY_RING]; /* the profiler's name for the run (split screen: "ssao@v1") */
  bool q_init;
  /* a frame's GPU time summed over its runs (splitscreen times a pass once
   * per view): the frame being summed, and the sum so far */
  uint64_t acc_frame;
  uint64_t missed[8]; /* frame + 1 of recent frames with a run left untimed (never published) */
  float acc_ms;
  bool acc_on;
  float frame_cpu; /* this frame's CPU ms, every run */
  cw_pass_stat stat;
} pass_rec;

typedef struct pool_rt {
  cw_rt rt;
  bool depth;
  bool used;
  bool keep; /* made for a post prewarm's pass: kept while the pipeline has post prewarm settings, as the chain will
              * need it once that pass is on (an idle target is freed otherwise; making one again cost 3 ms of CPU on GL) */
  uint64_t last_frame;
} pool_rt;

typedef struct persist_rt {
  const char *key; /* interned */
  cw_rt rt;
  bool depth;
} persist_rt;

/* one-pass split screen: the view whose pass runs now (-1: none; src/render/pipeline.c array_view) */
extern int cw__array_view_now;

struct cw_pipeline {
  cw_tree *tree;
  CW_ARRAY(pass_rec *) passes;
  CW_ARRAY(pass_rec *) steps; /* GPU work between passes (the views' layout, MSAA resolves, depth copies): timed, never run as passes */
  bool order_dirty;
  int next_seq;
  cw_post_settings s;
  char *missing_states;    /* the states three.c's generated table lacked last frame */
  CW_ARRAY(pool_rt *) pool;
  uint64_t target_budget, target_peak, target_reclaimed;
  int target_evictions;
  uint64_t msaa_last;
  CW_ARRAY(persist_rt *) persist;
  /* the scene's MSAA target (renderbuffers, resolved into the scene rt) */
  unsigned msaa_fbo, msaa_color, msaa_depth;
  int scene_samples;       /* actual colour samples of the last scene draw, including format and device fallbacks */
  int msaa_w, msaa_h, msaa_samples;
  int msaa_gl_samples;     /* GL_SAMPLES of msaa_fbo as the host made it (read once, when it is made) */
  cw_rt_format msaa_format;
  int msaa_failed; /* format + 1 the host could not multisample */
  cw_rt msaa_rt;   /* WebGPU: the 4x MSAA attachments (resolve into the scene) */
  /* WebGPU, this run: the scene pass leaves its multisampled colour unresolved because the viewmodel pass draws
   * into it next and resolves at its end (one resolve of the scene colour, not two) */
  bool msaa_keep;
  /* this run: a later opaque pass (the viewmodel) loads the scene's samples again, so the scene pass stores them
   * even when it resolves too (CW_TEST_WGPU_RESOLVE_TWICE=1) */
  bool msaa_reload;
  int32_t msaa_resolves, msaa_resolves_frame; /* the scene colour's resolves this frame (all views), and last frame's (cw.msaa_resolves) */
  cw_rt screen;              /* the default framebuffer as a target */
  const cw_rt *output_user;  /* cw_pipeline_set_output */
  void (*app_render)(void *user, double alpha);
  void *app_user;
  uint64_t frame;
  void (*view_hook)(int view, void *user); /* cw_pipeline_set_view_hook */
  void *view_hook_user;
  int run; /* render runs so far this frame (splitscreen: one per view, then the overlays) */
  float views_cpu_ms; /* splitscreen: the views' 3D CPU this frame (cw_render3d_stats.cpu_ms) */
  t3_mat4 prev_view_proj;
  bool have_prev;
  int prev_w, prev_h;
  /* splitscreen: each view's own previous view-projection (motion vectors and
   * reprojection follow that view's camera, not the view drawn before it) */
  struct cw__view_prev { t3_mat4 vp; bool have; int w, h; } view_prev[CW_MAX_VIEWS];
  bool velocity_wanted, depth_copy_wanted, prepass_ran;
  /* this run's "transparents" pass draws the transparent queue after the fog (environment_internal.h): the scene
   * pass draws the opaque queue only */
  bool defer_trans;
  /* the scene pass leaves the transparent queue to Water3D's water_screen pass (OPAQUE 5), which draws it over the water it
   * draws after the scene (no fog "transparents" pass this frame) */
  bool trans_by_water;
  bool drew3d; /* the scene pass ran this frame (the canvas pass clears when not) */
  /* the shadow guard (src/render/pipeline.c shadow_guard): while the maps as last drawn hold part of the scene (a warm-up
   * slice drew them) the frame's renders draw them whatever hold was set, and the hold the frame found is put back after
   * it; sh_frame is the frame it last ran in */
  bool sh_guarded, sh_saved;
  uint64_t sh_frame;
  /* stats for cw_pipeline_pass_stats, in run order */
  CW_ARRAY(cw_pass_stat) stats;
  cw_res_queue resolution_times;
  float gpu_total_ms;
  bool gpu_updated, gpu_unread; /* new timer results, then a fresh total for dynamic resolution */
  /* the jittered inverse view-projection, for the velocity pass */
  t3_mat4 inv_view_proj_jittered, inv_proj_jittered;
  unsigned bound_fbo; /* the FBO the current pass was handed */
  unsigned bound_depth_tex, bound_depth_rb; /* GL: its depth (a texture, or the multisampled scene's renderbuffer), 0 for none */
  int taa_output_w, taa_output_h, taa_source_w, taa_source_h;
  uint64_t taa_next;
  bool taa_reset;     /* drop the TAA history next frame */
  /* the last frame's velocity target (the velocity pass alternates two), NULL when there is none: TAA tells
   * a surface the history saw move away (disocclusion) from one it follows */
  const cw_rt *velocity_prev;
  uint64_t velocity_frame;
  /* automatic exposure (pipeline_post.c): the state the tonemap pass reads this run (0: none), the frame each view's
   * state was last moved on, and cw_pipeline_exposure_reset */
  unsigned auto_exposure_tex;
  uint64_t auto_exposure_seen[CW_MAX_VIEWS];
  bool auto_exposure_reset;
  cw_view views[CW_MAX_VIEWS]; /* cw_pipeline_set_views (nviews >= 2: splitscreen) */
  int nviews;
  int view_i;               /* splitscreen: the view being drawn (-1: none); an extra view (below) draws as a later one */
  /* extra views (cartwheel/subviewport.h): cameras drawn into targets of their own after the frame's views, as
   * later splitscreen views are (the frame's shadow maps and world work are reused). Queued each frame. */
  struct cw__extra_view { cw_node camera; const cw_rt *rt; int slot; void (*done)(void *user, float cpu_ms); void *user; } extra[16];
  int nextra;
  const char *rt_scope;     /* an extra view's run: its persistent targets are its own (the key gets this suffix) */
  const cw_rt *view_pic;    /* a shared post chain's view: its scene target is its picture (no copy) */
  bool views_shared_post; /* cw_pipeline_set_views_shared_post */
  bool view_post_split;   /* this frame: the views run the depth-reading post passes, the overlay run the rest */
  /* split screen in one pass (cw_pipeline_set_views_array) */
  bool views_array, arr_used;
  bool views_submit; /* WebGPU: each view of a one-pass run submitted as it is drawn (arr_part; "pipeline views_submit 0|1") */
  const char *arr_why;      /* the first active pass that could not (interned), last frame */
  t3_array_camera *arr_cam;
  t3_camera *arr_cams[CW_MAX_VIEWS];
  cw_node arr_nodes[CW_MAX_VIEWS];
  int arr_rect[CW_MAX_VIEWS][4]; /* pixels from the bottom left */
  int arr_n;
  /* WebGPU, one-pass split screen: the views' shadow-phase passes and scene drawn view by view in the one target, each
   * view's scene submitted as it is recorded (the GPU starts on view 0 while the CPU prepares view 1): the view being
   * drawn so plus one (0: not so), the array camera of that one view, and each view's viewport as the array camera has it */
  int arr_part;
  t3_array_camera *arr_cam1;
  int arr_vp[CW_MAX_VIEWS][4];
  const char *arr_refused;  /* set by a RUN_ARRAY run that found such a pass (nothing drawn) */
  const cw_rt *post_src;  /* the overlay run's input: the views laid out (shared post) */
  struct cw__ssr_prev {
    t3_mat4 vp;
    uint64_t next;
    uint32_t camera;
    int w, h, count;
    bool motion;
    float jitter[2];
  } ssr_prev[CW_MAX_VIEWS];
  const cw_rt *taa_opaque;
  uint64_t taa_mask_next;
  t3_mat4 taa_depth_view;
  uint64_t taa_depth_next;
  int taa_frames;     /* frames accumulated in the TAA history */
  /* post fusion this frame, GL and WebGPU (pipeline.c decides,
   * pipeline_post.c draws): the height fog inside the SSAO composite (not
   * under TAA), bloom's composite and the LUT grade inside the tonemap pass,
   * the lens effects inside the anti-aliasing pass (SMAA's blend, FXAA) or, with no
   * anti-aliasing, inside the tonemap pass; each fused step rounds its value
   * as the target the separate pass wrote would (RGBA16F, RGBA8), so the
   * picture is the same with up to five full-screen passes fewer */
  bool fuse_fog, fuse_bloom, fuse_grade, fuse_lens, fuse_lens_tm, fuse_distort;
  bool fuse_aa_tm;  /* FXAA inside the tonemap pass (effects detail Very Low) */
  bool fuse_fog_tm; /* the height fog inside the tonemap pass (effects detail Very Low) */
  /* SSAO's occlusion applied inside the TAA pass: the SSAO pass draws its half-size occlusion and leaves the colour as
   * it was; the TAA pass filters the occlusion at its pixel as the composite did (4x4, by distance and depth) and
   * scales every colour it reads by that one factor (one full-frame read and write of the colour and a read of the
   * depth fewer). ao_half: this run's occlusion, set by the SSAO pass and taken by the TAA pass; ao_k: its intensity */
  bool fuse_ao_taa;
  /* SSAO's occlusion applied inside the SSR composite (no TAA): the SSAO pass leaves the colour as it came, the SSR
   * trace reads that colour (the scene pass's, as r187's SSR and GTAO nodes both read it) and the composite takes
   * colour times the occlusion, filtered at its pixel as the SSAO composite did, plus the reflection: one full-frame
   * read and write of the colour fewer. The SSR pass takes ao_half; when it draws no composite it runs the SSAO
   * composite itself (cw__ssao_composite) */
  bool fuse_ao_ssr;
  const cw_rt *ao_half;
  const cw_rt *ssr_visibility; /* this run's receiver AO, independent of composite fusion */
  float ao_k;
  /* the app's scene grade (cw_pipeline_set_scene_grade): its GLSL and WGSL functions, the generation (bumped by each
   * set, so the tonemap programs that carry it are built again) and its two vec4 parameters */
  char *sg_glsl, *sg_wgsl;
  uint32_t sg_gen;
  float sg_params[8];
  /* the app's scene exposure (cw_pipeline_set_scene_exposure): an rgb scale before bloom; se_on when set */
  bool se_on;
  float se[3];
  /* cw_pipeline_set_scene_exposure_texture (se_tex NULL: none; se_decode a cw_exposure_texel) and the highlight roll-off
   * (cw_pipeline_set_scene_highlight_rolloff: on while se_max > se_knee) */
  const cw_rt *se_tex;
  int se_decode;
  float se_knee, se_max;
  /* cw_pipeline_set_scene_highlight_compression (on while CW__HC_ON): its values, and the half-size log brightest channel this
   * frame's bloom first level (in its alpha, hc_ch 3) or "highlight_base" pass (hc_ch 0) wrote for the tonemap pass
   * (hc_base_frame: the frame it was written; hc_keep: bloom's level, which the tonemap pass releases) */
  float hc_pivot, hc_ratio, hc_edge, hc_sat, hc_detail; /* (hc_detail: 0 or 1 is 1) */
  const cw_rt *hc_base, *hc_keep;
  uint64_t hc_base_frame;
  int hc_ch;
  const cw_rt *bloom_glow;   /* fuse_bloom: bloom's glow, released by the tonemap pass */
  float bloom_texel[2], bloom_norm;
  /* backdrops (src/render/backdrop.c, cartwheel/backdrop.h): bd_frame renders this frame's pictures at the start of
   * cw_pipeline_render (set while the tree has Backdrop nodes); bd the pictures in draw order, bd_bg_weight the share
   * of the tree's own background left under them; bd_drawn: this run's "backdrop" pass drew them, so the scene pass
   * keeps the colour and draws no background */
  void (*bd_frame)(cw_tree *t, cw_pipeline *p, int w, int h, double alpha);
  struct cw__backdrop_pic { unsigned tex; float opacity, scale; bool warm; } bd[8]; /* (warm: a prewarm's picture, at opacity 0) */
  int bd_n;
  float bd_bg_weight;
  bool bd_drawn;
  t3_scene *world_held; /* the run updated this scene's world matrices once and turned its auto_update off (render_run puts it back) */
  int bd_w, bd_h; /* the frame's size, which the pictures have */
  /* the backdrops whose worlds light the tree (backdrop.h environment): the backdrop, its world and camera, its picture
   * in bd[]; then (the "backdrop_env" pass, which captures them) its last whole capture (six faces of size x size, as
   * cube faces; NULL before the first) and whether it finished this frame */
  struct cw__backdrop_env { void *bd; cw_tree *world; cw_node camera; int pic; const cw_rt *faces; int size; bool fresh; } bd_env[8];
  int bd_env_n;
  /* the prewarms of the backdrops that light the tree: a first capture each, made by the "backdrop_env" pass with
   * nothing of it reaching the scene's environment (bd_env_warm[].pic unused) */
  struct cw__backdrop_env bd_env_warm[8];
  int bd_env_warm_n;
  /* the screen-space reflections' view of the backdrops (cw_post_settings.ssr_backdrop): the pictures blended at half
   * size, made this frame when bd_ssr_frame is the frame */
  const cw_rt *bd_ssr;
  uint64_t bd_ssr_frame;
  /* this pipeline is drawing a backdrop's picture (cw__pipeline_render_backdrop): the passes up to the colour-only
   * post chain, the picture left in bd_pic */
  bool backdrop_run;
  const cw_rt *bd_pic;
  /* this run's scene target and the one its opaque passes draw into (the multisampled one with MSAA); NULL off screen */
  const cw_rt *scene_rt, *scene_draw_rt;
  cw_rt warm_c, warm_m; /* cw__scene_warm_draw's small targets: the scene target's format, and its multisampled one */
  /* the post prewarm (cw_post_prewarm): the settings a game turns on later, kept (post_warm_have) and armed for the
   * next render that draws the whole scene (not a warm-up slice of it), where each pass they turn on and the frame does
   * not runs once with its picture kept out (pass_rec.warm_only); post_warm_ran: this frame's render did */
  cw_post_settings post_warm_s;
  bool post_warm_have, post_warm_armed, post_warm_ran;
  /* the scene prewarm (the scene runner's prewarm, cw_post_prewarm; for an app that gave post prewarm settings): at the next render of the whole scene, the scene
   * drawn once more with every object shown (hidden ones, instanced meshes of no instances) into targets of its own
   * (cw__scene_warm_draw), so what is shown later builds nothing then */
  bool scene_warm_armed;
  int32_t scene_prewarms;
  int32_t post_prewarms;
};
/* every object of a scene drawable for one render (prewarms): hidden ones shown, an instanced mesh of no instances
 * drawn with one, culling off; restored after */
typedef struct cw__show_keep { t3_object **o; uint8_t *flags; int n, cap; } cw__show_keep;
void cw__scene_show_all(t3_scene *sc, cw__show_keep *k);
void cw__scene_show_restore(cw__show_keep *k);
/* The tree's scene drawn once (every object of it shown, cw__scene_show_all, when the app gave post prewarm settings) into small targets of this run's scene
 * target's format and samples, with env as its environment (NULL: its own) and, gi, the gi part on its lit materials
 * (taken off again after): the programs and WebGPU pipelines the scene pass draws it with in that state are built, and
 * nothing of the frame changes (the shadow maps are held, and armed again for the frame's render). */
void cw__scene_warm_draw(cw_pass_ctx *ctx, t3_texture *env, bool gi);
/* the screen-space passes' G-buffers drawn once as a frame with env (NULL: its own) draws them (src/gi/ssr.c) */
void cw__gi_gbuffer_prewarm(cw_pass_ctx *ctx, t3_texture *env, bool albedo);
/* the scene pass's G-buffer attachments (src/gi/gi_mrt.c): when the gi pass put them on this frame, begin fills the n
 * attachments to draw beside the colour (WebGPU: view, resolve with MSAA, format; GL: the texture or multisampled
 * renderbuffer to attach as COLOR_ATTACHMENT1 + a, and the framebuffers the renderbuffer is blitted through) and end
 * says whether the scene pass drew them */
typedef struct cw__gi_mrt_att {
  int n;
  bool clear; /* cleared to 0 by this render (a later view of a one-pass split screen keeps the views before it) */
  uintptr_t view[3], resolve[3];
  int format[3];
  unsigned gl_tex[3], gl_rb[3], gl_resolve_fbo[3], gl_ms_read_fbo[3];
} cw__gi_mrt_att;
bool cw__gi_mrt_scene_begin(cw_pass_ctx *ctx, int w, int h, int samples, cw__gi_mrt_att *out);
void cw__gi_mrt_scene_end(cw_pass_ctx *ctx, bool drawn);
void cw__gi_mrt_clear_wgpu(const cw__gi_mrt_att *a, void *enc); /* (WebGPU: before a scene pass that loads its colour) */
unsigned long cw__gi_mrt_count(void);
unsigned cw__gi_material_view(const cw_pass_ctx *ctx);
/* the scene runner's prewarm: the post prewarm settings kept on the pipeline armed again for its next render (on), or
 * held (off: CW_TEST_NO_PREWARM) */
void cw__post_prewarm_again(cw_pipeline *p, bool on);
/* the gi part on the scene's materials (src/gi): how many carry it, and those tagged from the n0-th on taken off again
 * (what a post prewarm tagged, when nothing the frame runs keeps it) */
int cw__gi_tagged(cw_tree *t);
/* the gi part put on every lit material of the scene now (its hook on the renderer); returns the count before */
int cw__gi_tag_scene(cw_tree *t, t3_renderer *r, t3_scene *sc);
void cw__gi_untag_from(cw_tree *t, int n0);
/* a backdrop's world into its picture at w x h through camera (null: the world's own), its HDR scene target or the
 * last depth-reading post pass's; NULL when the world has nothing to draw (pipeline.c) */
const cw_rt *cw__pipeline_render_backdrop(cw_tree *world, cw_node camera, int w, int h, double alpha);
/* the share of the tree's own background its backdrops leave this frame (1: none drawn; backdrop.c) */
float cw__backdrop_bg_weight(const cw_pipeline *p);
/* the backdrops as screen-space reflections see them this frame (backdrop.c): the half-size composite (premultiplied,
 * alpha their coverage) and the rectangle of this run's view in it (uv, from the bottom left); false when there is none */
bool cw__backdrop_ssr(const cw_pass_ctx *ctx, unsigned *tex, float rect[4]);
/* the tree's environment while its backdrops light it (their blended captures, prefiltered), NULL otherwise: what a
 * planar reflection (Water3D) draws where its mirrored view finds nothing of the scene (backdrop.c) */
struct t3_texture *cw__backdrop_env_texture(cw_tree *t);

/* CW_TEST_FUSION_RAW=1 (native test control): the fused post passes skip
 * the rounding that keeps them equal to the separate passes */
bool cw__fusion_raw(void);
/* the fused passes' rounding helpers and the lens step, GLSL and WGSL
 * (pipeline_post.c); the lens step needs the common helpers (luma, hash01) */
const char *cw__fuse_round_glsl(void);
/* src/fx/distort.c: the distortion buffer this view made (NULL when none), taken by the tonemap pass when
 * the distortion is fused into it (PostProcess fuse_distortion), and the apply's uniforms */
const cw_rt *cw__fx_take_distortion(cw_tree *t);
void cw__fx_distortion_uniforms(cw_pass_ctx *ctx, unsigned prog, bool on);
const char *cw__fuse_round_wgsl(void);
const char *cw__post_common_glsl(void);
const char *cw__fuse_lens_glsl(void);
const char *cw__fuse_lens_wgsl(void);
/* the lens uniforms (u_on, u_amt, u_frame) into a program in use; ca: chromatic aberration on */
void cw__lens_uniforms(cw_pass_ctx *ctx, unsigned prog, bool ca);
/* break a fused program too: CW_TEST_BREAK_PROGRAM=<step> names a step that
 * runs inside another pass's program (pipeline_wgpu.c) */
bool cw__program_has_step(const char *program, const char *step);
/* the height fog fused into the SSAO composite (fog.c): its uniform
 * declarations and fog_eval(uv, depth) in GLSL, and its uniforms into the
 * fused program in use */
const char *cw__fog_glsl(void);
void cw__fog_fused_uniforms(cw_pass_ctx *ctx, unsigned prog);
/* SSAO (pipeline_post.c) for a pass that takes its occlusion in (fuse_ao_ssr): the composite itself, the GLSL of its
 * factor (ao_apply(c), reading u_depth and u_view as that pass has them) and the WebGPU filter read mode (u_ao_mode.x) */
void cw__ssao_composite(cw_pass_ctx *ctx, const cw_rt *ao);
const char *cw__ssao_apply_glsl(void);
float cw__ssao_gather_mode(const cw_pass_ctx *ctx);
/* engine-internal target formats: R32F (the WebGPU linear depth), RG8 (SMAA's edges) */
#define CW__RT_R32F ((cw_rt_format)CW_RT_FORMAT_COUNT)
#define CW__RT_RG8 ((cw_rt_format)(CW_RT_FORMAT_COUNT + 1))
/* and the small HDR scene (effects detail Very Low): R11G11B10 float, no alpha, half RGBA16F's bytes, where the device
 * can render and blend it (GL: an FBO with one is complete; WebGPU: the rg11b10ufloat-renderable feature) */
#define CW__RT_RG11B10F ((cw_rt_format)(CW_RT_FORMAT_COUNT + 2))
extern bool cw__small_hdr_render;
/* (GLES 3.0 names some GL headers leave out: the cart's) */
#ifndef GL_R11F_G11F_B10F
#define GL_R11F_G11F_B10F 0x8C3A
#endif
#ifndef GL_UNSIGNED_INT_10F_11F_11F_REV
#define GL_UNSIGNED_INT_10F_11F_11F_REV 0x8C3B
#endif

extern cw_pipeline_caps cw__caps;
/* WebGPU side of the pass helpers (pipeline_wgpu.c; stubs without CW_WGPU) */
unsigned cw__pw_program(const char *name, const char *wgsl);
void cw__pw_use(unsigned prog);
void cw__pw_fullscreen(void);
void cw__pw_draw(int vertices);
void cw__pw_bind_texture(int unit, unsigned tex);
void cw__pw_clear(float r, float g, float b, float a, bool depth);
void cw__pw_set_blend(cw_pass_blend b);
void cw__pw_set_depth(bool test, bool write);
/* n floats (n < 0: one int iv) into a member of the program's block */
void cw__pw_uniform(unsigned prog, const char *name, int n, const float *f, int iv);
unsigned cw__pw_lut(int size, const uint16_t *half);
unsigned cw__pw_rg8(int w, int h, const uint8_t *rg);
/* cw_pass_texture_new on WebGPU: texels as glTexImage2D takes them */
unsigned cw__pw_pass_texture(int w, int h, cw_rt_format f, const void *texels);
void cw__pw_tex_free(unsigned id);
/* a program for this run's backend: GLSL on GL, WGSL on WebGPU */
unsigned cw__pass_program2(const char *name, const char *glsl, const char *wgsl);
/* GL uniform values the engine's own programs (cw_pass_program*, the fx programs) already hold:
 * cw__gl_uniform_held is true when (prog, loc) was last set to these bytes (at most 64), so the
 * glUniform call is skipped (a cart pays a wasm -> host crossing per GL call; a pass or a particle
 * system sets the same samplers and constants every frame). It records the bytes when they differ.
 * cw__gl_program_born forgets a program id's values (GL reuses ids): every program those setters
 * write is made through it. */
bool cw__gl_uniform_held(unsigned prog, int loc, const void *bytes, int n);
void cw__gl_program_born(unsigned prog);
uint32_t cw__gl_program_epoch(unsigned prog);
void cw__pipeline_probe_caps(void);
/* velocity.c: the meshes that moved since the last frame, drawn over the camera's motion in the velocity
 * target (the scene's depth tests them); returns how many were drawn */
int cw__velocity_objects(cw_pass_ctx *ctx, const cw_rt *vel);
/* an instanced mesh whose instance matrices are only ever rewritten to rescale its instances in place (terrain
 * scatter: the fade and the LOD crossfade, which write a cell's matrices every frame the camera moves): the
 * velocity pass counts those writes as standing still (camera motion only), its world matrix still counts. on:
 * false forgets it (the mesh is going) */
void cw__velocity_scale_only(const t3_object *o, bool on);
/* built-in passes (pipeline_post.c) */
void cw__pipeline_add_builtin_passes(cw_pipeline *p);
/* GL helpers (pipeline_gl.c) */
bool cw__rt_create(cw_rt *rt, int w, int h, cw_rt_format f, bool depth);
/* WebGPU: the linear depth copy with the velocity pass's camera motion beside it (pipeline_post.c); false: copy alone */
bool cw__velocity_fused_copy(cw_pass_ctx *ctx, const cw_rt *src, const cw_rt *lin, const float pz[4]);
/* the persistent target `key` as it is now (any size and format), NULL when there is none:
 * for a reader that must not resize or recreate what its writer kept */
const cw_rt *cw__pipeline_rt_find(cw_pipeline *p, const char *key);
/* Queue an extra view for this frame (drawn at the end of cw_pipeline_render, see struct cw_pipeline): camera into
 * rt (its size), slot naming its own set of persistent targets; done runs after it with the CPU ms it took to
 * issue. false when the frame's queue is full. */
bool cw__pipeline_queue_view(cw_pipeline *p, cw_node camera, const cw_rt *rt, int slot, void (*done)(void *user, float cpu_ms), void *user);
void cw__rt_destroy(cw_rt *rt);
/* GL: moves on whenever a target's textures are deleted (velocity.c keeps framebuffers of other targets' textures) */
extern unsigned cw__rt_gl_generation;
void cw__pass_state_reset(void);
/* true while a pass the pipeline runs executes: on GL it started on the whole viewport of its target (cw__vclip.bound_w
 * x bound_h) with the scissor test off */
extern bool cw__pass_entry_state;
/* split screen in one pass: the view rectangle the pass helpers scissor to (pixels of a full_w x full_h target,
 * from the bottom left); on = false outside a view run. A bound target of another size gets the rectangle scaled
 * (a half-size intermediate: half the rectangle). */
typedef struct cw__view_clip { bool on; int rect[4]; int full_w, full_h; int bound_w, bound_h; } cw__view_clip;
extern cw__view_clip cw__vclip;
/* the rectangle scaled to a target of w x h */
void cw__view_clip_rect(int w, int h, int out[4]);
/* the view's rectangle in a w x h target's framebuffer rows (top_down: row 0 at the top, as a WebGPU pass on a target
 * not drawn flipped); the whole target outside a one-pass split screen's view */
void cw__view_fb_rect(const cw_pass_ctx *ctx, int w, int h, bool top_down, int out[4]);
void cw__pw_set_scissor(const int *rect); /* WebGPU: NULL = the whole target */
/* a pass's split screen capability, from the next frame (cw_pass_desc.views: a pass that can only sometimes) */
void cw__pipeline_set_pass_views(cw_pipeline *p, const char *name, uint8_t views);
/* change a pass's reads (looks.c: the DISPLAY stage under the shared split screen post chain) */
void cw__pipeline_set_pass_reads(cw_pipeline *p, const char *name, uint32_t reads);
/* a one-pass split screen's pass that finds it cannot do this frame (in the SHADOW phase, before anything is drawn):
 * the frame is drawn view by view instead. Does nothing outside such a run. */
void cw__pipeline_array_refuse(cw_pass_ctx *ctx, const char *why);
/* copy a texture into a target with a plain shader (any formats) */
void cw__pass_copy(cw_pass_ctx *ctx, unsigned src_tex, const cw_rt *dst);
/* the LUT texture of a LUT id (0 when unknown) */
unsigned cw__lut_texture(uint64_t lut, int *size, float dmin[3], float dmax[3]);


#endif
