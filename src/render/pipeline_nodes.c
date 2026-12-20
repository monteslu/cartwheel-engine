/* The PostProcess node: the render pipeline's settings (pipeline.h) as
 * reflected properties, so scene files and the debug channel can set them. */
#include <string.h>

#include "cartwheel/pipeline.h"
#include "pipeline_internal.h"

typedef struct post_node {
  cw_post_settings s;
  const char *contact_light;
  const char *lut;       /* asset path of a .cube LUT (interned) */
  const char *lut_built; /* the path grade_lut was loaded from */
} post_node;

static const char *const tonemap_names[] = { "NONE", "LINEAR", "REINHARD", "CINEON", "ACES_FILMIC", "AGX", "NEUTRAL", NULL };
static const char *const aa_names[] = { "NONE", "FXAA", "SMAA", NULL };
static const char *const ssgi_presets_names[] = { "ULTRA_ONLY", "FROM_HIGH", "FROM_MEDIUM", "FROM_LOW", "EVERY_PRESET", NULL };
static const char *const view_names[] = { "NONE", "DEPTH", "NORMALS", "AO", "VELOCITY", "BLOOM", "WORLD_NORMALS", "ROUGHNESS", "METALNESS", "DIFFUSE", "OBJECT_ID", "OVERDRAW", "LIGHT_COUNT", "MATERIAL_ID", "VELOCITY_PACKED", NULL };

static void post_init(cw_node n, void *data) {
  (void)n;
  post_node *p = data;
  /* the pipeline's defaults */
  cw_post_settings *s = &p->s;
  memset(s, 0, sizeof *s);
  s->hdr = true;
  s->exposure = 1;
  s->auto_exposure_key = 0.18f;
  s->auto_exposure_min_ev = -3;
  s->auto_exposure_max_ev = 3;
  s->auto_exposure_speed_up = 3;
  s->auto_exposure_speed_down = 1;
  s->motion_blur_shutter = 0.5f;
  s->motion_blur_samples = 10;
  s->motion_blur_max = 32;
  s->glint_threshold = 2;
  s->glint_intensity = 0.2f;
  s->glint_length = 0.12f;
  s->glint_points = 4;
  s->glint_rotation = 0.35f;
  s->tonemap = CW_TONEMAP_AGX;
  s->bloom_intensity = 0.05f;
  s->bloom_knee = 0.5f;
  s->bloom_radius = 1;
  s->bloom_levels = 6;
  s->contact_length = 0.25f;
  s->contact_thickness = 0.06f;
  s->contact_strength = 0.45f;
  s->contact_steps = 12;
  s->ssao_radius = 0.5f;
  s->ssao_intensity = 1;
  s->ssao_power = 1.5f;
  s->ssao_slices = 2;
  s->ssao_steps = 6;
  s->ssr_max_distance = 1;
  s->ssr_thickness = 0.1f;
  s->ssr_quality = 0.5f;
  s->ssr_intensity = 1;
  s->ssr_max_roughness = 1;
  s->ssr_rough_fade = 1;
  s->ssgi_radius = 12;
  s->dof_focus_distance = 3;
  s->dof_focus_range = 1;
  s->dof_blur = 8;
  s->dof_near_blur = 0.5f;
  s->ssgi_intensity = 10;
  s->ssgi_ao_intensity = 1;
  s->ssgi_thickness = 1;
  s->ssgi_slices = 2;
  s->ssgi_steps = 8;
  s->taa_feedback = 0.9f;
  s->taa_samples = 8;
  s->grade_intensity = 1;
  s->vignette_intensity = 0.35f;
  s->vignette_smoothness = 0.5f;
  s->grain_intensity = 0.04f;
  s->ca_intensity = 0.004f;
  p->contact_light = cw_intern("");
  p->lut = cw_intern("");
}

static void post_pre_render(cw_node n, void *data, double alpha) {
  (void)alpha;
  post_node *p = data;
  cw_tree *t = cw_node_tree(n);
  if (!t) return;
  if (p->lut != p->lut_built) {
    if (p->s.grade_lut) cw_lut_free(p->s.grade_lut);
    p->s.grade_lut = p->lut && p->lut[0] ? cw_lut_load_cube(p->lut) : 0;
    p->lut_built = p->lut;
  }
  cw_pipeline *pl = cw_pipeline_of(t);
  p->s.contact_light = p->contact_light && *p->contact_light ? cw_node_get(n, p->contact_light) : (cw_node){ 0 };
  *cw_pipeline_settings(pl) = p->s;
}

