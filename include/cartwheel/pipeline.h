/* The render pipeline: a small per-tree frame graph of passes.
 *
 * Every tree that draws 3D owns one pipeline (created on first use). The
 * scene runner (cw_scene_app) renders through it every frame, so scene apps
 * get it without doing anything; other apps call cw_pipeline_render. A frame
 * runs the active passes phase by phase, and inside a phase by `order`
 * (ascending; ties in registration order):
 *
 *   CW_PHASE_SHADOW    targets of the pass's own: nothing is bound for it.
 *                      (three.c still renders its own light shadows inside
 *                      the scene pass.) Module
 *                      pass: "visibility" (2000, visibility.h: culling, LOD,
 *                      impostor bakes; it hides culled meshes for the frame).
 *   CW_PHASE_PREPASS   depth-only draws into the scene FBO. The built-in
 *                      "depth_prepass" (settings.depth_prepass) is one. When
 *                      any prepass ran, the scene pass keeps that depth and
 *                      clears colour only.
 *   CW_PHASE_OPAQUE    the scene: the built-in "scene" pass (order 0) renders
 *                      the tree's three.c scene (opaque, background,
 *                      transparent, as three.c orders them; while a fog
 *                      draws, the transparent queue waits for it: the
 *                      "transparents" EFFECTS pass) into the scene
 *                      FBO (HDR colour + depth texture, or the MSAA
 *                      renderbuffers). Passes after it here draw more
 *                      geometry with the same depth. "backdrop" (-1000,
 *                      cartwheel/backdrop.h) blends the backdrops' pictures in
 *                      first; the scene pass then keeps that colour and draws
 *                      no background. Module passes:
 *                      "impostors" (100) and "occlusion_queries" (900:
 *                      bounding boxes against the finished depth),
 *                      visibility.h.
 *   CW_PHASE_SKY       background / atmosphere after the opaque scene, into
 *                      the scene FBO, depth-tested against the scene.
 *   CW_PHASE_EFFECTS   particles, decals, fog volumes: the scene FBO with its
 *                      depth attached for testing; ctx->depth_tex is a copy
 *                      to SAMPLE. (With MSAA the scene is resolved before
 *                      SKY, so these phases draw single-sampled.) Module
 *                      passes: "decals" (100, decals.h), "volumetric_fog.grid"
 *                      (110), "height_fog" or "volumetric_fog" (120,
 *                      environment.h), "transparents" (130: while a fog
 *                      draws, three.c's transparent queue, which the scene
 *                      pass then leaves out, fogged at its own distance),
 *                      "particles" (200, particles.h: GPU particle
 *                      simulation and drawing, trails).
 *   CW_PHASE_POST      the full-screen chain. A pass that WRITES CW_RES_COLOR
 *                      reads ctx->src and writes ctx->dst; the pipeline
 *                      ping-pongs pooled targets and hands the last writer
 *                      the output as dst. A pass that only reads sees the
 *                      current image as src (after the last writer that is
 *                      the output: tex 0 when it is the screen). Built-ins:
 *                      "velocity" (0, when something reads CW_RES_VELOCITY: the
 *                      camera's motion rebuilt from depth, then every mesh
 *                      that moved since the last frame drawn over it),
 *                      "contact_shadows" (90), "ssao" (100), "taa" (200), "dof" (250), "motion_blur"
 *                      (270), "exposure" (290:
 *                      automatic exposure), "bloom" (300), "glints" (320), "tonemap"
 *                      (500, HDR to display), "grade" (550, 3D LUT), "aa"
 *                      (600, FXAA or SMAA), "lens" (700: chromatic
 *                      aberration, vignette, film grain), "debug_view"
 *                      (10000).
 *   CW_PHASE_OVERLAY   2D, UI and debug draw into the output (display
 *                      values, no depth). Built-ins: "canvas" (-100: the
 *                      tree's 2D pass and its cw_canvas_add_pass UI overlays,
 *                      cartwheel/scene2d.h; it clears first when no 3D was
 *                      drawn) and "app" (0: the app's render callback, so a
 *                      HUD lands on top). Debug draw at 1000 is the
 *                      convention. render2d draws to the window: with a
 *                      custom output (cw_pipeline_set_output) an overlay pass
 *                      targets ctx->output itself. When the scene renders at
 *                      a share of the output (cartwheel/quality.h:
 *                      Resolution, cw_quality_scene_scale; pixel_scale with
 *                      crisp UI) it is scaled up into the output as this
 *                      phase starts, so every overlay pass draws at the
 *                      output's full size: ctx->output, ctx->width and
 *                      ctx->height describe it, and cw_pass_bind_target(ctx,
 *                      NULL) binds it.
 *   CW_PHASE_PRESENT   last: readbacks, captures, a final scale when the
 *                      output is not the screen. Module pass:
 *                      "visibility_restore" (1000) shows what "visibility"
 *                      hid.
 *
 * The scene is always linear HDR: three.c (three.js r187's generated
 * programs, physical light units, colour management) renders it into the
 * RGBA16F scene target, and the "tonemap" POST pass applies exposure, the
 * tone curve and the sRGB transfer function.
 *
 * ── adding a pass (what another module does) ─────────────────────────
 *
 *   static void fog_exec(cw_pass_ctx *ctx, void *user) {
 *     // EFFECTS: the scene FBO is bound (colour + depth for testing)
 *     glUseProgram(fog_prog);
 *     cw_pass_bind_texture(0, ctx->depth_tex); // the copy: safe to sample
 *     glEnable(GL_BLEND);
 *     glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
 *     cw_pass_fullscreen();                    // one triangle, no buffers
 *   }
 *   if (!cw_pipeline_has_pass(cw_pipeline_of(tree), "height_fog"))
 *     cw_pipeline_add_pass(cw_pipeline_of(tree), &(cw_pass_desc){
 *         .name = "height_fog", .phase = CW_PHASE_EFFECTS, .order = 300,
 *         .reads = CW_RES_DEPTH, .writes = CW_RES_COLOR,
 *         .active = fog_active, .execute = fog_exec, .user = my_state });
 *
 * A module registers its passes once per tree: from a node type's
 * enter_tree (a HeightFog node), from cw_tree_add_hook, or from app init.
 * Rules a pass follows:
 *   - Raw GL is fine. The pipeline forgets three.c's cached GL state
 *     (t3_renderer_reset_bindings) before every three.c render it makes. A
 *     pass that calls t3_renderer_render itself (shadow casters, probes)
 *     calls t3_renderer_reset_bindings(ctx->renderer) first and puts the
 *     renderer's framebuffer, render target and size back afterwards.
 *   - Before execute the pipeline binds the phase's target and viewport (see
 *     above), and leaves depth test, blending, culling and scissor OFF and
 *     the colour mask on; a pass enables what it uses. A pass may bind other
 *     targets (cw_pass_bind_target); POST writers must leave their result in
 *     ctx->dst, or in a target of their own named by ctx->result.
 *   - Declare what you read and write (CW_RES_*). The graph uses it: reading
 *     DEPTH or VELOCITY moves the scene offscreen, VELOCITY schedules the
 *     velocity pass, DEPTH in SKY / EFFECTS makes the depth copy, COLOR
 *     writes in POST join the ping-pong chain.
 *   - active() switches a pass per frame from settings (cheap, no GL); the
 *     user switch is cw_pipeline_set_pass_enabled.
 *   - Scratch targets come from the pool: cw_pass_rt(ctx, w, h, format) is
 *     yours until the frame ends (or cw_pass_rt_release). Targets that
 *     outlive a frame (history) are cw_pipeline_rt_persistent.
 *   - Every pass is timed on the GPU (GL_TIME_ELAPSED where the host has
 *     EXT_disjoint_timer_query; natively on WebGPU through timestamp
 *     queries, never in a cart) and on the CPU (its execute):
 *     cw_pipeline_pass_stats, the debug channel's "pipeline" command.
 *   - WebGPU (cartwheel/gpu.h): a pass runs there only with webgpu = true in
 *     its desc. It draws through the same helpers with a WGSL program
 *     (cw_pass_program_wgsl, cw_pass_use, cw_pass_set_blend / _depth,
 *     cw_pass_clear, cw_pass_fullscreen / cw_pass_draw); every pass records
 *     into one command encoder per pipeline frame. Offscreen targets keep
 *     GL's row order and depth is GL's [0, 1] window depth, so GLSL ports
 *     line for line. ctx->depth_tex is an R32F LINEAR depth there (view-space
 *     distance, 3e38 where nothing was drawn; read it with textureLoad /
 *     cw_load). MSAA (4x, WebGPU's only count) serves any scene on a core
 *     WebGPU device (the multisampled depth's sample 0 is resolved into the
 *     scene depth when the opaque phase ends, as GL's blit does); in
 *     compatibility mode only RGBA8 scenes without depth readers. three.c has no WebGPU backend yet: the "scene"
 *     pass is skipped, and an OPAQUE pass of the app's (webgpu = true) can
 *     draw the scene (samples/post_synth).
 *   - Under TAA the camera's projection_matrix carries this frame's jitter
 *     while the passes run (it is restored after); ctx->proj / view_proj are
 *     the unjittered ones.
 *   - Fragment shaders get highp samplers from cw_pass_program; GLSL ES
 *     defaults sampler2D to lowp in fragment shaders, which quantizes depth
 *     and HDR on some GPUs.
 *
 * The workflow is three.js r187's: material and environment colours are
 * linear, lights are physical units (see "Light units" below), and the post
 * chain works on scene-linear HDR until the tonemap pass.
 */
