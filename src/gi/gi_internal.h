/* src/gi: reflection probes (cartwheel/gi.h), shared between its files */
#ifndef CW_GI_INTERNAL_H
#define CW_GI_INTERNAL_H

#include "cartwheel/core.h"
#include "cartwheel/gi.h"
#include "cartwheel/pipeline.h"

#define CW_GI_FACE_MAX 32

typedef struct refl_probe {
  t3_vec3 size, origin_offset;
  bool box_projection, ambient;
  float blend_distance, intensity;
  int resolution;
  int update_mode;
  int update_every;
  float near, far;
  int cull_mask;
  int filter;              /* cw_probe_filter */
  bool spread_filter;
  /* runtime */
  t3_render_target *rt[2]; /* front: sampled; the other: the next capture */
  int front;
  int size_now;            /* face size of the front target (0 = none) */
  int age;                 /* frames since the last capture */
  bool requested, stepped;
  int captures;
  /* a capture spread over frames (EVERY_N_FRAMES): three.c's scene job, drawing into rt[front ^ 1] */
  t3_pmrem_scene_job *job;
  int job_age;             /* restore this scheduling credit if the partial capture is discarded */
  int job_size, job_per_frame; /* its cube size, steps a frame */
  int job_first;           /* steps of the job's first frame (then job_per_frame) */
  int job_pieces;          /* the job's filter steps (its last steps; the faces come before them) */
  bool hidden;             /* hidden by itself or an ancestor (cw_node_visible_in_tree, read once a view): binds to no draw, captures nothing */
  cw_probe_capture_fn hook; /* cw_reflection_probe_set_capture_hook */
  void *hook_user;
} refl_probe;

/* Previous frame's light values, independent of object lifetimes. */
typedef struct grid_light {
  t3_vec3 pos, target;
  t3_color color;
  float radius, energy, decay, angle, penumbra;
  uint32_t visible, spot, shadow;
} grid_light;

typedef struct probe_grid {
  t3_vec3 size, probes;
  int cube_size, bounces, update_mode, probes_per_frame, bake_per_frame;
  float intensity, normal_offset, near, far, blend_distance, visibility_bias;
  bool depth_visibility;
  /* runtime */
  t3_render_target *atlas; /* nx*nz by ny*(7 SH + optional 24 depth) half-float texels */
  t3_render_target *scratch;
  t3_render_target *pair; /* local and enclosing SH in one sampler */
  uint64_t revision, pair_local, pair_outer;
  int atlas_w, atlas_h, res_now[3];
  bool follow_camera, following, scrolling;
  float follow_hysteresis;
  float base_lo[3], base_hi[3], cell[3];
  uint8_t *scratch_dirty;
  int reused_probes, blend_copies;
  int next, sweeps, updates;
  int demand, grant;
  bool rebaking;
  uint8_t *dirty;            /* allocated on a local invalidation or camera step */
  int dirty_count, dirty_cursor;
  bool bounded, track_lights, prioritize_camera, fair_turn;
  int last_probe;
  float lo[3], hi[3], volume; /* world box for draw selection, refreshed per view */
  CW_ARRAY(grid_light) previous;
  bool baked, requested, clear_atlas;
  bool hidden;             /* hidden by itself or an ancestor (once a view): shades nothing, captures nothing */
} probe_grid;