static void post_destroy(cw_node n, void *data) {
  (void)n;
  post_node *p = data;
  if (p->s.grade_lut) cw_lut_free(p->s.grade_lut);
  p->s.grade_lut = 0;
}

#define FR(field, lo, hi, docs) \
  { .name = #field, .type = CW_T_FLOAT, .flags = CW_PROP_DEFAULT, .offset = (int)offsetof(post_node, s.field), \
    .size = (int)sizeof(float), .min = lo, .max = hi, .doc = docs }
#define FI(field, lo, hi, docs) \
  { .name = #field, .type = CW_T_INT, .flags = CW_PROP_DEFAULT, .offset = (int)offsetof(post_node, s.field), \
    .size = (int)sizeof(int), .min = lo, .max = hi, .doc = docs }
#define FB(field, docs) \
  { .name = #field, .type = CW_T_BOOL, .flags = CW_PROP_DEFAULT, .offset = (int)offsetof(post_node, s.field), \
    .size = (int)sizeof(bool), .doc = docs }
#define FE(field, names, docs) \
  { .name = #field, .type = CW_T_ENUM, .flags = CW_PROP_DEFAULT, .offset = (int)offsetof(post_node, s.field), \
    .size = (int)sizeof(int), .enum_names = names, .doc = docs }

CW_STATIC_ASSERT(sizeof(cw_debug_view) == sizeof(int) && sizeof(cw_tonemap) == sizeof(int) && sizeof(cw_aa_mode) == sizeof(int) &&
                     sizeof(cw_ssgi_presets) == sizeof(int),
                 "enum properties are int-sized");