#ifndef CW_PIPELINE_H
#define CW_PIPELINE_H

#include "scene.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct cw_pipeline cw_pipeline;

typedef enum {
  CW_PHASE_SHADOW, CW_PHASE_PREPASS, CW_PHASE_OPAQUE, CW_PHASE_SKY, CW_PHASE_EFFECTS, CW_PHASE_POST,
  CW_PHASE_OVERLAY, CW_PHASE_PRESENT, CW_PHASE_COUNT
} cw_pass_phase;

/* What a pass reads / writes (bit mask). */
enum {
  CW_RES_COLOR = 1 << 0,    /* the scene HDR colour (POST: the chain's current image) */
  CW_RES_DEPTH = 1 << 1,    /* the scene depth texture */
  /* screen-space motion, RG16F, uv units (current - previous): the camera's
   * everywhere, and their own for the meshes that moved since the last frame (a
   * node that moved or turned, a skinned mesh whose bones did, an instanced
   * mesh whose instance matrices were written). Blended materials, sprites,
   * points and lines keep the camera's; so does a morph target's change of
   * shape. A first person viewmodel (Camera3D viewmodel_layers) is still */
  CW_RES_VELOCITY = 1 << 2,
  CW_RES_OUTPUT = 1 << 3,   /* the final image (overlays, present) */
  CW_RES_SHADOW = 1 << 4,   /* shadow maps a SHADOW pass made (for documentation / ordering) */
};

/* Render target formats (all GLES 3.0 core except the float ones, which need
 * EXT_color_buffer_float or EXT_color_buffer_half_float to be rendered to;
 * cw_pipeline_caps says what the host has). */
typedef enum {
  CW_RT_RGBA8, CW_RT_RGBA16F, CW_RT_RG16F, CW_RT_R16F, CW_RT_R8, CW_RT_FORMAT_COUNT
} cw_rt_format;

/* A render target: an FBO with one colour texture (linear filtered, clamped)
 * and optionally a depth texture. Read-only to users. fbo 0 with tex 0 is the
 * output when it is the screen (never sample it). */
typedef struct cw_rt {
  unsigned fbo, tex, depth_tex;
  int w, h;
  cw_rt_format format;
} cw_rt;

/* Tone curves, three.js r187's (ToneMappingFunctions): NONE clamps; AGX
 * (Blender's AgX, three.js's minimal fit) is the default; NEUTRAL is Khronos
 * PBR Neutral. The sRGB transfer follows every curve, as in r187. */
typedef enum {
  CW_TONEMAP_NONE, CW_TONEMAP_LINEAR, CW_TONEMAP_REINHARD, CW_TONEMAP_CINEON, CW_TONEMAP_ACES_FILMIC,
  CW_TONEMAP_AGX, CW_TONEMAP_NEUTRAL, CW_TONEMAP_COUNT
} cw_tonemap;

/* Post antialiasing on display values. FXAA: 3.11, quality preset 12. SMAA:
 * 1x with orthogonal pattern search (16 steps) and corner rounding; its
 * diagonal pattern search is not built yet. TAA is a separate switch. */
typedef enum { CW_AA_NONE, CW_AA_FXAA, CW_AA_SMAA } cw_aa_mode;

/* The effects presets screen-space bounce light runs on (cw_post_settings.ssgi_presets; cartwheel/quality.h). By
 * default SSGI is an Ultra effect: several ms of an integrated GPU even at half resolution. A game whose look leans on
 * it (a world lit by baked light, where SSGI gives the contact shadows and the colour bleeding) names the lowest
 * preset it keeps it on; below Ultra it then runs with fewer directions and steps (see ssgi_presets). */
typedef enum {
  CW_SSGI_ULTRA_ONLY,   /* the default: Ultra only */
  CW_SSGI_FROM_HIGH,    /* High and Ultra */
  CW_SSGI_FROM_MEDIUM,  /* Medium, High and Ultra */
  CW_SSGI_FROM_LOW,     /* every preset but Very Low */
  CW_SSGI_EVERY_PRESET, /* every preset */
} cw_ssgi_presets;

/* Show an intermediate buffer instead of the image (the "debug_view" POST
 * pass, last in the chain): linear depth (1 / (1 + z / 4)), view-space
 * normals rebuilt from depth, the GTAO visibility (needs ssao), the velocity
 * (x 20, 0.5 = still; moving meshes show their own motion), or the bloom
 * chain's result (needs bloom), or geometric world-space normals from
 * depth (RGB = 0.5 + 0.5 * normal, black for background). Material views
 * read the half-size G-buffer: roughness, metalness or linear diffuse
 * color after multiplication by (1 - metalness). OBJECT_ID encodes the
 * three.c object id for visible G-buffer surfaces at render resolution.
 * MATERIAL_ID encodes the material bound for each draw at that resolution.
 * OVERDRAW counts participating opaque fragments before depth rejection.
 * Blue stores the count in bytes (255 means at least 255). Green shows
 * low counts, red shows high counts. Black means no participating surface.
 * LIGHT_COUNT stores the number of candidate clustered lights at scene
 * depth in the blue byte, before per-light range and normal tests.
 * VELOCITY_PACKED stores current minus previous UV (Y up). R and G
 * hold the low bytes of X and Y, B holds the high nibbles (X first,
 * least significant). Decode each axis as (code - 2048) / 2047.
 * Codes 0 and 4095 indicate saturation. Overlays are excluded. */
typedef enum {
  CW_VIEW_NONE, CW_VIEW_DEPTH, CW_VIEW_NORMALS, CW_VIEW_AO, CW_VIEW_VELOCITY, CW_VIEW_BLOOM, CW_VIEW_WORLD_NORMALS,
  CW_VIEW_ROUGHNESS, CW_VIEW_METALNESS, CW_VIEW_DIFFUSE, CW_VIEW_OBJECT_ID, CW_VIEW_OVERDRAW, CW_VIEW_LIGHT_COUNT, CW_VIEW_MATERIAL_ID, CW_VIEW_VELOCITY_PACKED, CW_VIEW_COUNT
} cw_debug_view;

/* Every post setting, with its default. The PostProcess node (docs/nodes.json)
 * mirrors these as properties for scene files; code can write
 * cw_pipeline_settings(p) directly. Changing a field takes effect on the next
 * frame; nothing is ever lowered automatically (quality is the developer's). */