typedef struct gi_ix { t3_mesh *m; uint64_t sum; } gi_ix; /* a mesh of the tagged scene and its slots' sum */
typedef struct gi_tree {
  CW_ARRAY(cw_node) probes;
  CW_ARRAY(cw_node) grids;
  CW_ARRAY(cw_node) regions;
  bool bounded_grids;
  uint64_t grid_revision;
  int global_grid;
  int grid_budget, grid_cursor;
  int reflection_budget;
  const probe_grid *capturing_grid;
  const t3_material *warned[8]; /* materials the gi part could not join, said once each (cw__gi_tag) */
  int warned_mats;
  /* One scratch cube per active capture resolution, shared by all grids. */
  t3_render_target *face_pool[CW_GI_FACE_MAX + 1][6];
  t3_render_target **face; /* borrowed during capture and projection */
  int face_size, proj_group;
  t3_camera *face_cam, *proj_cam;
  t3_scene *proj_scene, *vis_scene;
  t3_renderer *proj_hook;
  CW_ARRAY(t3_material *) mats; /* retained: those given the gi part */
  bool mrt_live; /* the scene pass that writes the G-buffer is drawing (cw__gi_mrt_scene_begin to _end) */
  CW_ARRAY(t3_material *) mrtn_mats; /* retained: the opaque materials without gi given the G-buffer's gimrtn / gimrtna part */
  CW_ARRAY(gi_ix) ix;            /* the scene's meshes (cw__gi_tag_indexed), listed at t3_graph_version() ix_graph */
  CW_ARRAY(t3_light *) ix_lights; /* local lights in the same scene order */
  CW_ARRAY(t3_object *) ix_other; /* its other drawables (sprites, points, lines), which the G-buffer leaves out */
  t3_scene *ix_scene;
  uint32_t ix_graph;
  unsigned long ix_builds;
  bool ix_lit;                   /* a probe or grid was there when it was listed */
  int ix_mrt;                    /* mrt_n when it was listed */
  bool hooked, hook_ready;       /* three.c's material hook tags as it draws (material_hook.c); this frame's state is set */
  t3_renderer *hook_r;
  /* an opaque Lambert material the G-buffer would hold was met when the scene was last listed or tagged: with SSGI the
   * G-buffer is then a draw of its own (only that draw holds Lambert), not the scene pass's MRT outputs */
  bool lambert_seen;
  /* The G-buffer as MRT outputs of the scene pass (gimrt.mjs, gimrta.mjs; cw__gi_mrt_*): mrt_n the attachments this
   * frame's views write so (0 none; 1 the G-buffer, the gi materials carry gimrt; 2 the G-buffer and SSGI's diffuse
   * colour, they carry gimrta), mrt_full[a] attachment a, the scene target's size (a one-pass split screen's views
   * each write their rectangle of it), mrt_seq counting the scene renders that wrote it and mrt_resolved[k] the one
   * view k's half-size copies (gbuf[k], albedo[k]) were taken from */
  int mrt_n;
  t3_renderer *mrt_hook;         /* the renderer the gimrt parts' (empty) hooks are on */
  cw_rt mrt_full[3];  /* the normal (RG16F), roughness and metalness (RG8), with SSGI the diffuse colour (RGBA16F) */
  unsigned mrt_seq, mrt_resolved[CW_MAX_VIEWS];
  t3_pmrem_generator *pmrem;
  t3_texture *dummy, *dummy_cube;
  const t3_texture *env_seen; /* scene.environment at the last frame */
  t3_renderer *hook_renderer, *gbuf_hook;
  /* the screen-space passes' G-buffer (ssr.c) and the mode the gi part draws in: 0 lit, 1 G-buffer */
  cw_rt object_id[CW_MAX_VIEWS];
  t3_camera *mirror;
  cw_rt planar[CW_MAX_VIEWS];
  bool planar_valid[CW_MAX_VIEWS];
  float planar_plane[CW_MAX_VIEWS][4];
  bool object_id_ok[CW_MAX_VIEWS], id_overflow;
  cw_rt gbuf[CW_MAX_VIEWS], albedo[CW_MAX_VIEWS]; /* the G-buffer: normal + roughness + metalness; diffuse colour (SSGI); one a
                                                  * view of a split screen drawn in one pass (cw__gi_view), [0] otherwise */
  bool gbuf_ok[CW_MAX_VIEWS], albedo_ok[CW_MAX_VIEWS]; /* drawn this frame */
  int mode;
  int bound_max;
  bool faces_drawn; /* this frame drew scene faces for a probe (a capture or a job's step) */
  bool tagged_now;  /* the gi pass tagged the scene just before its G-buffer draws: they skip tagging it again */
  cw_gi_stats stats;
} gi_tree;