static const cw_prop post_props[] = {
  FB(hdr, "Render the scene into RGBA16F (linear HDR; off: RGBA8, banding in the darks, for MSAA on a compatibility-mode WebGPU device)."),
  FI(msaa, 0, 8, "MSAA samples on the scene pass (0 = off; WebGPU multisamples 4x for any of 2-8)."),
  FB(fuse_distortion, "Heat haze and shockwaves bend the frame inside the tonemap pass instead of a full-frame pass of their own "
                      "(saves that pass's read and write of the HDR frame; bloom then glows from the unbent frame). Off by default."),
  FB(meshlet_culling, "WebGPU triangle culling uses ordered clusters of up to 64 vertices and 128 triangles on eligible full draws. Inspect render.meshlets_tested. Off by default."),
  FB(meshlet_occlusion, "WebGPU hierarchical depth tests inside partly visible meshes. Requires meshlet_culling and occlusion_cull. Inspect render.meshlets_hiz."),
  FB(occlusion_cull, "WebGPU: an object whose bounding sphere lies behind the scene's depth of a frame or two before (its farthest depth over the screen the object covers, allowing for the eye's travel since) is not drawn by the view's camera; the shadows, probes and other cameras draw everything. The same picture with fewer triangles where tall things hide much of the scene (a city street). GL: no effect."),
  FB(depth_prepass, "Depth-only pass before the scene (early-z for heavy fragment shaders; the same picture). GL only with three.c v0.186.22; WebGPU comes with the next three.c."),
  FI(depth_prepass_layers, 0, 0x7fffffff, "The layers the depth prepass draws (a mask, in place of the camera's layers; 0: everything the camera draws). The big occluders alone (a city's buildings) give most of the prepass's saving in shading for a part of its cost in geometry; the rest draws in the scene pass as without a prepass. Put the scene's lights on those layers too (the prepass must find the lights the scene pass finds)."),
  FR(exposure, 0, 1000, "Linear exposure multiplier (toneMappingExposure)."),
  FR(exposure_ev, -20, 20, "Exposure in stops (multiplies by 2^ev)."),
  FB(auto_exposure, "Automatic exposure (eye adaptation): the picture's average brightness is brought to auto_exposure_key, gradually; exposure and exposure_ev stay the base (exposure_ev is the compensation)."),
  FR(auto_exposure_key, 0.001, 10, "The average scene-linear brightness the picture is brought to (0.18: middle grey)."),
  FR(auto_exposure_min_ev, -20, 20, "The most automatic exposure may darken, in stops."),
  FR(auto_exposure_max_ev, -20, 20, "The most it may brighten, in stops."),
  FR(auto_exposure_speed_up, 0, 100, "How fast it follows a picture that got brighter (1 / seconds)."),
  FR(auto_exposure_speed_down, 0, 100, "How fast it follows a picture that got darker (1 / seconds)."),
  FE(tonemap, tonemap_names, "Tone curve (three.js r187's: AGX by default)."),
  FB(bloom, "Bloom (dual-filter, energy conserving)."),
  FR(bloom_intensity, 0, 1, "Share of the bright energy spread by bloom."),
  FR(bloom_threshold, 0, 1e6, "Scene-linear brightness where bloom starts (0 = all light)."),
  FR(bloom_knee, 0, 1, "Soft transition around the threshold, as a fraction of it."),
  FR(bloom_radius, 0.1, 4, "Upsample tent radius in texels of each level."),
  FI(bloom_levels, 1, 10, "Downsample levels (each halves the size)."),
  CW_PROP_FIELD(post_node, contact_light, CW_T_STRING, CW_PROP_DEFAULT, "Path to a DirectionalLight3D for screen-space contact shadows. Empty disables the pass."),
  FR(contact_length, 0, 100, "Maximum distance toward the light in world units."),
  FR(contact_thickness, 0, 10, "Maximum depth behind a visible surface that counts as occluded, in world units."),
  FR(contact_strength, 0, 1, "Maximum contact shadow darkening."),
  FI(contact_steps, 1, 32, "Screen-space samples per light ray."),
  FB(ssao, "Ground-truth ambient occlusion (half resolution, depth-aware upsample)."),
  FR(ssao_radius, 0.01, 100, "AO radius in world units."),
  FR(ssao_intensity, 0, 1, "AO strength."),
  FR(ssao_power, 0.1, 8, "Contrast curve on the visibility."),
  FI(ssao_slices, 1, 8, "Directions per pixel."),
  FI(ssao_steps, 1, 16, "Horizon steps per direction side."),
  FB(ssr, "Screen-space reflections (half resolution) of surfaces with the GI shading part (gi.h)."),
  FB(ssr_roughness_filter, "Reject reflection samples across roughness boundaries, including flush surfaces."),
  { .name = "ssr_planar_normal", .type = CW_T_VEC3, .flags = CW_PROP_DEFAULT, .offset = offsetof(post_node, s.ssr_planar_normal),
    .size = sizeof(t3_vec3), .doc = "Normal of the mirrored plane for offscreen SSR misses. Zero disables it." },
  FR(ssr_planar_distance, -100000, 100000, "Signed distance along the normalized plane normal."),
  FB(ssr_hierarchical, "Skip groups of twelve reflection samples with a second depth grid. Best for long rays at high ssr_quality."),
  FR(ssr_max_distance, 0.01, 1000, "How far a screen-space reflection reaches (view units)."),
  FR(ssr_thickness, 0.001, 100, "How deep a surface counts as hit behind the depth."),
  FR(ssr_quality, 0, 1, "March steps per pixel of the ray's screen length."),
  FR(ssr_specular_occlusion, 0, 1, "Reduce reflection light in occluded areas by surface roughness and viewing angle. Requires SSAO."),
  FB(ssr_object_motion, "Follow moving reflective surfaces and reject stale reflections during fast motion. Requires ssr_history."),
  FR(ssr_history, 0, 0.95, "Reproject the previous reflection per view. Zero disables temporal accumulation."),
  FR(ssr_intensity, 0, 10, "Screen-space reflection strength."),
  FB(ssr_backdrop, "A screen-space reflection ray that leaves the scene on screen takes the backdrops the way it points (backdrop.h)."),
  FR(ssr_max_roughness, 0, 1, "Surfaces this rough or rougher reflect nothing and are not traced (1: every surface)."),
  FR(ssr_rough_fade, 0, 1, "The roughness from which reflections fade out, to ssr_max_roughness."),
  FR(ssr_fade_near, 0, 100000, "The distance from which reflections fade out, to ssr_fade_far."),
  FR(ssr_fade_far, 0, 100000, "Beyond this distance surfaces reflect nothing and are not traced (0: no distance fade)."),
  FR(ssr_edge_fade, 0, 0.5, "Fade hits near each view edge over this fraction of its shorter side (0 disables the fade)."),
  FB(ssgi, "Screen-space bounce light and AO (half resolution) of surfaces with the GI shading part (gi.h) and of opaque "
           "Lambert materials (baked light included). Ultra only unless ssgi_presets says lower."),
  FE(ssgi_presets, ssgi_presets_names, "The lowest effects preset SSGI runs on (ULTRA_ONLY by default); below Ultra with "
                                       "fewer directions and steps (Medium 1 x 8, Low 1 x 6, Very Low 1 x 4 at most)."),
  FR(ssgi_radius, 0.1, 100, "SSGI sampling radius (r187's, screen space)."),
  FR(ssgi_intensity, 0, 100, "Bounce light strength."),
  FR(ssgi_ao_intensity, 0, 10, "Its ambient occlusion strength."),
  FR(ssgi_thickness, 0.01, 100, "How thick a surface is assumed behind the depth."),
  FI(ssgi_slices, 1, 8, "Directions per pixel."),
  FI(ssgi_steps, 1, 64, "Steps per direction side."),
  FB(taa, "Temporal antialiasing (camera jitter, reprojection, history clipping)."),
  FB(taa_upscale, "Resolve TAA at output size when rendering a single camera below display resolution."),
  FR(taa_reactive, 0, 32, "Reduce TAA history where transparents change scene color (contrast gain, 0 disables)."),
  FR(taa_depth_rejection, 0, 1, "Reject reprojected history beyond this relative depth difference (0 disables)."),
  FR(taa_feedback, 0, 0.98, "History weight."),
  FI(taa_samples, 1, 64, "Jitter positions (Halton 2,3)."),
  FE(aa, aa_names, "Post antialiasing on display values."),
  FB(grade, "Colour grading with the 3D LUT in `lut`."),
  FR(grade_intensity, 0, 1, "Blend between the ungraded and graded image."),
  CW_PROP_FIELD(post_node, lut, CW_T_STRING, CW_PROP_DEFAULT, "Asset path of a .cube 3D LUT."),
  FB(dof, "Depth of field: blur away from the focus distance (off on the Low effects preset)."),
  FR(dof_focus_distance, 0, 1e6, "View distance that is sharp (world units)."),
  FR(dof_focus_range, 0, 1e6, "Depth around the focus distance that stays sharp."),
  FR(dof_blur, 0, 32, "Largest blur radius in pixels of a 1080 line image."),
  FR(dof_near_blur, 0, 1, "Blur in front of the focus, as a share of dof_blur."),
  FB(motion_blur, "Motion blur along the camera's and each moving mesh's motion (off on the Very Low and Low presets, and while reduced motion is on)."),
  FR(motion_blur_shutter, 0, 2, "Share of the frame time the shutter is open (0.5: a film camera's 180 degrees)."),
  FI(motion_blur_samples, 1, 32, "Reads along the motion, a pixel."),
  FR(motion_blur_max, 1, 256, "Longest blur in pixels of a 1080 line image."),
  FB(glints, "Star rays on what is brighter than glint_threshold (off on the Very Low and Low presets)."),
  FR(glint_threshold, 0, 1e6, "Scene-linear brightness above which a pixel throws rays."),
  FR(glint_intensity, 0, 10, "The rays' strength."),
  FR(glint_length, 0.01, 1, "A ray's reach, as a share of the frame's height."),
  FI(glint_points, 2, 8, "Rays a light throws (4, 6 or 8)."),
  FR(glint_rotation, -6.3, 6.3, "The star's turn, radians."),
  FB(vignette, "Darken toward the corners."),
  FR(vignette_intensity, 0, 1, "Vignette strength."),
  FR(vignette_smoothness, 0.01, 1, "Vignette falloff width."),
  FB(vignette_per_view, "Split screen with a shared post chain: the vignette, aberration and grain in each view, not once over the screen."),
  FB(grain, "Film grain (integer hash noise, new every frame)."),
  FR(grain_intensity, 0, 1, "Grain strength."),
  FB(chromatic_aberration, "Radial red / blue channel offset."),
  FR(ca_intensity, 0, 0.1, "Channel offset at the corners (uv)."),
  FE(debug_view, view_names, "Show an intermediate buffer instead of the image (depth, view or world normals, AO, velocity, bloom, roughness, metalness, diffuse, object id)."),
  CW_PROP_END,
};

static cw_node_type post_type = {
  .name = "PostProcess", .parent = "Node", .data_size = sizeof(post_node), .props = post_props,
  .doc = "The render pipeline's settings for this tree (one per tree; the last in tree order wins): HDR, "
         "MSAA, exposure (fixed or automatic), tone curve, bloom, SSAO, TAA, FXAA/SMAA, LUT grading, vignette, grain, chromatic aberration.",
  .init = post_init, .pre_render = post_pre_render, .destroy = post_destroy,
};

void cw__register_pipeline_types(void);
void cw__register_pipeline_types(void) { cw_node_type_register(&post_type); }