typedef struct cw_post_settings {
  bool hdr;                 /* the scene target is RGBA16F (linear HDR); off: RGBA8, where linear
                             * values band in the darks (MSAA on a compatibility-mode WebGPU device needs it); true */
  int msaa;                 /* samples on the scene pass (0, 2, 4, 8; clamped to GL_MAX_SAMPLES; WebGPU
                             * multisamples 4x for any of 2-8); 0 */
  bool depth_prepass;       /* depth-only pass before the scene (early-z for heavy shaders) */
  int depth_prepass_layers; /* the layers the depth prepass draws, in place of the camera's (0: what the camera draws): the big occluders
                             * alone, say. Put the scene's lights on those layers too: three.c finds the lights by the camera's layers, and
                             * the prepass must draw with the scene pass's programs (CW_HAS_PREPASS_LAYERS) */
  bool occlusion_cull;      /* WebGPU: objects hidden behind the depth of the last frames are not drawn (occlusion.c) */
  bool fuse_distortion;     /* false: heat haze and shockwaves bend the frame inside the tonemap pass (opt in: bloom
                             * then glows from the unbent frame) instead of a full-frame pass of their own */
  /* exposure: a linear multiplier (three.js's toneMappingExposure) times
   * 2^exposure_ev (photographic stops) */
  float exposure;           /* 1 */
  float exposure_ev;        /* 0 */
  cw_tonemap tonemap;       /* AGX */
  /* bloom: dual-filter chain; threshold/knee pick what blooms (0 = all
   * light, the physical default), intensity is the share of that energy that
   * is spread (energy conserving: what blooms is taken from the source) */
  bool bloom;
  float bloom_intensity;    /* 0.05 */
  float bloom_threshold;    /* 0 (scene-linear units) */
  float bloom_knee;         /* 0.5: soft transition width, as a fraction of threshold */
  float bloom_radius;       /* 1: upsample tent radius in texels of each level */
  int bloom_levels;         /* 6 */
  /* ambient occlusion: GTAO at half resolution, depth-aware upsample */
  bool ssao;
  float ssao_radius;        /* 0.5 world units */
  float ssao_intensity;     /* 1 */
  float ssao_power;         /* 1.5: contrast curve on the visibility */
  int ssao_slices;          /* 2 directions per pixel (x2 sides) */
  int ssao_steps;           /* 6 horizon steps per side */
  /* temporal antialiasing: jittered projection (Halton 2,3), reprojection by
   * the velocity target (the camera's motion and each moving mesh's own; a
   * pixel takes the motion of the nearest surface in its 3x3 neighbourhood, so
   * a moving object's edge follows the object), Catmull-Rom history fetch,
   * YCoCg neighbourhood clip */
  bool taa;
  bool taa_upscale;          /* reconstruct at display resolution for a scaled single camera */
  float taa_reactive;       /* transparent colour contrast gain, 0 disables reactive masks */
  float taa_depth_rejection; /* relative view-depth tolerance, 0 disables depth history */
  float taa_feedback;       /* 0.9: history weight */
  int taa_samples;          /* 8 jitter positions */
  cw_aa_mode aa;            /* NONE */
  /* colour grading: a 3D LUT (cw_lut_load_cube) applied to display values */
  bool grade;
  float grade_intensity;    /* 1: blend with the ungraded image */
  uint64_t grade_lut;       /* the LUT, from cw_lut_* (0 = none) */
  bool vignette;
  float vignette_intensity; /* 0.35 */
  float vignette_smoothness; /* 0.5 */
  /* split screen with a shared post chain (cw_pipeline_set_views_shared_post): the vignette, the chromatic
   * aberration and the grain in each view's rectangle, as a post chain of each view's own draws them (off: once over
   * the whole screen) */
  bool vignette_per_view;
  bool grain;
  float grain_intensity;    /* 0.04 */
  bool chromatic_aberration;
  float ca_intensity;       /* 0.004 (uv offset at the corners) */
  cw_debug_view debug_view; /* NONE */
  /* screen-space reflections: three.js r187's SSRNode (one mirror ray a
   * pixel, softened by roughness) at half resolution over a G-buffer of the
   * surfaces carrying the GI shading part (cartwheel/gi.h: every Standard /
   * Physical material of a tree with SSR, a probe or a grid); off on the Low
   * effects preset */
  bool ssr;
  t3_vec3 ssr_planar_normal; /* world plane normal, zero disables the mirror fallback */
  float ssr_planar_distance; /* dot(normalized normal, world position) at the plane */
  bool ssr_roughness_filter; /* false: when enabled, keep reflection taps on similar finishes */
  bool ssr_hierarchical;    /* false: add a 32x32 depth grid to skip groups of twelve reflection samples when enabled */
  float ssr_max_distance;   /* 1: how far a reflection reaches (view units, r187's maxDistance) */
  float ssr_thickness;      /* 0.1: how deep a surface counts as hit behind the depth */
  float ssr_quality;        /* 0.5: march steps per pixel of the ray's screen length (0..1) */
  float ssr_specular_occlusion; /* 0..1: use SSAO at the receiver to occlude reflected radiance */
  bool ssr_object_motion;   /* use reflector velocity with ssr_history */
  float ssr_history;        /* 0: off, up to 0.95 previous reflection weight per view */
  float ssr_intensity;      /* 1 */
  /* where a reflection ray leaves what the screen holds of the scene, it takes the backdrops (cartwheel/backdrop.h)
   * the way it points: their pictures blended at half size, so a mirror shows a backdrop's lasers and spots sharp.
   * Off: such a ray adds nothing (the environment's reflection in the lit image stays, as with every ray) */
  bool ssr_backdrop;
  /* which surfaces reflect, as a game's own mask over SSRNode's output (a city's main.js: metalness > 0, roughness under
   * a limit, faded out by distance): a pixel whose roughness is ssr_max_roughness or more, or whose distance is
   * ssr_fade_far or more, reflects nothing and is not traced; the reflection fades out from roughness
   * ssr_rough_fade to ssr_max_roughness (smoothstep) and from distance ssr_fade_near to ssr_fade_far. The defaults
   * (1, 1, 0, 0) trace and keep every reflection, as before (ssr_fade_far 0: no distance fade) */
  float ssr_max_roughness;  /* 1 */
  float ssr_rough_fade;     /* 1 */
  float ssr_fade_near;      /* 0 */
  float ssr_fade_far;       /* 0: off */
#define CW_HAS_SSR_MASK 1
  /* Fade a reflection as its hit approaches a view edge. Fraction of
   * the shorter view dimension (0 to 0.5). Zero preserves hard edges. */
  float ssr_edge_fade;
#define CW_HAS_SSR_EDGE_FADE 1
  /* screen-space bounce light and AO: three.js r187's SSGINode (SSILVB) at
   * half resolution over the same G-buffer plus the surfaces' diffuse
   * colour; composited as r187's example does (colour x AO + diffuse x GI).
   * With SSGI on, the G-buffer also holds every opaque MeshLambertMaterial
   * (its view normal and diffuse colour: colour, map and vertex colours;
   * roughness 1 and metalness 0, so SSR never reflects in it), so a world
   * lit by baked light (light maps, emissive, a surface that writes
   * emissive) gets the AO and the bounce too: its lit colour, baked light
   * and all, times the AO, plus the bounce times its diffuse colour. The
   * Ultra effects preset only, unless ssgi_presets says lower */
  bool ssgi;
  /* the lowest effects preset SSGI runs on (CW_SSGI_ULTRA_ONLY, the default: Ultra only). Below Ultra the game's
   * values are kept but capped: High as authored, Medium one direction (slice) of at most 8 steps, Low one of at
   * most 6, Very Low one of at most 4; half resolution on every preset. Ultra draws as authored */
  cw_ssgi_presets ssgi_presets;
  float ssgi_radius;        /* 12: r187's radius (screen-space sampling) */
  float ssgi_intensity;     /* 10: r187's giIntensity */
  float ssgi_ao_intensity;  /* 1 */
  float ssgi_thickness;     /* 1 */
  int ssgi_slices;          /* 2 (r187's example) */
  int ssgi_steps;           /* 8 (r187's example) */
  /* depth of field: a lens's blur away from the focus distance (a portrait,
   * a menu showcase, a cut scene). Full resolution gather in the HDR image
   * before bloom: each pixel's circle of confusion from its view depth,
   * 32 taps on a golden-angle disk; a farther sample counts only up to the
   * pixel's own blur, so a sharp subject never takes the blurred background's
   * colour while a blurred foreground spreads over what is behind it.
   * Off on the Low effects preset */
  bool dof;
  float dof_focus_distance; /* 3: view distance that is sharp (world units) */
  float dof_focus_range;    /* 1: depth around it that stays sharp */
  float dof_blur;           /* 8: largest blur radius, in pixels of a 1080 line image (scaled with the height) */
  float dof_near_blur;      /* 0.5: the blur in front of the focus, as a share of dof_blur (a lens blurs both sides) */
  /* automatic exposure (eye adaptation): the picture's average brightness (the mean of log luminance over the
   * frame) is brought to auto_exposure_key, within auto_exposure_min_ev .. auto_exposure_max_ev stops of the
   * exposure set above, which stays the base: exposure_ev is the exposure compensation. It moves there
   * gradually, by 1 - e^(-seconds x speed) of the way, never in a step: fast when the picture got brighter
   * (stepping out into daylight), slower when it got darker (eyes getting used to a cave). The first frame,
   * and the frame after cw_pipeline_exposure_reset, start adapted. It runs on every graphics preset (it is a
   * few tiny passes), since a preset must not change how bright the picture is, and its clock is the frame
   * clock, so a deterministic run adapts the same on every host */
  bool auto_exposure;             /* false */
  float auto_exposure_key;        /* 0.18: the average scene-linear brightness the picture is brought to (middle grey) */
  float auto_exposure_min_ev;     /* -3: the most the automatic part may darken, in stops */
  float auto_exposure_max_ev;     /* 3: the most it may brighten */
  float auto_exposure_speed_up;   /* 3: toward a brighter picture (the exposure falling), 1 / seconds */
  float auto_exposure_speed_down; /* 1: toward a darker picture (the exposure rising), 1 / seconds */
  /* motion blur: what moved while the shutter was open is smeared along its motion, from the velocity target,
   * so the camera's motion and each moving mesh's own blur alike (a spinning wheel, a swung arm, a fast pan). A
   * moving thing blurs past its outline over what stands still behind it; nothing still is blurred by what
   * moves behind it, the first person viewmodel stays sharp, and the UI is drawn after it. Off on the Very Low
   * and Low presets, 0.6 of the samples on Medium, 1.5 times on Ultra. Off while the player's reduced motion
   * setting is on (cw_ui_set_reduced_motion, cartwheel/ui.h) */
  bool motion_blur;               /* false */
  float motion_blur_shutter;      /* 0.5: the share of the frame time the shutter is open (a film camera's 180 degrees) */
  int motion_blur_samples;        /* 10: reads along the motion, a pixel (1..32) */
  float motion_blur_max;          /* 32: the longest blur, in pixels of a 1080 line image (scaled with the height) */
  /* glints: what is brighter than glint_threshold (a lamp, a spark, a gem's highlight, sun glitter on water)
   * throws thin star rays, as a camera's star filter does. Drawn at a quarter of the frame's size and added in
   * scene-linear light before the tone curve; a light's rays keep its colour. Off on the Very Low and Low presets */
  bool glints;                    /* false */
  float glint_threshold;          /* 2: scene-linear brightness above which a pixel throws rays */
  float glint_intensity;          /* 0.2: the rays' strength */
  float glint_length;             /* 0.12: a ray's reach, as a share of the frame's height */
  int glint_points;               /* 4: rays a light throws (4, 6 or 8) */
  float glint_rotation;           /* 0.35: the star's turn, radians */
  bool meshlet_culling;          /* WebGPU: variable clusters for full-range triangle culling, off by default */
  bool meshlet_occlusion;        /* WebGPU: test meshlets against occlusion_cull depth, off by default */
  /* Screen-space contact shadows. A live DirectionalLight3D enables the pass. */
  cw_node contact_light;          /* PostProcess path relative to the node, empty disables */
  float contact_length;           /* maximum ray length in world units (0.25) */
  float contact_thickness;        /* view depth tolerance in world units (0.06) */
  float contact_strength;         /* maximum darkening (0.45) */
  int contact_steps;              /* samples per pixel (12, up to 32) */
} cw_post_settings;