gi_tree *cw__gi_tree(cw_tree *t);
int cw__gi_invalidate_reflections(gi_tree *g, t3_vec3 lower, t3_vec3 upper);
void cw__gi_fill(t3_extension_ctx *c, void *user);
/* the gi part's hooks on r: the draw hook (cw__gi_fill) and the render hook (the grid's values) */
void cw__gi_hooks(t3_renderer *r, gi_tree *g);
void cw__shading_part_render(t3_renderer *r, const char *name, t3_extension_fill fill, void *user);
void cw__gi_fill_gbuf(t3_extension_ctx *c, void *user);
void cw__register_reflection_probe(void);
t3_texture *cw__gi_dummy(gi_tree *g);
/* Emission on a mesh resource, including nested meshes and all material slots. */
uint64_t cw__gi_emission_key(const t3_object *o);
/* the light probe grid's values for a draw (probe_grid.c) */
int cw__gi_grid_at(gi_tree *g, const float center[3], float radius);
void cw__gi_fill_grid(t3_extension_ctx *c, gi_tree *g, int index);
void cw__gi_grids_exec(gi_tree *g, cw_pass_ctx *ctx);
void cw__gi_grid_tree_free(gi_tree *g);
void cw__gi_grids_sky_changed(gi_tree *g);
/* each grid's `hidden` from the visibility rule (once a view); the count hidden */
int cw__gi_grids_visibility(gi_tree *g);
/* 1 while the tree's grid owes a bake (or a rebake), else 0 (cw_gi_pending) */
int cw__gi_grids_pending(gi_tree *g);
void cw__register_probe_grid(void);
/* give every Standard / Physical material under o the gi part */
void cw__gi_tag(gi_tree *g, t3_object *o);
/* the tag verdicts worked out from an extension's name so far (each extension id once while the parts' traits hold) */
unsigned long cw__gi_tag_decisions(void);
/* cw__gi_tag over the scene each frame, by the index: meshes looked at again only when their slots changed */
void cw__gi_tag_indexed(gi_tree *g, t3_scene *sc);
unsigned long cw__gi_meshes_tagged(void);
/* the index lists sc's drawables as they are now (built for it, the structure unchanged since) */
bool cw__gi_index_current(const gi_tree *g, const t3_scene *sc);
/* the last probe and grid left the tree: the gi part comes off every material it was put on (reflection_probe.c) */
void cw__gi_untag_if_idle(gi_tree *g);
/* WebGPU, before three.c draws a capture with its own command buffers: the frame's encoder is submitted first, so the
 * work this frame recorded into it (the sun's cascades, the clustered shadow atlas, the sky) reaches the GPU before the
 * capture that samples it. Without this a capture drawn in the first frame (a ONCE probe) saw maps not yet drawn.
 * CW_TEST_GI_NO_FLUSH=1 skips it (the control of tests/gi-probe.mjs's ONCE check). (reflection_probe.c) */
void cw__gi_wgpu_order(void);
void cw__gi_add_post_passes(cw_pipeline *p);
void cw__gi_add_shadow_pass(cw_pipeline *p);
/* The view a screen-space pass (the G-buffer, SSR, SSGI) works on. In a split screen drawn in one pass
 * (ctx->view_count > 0) the passes run once per view (CW_PASS_VIEWS_EACH) over one full-size target: k is the view,
 * rect its rectangle there (pixels, x and y from the bottom left), and its half-resolution targets are its own, at
 * half the view's size, as a view drawn on its own has them. Otherwise view 0 and the whole target. The shaders read
 * the full-resolution depth and colour through rect (u_vr) and work in the view's own coordinates everywhere else,
 * so one view gives the same numbers as before. */
typedef struct gi_view { int k; int rect[4]; int hw, hh; } gi_view;
void cw__gi_planar(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v);
gi_view cw__gi_view(const cw_pass_ctx *ctx);
/* a persistent target's name for view k (k > 0 gets ".k") */
const char *cw__gi_rt_name(const char *base, int k, char out[40]);
/* Draw the view's G-buffer (1), diffuse (2), object IDs (3), overdraw (4) or material IDs (5).
 * With lambert, opaque Lambert materials draw into it too. */
bool cw__gi_gbuffer(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v, int mode, bool lambert);
/* the gi part composes with m's extension (none, the lighting parts, surfaces): cw__gi_tag's rule, for any material kind */
bool cw__gi_composes(const t3_material *m);
bool cw__gi_rim_surface(const t3_material *m);
/* CW_TEST_SSGI_NO_LAMBERT=1: the G-buffer leaves Lambert out (the control of tests/ssgi-lambert.mjs) */
bool cw__gi_no_lambert(void);
void cw__gi_add_ssgi_pass(cw_pipeline *p);
/* the G-buffer as MRT outputs of the scene pass (gi_mrt.c): whether this frame's views can, and view v's half-size
 * copies of them (gbuf[k], gbuf_ok; albedo[k], albedo_ok with two) once its scene pass wrote them */
bool cw__gi_mrt_possible(const cw_pass_ctx *ctx);
bool cw__gi_mrt_resolve(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v);
/* WebGPU with the G-buffer alone (no SSGI): view v's G-buffer read straight from the scene pass's attachments
 * (mrt_full[0], mrt_full[1]) at the texels the half-size copy takes, no copy drawn; true (and gbuf_ok) once this
 * frame's scene pass wrote them, as cw__gi_mrt_resolve would have drawn it. CW_TEST_GI_MRT_DIRECT=0: never (the copy) */
bool cw__gi_mrt_direct(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v);
int cw__gi_mrt_direct_mode(void); /* CW_TEST_GI_MRT_DIRECT: 2 reads the two attachments the wrong way round (the control) */
void cw__gi_gbuf_drawn(void); /* (a draw of the scene of its own for the G-buffer or the diffuse colour, counted: gi.gbuf_draws) */

#endif