/* ── the pass context ──────────────────────────────────────────────── */

typedef struct cw_pass_ctx {
  cw_tree *tree;
  cw_pipeline *pipeline;
  const cw_post_settings *settings;
  t3_renderer *renderer;    /* the tree's three.c renderer (NULL before the first scene draw) */
  t3_scene *scene3d;
  t3_camera *camera;        /* projection jittered when TAA is on */
  cw_node camera_node;
  int width, height;        /* the frame in pixels */
  uint64_t frame;           /* frames this pipeline has rendered (0 first) */
  double time;              /* seconds (cw_time) */
  double alpha;             /* fixed-step interpolation of this frame */
  float jitter[2];          /* this frame's projection jitter, pixels (0 without TAA) */
  bool hdr;                 /* colour is scene-linear HDR (the scene target is RGBA16F) */
  bool offscreen;           /* false on the direct path (no scene target) */
  /* the scene target: HDR colour + depth texture (NULL on the direct path) */
  const cw_rt *scene;
  const cw_rt *velocity;    /* RG16F, when an enabled pass reads CW_RES_VELOCITY */
  /* the depth texture that is safe to SAMPLE in this phase: in SKY / EFFECTS
   * a copy of the scene depth (the scene FBO's own depth is attached for
   * depth testing; sampling it would be a feedback loop), made only when an
   * active pass of those phases reads CW_RES_DEPTH; in POST the scene depth
   * itself. 0 when there is none. Depth is non-linear [0, 1] window depth;
   * view-space z = linearize with ctx->proj (see cw_pass_linear_depth_params). */
  unsigned depth_tex;
  const cw_rt *output;      /* the final image (fbo 0 = the screen) */
  /* POST phase: the image to read and the target to write */
  const cw_rt *src, *dst;
  /* camera matrices (column major, three.js layout), unjittered, this frame
   * and the previous one (equal on the first frame) */
  t3_mat4 view, proj, view_proj, inv_proj, inv_view_proj, prev_view_proj;
  /* a POST pass that wrote its result somewhere else than dst (a history
   * buffer) sets this: the chain continues from it. */
  const cw_rt *result;
  void *user;
  /* Split screen in one pass (cw_pipeline_set_views_array): view_count > 0 in that run. A pass with
   * views = CW_PASS_VIEWS_EACH runs once per view: camera, camera_node and the matrices are that view's,
   * view_index its index and view_rect its rectangle in the target (pixels, x and y from the bottom left, the
   * target rows as every offscreen target holds them); its fullscreen draws are scissored to the rectangle
   * (cw_pass_fullscreen keeps v_uv in target space: rebuild positions from cw_pass_view_uv's mapping) and
   * geometry it draws itself goes through cw_pass_view_viewport. width and height stay the target's. */
  int view_count, view_index;
  int view_rect[4];
} cw_pass_ctx;

typedef struct cw_pass_desc {
  const char *name;         /* unique in the pipeline (copied); "bloom" */
  cw_pass_phase phase;
  int order;                /* within the phase, ascending */
  uint32_t reads, writes;   /* CW_RES_* */
  bool disabled;            /* start disabled (cw_pipeline_set_pass_enabled turns it on) */
  /* POST writers: dst has the format of src unless the pass turns HDR into
   * display values (the tonemap pass): then dst is RGBA8 */
  bool ldr_output;
  /* optional: called each frame before scheduling; false skips the pass this
   * frame (and its reads do not count). For passes driven by settings. */
  bool (*active)(const cw_pass_ctx *ctx, void *user);
  void (*execute)(cw_pass_ctx *ctx, void *user);
  void (*destroy)(void *user); /* when removed or the pipeline is freed */
  void *user;
  /* execute works on WebGPU (cartwheel/gpu.h): it draws through the
   * backend-neutral helpers below (cw_pass_use, cw_pass_fullscreen, ...) with
   * a WGSL program on WebGPU, or records its own WebGPU passes. On a WebGPU
   * run a pass without it is skipped (logged once): GL calls there would
   * trap. Ignored on GL. */
  bool webgpu;
  /* Split screen in one pass: how the pass takes several views over one target (cw_pipeline_set_views_array).
   * NONE (the default): it cannot, and a frame with it active draws each view on its own as before. EACH: it runs
   * once per view and draws only in that view's rectangle (cw_pass_ctx.view_rect). ONCE: it runs once for every
   * view (camera independent work, or the scene pass, which draws through a t3_array_camera). */
  uint8_t views;
} cw_pass_desc;
enum { CW_PASS_VIEWS_NONE, CW_PASS_VIEWS_EACH, CW_PASS_VIEWS_ONCE };

/* The tree's pipeline (created on first call; freed with the tree). */
cw_pipeline *cw_pipeline_of(cw_tree *t);
/* Add a pass. Returns false (and logs) when the name is taken. */
bool cw_pipeline_add_pass(cw_pipeline *p, const cw_pass_desc *d);
/* Remove a pass (its destroy runs). False when there is none by that name. */
bool cw_pipeline_remove_pass(cw_pipeline *p, const char *name);
/* The user switch of a pass (built-ins included: "scene", "bloom", ...);
 * active() still decides per frame. False (logged) for an unknown name. */
bool cw_pipeline_set_pass_enabled(cw_pipeline *p, const char *name, bool on);
/* Whether a pass of that name is registered (enabled or not). */
bool cw_pipeline_has_pass(cw_pipeline *p, const char *name);

#define CW_HAS_PREPASS_LAYERS 1 /* cw_post_settings.depth_prepass_layers */
#define CW_HAS_SCENE_GRADE 1 /* (for code that builds against engines before it: the scene grade and the scene exposure) */
/* A scene-linear grade of the app's, run by the tonemap pass on each pixel before its tone curve (after the exposure
 * the app's passes applied and bloom's composite, before the curve's own exposure): one full-frame pass fewer than an
 * app pass of its own (POST phase, between bloom and tonemap), and bloom's composite can then go into the tonemap pass
 * too, another one fewer. The picture is the same as such a pass writing an RGBA16F target: the graded value is
 * rounded as that target would hold it.
 *   glsl: defines `vec3 cw_scene_grade(vec3 c, vec2 uv)` (GLSL ES 3.0), wgsl: `fn cw_scene_grade(c: vec3f, uv: vec2f)
 *   -> vec3f`; c the scene-linear colour, uv the pixel's place in the view (0..1, y down on both backends as the
 *   other post passes read it). They read two vec4 parameters, u_sg0 and u_sg1 in GLSL, u.u_sg0 and u.u_sg1 in WGSL
 *   (cw_pipeline_set_scene_grade_params). Both are needed (the cart picks its backend at run time); NULL for both
 *   removes the grade. The pipeline keeps copies. With a grade set, the Low and Very Low presets keep FXAA and the
 *   height fog in passes of their own (they are fused into the tonemap pass only without one).
 * Needs the tonemap pass (an HDR scene: PostProcess hdr); without it the grade is not applied. */
void cw_pipeline_set_scene_grade(cw_pipeline *p, const char *glsl, const char *wgsl);
/* The scene grade's parameters (u_sg0 = a, u_sg1 = b; NULL leaves that one as it was; both start at zero). */
void cw_pipeline_set_scene_grade_params(cw_pipeline *p, const float a[4], const float b[4]);

/* An exposure of the app's (a scale per channel: an exposure times a white balance) applied to the scene's colour
 * before bloom, so bloom's threshold sees the exposed picture: bloom's first level and its composite read the scene
 * times it, and so does the tonemap pass (the scene's value rounded as an RGBA16F target holds it). The picture of an
 * app POST pass of its own that writes max(colour, 0) x rgb before bloom, one full-frame pass fewer (bloom's glow,
 * at half size, takes the scale before its bilinear reads instead of after them: a rounding difference). NULL
 * removes it. The PostProcess exposure still applies in the tone curve, after bloom. Automatic exposure measures the
 * scene before this scale. With it set, the Low and Very Low presets keep FXAA and the height fog in passes of their
 * own. */
void cw_pipeline_set_scene_exposure(cw_pipeline *p, const float rgb[3]);

#define CW_HAS_SCENE_EXPOSURE_TEXTURE 1
/* How cw_pipeline_set_scene_exposure_texture reads its texel t. */
typedef enum {
  CW_EXPOSURE_TEXEL_RGB,   /* the scale is t.rgb */
  CW_EXPOSURE_TEXEL_EV100, /* a photographic camera: EV100 in t.r and a gain per channel in t.g, t.b, t.a (a metered
                            * white balance; 1, 1, 1 for none): the scale is t.gba / (1.2 x 2^t.r), the exposure that
                            * renders a scene metered at that EV100 as middle grey (Lagarde and de Rousiers) */
} cw_exposure_texel;
/* The scene exposure read on the GPU: a 1 x 1 texture an app's pass wrote this frame (a metering pass's state, with no
 * read back to the CPU) gives the scale, times cw_pipeline_set_scene_exposure's rgb when that is set too (a white
 * balance of the app's). Applied where cw_pipeline_set_scene_exposure applies its scale (bloom's first level and its
 * composite, the tonemap pass's read): the picture of an app POST pass of its own before bloom that multiplies the
 * frame by the texel's scale, one full-frame pass fewer. The texture is read in the frame's bloom and tonemap passes,
 * so a pass that ping-pongs its targets sets the one it wrote, each frame (the setter costs nothing; only turning the
 * texture on or off, or changing how it is read, builds the programs again). NULL removes it. Needs an HDR scene
 * (PostProcess hdr: the tonemap pass); a pipeline without the texture draws as before, byte for byte. */
void cw_pipeline_set_scene_exposure_texture(cw_pipeline *p, const cw_rt *texel, cw_exposure_texel decode);
/* A highlight roll-off after the scene exposure (cw_pipeline_set_scene_exposure and / or its texture): a colour whose
 * brightest channel m is over knee is scaled by (knee + r (1 - e^((knee - m) / r))) / m, r = max - knee, so it nears
 * max without passing it and keeps its hue (the channels keep their ratios); under knee nothing changes. Bloom then
 * glows from what is rolled off, as it would from an app pass that did it (bloom's first level rolls off its bilinear
 * reads, where such a pass rolled off each pixel before them: highlights' edges glow a little differently). max <=
 * knee turns it off (the default). */
void cw_pipeline_set_scene_highlight_rolloff(cw_pipeline *p, float knee, float max);

#define CW_HAS_SCENE_HIGHLIGHT_COMPRESSION 1
/* A local highlight compression in the tonemap pass, after the scene exposure and bloom's composite and before the scene
 * grade and the tone curve: bright regions are brought down toward the curve's range while the texture inside them keeps
 * its contrast and the colour stays the surface's (a sunlit floor many times white keeps its grain and its sand colour
 * instead of flattening to white or cream).
 * Each pixel's brightest channel, in log2 at the curve's input (after the scene exposure, its texture and the PostProcess
 * exposure), splits into a base, its neighbourhood's, and the detail above it. Over `pivot` (that value; 1 is where a
 * linear curve reaches white) the base keeps `ratio` of its stops (0.25: a region 4 stops over the pivot ends 1 stop
 * over; 0: flattened to the pivot), with a soft knee a stop wide; the detail is kept, so the texture's contrast stays as
 * it was, and the channels are scaled alike (the hue holds). A pixel under the knee (half a stop under the pivot) with no
 * highlight beside it is left as it is, and one more than half a stop under the knee is left whatever is beside it.
 * The neighbourhood: the frame's log brightest channel at half its size (bloom's first level writes it in its alpha
 * when bloom runs on a half-float chain; else one small pass before bloom, "highlight_base"), read by joint bilateral
 * upsampling from five reads, the pixel's and four 8 pixels away: the reads count by how near they are to the
 * pixel's own value (within about `edge_stops`), and the base stays within a third of `edge_stops` of it, so a
 * highlight's rim is compressed as its middle is (no bright or dark line round a pool). A pixel well under the brightest
 * read round it (an edge's antialiasing, which mixes a little of a highlight many times brighter into the dark beside
 * it) has the part over its own base brought down as that highlight is, so no pale outline is left where it was.
 * `saturation` (0 to 2): the light that clips is often whiter than the surface it falls on looks (a white sun on
 * sand), and a curve's shoulder whitens it more, so brought down it reads as a grey or cream decal on a warm floor.
 * The compressed colour's ratios to its brightest channel are raised to 1 + saturation x w, w growing with the stops
 * the region lost (full from 2.5): 0 keeps the light's own colour, 1 to 2 gives a pool of sun the colour of the lit
 * surface. A region just over the pivot (a sunlit wall) loses little and keeps its colour.
 * edge_stops a little over the texture's own range (0.6 to 1.5) keeps the most texture with the thinnest rims. Bloom
 * glows from the frame before the compression and its glow is compressed with the frame. With the highlight roll-off
 * (cw_pipeline_set_scene_highlight_rolloff) set too, the tonemap pass rolls off after the compression (what it leaves
 * over the knee), so the roll-off no longer flattens a highlight before the compression reads its texture (bloom's
 * levels still glow from the rolled-off frame). pivot <= 0 or ratio >= 1 turns it off (the default; a pipeline without
 * it draws as before, byte for byte). Needs an HDR scene (PostProcess hdr). */
void cw_pipeline_set_scene_highlight_compression(cw_pipeline *p, float pivot, float ratio, float edge_stops, float saturation);
/* The texture inside a compressed highlight, scaled by `gain` (1 to 8; 1, the default, keeps it as it was): the stops
 * a pixel stands over or under its neighbourhood's base (at most a third of edge_stops either way) times gain, ramped
 * in with the stops the region lost (full from 2.5), so a region just over the pivot keeps its own. For a grade whose
 * shoulder flattens what the compression leaves near white: a pool of sun many times white, brought down to where the
 * curve is nearly flat, keeps its grain only scaled up by about what the curve takes (2 to 4). */
void cw_pipeline_set_scene_highlight_detail(cw_pipeline *p, float gain);

/* Settings (read/write). A PostProcess node in the tree overwrites them every
 * frame: set its properties instead when there is one. */
cw_post_settings *cw_pipeline_settings(cw_pipeline *p);
/* Prewarm of post passes turned on later. A pass the settings switch on (ssr, ssr_backdrop, ssgi, ssao, dof, motion
 * blur, ...) builds its programs, WebGPU pipelines and targets on the first frame it runs, and SSR or SSGI also put the
 * gi part on every lit material of the scene, whose programs are then built for the scene and its G-buffer: on
 * WebGPU 80 to 190 ms in one frame of a style change that first turns SSR on. Pass the settings the game will turn on
 * (a copy of cw_pipeline_settings with those passes on, or a PostProcess node's settings as they will be): at the next
 * render of the whole scene, each pass they turn on and the current settings do not runs once with them, in the shadow
 * and post phases, its picture drawn into a target of its own, and every material it touches (the gi part's
 * programs, in the scene and the G-buffer) drawn once; nothing of it reaches the frame. Its first frame on then costs
 * what any later frame does. The settings are kept: a scene app (cw_scene_app) runs the prewarm again at the end of
 * its warm-up, under the loading screen (call this in init or the warm-up), and at the end of each loading phase
 * (cw_loading_begin), when the scene is whole; call it again after building more of the scene to prewarm that too.
 * Only passes off now run (one already on keeps its settings), and only what a pass draws by itself: a setting that
 * changes the scene target (msaa, hdr) is not prewarmed. Given settings, the prewarm also draws the scene once more
 * with every object shown (hidden ones, instanced meshes of no instances), so what a style shows later builds nothing
 * either. A material property a style
 * changes (a clear coat, a blend mode) still builds its program when it changes. NULL forgets the settings. */
void cw_post_prewarm(cw_pipeline *p, const cw_post_settings *later);
/* Post prewarm renders made on the pipeline so far (renders in which a pass ran for cw_post_prewarm). */
int cw_pipeline_post_prewarms(cw_pipeline *p);
/* The program states the tree's last frame needed and none of the app's
 * program tables has, one per line ("" when none). A cart skips those draws;
 * a native build with CW_THREE_BUILDER builds them at run time. Either way
 * each line belongs in the app's table (cmake/programs.cmake: run
 * tools/programs.mjs). Also the debug fields "cw.three.missing" (the count)
 * and "cw.three.missing_states" (the lines of every tree, a Backdrop's or a
 * SubViewport's world included, kept for the run; the gates fail on them), and the
 * "pipeline" command. */
const char *cw_pipeline_missing_states(cw_tree *t);

/* Light units: physical, three.js r187's (r155+ made them its only ones):
 *   DirectionalLight3D.energy   illuminance, lux-like (E; diffuse radiance =
 *                               albedo x E x cos / PI)
 *   Omni/SpotLight3D.energy     luminous intensity, candela-like: E = I / d^2
 *                               (decay 2), windowed to 0 at range when > 0
 *   WorldEnvironment ambient / hemi energies: irradiance, as directional
 * Sensible values with exposure 1 and AgX: a sun of 3-5, room lamps of
 * 10-50 a few metres away, ambient 0.05-0.3. Real photometric values (a sun
 * of 100000 lux) work too with exposure_ev around -14 (a camera's EV100). */

/* Automatic exposure starts over: the next frame is fully adapted to what it shows (after a cut to another
 * place, a level load, a fade from black), instead of adapting from where the last picture left it. */
void cw_pipeline_exposure_reset(cw_pipeline *p);

/* Render one frame of the tree into the output (the bound default
 * framebuffer unless cw_pipeline_set_output), w x h pixels. The scene runner
 * calls this; apps without the runner call it from their render callback. */
void cw_pipeline_render(cw_tree *t, int w, int h, double alpha);
/* Render into this target instead of the screen (NULL = the screen). The
 * target is not owned. */
void cw_pipeline_set_output(cw_pipeline *p, const cw_rt *rt);
/* The app's render callback, run as the "app" OVERLAY pass (order 0). */
void cw_pipeline_set_app_render(cw_pipeline *p, void (*render)(void *user, double alpha), void *user);

/* ── views (splitscreen) ───────────────────────────────────────────── */

/* A view: a Camera3D drawn into a rectangle of the output (fractions of
 * it, x / y from the top left). With two or more views the pipeline renders
 * the 3D scene once per view (each through its own camera, at its own size,
 * with the post chain minus TAA, whose history one camera owns; the shadow
 * maps are drawn once, for the first view, and the others reuse them), lays the
 * pictures into their rectangles, then runs the overlays (the app's HUD,
 * debug draw) once over the whole output: a HUD reads the rectangles back
 * with cw_pipeline_views. */
#define CW_MAX_VIEWS 4
typedef struct cw_view {
  cw_node camera;
  float x, y, w, h;
} cw_view;
/* Set the views (n <= 1: the tree's current camera fills the output, as
 * without views). Copied. */
void cw_pipeline_set_views(cw_pipeline *p, const cw_view *views, int n);
/* The views in use (0 when a single camera fills the output). */
int cw_pipeline_views(cw_pipeline *p, const cw_view **views);
/* A split of the output for n players: 2 side by side (top / bottom when
 * the output is taller than wide), 3 and 4 as quadrants (3 leaves the last
 * quadrant to the HUD), cameras taken in order. Returns the count set. */
int cw_pipeline_split(cw_pipeline *p, const cw_node *cameras, int n);
/* Called before each view's 3D picture is drawn, with the view's index:
 * something can be posed one way in one player's view and another way in
 * the rest (a player's own replay, say). NULL: none. Shared work is done
 * with the first view, as the hook left it: the shadow maps, and the
 * scene's world matrices (what a hook moves for a later view, it updates
 * itself, t3_object_update_world_matrix). */
void cw_pipeline_set_view_hook(cw_pipeline *p, void (*hook)(int view, void *user), void *user);
/* every view: an object's mask when it has none (cw_object_set_views) */
#define CW_VIEWS_ALL 0xFFFFFFFFu
/* Per-view visibility: draw o, and everything below it, only in the split screen views whose bit is set in views
 * (bit k = view k of cw_pipeline_set_views). CW_VIEWS_ALL (every object's default) takes o out again. A mask under
 * a masked object narrows it (both must allow a view). It is the declarative form of a view hook that shows and
 * hides: a player's own model near up only in its view, the others' far ones, a level of detail chosen per view, an
 * object a player has collected gone from that player's view. Unlike a hook it keeps a frame in one pass
 * (cw_pipeline_set_views_array). The object's own visible still hides it everywhere. Shadows: each view's clustered
 * spot and omni lights (the shadow atlas) cast what that view draws, as in a frame drawn view by view; the other
 * shadow maps (the sun's, three.c's own lights') are drawn once a frame from what view 0 draws (as a frame drawn view
 * by view draws them in view 0's run): an object outside view 0 casts none of those. Masks apply only with two views or more; a single view and a SubViewport's camera draw
 * everything. A light can carry a mask only for every view (a frame with a light drawn in
 * some views only is drawn view by view). The object is held until its mask is cleared or it leaves every scene.
 * Set masks before the frame renders (in the update or a render callback), never from a view hook. */
void cw_object_set_views(t3_object *o, uint32_t views);
/* o's mask (CW_VIEWS_ALL when it has none) */
uint32_t cw_object_views(const t3_object *o);
/* cw_object_set_views on a Node3D's object (cw_node3d_object): a node that changes its object later loses it */
void cw_node3d_set_views(cw_node n, uint32_t views);
/* Opt in to motion vectors for CPU-deformed positions on opaque Mesh,
 * SkinnedMesh and InstancedMesh objects. Instances must share one shape
 * without morph targets. Off by default. Mark the Float32 xyz position
 * attribute T3_DYNAMIC_DRAW, keep vertex order stable and bump its version
 * after writing. A new geometry or attribute starts with no prior motion.
 * Uses 12 CPU bytes per vertex plus the previous shape texture on movement.
 * Set before rendering. Requires a pass reading velocity. */
void cw_velocity_track_dynamic_positions(cw_tree *tree, bool enabled);
/* Match each active slot of an instanced mesh to its slot in the previous
 * rendered frame for motion vectors. Use -1 for a spawn or teleport, which
 * inherits the mesh's world motion and any shared shape change.
 * Call before rendering, after setting
 * the active count. Copies count entries. The last valid call applies to the
 * next velocity update only. Keep indices stable when omitting this call.
 * Returns false for absent pose history, scale-only terrain cells, a count
 * mismatch or invalid indices. No simulation state is changed. */
bool cw_velocity_remap_instances(cw_tree *tree, const t3_object *mesh, const int *previous, int count);
/* Splitscreen's post chain, shared: each view runs only the post passes that
 * read its depth or motion (SSAO, say) and keeps its picture in HDR; the
 * views are laid out first and the rest of the chain (bloom, tone mapping,
 * the grade, anti-aliasing, lens effects) runs once over the whole output.
 * A view then costs its 3D and those passes, not a whole chain (the CPU
 * records each pass once a frame instead of once a view). The vignette and
 * the bloom are the screen's then, not each view's: a glow can cross a seam.
 * Off by default. */
void cw_pipeline_set_views_shared_post(cw_pipeline *p, bool shared);
/* Split screen in one pass (needs the shared post chain): the views are drawn into one target, the scene in one
 * three.c render with a t3_array_camera (on WebGPU one such render a view, below; each view culled and sorted by its
 * own camera, one render pass, the frame's uploads once) and every other pass that reads a view's camera once per
 * view inside its rectangle. The picture is the per-view one. A frame where an active pass cannot draws each view on
 * its own, as without it: a pass with CW_PASS_VIEWS_NONE (a game's own pass that does not say; of the built-in
 * ones the velocity, TAA, motion blur, depth of field, exposure, underwater and TerrainSet3D passes), a view hook,
 * the sun's cascades, a VisibilityManager with occlusion culling, impostors or a level of detail per mesh, a light
 * drawn in some views only, on GL the views on both sides of a water surface. What a hook showed and hid per view,
 * cw_object_set_views says without one. On by default. Geometry drawn for one view only (a terrain's patches and
 * scatter, an object drawn in some views) sits on layers 28 to 31 in such a frame: keep a game's own objects off
 * them. Each view is drawn up to its opaque passes and sent to the GPU in turn (submitted on WebGPU, flushed on GL:
 * the GPU starts on a view while the CPU prepares the next; the debug request "pipeline views_submit 0" records
 * every view first).
 * cw_pipeline_views_array_used says what the last frame did. */
void cw_pipeline_set_views_array(cw_pipeline *p, bool on);
/* The last frame's split screen ran in one pass (false: each view on its own, or no split); why not names the
 * first pass that could not (NULL when it ran, or for a view hook / no split). */
bool cw_pipeline_views_array_used(cw_pipeline *p, const char **why_not);

/* ── targets ───────────────────────────────────────────────────────── */

/* A target of your own (a sub-viewport, a render-to-texture output for
 * cw_pipeline_set_output): colour of format f, plus a DEPTH_COMPONENT24
 * texture when with_depth. NULL (logged) when the host cannot render that
 * format. Needs the GL context. */
cw_rt *cw_rt_new(int w, int h, cw_rt_format f, bool with_depth);
/* Free a target from cw_rt_new (NULL is fine); not one from the pool. */
void cw_rt_free(cw_rt *rt);

/* Estimated attachment storage owned by one pipeline, in bytes. Color
 * and depth only, excluding driver padding, the output, scene assets and
 * standalone targets. Peak is sampled before trimming at frame end. */
typedef struct cw_target_memory {
  uint64_t budget, total, peak, pooled, persistent, msaa, warm;
  uint64_t reclaimed; /* cumulative bytes trimmed under budget pressure */
  int evictions;
  const char *largest_key; /* largest persistent target, NULL if none */
  uint64_t largest_bytes;
} cw_target_memory;
/* Soft ceiling in bytes. Zero disables budget trimming. After all views,
 * evict idle scratch targets oldest first. Current-frame targets, named
 * histories and pinned prewarm allocations survive even above budget. */
void cw_pipeline_target_budget(cw_pipeline *p, uint64_t bytes);
/* Read the current estimate without querying the driver. */
cw_target_memory cw_pipeline_target_memory(const cw_pipeline *p);

/* A pooled target, the caller's until the end of the frame. Same size and
 * format targets are reused across frames, so this costs no allocation in a
 * steady state. with_depth adds a DEPTH_COMPONENT24 texture. */
const cw_rt *cw_pass_rt(cw_pass_ctx *ctx, int w, int h, cw_rt_format f, bool with_depth);
/* Hand a pooled target back early (it can be reused by the next request). */
void cw_pass_rt_release(cw_pass_ctx *ctx, const cw_rt *rt);
/* A target owned by the pipeline under a name ("taa.history0"), (re)created
 * at this size and format; *fresh is set true when its contents are new
 * (undefined) and false when they survive from the previous frame. */
const cw_rt *cw_pipeline_rt_persistent(cw_pipeline *p, const char *key, int w, int h, cw_rt_format f, bool *fresh);

/* ── helpers for pass code ─────────────────────────────────────────── */

/* Compile + link a full-screen program: fs is GLSL ES 3.00 fragment source
 * after the version line (precision highp is prepended; `in vec2 v_uv` is
 * provided). Returns 0 and logs the compiler output on failure. GL only (a
 * WebGPU run logs an error and returns 0: use cw_pass_program_wgsl). */
unsigned cw_pass_program(const char *name, const char *fs);
/* The WebGPU counterpart: a full-screen program from a WGSL fragment module.
 * The engine supplies the vertex stage (one triangle) and prepends:
 *
 *   struct CwTarget { size: vec2f, flip: f32, pad: f32 };
 *   @group(1) @binding(0) var<uniform> cw_target: CwTarget;
 *   @group(1) @binding(1) var cw_linear: sampler;   // linear, clamp to edge
 *   @group(1) @binding(2) var cw_nearest: sampler;  // nearest, clamp to edge
 *   fn cw_frag_coord(p: vec4f) -> vec2f  // GL's gl_FragCoord.xy (y from the bottom)
 *   fn cw_load(t: texture_2d<f32>, uv: vec2f) -> vec4f  // GL's NEAREST texture(t, uv)
 *
 * The module defines `@fragment fn fs(@builtin(position) pos: vec4f,
 * @location(0) uv: vec2f) -> @location(0) vec4f` (uv is GL's v_uv: (0, 0) at
 * the bottom left of the image) and its own resources in group 0:
 *   @group(0) @binding(0) var<uniform> u: <a struct of your own>
 *       the uniform block: cw_pass_uniform* write its members by name
 *       (f32 / i32 / u32 / vec2f / vec3f / vec4f / mat4x4f), values persist
 *       per program as GL uniforms do;
 *   @group(0) @binding(k + 1) var <name>: texture_2d<f32> | texture_3d<f32>
 *       texture unit k (cw_pass_bind_texture / cw_pass_bind_texture_3d); a
 *       texture read with textureLoad / cw_load and never given to a
 *       textureSample* call is bound unfilterable (ctx->depth_tex, R32F).
 * Sample with textureSampleLevel(..., 0.0) (WGSL needs uniform control flow
 * for textureSample). Offscreen targets keep GL's row order, so a GLSL
 * program ports line for line. Returns 0 (logged) on a WGSL error; GL runs
 * get 0 and an error. */
unsigned cw_pass_program_wgsl(const char *name, const char *wgsl);
/* Use a program for the following cw_pass_fullscreen calls (glUseProgram on
 * GL). */
void cw_pass_use(unsigned prog);
/* Blending of the following draws (reset to NONE before every pass). */
typedef enum {
  CW_PASS_BLEND_NONE,
  CW_PASS_BLEND_PREMUL, /* ONE, ONE_MINUS_SRC_ALPHA */
  CW_PASS_BLEND_ADD,    /* ONE, ONE */
  CW_PASS_BLEND_ALPHA,  /* SRC_ALPHA, ONE_MINUS_SRC_ALPHA */
} cw_pass_blend;
/* Blend the following draws with b (GL glBlendFunc; part of the pipeline key on WebGPU). */
void cw_pass_set_blend(cw_pass_blend b);
/* Depth of the following draws on a target with depth: test (LESS) and
 * write (reset to off before every pass). write without test always writes
 * (a full-screen pass that outputs depth). */
void cw_pass_set_depth(bool test, bool write);
/* Clear the bound target's colour (and depth to 1). */
void cw_pass_clear(float r, float g, float b, float a, bool depth);
/* Split screen in one pass (cw_pass_ctx.view_count > 0): the view's rectangle as a uv transform of the target,
 * (x, y, w, h) with local = (v_uv - xy) / wh, for a shader that rebuilds a position from its uv; (0, 0, 1, 1) in
 * any other run. */
void cw_pass_view_uv(const cw_pass_ctx *ctx, float out[4]);
/* Geometry a pass draws itself (not cw_pass_fullscreen) into the bound target, from the view's camera: the
 * viewport and scissor to the view's rectangle. Does nothing outside a one-pass split screen run. */
void cw_pass_view_viewport(const cw_pass_ctx *ctx);
/* One full-screen triangle (no buffers; needs a bound program). */
void cw_pass_fullscreen(void);
/* Procedural geometry without buffers: `vertices` vertices as a triangle
 * list, positioned by the program's own vertex stage from the vertex index
 * (gl_VertexID / @builtin(vertex_index)): a GLSL program from
 * cw_pass_program_vs, or a WGSL module that defines `@vertex fn vs`. On
 * WebGPU that vertex stage writes clip z as (z + w) / 2 for GL's depth range
 * and multiplies clip y by cw_target.flip (offscreen targets keep GL's row
 * order). */
void cw_pass_draw(int vertices);
/* cw_pass_program with a vertex stage of its own (GLSL ES 3.00 after the
 * version line) for cw_pass_draw. */
unsigned cw_pass_program_vs(const char *name, const char *vs, const char *fs);
/* Bind tex to texture unit `unit` (GL_TEXTURE_2D). On WebGPU tex is the
 * registry id a cw_rt carries (rt->tex), ctx->depth_tex, or a LUT's. */
void cw_pass_bind_texture(int unit, unsigned tex);
/* The same for a 3D texture (GL_TEXTURE_3D: a colour-grading LUT's). */
void cw_pass_bind_texture_3d(int unit, unsigned tex);
/* A texture of your own for pass programs (a lookup table, a noise image, a
 * CPU-made mask): w x h texels of format f, uploaded once. RGBA8 and R8 take
 * bytes, RGBA16F / RG16F / R16F take IEEE halves, packed rows (no padding),
 * row 0 first as glTexImage2D takes it (row 0 is v = 0, the bottom, in
 * GLSL's texture() and in WGSL through the offscreen row order). Linear
 * filtered, clamped to the edge, no mips. Returns an id for
 * cw_pass_bind_texture on GL and WebGPU alike, 0 (logged) on bad arguments.
 * Needs the GPU (init or later). Free it with cw_pass_texture_free. */
unsigned cw_pass_texture_new(int w, int h, cw_rt_format f, const void *texels);
/* Free a texture from cw_pass_texture_new (0 is fine). */
void cw_pass_texture_free(unsigned tex);
/* Bind and set the viewport to a target (NULL = the output). */
void cw_pass_bind_target(cw_pass_ctx *ctx, const cw_rt *rt);
/* (near, far, is_orthographic) of ctx->camera, for shaders that linearize
 * window depth: perspective z_view = n*f / (f - d*(f - n)) (negated). */
void cw_pass_linear_depth_params(const cw_pass_ctx *ctx, float out[3]);
/* Uniform setters by name, cached per program (the location lookup happens
 * once). */
void cw_pass_uniform1f(unsigned prog, const char *name, float v);
/* vec2 */
void cw_pass_uniform2f(unsigned prog, const char *name, float x, float y);
/* vec3 */
void cw_pass_uniform3f(unsigned prog, const char *name, float x, float y, float z);
/* vec4 */
void cw_pass_uniform4f(unsigned prog, const char *name, float x, float y, float z, float w);
/* int or sampler unit */
void cw_pass_uniform1i(unsigned prog, const char *name, int v);
/* mat4, column major (t3_mat4's layout) */
void cw_pass_uniform_mat4(unsigned prog, const char *name, const t3_mat4 *m);

/* ── colour grading LUTs ───────────────────────────────────────────── */

/* Load an Adobe/Resolve .cube 3D LUT (LUT_3D_SIZE 2..64, DOMAIN_MIN/MAX
 * honoured) from an asset into a GL_TEXTURE_3D (RGBA16F, linear filtered).
 * Returns a LUT id for settings.grade_lut, 0 on failure (logged). Needs the
 * GL context (call from init or later). */
uint64_t cw_lut_load_cube(const char *asset_path);
/* The same from text in memory. */
uint64_t cw_lut_parse_cube(const char *text, size_t len, const char *name_for_errors);
/* A LUT from size^3 RGB float triples (r fastest), e.g. a generated grade. */
uint64_t cw_lut_from_rgb(int size, const float *rgb);
/* Free a LUT's texture; settings still naming it grade nothing. */
void cw_lut_free(uint64_t lut);

/* ── capabilities and timing ───────────────────────────────────────── */

typedef struct cw_pipeline_caps {
  bool float_render;        /* RGBA16F colour-renderable (EXT_color_buffer_float / _half_float) */
  bool float_blend;         /* blending into float targets */
  bool timer_query;         /* EXT_disjoint_timer_query(_webgl2) */
  int max_samples;          /* GL_MAX_SAMPLES or 4 on WebGPU. The pipeline debug command reports actual scene_samples. */
  const char *hdr_format;   /* "RGBA16F", or "RGBA8" when float targets are missing */
} cw_pipeline_caps;
/* Probed on first use (needs the GL context: call from init or later).
 * Measured on Linux with Mesa (2026-10): RGBA16F renders and timer
 * queries work natively (Mesa) and over ANGLE. RGBA16F also renders in
 * romdev's wasmcart host and in Chromium (wasmcart's web host enables
 * EXT_color_buffer_float). Carts (wasm) never use timer queries (timer_query
 * false, pass gpu_ms -1): in Chromium on ANGLE's GL backend they made
 * rendering nondeterministic and coincided with GPU page faults (see
 * pipeline_gl.c). */
const cw_pipeline_caps *cw_pipeline_caps_get(void);

typedef struct cw_pass_stat {
  const char *name;
  cw_pass_phase phase;
  bool ran;                 /* ran last frame */
  bool fused;               /* ran inside another pass (GL post fusion: the grade in the tonemap
                             * pass, the lens in SMAA's blend); its time is that pass's */
  float gpu_ms;             /* latest available GPU time (GL: read in a batch every 8 frames, 3 to 11 frames late; WebGPU: 1 to 3 frames late); -1 = none
                             * (natively the timers run only when asked for: CW_GPU_TIMERS=1,
                             * or the "pipeline" debug command).
                             * A pipeline rendered from inside another one's pass is not
                             * timed (GL has one timer query open at a time): the
                             * enclosing pass's time includes it */
  float gpu_ms_avg;         /* exponential average (1/16) */
  /* CPU time of the pass's execute (recording), last frame and averaged */
  float cpu_ms, cpu_ms_avg;
} cw_pass_stat;
/* Every pass in run order, as of the last complete frame (read during a
 * frame, it is the previous one's); returns the count. */
int cw_pipeline_pass_stats(cw_pipeline *p, const cw_pass_stat **out);
/* Total GPU ms of the passes that ran in the latest timed frame. */
float cw_pipeline_gpu_ms(cw_pipeline *p);
/* Programs of the engine's own passes (post, looks, backdrops, ...) compiled so far, and on WebGPU their render
 * pipelines (one for each target format, blend and sample count a program draws with) made so far, every tree. Each
 * costs milliseconds of CPU the frame it is made; a game's warm-up makes the ones its styles use (cw_look_prewarm,
 * cw_backdrop_prewarm, cw_post_prewarm), so a test reads it after the warm-up and holds what play adds to 0. Debug
 * field "cw.gpu.pass_builds" (cw.gpu.*: a fact of the backend, never compared between GL and WebGPU). */
int cw_pipeline_pass_builds(void);

#ifdef __cplusplus
}
#endif
#endif
