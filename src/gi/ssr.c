/* Screen-space reflections (cw_post_settings.ssr): three.js r187's SSRNode,
 * its first-generation path (stochastic = false: one mirror ray a pixel,
 * roughness softens it), at half resolution, on GL and WebGPU.
 *
 *   1. G-buffer: the scene draws a second time into a half-resolution
 *      RGBA16F target with the gi shading part in its G-buffer mode
 *      (gi_shading.mjs: view normal octahedral in rg, roughness, metalness;
 *      r187's example takes them from MRT attachments). Only surfaces
 *      carrying the gi part draw (and, with SSGI on, opaque Lambert materials);
 *      everything else is hidden for it, and its
 *      pixels stay metalness 0 (no reflection).
 *   2. Trace (half resolution): from each metallic pixel the reflection ray
 *      is marched across the screen against the full-resolution depth,
 *      r187's march: screen-space steps over the ray's length times
 *      `quality`, a hit where the ray passes behind the depth within
 *      `thickness` (or three texels), facing normals rejected, then attenuated
 *      by the distance to the reflecting plane over `max_distance` and r187's
 *      Fresnel term, weighted by metalness, held under r187's luminance cap.
 *   3. Composite: the scene colour plus the reflection (r187's example adds
 *      it), upsampled with depth-aware weights and softened by a ring of
 *      taps whose radius grows with roughness squared (r187 blurs a mip
 *      chain and picks the level by roughness squared).
 * The march ends with r187's binary refinement (8 halvings).
 *
 * r187 adds SSR over the lit image, which already holds the environment's
 * (or a probe's) reflection: the two add up, as they do in r187. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/quality.h"
#include "cartwheel/shading.h"
#include "gi_internal.h"
void cw__shading_gbuf_name(const char *ext, char out[64]); /* src/render/shading.c */
#include "render/pipeline_internal.h"
#include "render/lighting_internal.h"
#include "scene/render3d_internal.h"
#if CW_WGPU
#include "render/pipeline_wgpu.h"
#endif

#define S(...) #__VA_ARGS__ "\n"
#include "render/pipeline_post_wgsl.h"

/* ── shaders ────────────────────────────────────────────────────────── */

static const char *TRACE_GLSL = S(
  uniform sampler2D u_depth;   /* full resolution, GL window depth */
  uniform sampler2D u_gbuf;    /* half resolution: oct normal (view), roughness, metalness */
  uniform sampler2D u_color;   /* the lit scene, full resolution */
  uniform mat4 u_proj;
  uniform mat4 u_inv_proj;
  uniform vec4 u_size;         /* the view's full w, h; trace w, h */
  uniform vec4 u_vr;           /* the view's corner in the full-resolution depth and colour, and their size (cw__gi_view) */
  uniform vec4 u_params;       /* max distance, thickness, quality, intensity */
  uniform vec4 u_cam;          /* near, far, max steps, edge fade */
  uniform vec4 u_mask;         /* max roughness, roughness fade start, fade near, fade far (cw_post_settings ssr_*) */
  out vec4 o;
  /* the game's mask: none at or over the roughness limit or the far distance, faded out before them */
  float ssr_mask(float rough, float dist) {
    float m = 1.0;
    if (u_mask.x < 1.0) m = rough >= u_mask.x ? 0.0 : u_mask.y < u_mask.x ? smoothstep(-u_mask.x, -u_mask.y, -rough) : 1.0;
    if (u_mask.w > 0.0) m *= dist >= u_mask.w ? 0.0 : u_mask.z < u_mask.w ? smoothstep(-u_mask.w, -u_mask.z, -dist) : 1.0;
    return m;
  }
  vec3 view_pos(vec2 uv, float d) {
    vec4 p = u_inv_proj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }
  float view_z(float d) { return (u_cam.x * u_cam.y) / ((u_cam.y - u_cam.x) * d - u_cam.y); }
  float depth_at(vec2 uv) { return texelFetch(u_depth, ivec2(u_vr.xy) + clamp(ivec2(uv * u_size.xy), ivec2(0), ivec2(u_size.xy) - 1), 0).r; }
  vec3 oct_decode(vec2 e) {
    vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
    if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    return normalize(n);
  }
  vec2 screen_px(vec3 p) {
    vec4 c = u_proj * vec4(p, 1.0);
    return (c.xy / c.w * 0.5 + 0.5) * u_size.zw;
  }
  float plane_dist(vec3 p, vec3 pp, vec3 pn) { return dot(pn, p) - dot(pn, pp); }
  float line_dist(vec3 p, vec3 a, vec3 b) { return length(cross(p - a, p - b)) / length(b - a); }
  void main() {
    ivec2 q = ivec2(gl_FragCoord.xy);
    vec2 uv = (vec2(q) + 0.5) / u_size.zw;
    vec4 gb = texelFetch(u_gbuf, q, 0);
    float d = depth_at(uv);
    o = vec4(0.0, 0.0, 0.0, gb.b);
    if (gb.a <= 0.0 || d >= 1.0) return;
    vec3 P = view_pos(uv, d);
    float metal = gb.a * ssr_mask(gb.b, -P.z);
    if (metal <= 0.0) return;
    vec3 N = oct_decode(gb.rg);
    vec3 I = normalize(P);
    vec3 R = normalize(reflect(I, N));
    float maxd = u_params.x;
    vec3 P1 = P + R * (maxd / max(dot(-I, N), 1e-4));
    if (P1.z > -u_cam.x) P1 = P + R * ((-u_cam.x - P.z) / R.z);
    vec2 d0 = uv * u_size.zw;
    vec2 d1 = screen_px(P1);
    vec2 len = d1 - d0;
    int total = int(clamp(floor(max(abs(len.x), abs(len.y)) * clamp(u_params.z, 0.0, 1.0)), 1.0, u_cam.z));
    vec2 stepv = len / float(total);
    float rz0 = 1.0 / P.z, rz1 = 1.0 / P1.z;
    float texel_x = 1.0 / u_size.z;
    bool found = false;
    vec2 hit_uv = vec2(0.0);
    float hit_d = 1.0, s_lo = 0.0, s_hi = 0.0;
    for (int i = 1; i < 1024; i++) {
      if (i >= total) break;
      float s = float(i) / float(total);
      vec2 xy = d0 + stepv * float(i);
      if (xy.x < 0.0 || xy.y < 0.0 || xy.x > u_size.z || xy.y > u_size.w) break;
      vec2 uvs = xy / u_size.zw;
      float ds = depth_at(uvs);
      float vz = view_z(ds);
      float rayz = 1.0 / (rz0 + s * (rz1 - rz0));
      if (rayz <= vz) {
        vec3 vp = view_pos(uvs, ds);
        float away = line_dist(vp, P, P1);
        vec3 vpn = view_pos(uvs + vec2(texel_x, 0.0), ds);
        float tk = max((vpn.x - vp.x) * 3.0, u_params.y);
        if (away <= tk) {
          vec3 vn = oct_decode(texelFetch(u_gbuf, clamp(ivec2(uvs * u_size.zw), ivec2(0), ivec2(u_size.zw) - 1), 0).rg);
          if (dot(R, vn) >= 0.0) continue;
          if (plane_dist(vp, P, N) > maxd) break;
          found = true;
          s_lo = float(i - 1) / float(total);
          s_hi = s;
          break;
        }
      }
    }
    if (!found) return;
    /* r187's binary refinement between the last step in front and the hit */
    for (int k = 0; k < 8; k++) {
      float sm = (s_lo + s_hi) * 0.5;
      vec2 um = (d0 + len * sm) / u_size.zw;
      if (1.0 / (rz0 + sm * (rz1 - rz0)) <= view_z(depth_at(um))) s_hi = sm; else s_lo = sm;
    }
    hit_uv = (d0 + len * s_hi) / u_size.zw;
    hit_d = depth_at(hit_uv);
    vec3 vp = view_pos(hit_uv, hit_d);
    float dist = plane_dist(vp, P, N);
    if (dist > maxd) return;
    /* Linear filtering must stay inside this player's view. */
    vec2 hit_px = hit_uv * u_size.xy;
    vec2 sample_px = clamp(hit_px, vec2(0.5), u_size.xy - 0.5);
    vec3 col = texture(u_color, (u_vr.xy + sample_px) / u_vr.zw).rgb * metal;
    float ratio = 1.0 - dist / maxd;
    col *= ratio * ratio * (dot(I, R) + 1.0) * 0.5;
    float lum = max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
    col *= min(10.0 / lum, 1.0) * u_params.w;
    if (u_cam.w > 0.0) {
      vec2 edge = min(hit_px, u_size.xy - hit_px);
      col *= smoothstep(0.0, u_cam.w * min(u_size.x, u_size.y), min(edge.x, edge.y));
    }
    o = vec4(max(col, vec3(0.0)), gb.b);
  });

/* the composite: each pixel takes the trace texels around it (the bilinear
 * four, and a ring whose radius grows with roughness squared) weighted by how
 * close their depth is to its own, so reflections do not bleed across
 * silhouettes from the half-resolution trace */
static const char *COMP_GLSL_HEAD = S(
  uniform sampler2D u_src;
  uniform sampler2D u_ssr;
  uniform sampler2D u_raw;
  uniform sampler2D u_depth;
  uniform vec4 u_size;   /* the view's full w, h; trace w, h */
  uniform vec4 u_cam;    /* near, far */
  uniform vec4 u_vr;           /* the view's corner in the full-resolution depth and colour, and their size (cw__gi_view) */
  uniform vec4 u_view;   /* the view's rectangle in uv (cw_pass_view_uv) */
  out vec4 o;
  float lin_at(ivec2 p) {
    float d = texelFetch(u_depth, ivec2(u_vr.xy) + clamp(p, ivec2(0), ivec2(u_size.xy) - 1), 0).r;
    return (u_cam.x * u_cam.y) / (u_cam.y - (u_cam.y - u_cam.x) * d);
  });
/* (SSR_AO_IN: nothing, or SSAO's occlusion on the colour, fuse_ao_ssr: read as the SSAO composite reads it) */
static const char *COMP_GLSL_MAIN = S(
  void main() {
    /* the colour at this fragment's own texel (src and dst are the same size): a filtered read at the texel centre
     * is the texel on a GPU but not on every rasteriser (llvmpipe moved 1.8% of the pixels by 1/255 or more) */
    vec4 c = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0);
    SSR_AO_IN
    ivec2 fp = ivec2(gl_FragCoord.xy) - ivec2(u_vr.xy);
    float z0 = lin_at(fp);
    vec2 hp = (v_uv - u_view.xy) / u_view.zw * u_size.zw - 0.5;
    vec2 base = floor(hp), fr = hp - base;
    vec3 sum = vec3(0.0);
    float wsum = 0.0, rough = 0.0;
    float center = 0.0;
    if (u_cam.w > 0.5) center = texelFetch(u_raw, min(fp/2, ivec2(u_size.zw)-1), 0).a;
    for (int j = 0; j < 2; j++)
      for (int i = 0; i < 2; i++) {
        ivec2 t = clamp(ivec2(base) + ivec2(i, j), ivec2(0), ivec2(u_size.zw) - 1);
        vec4 m = texelFetch(u_ssr, t, 0);
        float zt = lin_at(t * 2);
        float wb = (i == 0 ? 1.0 - fr.x : fr.x) * (j == 0 ? 1.0 - fr.y : fr.y);
        float dz = (zt - z0) / (0.03 * z0 + 1e-3);
        float w = wb * exp(-dz * dz) + 1e-5 * wb;
        float r = u_cam.z > 0.5 ? texelFetch(u_raw,t,0).a : m.a;
        if (u_cam.w > 0.5) w *= 1.0 - smoothstep(0.04, 0.2, abs(r-center));
        sum += m.rgb * w;
        wsum += w;
        rough += r * w;
      }
    rough /= max(wsum, 1e-6);
    float rad = rough * rough * 8.0;
    if (rad > 0.5) {
      for (int k = 0; k < 8; k++) {
        float a = float(k) * 0.785398;
        ivec2 t = clamp(ivec2(floor(hp + vec2(cos(a), sin(a)) * rad + 0.5)), ivec2(0), ivec2(u_size.zw) - 1);
        float dz = (lin_at(t * 2) - z0) / (0.03 * z0 + 1e-3);
        float w = exp(-dz * dz) * 0.5;
        if (u_cam.w > 0.5) w *= 1.0 - smoothstep(0.04, 0.2, abs(texelFetch(u_raw,t,0).a-center));
        sum += texelFetch(u_ssr, t, 0).rgb * w;
        wsum += w;
      }
    }
    o = vec4(c.rgb + sum / max(wsum, 1e-6), c.a);
  });

#if CW_WGPU
static const char *TRACE_WGSL = S(
  struct U { u_proj: mat4x4f, u_inv_proj: mat4x4f, u_size: vec4f, u_params: vec4f, u_cam: vec4f, u_pz: vec4f, u_mask: vec4f, u_vr: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  @group(0) @binding(2) var u_gbuf: texture_2d<f32>;
  fn ssr_mask(rough: f32, dist: f32) -> f32 {
    var m = 1.0;
    if (u.u_mask.x < 1.0) {
      if (rough >= u.u_mask.x) { return 0.0; }
      if (u.u_mask.y < u.u_mask.x) { m = smoothstep(-u.u_mask.x, -u.u_mask.y, -rough); }
    }
    if (u.u_mask.w > 0.0) {
      if (dist >= u.u_mask.w) { return 0.0; }
      if (u.u_mask.z < u.u_mask.w) { m *= smoothstep(-u.u_mask.w, -u.u_mask.z, -dist); }
    }
    return m;
  }
  @group(0) @binding(3) var u_color: texture_2d<f32>;
  fn view_pos(uv: vec2f, d: f32) -> vec3f {
    let p = u.u_inv_proj * vec4f(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }
  fn view_z(d: f32) -> f32 { return (u.u_cam.x * u.u_cam.y) / ((u.u_cam.y - u.u_cam.x) * d - u.u_cam.y); }
  fn depth_at(uv: vec2f) -> f32 {
    let q = clamp(vec2i(uv * u.u_size.xy), vec2i(0), vec2i(u.u_size.xy) - 1);
    return win_depth(textureLoad(u_depth, vec2i(u.u_vr.xy) + q, 0).r, u.u_pz);
  }
  /* the view z at uv straight from the linear depth the texture holds (the march's test: no trip through the window
   * depth and back; nothing drawn reads as the far plane, as view_z(1) does) */
  fn view_z_at(uv: vec2f) -> f32 {
    let q = clamp(vec2i(uv * u.u_size.xy), vec2i(0), vec2i(u.u_size.xy) - 1);
    let zl = textureLoad(u_depth, vec2i(u.u_vr.xy) + q, 0).r;
    return select(-zl, view_z(1.0), zl > 1e30);
  }
  fn oct_decode(e: vec2f) -> vec3f {
    var n = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
    if (n.z < 0.0) {
      let sx = select(-1.0, 1.0, n.x >= 0.0);
      let sy = select(-1.0, 1.0, n.y >= 0.0);
      let ax = (1.0 - abs(n.y)) * sx;
      let ay = (1.0 - abs(n.x)) * sy;
      n = vec3f(ax, ay, n.z);
    }
    return normalize(n);
  }
  fn screen_px(p: vec3f) -> vec2f {
    let c = u.u_proj * vec4f(p, 1.0);
    return (c.xy / c.w * 0.5 + 0.5) * u.u_size.zw;
  }
  fn plane_dist(p: vec3f, pp: vec3f, pn: vec3f) -> f32 { return dot(pn, p) - dot(pn, pp); }
  fn line_dist(p: vec3f, a: vec3f, b: vec3f) -> f32 { return length(cross(p - a, p - b)) / length(b - a); }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv0: vec2f) -> @location(0) vec4f {
    let q = vec2i(cw_frag_coord(pos));
    let uv = (vec2f(q) + 0.5) / u.u_size.zw;
    let gb = textureLoad(u_gbuf, q, 0);
    let d = depth_at(uv);
    if (gb.a <= 0.0 || d >= 1.0) { return vec4f(0.0, 0.0, 0.0, gb.b); }
    let P = view_pos(uv, d);
    let metal = gb.a * ssr_mask(gb.b, -P.z);
    if (metal <= 0.0) { return vec4f(0.0, 0.0, 0.0, gb.b); }
    let N = oct_decode(gb.rg);
    let I = normalize(P);
    let R = normalize(reflect(I, N));
    let maxd = u.u_params.x;
    var P1 = P + R * (maxd / max(dot(-I, N), 1e-4));
    if (P1.z > -u.u_cam.x) { P1 = P + R * ((-u.u_cam.x - P.z) / R.z); }
    let d0 = uv * u.u_size.zw;
    let d1 = screen_px(P1);
    let len = d1 - d0;
    let total = i32(clamp(floor(max(abs(len.x), abs(len.y)) * clamp(u.u_params.z, 0.0, 1.0)), 1.0, u.u_cam.z));
    let stepv = len / f32(total);
    let rz0 = 1.0 / P.z;
    let rz1 = 1.0 / P1.z;
    let texel_x = 1.0 / u.u_size.z;
    var found = false;
    var hit_uv = vec2f(0.0);
    var hit_d = 1.0;
    var s_lo = 0.0;
    var s_hi = 0.0;
    for (var i = 1; i < 1024; i++) {
      if (i >= total) { break; }
      let s = f32(i) / f32(total);
      let xy = d0 + stepv * f32(i);
      if (xy.x < 0.0 || xy.y < 0.0 || xy.x > u.u_size.z || xy.y > u.u_size.w) { break; }
      let uvs = xy / u.u_size.zw;
      let vz = view_z_at(uvs);
      let rayz = 1.0 / (rz0 + s * (rz1 - rz0));
      if (rayz <= vz) {
        let ds = depth_at(uvs);
        let vp = view_pos(uvs, ds);
        let away = line_dist(vp, P, P1);
        let vpn = view_pos(uvs + vec2f(texel_x, 0.0), ds);
        let tk = max((vpn.x - vp.x) * 3.0, u.u_params.y);
        if (away <= tk) {
          let gq = clamp(vec2i(uvs * u.u_size.zw), vec2i(0), vec2i(u.u_size.zw) - 1);
          let vn = oct_decode(textureLoad(u_gbuf, gq, 0).rg);
          if (dot(R, vn) >= 0.0) { continue; }
          if (plane_dist(vp, P, N) > maxd) { break; }
          found = true;
          s_lo = f32(i - 1) / f32(total);
          s_hi = s;
          break;
        }
      }
    }
    if (!found) { return vec4f(0.0, 0.0, 0.0, gb.b); }
    for (var k = 0; k < 8; k++) {
      let sm = (s_lo + s_hi) * 0.5;
      let um = (d0 + len * sm) / u.u_size.zw;
      if (1.0 / (rz0 + sm * (rz1 - rz0)) <= view_z(depth_at(um))) { s_hi = sm; } else { s_lo = sm; }
    }
    hit_uv = (d0 + len * s_hi) / u.u_size.zw;
    hit_d = depth_at(hit_uv);
    let vp = view_pos(hit_uv, hit_d);
    let dist = plane_dist(vp, P, N);
    if (dist > maxd) { return vec4f(0.0, 0.0, 0.0, gb.b); }
    let hit_px = hit_uv * u.u_size.xy;
    let sample_px = clamp(hit_px, vec2f(0.5), u.u_size.xy - 0.5);
    var col = textureSampleLevel(u_color, cw_linear, (u.u_vr.xy + sample_px) / u.u_vr.zw, 0.0).rgb * metal;
    let ratio = 1.0 - dist / maxd;
    col = col * (ratio * ratio * (dot(I, R) + 1.0) * 0.5);
    let lum = max(dot(col, vec3f(0.2126, 0.7152, 0.0722)), 1e-4);
    col = col * (min(10.0 / lum, 1.0) * u.u_params.w);
    if (u.u_cam.w > 0.0) {
      let edge = min(hit_px, u.u_size.xy - hit_px);
      col *= smoothstep(0.0, u.u_cam.w * min(u.u_size.x, u.u_size.y), min(edge.x, edge.y));
    }
    return vec4f(max(col, vec3f(0.0)), gb.b);
  });

static const char *COMP_WGSL_HEAD = S(
  struct U { u_size: vec4f, u_cam: vec4f, u_vr: vec4f, u_view: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_ssr: texture_2d<f32>;
  @group(0) @binding(3) var u_depth: texture_2d<f32>;
  fn ao_in(uv: vec2f, c: vec4f) -> vec4f { return c; });
/* with SSAO's occlusion taken in (fuse_ao_ssr): the SSAO composite's uniforms, its filter (WGSL_AO_COMP_BODY's
 * ao_composite) and its depth read (the same linear depth, u_depth) */
static const char *COMP_WGSL_AO_HEAD = S(
  struct U { u_inv_proj: mat4x4f, u_size: vec4f, u_cam: vec4f, u_vr: vec4f, u_view: vec4f, u_pz: vec4f, u_ao_rect: vec4f,
             u_ao_mode: vec4f, u_ao_size: vec2f, u_intensity: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_ssr: texture_2d<f32>;
  @group(0) @binding(3) var u_depth: texture_2d<f32>;
  @group(0) @binding(4) var u_ao: texture_2d<f32>;);
static const char *COMP_WGSL_AO_IN = S(
  fn ao_in(uv: vec2f, c: vec4f) -> vec4f { return ao_composite(uv, c, win_depth(cw_load(u_depth, uv).r, u.u_pz)); });
static const char *COMP_WGSL = S(
  @group(0) @binding(5) var u_raw: texture_2d<f32>;
  /* the R32F linear depth: view distance (3e38 where nothing was drawn) */
  fn lin_at(p: vec2i) -> f32 { return textureLoad(u_depth, vec2i(u.u_vr.xy) + clamp(p, vec2i(0), vec2i(u.u_size.xy) - 1), 0).r; }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let c = ao_in(uv, textureSampleLevel(u_src, cw_linear, uv, 0.0));
    let fp = vec2i(cw_frag_coord(pos)) - vec2i(u.u_vr.xy);
    let z0 = lin_at(fp);
    let hp = (uv - u.u_view.xy) / u.u_view.zw * u.u_size.zw - 0.5;
    let base = floor(hp);
    let fr = hp - base;
    var sum = vec3f(0.0);
    var wsum = 0.0;
    var rough = 0.0;
    var center = 0.0;
    if (u.u_cam.w > 0.5) { center = textureLoad(u_raw,min(fp/2,vec2i(u.u_size.zw)-1),0).a; }
    for (var j = 0; j < 2; j++) {
      for (var i = 0; i < 2; i++) {
        let t = clamp(vec2i(base) + vec2i(i, j), vec2i(0), vec2i(u.u_size.zw) - 1);
        let m = textureLoad(u_ssr, t, 0);
        let zt = lin_at(t * 2);
        let wb = select(fr.x, 1.0 - fr.x, i == 0) * select(fr.y, 1.0 - fr.y, j == 0);
        let dz = (zt - z0) / (0.03 * z0 + 1e-3);
        var w = wb * exp(-dz * dz) + 1e-5 * wb;
        var r = m.a;
        if (u.u_cam.z > 0.5) { r = textureLoad(u_raw,t,0).a; }
        if (u.u_cam.w > 0.5) { w *= 1.0 - smoothstep(0.04, 0.2, abs(r-center)); }
        sum += m.rgb * w;
        wsum += w;
        rough += r * w;
      }
    }
    rough = rough / max(wsum, 1e-6);
    let rad = rough * rough * 8.0;
    if (rad > 0.5) {
      for (var k = 0; k < 8; k++) {
        let a = f32(k) * 0.785398;
        let t = clamp(vec2i(floor(hp + vec2f(cos(a), sin(a)) * rad + 0.5)), vec2i(0), vec2i(u.u_size.zw) - 1);
        let dz = (lin_at(t * 2) - z0) / (0.03 * z0 + 1e-3);
        var w = exp(-dz * dz) * 0.5;
        if (u.u_cam.w > 0.5) { w *= 1.0 - smoothstep(0.04, 0.2, abs(textureLoad(u_raw,t,0).a-center)); }
        sum += textureLoad(u_ssr, t, 0).rgb * w;
        wsum += w;
      }
    }
    return vec4f(c.rgb + sum / max(wsum, 1e-6), c.a);
  });
#endif

/* The trace with the backdrop fallback (cw_post_settings.ssr_backdrop): a ray that finds nothing on screen goes on
 * to infinity, toward the point where its direction lands on screen (its vanishing point: the backdrops are drawn
 * behind everything, as far as a sky). If that point is on screen and nothing of the scene stands in front of the ray
 * on the way there (the screen path from the pixel to it, the ray's depth along it 1/z linear, any surface the ray
 * passes behind counts as in the way), the backdrops' half-size composite is taken there, weighted as a hit is
 * (metalness, r187's Fresnel term, the luminance cap) but with no fade by distance, and faded off the screen's edge.
 * Its own program: the trace without it is the program it always was. */
static const char *BD_GLSL = S(
  uniform sampler2D u_bd;
  uniform vec4 u_bd_rect;
  vec3 bd_miss(vec3 P, vec3 R, vec3 I, vec2 uv, float metal) {
    vec4 c = u_proj * vec4(R, 0.0);
    if (c.w <= 1e-5) return vec3(0.0);
    vec2 vuv = c.xy / c.w * 0.5 + 0.5;
    vec2 e = min(vuv, 1.0 - vuv);
    float edge = smoothstep(0.0, 0.03, min(e.x, e.y));
    if (edge <= 0.0) return vec3(0.0);
    for (int k = 1; k <= 48; k++) {
      float s = float(k) / 49.0;
      float ds = depth_at(mix(uv, vuv, s));
      if (ds >= 1.0) continue;
      float vz = view_z(ds);
      if (P.z / (1.0 - s) < vz * 1.02 - 0.02) return vec3(0.0);
    }
    vec3 col = textureLod(u_bd, u_bd_rect.xy + vuv * u_bd_rect.zw, 0.0).rgb * metal * ((dot(I, R) + 1.0) * 0.5 * edge);
    float lum = max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
    return max(col * (min(10.0 / lum, 1.0) * u_params.w), vec3(0.0));
  });
#if CW_WGPU
static const char *BD_WGSL = S(
  @group(0) @binding(4) var u_bd: texture_2d<f32>;
  fn bd_miss(P: vec3f, R: vec3f, I: vec3f, uv: vec2f, metal: f32) -> vec3f {
    let c = u.u_proj * vec4f(R, 0.0);
    if (c.w <= 1e-5) { return vec3f(0.0); }
    let vuv = c.xy / c.w * 0.5 + 0.5;
    let e = min(vuv, 1.0 - vuv);
    let edge = smoothstep(0.0, 0.03, min(e.x, e.y));
    if (edge <= 0.0) { return vec3f(0.0); }
    for (var k = 1; k <= 48; k++) {
      let s = f32(k) / 49.0;
      let ds = depth_at(mix(uv, vuv, s));
      if (ds >= 1.0) { continue; }
      let vz = view_z(ds);
      if (P.z / (1.0 - s) < vz * 1.02 - 0.02) { return vec3f(0.0); }
    }
    let col = textureSampleLevel(u_bd, cw_linear, u.u_bd_rect.xy + vuv * u.u_bd_rect.zw, 0.0).rgb * metal * ((dot(I, R) + 1.0) * 0.5 * edge);
    let lum = max(dot(col, vec3f(0.2126, 0.7152, 0.0722)), 1e-4);
    return max(col * (min(10.0 / lum, 1.0) * u.u_params.w), vec3f(0.0));
  });
#endif

/* A planar capture and a backdrop are alternate miss sources at slot
 * three. On the plane, fade screen hits into the mirrored view. Elsewhere
 * misses leave the surface's existing probe or sky lighting alone. */
static const char *PLANAR_GL = S(
  uniform sampler2D u_bd;
  uniform vec4 u_bd_rect;
  bool receiver(vec3 P, vec3 N) {
    return abs(dot(u_bd_rect,vec4(P,1.0))) <= 0.02 && dot(u_bd_rect.xyz,N) >= 0.9995;
  }
  vec3 planar(vec3 R, vec3 I, vec2 uv, float metal) {

    vec2 st = vec2(1.0-uv.x-u_proj[2].x,uv.y);
    vec3 c = textureLod(u_bd,st,0.0).rgb * metal * ((dot(I,R)+1.0)*0.5);
    float lum = max(dot(c,vec3(0.2126,0.7152,0.0722)),1e-4);
    return max(c * (min(10.0/lum,1.0)*u_params.w),vec3(0.0));
  }
  void main() { );
#if CW_WGPU
static const char *PLANAR_WG = S(
  @group(0) @binding(4) var u_bd: texture_2d<f32>;
  fn receiver(P:vec3f,N:vec3f) -> bool {
    return abs(dot(u.u_bd_rect,vec4f(P,1.0))) <= 0.02 && dot(u.u_bd_rect.xyz,N) >= 0.9995;
  }
  fn planar(R:vec3f,I:vec3f,uv:vec2f,metal:f32) -> vec3f {

    let st = vec2f(1.0-uv.x-u.u_proj[2].x,uv.y);
    let c = textureSampleLevel(u_bd,cw_linear,st,0.0).rgb * metal * ((dot(I,R)+1.0)*0.5);
    let lum = max(dot(c,vec3f(0.2126,0.7152,0.0722)),1e-4);
    return max(c * (min(10.0/lum,1.0)*u.u_params.w),vec3f(0.0));
  }
  @fragment fn fs );
#endif

/* src with `find` replaced by `with` (each must be there once); into a buffer of the caller's */
static bool splice(char *out, size_t cap, const char *src, const char *const *find, const char *const *with, int n) {
  size_t o = 0;
  const char *p = src;
  for (int i = 0; i < n; i++) {
    const char *at = strstr(p, find[i]);
    if (!at) return false;
    size_t a = (size_t)(at - p), b = strlen(with[i]);
    if (o + a + b + 1 > cap) return false;
    memcpy(out + o, p, a), o += a;
    memcpy(out + o, with[i], b), o += b;
    p = at + strlen(find[i]);
  }
  size_t rest = strlen(p);
  if (o + rest + 1 > cap) return false;
  memcpy(out + o, p, rest + 1);
  return true;
}

/* ── the G-buffer draw ──────────────────────────────────────────────── */

/* hide every drawable whose materials do not all carry the gi part (or that
 * blend), for the G-buffer draw; restored after. With SSGI on, an opaque Lambert material counts too: it has no gi
 * part (its lit program stays as it is: probes and the grid do not light it), and draws the G-buffer's program for the
 * draw (gb_switch_extra) */
typedef struct gb_hidden { t3_object *o; } gb_hidden;
typedef CW_ARRAY(gb_hidden) gb_list;
typedef struct gb_lam { t3_material *m; uint16_t ext; } gb_lam; /* a Lambert material switched, and its own extension */
typedef struct gb_ctx {
  gb_list hidden;
  bool diagnostic;        /* include unlit basic surfaces in both full-size views */
  bool lambert;           /* Lambert materials draw into the G-buffer (SSGI on) */
  CW_ARRAY(gb_lam) lams;  /* those switched to their G-buffer program for this draw */
  uint16_t ids[8];        /* the G-buffer extensions they were switched to (one a surface, at most a few) */
  int n_ids;
} gb_ctx;

/* CW_TEST_SSGI_NO_LAMBERT=1: Lambert materials stay out of the G-buffer, as before (the control of
 * tests/ssgi-lambert.mjs's Lambert checks) */
bool cw__gi_no_lambert(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_SSGI_NO_LAMBERT"); v = e && atoi(e); }
  return v;
}
/* These materials have no gi part in the scene. Keep their surface
 * extensions and switch to gibuf for the diagnostic draw only. */
static bool extra_material(const gb_ctx *c, const t3_material *m) {
  return (c->lambert && m->type == T3_MESH_LAMBERT_MATERIAL) ||
         (c->diagnostic && m->type == T3_MESH_BASIC_MATERIAL);
}
static bool gb_keep(const t3_mesh *m, const gb_ctx *c) {
  for (int i = 0; i < m->material_count; i++) {
    const t3_material *mt = m->materials[i];
    if (!mt || mt->transparent) return false;
    if (!cw_shading_has(mt, "gi") && !(extra_material(c, mt) && cw__gi_composes(mt))) return false;
  }
  return true;
}
static uint16_t gbuf_ext(t3_material *m);
static void ext_switch(t3_material *m, uint16_t id);
/* a kept mesh's extra materials draw the G-buffer program: switched once each (a material shared by many meshes is
 * already on one of the draw's G-buffer extensions), put back after the draw */
static void gb_switch_extra(gb_ctx *c, const t3_mesh *m) {
  if (!c->lambert && !c->diagnostic) return;
  for (int i = 0; i < m->material_count; i++) {
    t3_material *mt = m->materials[i];
    if (!extra_material(c, mt)) continue;
    bool done = false;
    for (int k = 0; k < c->n_ids && !done; k++) done = mt->extension == c->ids[k];
    if (done) continue;
    uint16_t id = gbuf_ext(mt);
    cw_array_push(&c->lams, ((gb_lam){ mt, mt->extension }));
    ext_switch(mt, id);
    bool known = false;
    for (int k = 0; k < c->n_ids && !known; k++) known = c->ids[k] == id;
    if (!known && c->n_ids < 8) c->ids[c->n_ids++] = id;
  }
}
static bool mesh_drawable(const t3_object *o) {
  return o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_BATCHED_MESH;
}
static void gb_walk(t3_object *o, gb_ctx *c) {
  bool drawable = mesh_drawable(o) || o->type == T3_SPRITE || o->type == T3_POINTS || o->type == T3_LINE || o->type == T3_LINE_SEGMENTS ||
                  o->type == T3_LINE_LOOP;
  if (drawable && o->visible) {
    bool keep = mesh_drawable(o) && gb_keep((const t3_mesh *)o, c);
    if (!keep) {
      o->visible = false;
      cw_array_push(&c->hidden, (gb_hidden){ o });
      return;
    }
    gb_switch_extra(c, (const t3_mesh *)o);
  }
  for (int i = 0; i < o->child_count; i++) gb_walk(o->children[i], c);
}

/* the same from the gi pass's index of the scene (cw__gi_tag_indexed, current): no walk of every node. A drawable
 * under a hidden one may be hidden too (gb_walk does not go below it): it draws nothing either way, and comes back */
static void gb_indexed(const gi_tree *g, gb_ctx *c) {
  gb_list *out = &c->hidden;
  for (int i = 0; i < g->ix.count; i++) {
    t3_object *o = &g->ix.data[i].m->base;
    if (!o->visible) continue;
    if (!gb_keep(g->ix.data[i].m, c)) {
      o->visible = false;
      cw_array_push(out, (gb_hidden){ o });
    } else gb_switch_extra(c, g->ix.data[i].m);
  }
  for (int i = 0; i < g->ix_other.count; i++) {
    t3_object *o = g->ix_other.data[i];
    if (o->visible) {
      o->visible = false;
      cw_array_push(out, (gb_hidden){ o });
    }
  }
}

gi_view cw__gi_view(const cw_pass_ctx *ctx) {
  gi_view v = { 0, { 0, 0, ctx->width, ctx->height }, 0, 0 };
  if (ctx->view_count > 0) {
    v.k = CW_CLAMP(ctx->view_index, 0, CW_MAX_VIEWS - 1);
    memcpy(v.rect, ctx->view_rect, sizeof v.rect);
  }
  v.hw = (v.rect[2] + 1) / 2, v.hh = (v.rect[3] + 1) / 2;
  return v;
}

const char *cw__gi_rt_name(const char *base, int k, char out[40]) {
  if (k <= 0) return base;
  snprintf(out, 40, "%s.%d", base, k);
  return out;
}

/* The G-buffer program's extension for each extension a gi material has, by id (each composed once while the parts'
 * traits hold: the name only changes with them): every material is switched to its G-buffer program and back each
 * frame, and composing the name and looking it up again each time cost a city's hundreds of materials a string search
 * each, twice a frame. A switch moves the material's version, as t3_material_set_extension does. */
typedef struct gb_memo { unsigned epoch; uint16_t id; } gb_memo;
static gb_memo *gbm;
static int gbm_cap;
static uint16_t gbuf_ext(t3_material *m) {
  uint16_t from = m->extension;
  unsigned epoch = cw__shading_traits_epoch();
  if (from < gbm_cap && gbm[from].epoch == epoch && gbm[from].id) return gbm[from].id;
  char gb[64];
  cw__shading_gbuf_name(t3_material_get_extension(m), gb);
  t3_material_set_extension(m, gb); /* (names it: three.c numbers it) */
  uint16_t id = m->extension;
  m->extension = from;
  if (from >= gbm_cap) {
    int cap = from * 2 + 1 > 64 ? from * 2 + 1 : 64;
    gbm = cw_realloc(gbm, (size_t)cap * sizeof *gbm, CW_MEM_RENDER);
    memset(gbm + gbm_cap, 0, (size_t)(cap - gbm_cap) * sizeof *gbm);
    gbm_cap = cap;
  }
  if (id != from) gbm[from] = (gb_memo){ epoch, id };
  return id;
}
static void ext_switch(t3_material *m, uint16_t id) {
  if (m->extension != id) m->extension = id, m->version++;
}

/* Use the ID shader's constant output with additive blending to count
 * opaque coverage. Keep material.transparent unchanged for program lookup.
 * Override explicit blends on the ID pass too so each ID remains exact. */
typedef struct gb_state { int blending; bool test, write; } gb_state;
static gb_state gb_diagnostic(t3_material *m, int mode) {
  gb_state saved = { m->blending, m->depth_test, m->depth_write };
  m->blending = mode == 4 ? T3_ADDITIVE_BLENDING : T3_NO_BLENDING;
  if (mode == 4) m->depth_test = m->depth_write = false;
  m->version++;
  return saved;
}
static void gb_restore(t3_material *m, gb_state saved) {
  m->blending = saved.blending;
  m->depth_test = saved.test;
  m->depth_write = saved.write;
  m->version++;
}

static void draw_target(cw_pass_ctx *ctx, cw_rt *rt, t3_camera *camera) {
  t3_renderer *r = ctx->renderer;
  t3_scene *sc = ctx->scene3d;
  int w = rt->w, h = rt->h;
#if CW_WGPU
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
    /* (the SHADOW phase: three.c records on command buffers of its own, as
     * the probe captures do; rows bottom-up, as every offscreen target) */
    t3_external_target et = { .samples = 1, .load_color = false, .load_depth = false, .clear_rgba = { 0, 0, 0, 0 }, .clear_depth = cw_gpu_reversed_depth() ? 0.0f : 1.0f,
                              .x = 0, .y = 0, .w = w, .h = h, .flip_y = true };
    et.color = (uintptr_t)cw__pw_attach(rt->tex), et.depth = (uintptr_t)cw__pw_attach(rt->depth_tex);
    et.color_format = (int)cw__pw_format(rt->tex), et.depth_format = (int)cw__pw_format(rt->depth_tex);
    t3_renderer_set_external_encoder(r, 0);
    t3_renderer_set_external_target(r, &et);
    t3_renderer_render(r, sc, camera);
    t3_renderer_set_external_target(r, NULL);
  } else
#endif
  {
    /* GL: the target's framebuffer, cleared here, and the renderer's own
     * viewport over its bottom-left w x h (three.c measures it from the top
     * of its drawing buffer). (An external target would do, but going back
     * from one with NULL leaves three.c 0.186.13 believing it still draws
     * into it.) */
    cw_pass_bind_target(ctx, rt);
    cw__pass_state_reset(); /* (no scissor left from a split screen view's pass: the whole target is cleared) */
    cw_pass_clear(0, 0, 0, 0, true);
    int bw, bh, vx, vy, vw, vh, sx, sy, sw, sh;
    t3_renderer_get_size(r, &bw, &bh);
    t3_renderer_get_viewport(r, &vx, &vy, &vw, &vh);
    bool st = t3_renderer_get_scissor(r, &sx, &sy, &sw, &sh);
    bool auto_clear = t3_renderer_get_auto_clear(r);
    t3_renderer_reset_bindings(r);
    t3_renderer_set_framebuffer(r, rt->fbo);
    t3_renderer_set_viewport(r, 0, bh - h, w, h);
    t3_renderer_set_scissor(r, 0, bh - h, w, h);
    t3_renderer_set_scissor_test(r, true);
    t3_renderer_set_auto_clear(r, false);
    t3_renderer_render(r, sc, camera);
    t3_renderer_set_auto_clear(r, auto_clear);
    t3_renderer_set_viewport(r, vx, vy, vw, vh);
    t3_renderer_set_scissor(r, sx, sy, sw, sh);
    t3_renderer_set_scissor_test(r, st);
    t3_renderer_set_framebuffer(r, ctx->pipeline->bound_fbo);
    t3_renderer_reset_bindings(r);
  }
}

static t3_vec3 mirror_vec(t3_vec3 v, t3_vec3 n) {
  return t3_vec3_sub(v, t3_vec3_scale(n, 2 * t3_vec3_dot(n, v)));
}

/* The reflected camera reverses screen X. Clip at the receiving plane,
 * keeping objects on the viewer's side. The same plane in the original
 * camera's view space selects receivers in the half-resolution trace. */
void cw__gi_planar(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v) {
  int k = v->k;
  g->planar_valid[k] = false;
  t3_vec3 normal = ctx->settings->ssr_planar_normal;
  float len = t3_vec3_length(normal);
  if (!ctx->settings->ssr || !(len > 1e-6f) || !isfinite(len) || !ctx->camera ||
      ctx->proj.e[11] != -1 || ctx->pipeline->rt_scope) return;
  normal = t3_vec3_scale(normal, 1 / len);
  t3_camera *camera = ctx->camera;
  const t3_mat4 *world = &camera->base.matrix_world;
  t3_vec3 eye = t3_mat4_get_position(world);
  float height = t3_vec3_dot(eye, normal) - ctx->settings->ssr_planar_distance;
  if (!(height > 0.001f && height < camera->far)) return;
  const float *m = world->e;
  float *plane = g->planar_plane[k];
  for (int i = 0; i < 3; i++)
    plane[i] = t3_vec3_dot(normal, (t3_vec3){m[4*i], m[4*i+1], m[4*i+2]});
  plane[3] = height;
  /* Mirroring the forward and up axes also negates the right axis of
   * the reflected basis. The mirror camera sees plane (x,-y,-z,-h). */
  t3_mat4 projection = ctx->proj;
  float *e = projection.e;
  float x = plane[0], y = -plane[1], z = -plane[2];
  /* A small clip bias excludes the receiver itself at grazing angles. */
  float clip = height + 0.001f;
  float denom = x * ((x >= 0 ? 1 : -1) + e[8]) / e[0] +
                y * ((y >= 0 ? 1 : -1) + e[9]) / e[5] - z - clip * (1 + e[10]) / e[14];
  if (!(denom > 1e-5f)) return;
  float scale = 2 / denom;
  e[2] = x * scale;
  e[6] = y * scale;
  e[10] = z * scale + 1;
  e[14] = -clip * scale;
  if (!g->mirror) g->mirror = t3_perspective_camera_new(camera->fov, camera->aspect, camera->near, camera->far);
  t3_camera *cam = g->mirror;
  if (!cam) return;
  cam->near = camera->near;
  cam->far = camera->far;
  cam->fov = camera->fov;
  cam->zoom = camera->zoom;
  cam->aspect = camera->aspect;
  cam->base.layers = camera->base.layers;
  cam->base.position = t3_vec3_sub(eye, t3_vec3_scale(normal, 2 * height));
  cam->base.up = mirror_vec((t3_vec3){m[4],m[5],m[6]}, normal);
  t3_vec3 target = t3_vec3_sub(cam->base.position, mirror_vec((t3_vec3){m[8],m[9],m[10]}, normal));
  t3_object_look_at(cam, target.x, target.y, target.z);
  t3_object_update_matrix_world(cam, true);
  cam->projection_matrix = projection;
  t3_mat4_invert(&cam->projection_matrix_inverse, &projection);

  cw_rt *rt = &g->planar[k];
  if (!rt->fbo || rt->w != v->hw || rt->h != v->hh) {
    cw__rt_destroy(rt);
    if (!cw__rt_create(rt, v->hw, v->hh, CW_RT_RGBA16F, true)) return;
  }
  if (cw_gpu_backend() == CW_GPU_WEBGPU) cw__gi_wgpu_order();
  bool held = t3_renderer_get_shadow_hold(ctx->renderer);
  t3_renderer_set_shadow_hold(ctx->renderer, true);
  cw__lighting_capture(ctx->tree, true);
  draw_target(ctx, rt, cam);
  cw__lighting_capture(ctx->tree, false);
  t3_renderer_set_shadow_hold(ctx->renderer, held);
  g->faces_drawn = true;
  g->planar_valid[k] = true;
  g->stats.planar_views++;
}

bool cw__gi_gbuffer(cw_pass_ctx *ctx, gi_tree *g, const gi_view *v, int mode, bool lambert) {
  t3_renderer *r = ctx->renderer;
  int w = v->hw, h = v->hh;
  if (mode >= 3) w = v->rect[2], h = v->rect[3];
  cw_rt *rt = mode >= 3 ? &g->object_id[v->k] : mode == 2 ? &g->albedo[v->k] : &g->gbuf[v->k];
  if (!rt->fbo || rt->w != w || rt->h != h) {
    cw__rt_destroy(rt);
    if (!cw__rt_create(rt, w, h, mode >= 3 ? CW_RT_RGBA8 : CW_RT_RGBA16F, true)) return false;
    /* The pipeline queues an initial clear on allocation. Submit it before
     * three.c draws on its own encoder or the first frame gets erased. */
    if (cw_gpu_backend() == CW_GPU_WEBGPU) cw__gi_wgpu_order();
  }
  if (g->hook_renderer != r) {
    cw__gi_hooks(r, g);
    g->hook_renderer = r;
  }
  if (g->gbuf_hook != r) {
    cw_shading_part(r, "gibuf", cw__gi_fill_gbuf, g); /* (a part: it composes after a surface of the game's own) */
    g->gbuf_hook = r;
  }
  if (!g->tagged_now) cw__gi_tag(g, &ctx->scene3d->base); /* (the gi pass tagged it just before) */
  gb_ctx gc = { .diagnostic = mode >= 3, .lambert = lambert && !cw__gi_no_lambert() };
  /* CW_TEST_GBUF_WALK=1: the scene walked each time, as before (a control) */
  static int walk = -1;
  if (walk < 0) { const char *e = getenv("CW_TEST_GBUF_WALK"); walk = e && atoi(e); }
  if (!walk && g->tagged_now && cw__gi_index_current(g, ctx->scene3d)) gb_indexed(g, &gc);
  else gb_walk(&ctx->scene3d->base, &gc);
  gb_list hidden = gc.hidden;
  /* every material of the G-buffer draws the lighting-free "gibuf" program (gibuf.mjs); their own
   * extensions are put back after */
  /* (a surface of the game's own stays on, before gibuf: it moves the vertices, cuts the holes and sets the normal
   * and roughness the G-buffer holds, "dissolve_gibuf") */
  uint16_t *saved = g->mats.count ? cw_alloc((size_t)g->mats.count * sizeof *saved, CW_MEM_RENDER) : NULL;
  for (int i = 0; i < g->mats.count; i++) {
    t3_material *m = g->mats.data[i];
    saved[i] = m->extension;
    ext_switch(m, gbuf_ext(m));
  }
  int count = g->mats.count + gc.lams.count;
  gb_state *states = NULL;
  if (gc.diagnostic && count) {
    states = cw_alloc((size_t)count * sizeof *states, CW_MEM_RENDER);
    for (int i = 0; i < g->mats.count; i++) states[i] = gb_diagnostic(g->mats.data[i], mode);
    for (int i = 0; i < gc.lams.count; i++) states[g->mats.count+i] = gb_diagnostic(gc.lams.data[i].m, mode);
  }
  cw__material_hook_hold(true); /* (the G-buffer programs are not the materials' own: three.c's material hook leaves them alone) */
  t3_scene *sc = ctx->scene3d;
  t3_texture *bg = sc->background_texture;
  bool had_bg = sc->has_background;
  if (bg) t3_retain(bg), t3_scene_set_background_texture(sc, NULL);
  sc->has_background = false;
  g->mode = mode;
  /* the shadow maps are held: the G-buffer reads none of them, and a map drawn here would miss the surfaces the G-buffer
   * leaves out, so the view's own render draws them (once a frame, where they were drawn here and again there) */
#if !CW_CART
  /* CW_TEST_GBUF_SHADOWS=1 (a timing and gate control): the G-buffer draws the maps as it did before 0.39.1 */
  static int draw_maps = -1;
  if (draw_maps < 0) draw_maps = getenv("CW_TEST_GBUF_SHADOWS") != NULL;
#else
  const int draw_maps = 0;
#endif
  bool held = t3_renderer_get_shadow_hold(r); /* (an app's hold, put back after) */
  if (!draw_maps) t3_renderer_set_shadow_hold(r, true);
  bool ok = true;
  /* the G-buffer target, cleared to 0 (metalness 0: no reflection) and depth 1 */
  draw_target(ctx, rt, ctx->camera);
  t3_renderer_set_shadow_hold(r, held);
  cw__gi_gbuf_drawn();
  g->mode = 0;
  cw__material_hook_hold(false);
  if (states) {
    for (int i = gc.lams.count-1; i >= 0; i--) gb_restore(gc.lams.data[i].m, states[g->mats.count+i]);
    for (int i = g->mats.count-1; i >= 0; i--) gb_restore(g->mats.data[i], states[i]);
    cw_free(states);
  }
  for (int i = 0; i < g->mats.count; i++) ext_switch(g->mats.data[i], saved[i]);
  cw_free(saved);
  for (int i = 0; i < gc.lams.count; i++) ext_switch(gc.lams.data[i].m, gc.lams.data[i].ext);
  cw_array_free(&gc.lams);
  sc->has_background = had_bg;
  if (bg) t3_scene_set_background_texture(sc, bg), t3_release(bg);
  for (int i = 0; i < hidden.count; i++) hidden.data[i].o->visible = true;
  cw_array_free(&hidden);
  return ok;
}

/* the prewarm of the G-buffers as a frame with env as the scene's environment draws them (backdrop.c: a backdrop that
 * lights the scene coming in with SSR or SSGI): every object shown, the gi part put on and taken off again, the scene's
 * environment put back; the G-buffers' contents are the next gi pass's to draw again */
void cw__gi_gbuffer_prewarm(cw_pass_ctx *ctx, t3_texture *env, bool albedo) {
  t3_scene *sc = ctx->scene3d;
  if (!sc || !ctx->renderer || !ctx->camera) return;
  gi_tree *g = cw__gi_tree(ctx->tree);
  gi_view v = cw__gi_view(ctx);
  int n0 = g->mats.count;
  t3_texture *own = sc->environment;
  if (env) {
    if (own) t3_retain(own);
    t3_scene_set_environment(sc, env);
  }
  cw__show_keep keep;
  cw__scene_show_all(sc, &keep);
  bool ok = g->gbuf_ok[v.k], ok2 = g->albedo_ok[v.k];
  if (cw__gi_gbuffer(ctx, g, &v, 1, albedo) && albedo) cw__gi_gbuffer(ctx, g, &v, 2, true);
  g->gbuf_ok[v.k] = ok, g->albedo_ok[v.k] = ok2;
  cw__scene_show_restore(&keep);
  cw__gi_untag_from(ctx->tree, n0);
  if (env) {
    t3_scene_set_environment(sc, own);
    if (own) t3_release(own);
  }
  if (!cw__render3d_shadows_kept(ctx->tree)) t3_renderer_shadow_needs_update(ctx->renderer);
}

/* ── the pass ───────────────────────────────────────────────────────── */

/* the trace's programs by what they carry (TR_*): flags 1 the grid's test (WebGPU), 2 the G-buffer read straight from
 * the attachments (WebGPU, cw__gi_mrt_direct), 4 SSAO's occlusion at the hit (fuse_ao_ssr), 8 hierarchical trace; bd: with the backdrop
 * fallback */
enum { TR_NEAR = 1, TR_DIRECT = 2, TR_AO = 4, TR_HIZ = 8, TR_N = 16 };
static unsigned trace_progs[TR_N], trace_bd_progs[TR_N], trace_plane_progs[TR_N], comp_prog, comp_ao_prog, near_prog, coarse_prog;
static bool coarse_failed;
static bool trace_failed[TR_N], trace_bd_failed[TR_N], trace_plane_failed[TR_N];
static bool trace_near; /* (the trace programs carry the grid's test: WebGPU and, since v0.121, GL) */
static bool trace_near_batch = true; /* (its loop four steps at a time; CW_TEST_SSR_NEAR=3: one at a time, the timing A/B) */

/* WebGPU: the march's steps that cannot be behind the depth, told from a grid of the nearest view z of each 4 x 4
 * pixels of the view (ssr.near, R32F, a quarter of the view a side; 0.5 MB at 1080p, where the full linear depth the
 * steps read is 8 MB): a step whose ray z is farther in front than its block's nearest z is in front of the pixel it
 * would read, so the full-resolution read is left out and the step goes on as it would have. The same steps test the
 * depth, the same hit, the same picture; on a GPU whose cache holds the grid and not the depth (an iGPU's 2 MB) most
 * steps then read no memory. Each grid texel is the largest of its pixels' view z worked out as the trace works it
 * out (nothing drawn: the far plane's), held a millionth further out so no rounding can make it nearer than a pixel.
 * CW_TEST_SSR_NEAR=0: the trace without it (the reference and the timing A/B); =2: the grid holds the farthest z of
 * each block instead (steps that could hit are left out: the control, the picture must differ); =3: the grid tested a
 * step at a time, not four steps' texels read together (the timing A/B of NEAR_LOOP_WGSL). Mode 4 simulates
 * a failed grid allocation after the grid program was built. */
static const char *NEAR_WGSL = S(
  struct U { u_size: vec4f, u_vr: vec4f, u_cam: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  fn view_z(d: f32) -> f32 { return (u.u_cam.x * u.u_cam.y) / ((u.u_cam.y - u.u_cam.x) * d - u.u_cam.y); }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv0: vec2f) -> @location(0) vec4f {
    let o = vec2i(cw_frag_coord(pos)) * 4;
    let lim = vec2i(u.u_size.xy) - 1;
    let far = view_z(1.0);
    var m = select(-3.0e38, 3.0e38, u.u_cam.w > 0.5);
    for (var j = 0; j < 4; j++) {
      for (var i = 0; i < 4; i++) {
        let zl = textureLoad(u_depth, vec2i(u.u_vr.xy) + clamp(o + vec2i(i, j), vec2i(0), lim), 0).r;
        let vz = select(-zl, far, zl > 1e30);
        m = select(max(m, vz), min(m, vz), u.u_cam.w > 0.5);
      }
    }
    return vec4f(m + abs(m) * 1e-6, 0.0, 0.0, 1.0);
  });
/* GL: the grid of the window depth the GL trace reads: each texel the smallest (nearest) depth of its 4 x 4 pixels, as
 * read (an R32F copy of a depth value is exact). The trace turns it into a view z with its own view_z, which only grows
 * as the depth falls (the division's operands move one way, and rounding keeps their order), so a step in front of it is in
 * front of every pixel of the block: no margin, and none of the cancellation a view z made in another program could carry
 * near the far plane. u_cam.w 1: the farthest depth (the control) */
static const char *NEAR_GLSL = S(
  uniform sampler2D u_depth;
  uniform vec4 u_size;
  uniform vec4 u_vr;
  uniform vec4 u_cam;
  out vec4 o;
  void main() {
    ivec2 b = ivec2(gl_FragCoord.xy) * 4;
    ivec2 lim = ivec2(u_size.xy) - 1;
    float m = u_cam.w > 0.5 ? -1.0 : 2.0;
    for (int j = 0; j < 4; j++)
      for (int i = 0; i < 4; i++) {
        float d = texelFetch(u_depth, ivec2(u_vr.xy) + clamp(b + ivec2(i, j), ivec2(0), lim), 0).r;
        m = u_cam.w > 0.5 ? max(m, d) : min(m, d);
      }
    o = vec4(m, 0.0, 0.0, 1.0);
  });
/* Each view owns its grid. WebGPU has already converted depth to negative
 * view z. GL keeps window depth until the comparison. u_size.z selects
 * the intentionally wrong reduction used by the regression test. */
static const char *COARSE_WGSL = S(
  struct U { u_size: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_grid: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv0: vec2f) -> @location(0) vec4f {
    let o = vec2i(cw_frag_coord(pos)) * 8;
    let lim = vec2i(u.u_size.xy) - 1;
    let bad = u.u_size.z > 0.5;
    var m = select(-3.0e38, 3.0e38, bad);
    for (var j = 0; j < 8; j++) {
      for (var i = 0; i < 8; i++) {
        let z = textureLoad(u_grid, min(o + vec2i(i, j), lim), 0).r;
        m = select(max(m,z), min(m,z), bad);
      }
    }
    return vec4f(m, 0.0, 0.0, 1.0);
  });
static const char *COARSE_GLSL = S(
  uniform sampler2D u_grid;
  uniform vec4 u_size;
  out vec4 o;
  void main() {
    ivec2 b = ivec2(gl_FragCoord.xy) * 8;
    ivec2 lim = ivec2(u_size.xy) - 1;
    bool bad = u_size.z > 0.5;
    float m = bad ? -1.0 : 2.0;
    for (int j = 0; j < 8; j++)
      for (int i = 0; i < 8; i++) {
        float d = texelFetch(u_grid, min(b + ivec2(i, j), lim), 0).r;
        m = bad ? max(m,d) : min(m,d);
      }
    o = vec4(m, 0.0, 0.0, 1.0);
  });
/* GL with the G-buffer read straight from the scene pass's resolved attachment (one RGBA16F on GL, gi_mrt.c): the texel
 * the half-size copy takes for a trace texel (the view's corner plus twice it, held to the attachment), the copy's own
 * value (RGBA16F to RGBA16F, exact). u_gctl 1 (CW_TEST_GI_MRT_DIRECT=2): the texel beside it (the control) */
static const char *GBUF_DIRECT_GLSL =
  "uniform float u_gctl; "
  "ivec2 gbuf_px(ivec2 q) { return min(ivec2(u_vr.xy) + q * 2 + ivec2(int(u_gctl), 0), textureSize(u_gbuf, 0) - 1); } ";
/* (GL: the view z of the grid texel of the step at xy, the texel depth_at reads there, a quarter of it, by the trace's
 * own view_z) */
static const char *NEAR_AT_GLSL =
  "uniform sampler2D u_near; "
  "float near_at(vec2 xy) { vec2 uvs = xy / u_size.zw; "
  "return view_z(texelFetch(u_near, clamp(ivec2(uvs * u_size.xy), ivec2(0), ivec2(u_size.xy) - 1) >> 2, 0).r); } ";
static int near_mode(const cw_pass_ctx *ctx) {
  static int v = -1;
  if (v < 0 && ctx->frame > 0) { const char *e = cw_test_env("CW_TEST_SSR_NEAR"); v = e && *e ? atoi(e) : 1; }
  return v < 0 ? 1 : v;
}
/* WebGPU with the G-buffer read straight from the scene pass's attachments (gi_mrt.c cw__gi_mrt_direct): the texel the
 * half-size copy takes for a trace texel (the view's corner plus twice it, held to the attachment), the normal from the
 * RG16F one and roughness and metalness from the RG8 one, each held to the half the copy's RGBA16F would hold (h16: the
 * colour export's rounding toward zero), so the trace reads the values it read from the copy */
static const char *GBUF_DIRECT_WGSL = S(
  @group(0) @binding(2) var u_gn: texture_2d<f32>;
  @group(0) @binding(7) var u_grm: texture_2d<f32>;
  fn gbuf_px(q: vec2i) -> vec2i { return min(vec2i(u.u_vr.xy) + q * 2, vec2i(textureDimensions(u_gn)) - 1); }
  fn gbuf_at(q: vec2i) -> vec4f {
    let p = gbuf_px(q);
    let rm = textureLoad(u_grm, p, 0).rg;
    return vec4f(textureLoad(u_gn, p, 0).rg, h16(rm.x), h16(rm.y));
  });
/* With SSAO's occlusion taken into the SSR composite (fuse_ao_ssr) the colour the trace reads is not darkened yet; the
 * reflection it takes at a hit is scaled by the occlusion of the full-size texel under the hit, filtered as the SSAO
 * composite filters it there (the same 4 x 4 texels, weights and intensity): the reflection carries the occlusion of
 * what it reflects as before, where before the hit's four filtered texels each carried their own (the same wherever
 * the occlusion is the same across them). One view (the fusion's condition): the texel is the view's. */
static const char *AO_HIT_WGSL = S(
  @group(0) @binding(6) var u_ao: texture_2d<f32>;
  fn spec_visibility(q: vec2i, P: vec3f, N: vec3f, rough: f32) -> f32 {
    if (u.u_ao_p.w <= 0.0) { return 1.0; }
    let origin = vec2i(u.u_ao_box.xy);
    let last = origin + vec2i(u.u_ao_box.zw) - 1;
    var sum = 0.0;
    var weights = 0.0;
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let t = clamp(origin+q+vec2i(i,j),origin,last);
        let tap = textureLoad(u_ao,t,0).rg;
        let diff = (tap.y + P.z) / (0.02 * abs(P.z) + 0.005);
        let w = max(0.0,1.0-diff*diff)*f32((2-abs(i))*(2-abs(j)));
        sum += w*tap.x;
        weights += w;
      }
    }
    if (weights < 1e-4) { return 1.0; }
    let ao = clamp(sum/weights,0.0,1.0);
    let nv = clamp(dot(N,-normalize(P)),0.0,1.0);
    let vis = clamp(pow(max(nv+ao,1e-5),exp2(-16.0*rough-1.0)) - 1.0 + ao,0.0,1.0);
    return mix(1.0,vis,u.u_ao_p.w);
  }
  fn ssr_aof(hit_uv: vec2f) -> f32 {
    if (u.u_ao_p.z == 0.0) { return 1.0; }
    let t = clamp(vec2i(hit_uv * u.u_size.xy), vec2i(0), vec2i(u.u_size.xy) - 1);
    let uv = (vec2f(t) + 0.5) / u.u_size.xy;
    let d = win_depth(textureLoad(u_depth, t, 0).r, u.u_pz);
    if (d >= 1.0) { return 1.0; }
    let p = u.u_ao_ip * vec4f(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    let z = -p.z / p.w;
    let base = uv * u.u_ao_p.xy - 0.5;
    let f = floor(base);
    var sum = 0.0;
    var wsum = 0.0;
    for (var j = -1; j <= 2; j++) {
      for (var i = -1; i <= 2; i++) {
        let tt = clamp(f + vec2f(f32(i), f32(j)), vec2f(0.0), u.u_ao_p.xy - 1.0);
        let a = textureLoad(u_ao, vec2i(tt), 0).rg;
        let dd = base - tt;
        let ws = exp(-dot(dd, dd) * 0.35);
        let rz = abs(a.y - z) / (0.06 * max(z, 1e-3));
        let wz = exp(-rz * rz);
        let w = ws * wz;
        sum += a.x * w;
        wsum += w;
      }
    }
    let ao = select(1.0, sum / wsum, wsum > 1e-4);
    return mix(1.0, ao, u.u_ao_p.z);
  });
static const char *AO_HIT_GLSL = S(
  uniform sampler2D u_ao;
  uniform mat4 u_ao_ip;
  uniform vec4 u_ao_p;
  uniform vec4 u_ao_box;
  float spec_visibility(ivec2 q, vec3 P, vec3 N, float rough) {
    if (u_ao_p.w <= 0.0) return 1.0;
    ivec2 origin = ivec2(u_ao_box.xy);
    ivec2 last = origin + ivec2(u_ao_box.zw) - 1;
    float sum = 0.0, weights = 0.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        ivec2 t = clamp(origin+q+ivec2(i,j),origin,last);
        vec2 tap = texelFetch(u_ao,t,0).rg;
        float diff = (tap.y + P.z) / (0.02 * abs(P.z) + 0.005);
        float w = max(0.0,1.0-diff*diff)*float((2-abs(i))*(2-abs(j)));
        sum += w*tap.x;
        weights += w;
      }
    }
    if (weights < 1e-4) return 1.0;
    float ao = clamp(sum/weights,0.0,1.0);
    float nv = clamp(dot(N,-normalize(P)),0.0,1.0);
    float vis = clamp(pow(max(nv+ao,1e-5),exp2(-16.0*rough-1.0)) - 1.0 + ao,0.0,1.0);
    return mix(1.0,vis,u_ao_p.w);
  }
  float ssr_aof(vec2 hit_uv) {
    if (u_ao_p.z == 0.0) return 1.0;
    ivec2 t = clamp(ivec2(hit_uv * u_size.xy), ivec2(0), ivec2(u_size.xy) - 1);
    vec2 uv = (vec2(t) + 0.5) / u_size.xy;
    float d = texelFetch(u_depth, ivec2(u_vr.xy) + t, 0).r;
    if (d >= 1.0) return 1.0;
    vec4 p = u_ao_ip * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    float z = -p.z / p.w;
    vec2 base = uv * u_ao_p.xy - 0.5;
    vec2 f = floor(base);
    float sum = 0.0, wsum = 0.0;
    for (int j = -1; j <= 2; j++)
      for (int i = -1; i <= 2; i++) {
        vec2 tt = clamp(f + vec2(float(i), float(j)), vec2(0.0), u_ao_p.xy - 1.0);
        vec2 a = texelFetch(u_ao, ivec2(tt), 0).rg;
        vec2 dd = base - tt;
        float ws = exp(-dot(dd, dd) * 0.35);
        float rz = abs(a.y - z) / (0.06 * max(z, 1e-3));
        float wz = exp(-rz * rz);
        float w = ws * wz;
        sum += a.x * w;
        wsum += w;
      }
    float ao = wsum > 1e-4 ? sum / wsum : 1.0;
    return mix(1.0, ao, u_ao_p.z);
  });

#if CW_WGPU
#define TRACE_WGSL_SRC TRACE_WGSL
#else
#define TRACE_WGSL_SRC ""
#endif
/* Reject twelve consecutive samples if their entire ray segment is in
 * front of the nearest surface in its bounding rectangle. Screen x,y and
 * reciprocal z are monotone. A footprint spanning more than two 32-pixel
 * cells on either axis falls back to the original four-step loop. */
static const char *SKIP_WGSL = S(
  if (i + 11 < total) {
    let a = d0 + stepv * f32(i);
    let b = d0 + stepv * f32(i+11);
    if (all(b >= vec2f(0.0)) && all(b <= u.u_size.zw)) {
      let lim = vec2i(u.u_size.xy) - 1;
      let p = clamp(vec2i(a / u.u_size.zw * u.u_size.xy), vec2i(0), lim) >> vec2u(5u);
      let q = clamp(vec2i(b / u.u_size.zw * u.u_size.xy), vec2i(0), lim) >> vec2u(5u);
      if (all(abs(p-q) <= vec2i(1))) {
        let farz = min(1.0 / (rz0 + f32(i) / f32(total) * (rz1-rz0)),
                       1.0 / (rz0 + f32(i+11) / f32(total) * (rz1-rz0)));
        let z = max(max(textureLoad(u_coarse,p,0).r,textureLoad(u_coarse,q,0).r),
                    max(textureLoad(u_coarse,vec2i(p.x,q.y),0).r,textureLoad(u_coarse,vec2i(q.x,p.y),0).r));
        if (farz > z) { i += 12; continue; }
      }
    }
  });
static const char *SKIP_GLSL = S(
  if (i + 11 < total) {
    vec2 a = d0 + stepv * float(i);
    vec2 b = d0 + stepv * float(i+11);
    if (all(greaterThanEqual(b,vec2(0.0))) && all(lessThanEqual(b,u_size.zw))) {
      ivec2 lim = ivec2(u_size.xy) - 1;
      ivec2 p = clamp(ivec2(a / u_size.zw * u_size.xy), ivec2(0), lim) >> 5;
      ivec2 q = clamp(ivec2(b / u_size.zw * u_size.xy), ivec2(0), lim) >> 5;
      if (all(lessThanEqual(abs(p-q),ivec2(1)))) {
        float farz = min(1.0 / (rz0 + float(i) / float(total) * (rz1-rz0)),
                         1.0 / (rz0 + float(i+11) / float(total) * (rz1-rz0)));
        float d = min(min(texelFetch(u_coarse,p,0).r,texelFetch(u_coarse,q,0).r),
                      min(texelFetch(u_coarse,ivec2(p.x,q.y),0).r,texelFetch(u_coarse,ivec2(q.x,p.y),0).r));
        if (farz > view_z(d)) { i += 12; continue; }
      }
    }
  });
/* WebGPU, with the grid: the march's loop four steps at a time, each four's grid texels read together before the
 * first is tested (each step's read of the grid depends on nothing the step before read, so the GPU waits once for
 * four), then the steps one by one as the plain loop takes them: the same tests in the same order, the same breaks and
 * the same hit. %s: the hit's view normal read (the copy's, or the attachment's with the direct read) */
static const char *NEAR_LOOP_WGSL =
  "var i = 1; var done = false; "
  "loop { "
  "if (done || i >= total) { break; } "
  "%s let nz = vec4f(near_at(d0 + stepv * f32(i)), near_at(d0 + stepv * f32(i + 1)), near_at(d0 + stepv * f32(i + 2)), near_at(d0 + stepv * f32(i + 3))); "
  "for (var k = 0; k < 4; k++) { "
  "let ii = i + k; "
  "if (ii >= total) { done = true; break; } "
  "let s = f32(ii) / f32(total); "
  "let xy = d0 + stepv * f32(ii); "
  "if (xy.x < 0.0 || xy.y < 0.0 || xy.x > u.u_size.z || xy.y > u.u_size.w) { done = true; break; } "
  "let uvs = xy / u.u_size.zw; "
  "let rayz = 1.0 / (rz0 + s * (rz1 - rz0)); "
  "if (rayz > nz[k]) { continue; } "
  "let vz = view_z_at(uvs); "
  "if (rayz <= vz) { "
  "let ds = depth_at(uvs); "
  "let vp = view_pos(uvs, ds); "
  "let away = line_dist(vp, P, P1); "
  "let vpn = view_pos(uvs + vec2f(texel_x, 0.0), ds); "
  "let tk = max((vpn.x - vp.x) * 3.0, u.u_params.y); "
  "if (away <= tk) { "
  "let gq = clamp(vec2i(uvs * u.u_size.zw), vec2i(0), vec2i(u.u_size.zw) - 1); "
  "let vn = oct_decode(%s); "
  "if (dot(R, vn) >= 0.0) { continue; } "
  "if (plane_dist(vp, P, N) > maxd) { done = true; break; } "
  "found = true; "
  "s_lo = f32(ii - 1) / f32(total); "
  "s_hi = s; "
  "done = true; break; "
  "} } } "
  "i += 4; "
  "} ";
/* GL, with the grid: NEAR_LOOP_WGSL's loop (four steps' grid texels read together, then the steps one by one as the plain
 * loop takes them). %s: the hit's view normal read */
static const char *NEAR_LOOP_GLSL =
  "int i = 1; bool done = false; "
  "while (!done && i < total) { "
  "%s vec4 nz = vec4(near_at(d0 + stepv * float(i)), near_at(d0 + stepv * float(i + 1)), near_at(d0 + stepv * float(i + 2)), near_at(d0 + stepv * float(i + 3))); "
  "for (int k = 0; k < 4; k++) { "
  "int ii = i + k; "
  "if (ii >= total) { done = true; break; } "
  "float s = float(ii) / float(total); "
  "vec2 xy = d0 + stepv * float(ii); "
  "if (xy.x < 0.0 || xy.y < 0.0 || xy.x > u_size.z || xy.y > u_size.w) { done = true; break; } "
  "vec2 uvs = xy / u_size.zw; "
  "float rayz = 1.0 / (rz0 + s * (rz1 - rz0)); "
  "if (rayz > nz[k]) continue; "
  "float ds = depth_at(uvs); "
  "float vz = view_z(ds); "
  "if (rayz <= vz) { "
  "vec3 vp = view_pos(uvs, ds); "
  "float away = line_dist(vp, P, P1); "
  "vec3 vpn = view_pos(uvs + vec2(texel_x, 0.0), ds); "
  "float tk = max((vpn.x - vp.x) * 3.0, u_params.y); "
  "if (away <= tk) { "
  "vec3 vn = oct_decode(%s); "
  "if (dot(R, vn) >= 0.0) continue; "
  "if (plane_dist(vp, P, N) > maxd) { done = true; break; } "
  "found = true; "
  "s_lo = float(ii - 1) / float(total); "
  "s_hi = s; "
  "done = true; break; "
  "} } } "
  "i += 4; "
  "} ";
/* (the grid texel of the step at xy: the texel view_z_at reads there, a quarter of it) */
static const char *NEAR_AT_WGSL =
  "@group(0) @binding(5) var u_near: texture_2d<f32>; "
  "fn near_at(xy: vec2f) -> f32 { let uvs = xy / u.u_size.zw; "
  "return textureLoad(u_near, clamp(vec2i(uvs * u.u_size.xy), vec2i(0), vec2i(u.u_size.xy) - 1) >> vec2u(2u), 0).r; } ";
/* src with the text from the first 'from' up to (not taking) the first 'to' after it replaced by 'with' */
static bool splice_range(char *out, size_t cap, const char *src, const char *from, const char *to, const char *with) {
  const char *a = strstr(src, from), *b = a ? strstr(a, to) : NULL;
  if (!a || !b) return false;
  size_t na = (size_t)(a - src), nw = strlen(with), nb = strlen(b);
  if (na + nw + nb + 1 > cap) return false;
  memcpy(out, src, na), memcpy(out + na, with, nw), memcpy(out + na + nw, b, nb + 1);
  return true;
}

/* the trace's source for flags (spliced from TRACE_WGSL / TRACE_GLSL; NULL: it did not splice) */
static const char *trace_src(bool wg, int fl) {
  static char buf[2][TR_N][24576];
  static int done[2][TR_N]; /* 1 made, -1 failed */
  int b = wg ? 1 : 0;
  if (!fl) return wg ? TRACE_WGSL_SRC : TRACE_GLSL;
  if (!done[b][fl]) {
    const char *find[10], *with[10];
    int n = 0;
    static char dec[8192], fns[8192];
    if (wg) {
      if (fl & TR_AO) find[n] = "struct U { u_proj: mat4x4f,", with[n++] = "struct U { u_ao_ip: mat4x4f, u_ao_p: vec4f, u_ao_box: vec4f, u_proj: mat4x4f,";
      if (fl & TR_DIRECT) find[n] = "@group(0) @binding(2) var u_gbuf: texture_2d<f32>;", with[n++] = "";
      /* (the declarations and functions the flags add, after the colour's binding: every binding and the uniform
       * block are declared by then) */
      snprintf(dec, sizeof dec, "@group(0) @binding(3) var u_color: texture_2d<f32>; %s%s%s%s%s",
               fl & TR_HIZ ? "@group(0) @binding(8) var u_coarse: texture_2d<f32>; " : "",
               fl & TR_NEAR ? NEAR_AT_WGSL : "", fl & TR_DIRECT ? WGSL_FUSE_ROUND : "",
               fl & TR_DIRECT ? GBUF_DIRECT_WGSL : "", fl & TR_AO ? AO_HIT_WGSL : "");
      find[n] = "@group(0) @binding(3) var u_color: texture_2d<f32>;", with[n++] = dec;
      if (fl & TR_DIRECT) find[n] = "let gb = textureLoad(u_gbuf, q, 0);", with[n++] = "let gb = gbuf_at(q);";
      if (fl & TR_AO) find[n] = "let metal = gb.a * ssr_mask(gb.b, -P.z);",
                       with[n++] = "var metal = gb.a * ssr_mask(gb.b,-P.z);";
      if (fl & TR_AO) find[n] = "let maxd = u.u_params.x;",
                       with[n++] = "metal *= spec_visibility(q,P,N,gb.b); let maxd = u.u_params.x;";
      bool batch = (fl & TR_NEAR) && trace_near_batch;
      if ((fl & TR_NEAR) && !batch) find[n] = "let vz = view_z_at(uvs); let rayz = 1.0 / (rz0 + s * (rz1 - rz0));",
                                   with[n++] = "let rayz = 1.0 / (rz0 + s * (rz1 - rz0)); if (rayz > near_at(xy)) { continue; } let vz = view_z_at(uvs);";
      if ((fl & TR_DIRECT) && !batch) find[n] = "let vn = oct_decode(textureLoad(u_gbuf, gq, 0).rg);", with[n++] = "let vn = oct_decode(textureLoad(u_gn, gbuf_px(gq), 0).rg);";
      if (fl & TR_AO) find[n] = "/ u.u_vr.zw, 0.0).rgb * metal;", with[n++] = "/ u.u_vr.zw, 0.0).rgb * metal * ssr_aof(hit_uv);";
    } else {
      /* GL: the occlusion, the grid and the direct read (GBUF_DIRECT_GLSL) */
      snprintf(fns, sizeof fns, "%s%s%s%s void main() {", fl & TR_HIZ ? "uniform sampler2D u_coarse; " : "", fl & TR_AO ? AO_HIT_GLSL : "", fl & TR_NEAR ? NEAR_AT_GLSL : "",
               fl & TR_DIRECT ? GBUF_DIRECT_GLSL : "");
      find[n] = "void main() {", with[n++] = fns;
      if (fl & TR_DIRECT) find[n] = "vec4 gb = texelFetch(u_gbuf, q, 0);", with[n++] = "vec4 gb = texelFetch(u_gbuf, gbuf_px(q), 0);";
      if (fl & TR_AO) find[n] = "float maxd = u_params.x;",
                       with[n++] = "metal *= spec_visibility(q,P,N,gb.b); float maxd = u_params.x;";
      if (fl & TR_NEAR) find[n] = "float ds = depth_at(uvs); float vz = view_z(ds); float rayz = 1.0 / (rz0 + s * (rz1 - rz0));",
                        with[n++] = "float rayz = 1.0 / (rz0 + s * (rz1 - rz0)); if (rayz > near_at(xy)) continue; float ds = depth_at(uvs); float vz = view_z(ds);";
      if (fl & TR_DIRECT) find[n] = "texelFetch(u_gbuf, clamp(ivec2(uvs * u_size.zw), ivec2(0), ivec2(u_size.zw) - 1), 0).rg",
                          with[n++] = "texelFetch(u_gbuf, gbuf_px(clamp(ivec2(uvs * u_size.zw), ivec2(0), ivec2(u_size.zw) - 1)), 0).rg";
      if (fl & TR_AO) find[n] = "/ u_vr.zw).rgb * metal;", with[n++] = "/ u_vr.zw).rgb * metal * ssr_aof(hit_uv);";
    }
    done[b][fl] = splice(buf[b][fl], sizeof buf[b][fl], wg ? TRACE_WGSL_SRC : TRACE_GLSL, find, with, n) ? 1 : -1;
    if (done[b][fl] > 0 && !wg && (fl & TR_NEAR) && trace_near_batch) {
      static char loop[4096], tmp[24576];
      const char *gq = "clamp(ivec2(uvs * u_size.zw), ivec2(0), ivec2(u_size.zw) - 1)";
      char rd[256];
      snprintf(rd, sizeof rd, fl & TR_DIRECT ? "texelFetch(u_gbuf, gbuf_px(%s), 0).rg" : "texelFetch(u_gbuf, %s, 0).rg", gq);
      snprintf(loop, sizeof loop, NEAR_LOOP_GLSL, fl & TR_HIZ ? SKIP_GLSL : "", rd);
      memcpy(tmp, buf[b][fl], strlen(buf[b][fl]) + 1);
      if (!splice_range(buf[b][fl], sizeof buf[b][fl], tmp, "for (int i = 1; i < 1024; i++) {", "if (!found) return;", loop))
        done[b][fl] = -1;
    }
    if (done[b][fl] > 0 && wg && (fl & TR_NEAR) && trace_near_batch) {
      static char loop[4096], tmp[24576];
      snprintf(loop, sizeof loop, NEAR_LOOP_WGSL, fl & TR_HIZ ? SKIP_WGSL : "", fl & TR_DIRECT ? "textureLoad(u_gn, gbuf_px(gq), 0).rg" : "textureLoad(u_gbuf, gq, 0).rg");
      memcpy(tmp, buf[b][fl], strlen(buf[b][fl]) + 1);
      if (!splice_range(buf[b][fl], sizeof buf[b][fl], tmp, "for (var i = 1; i < 1024; i++) {", "if (!found) { return vec4f(0.0, 0.0, 0.0, gb.b); }", loop))
        done[b][fl] = -1;
    }
    if (done[b][fl] < 0) cw_error("ssr: the trace with flags %d did not splice", fl);
  }
  return done[b][fl] > 0 ? buf[b][fl] : NULL;
}
/* the trace program for flags, with the backdrop fallback or not (made on first use; 0: it did not build) */
enum { MISS_NONE, MISS_BACKDROP, MISS_PLANE };
static unsigned trace_program(bool wg, int fl, int miss) {
  bool plane = miss == MISS_PLANE, bd = miss == MISS_BACKDROP;
  unsigned *pp = plane ? &trace_plane_progs[fl] : bd ? &trace_bd_progs[fl] : &trace_progs[fl];
  bool *failed = plane ? &trace_plane_failed[fl] : bd ? &trace_bd_failed[fl] : &trace_failed[fl];
  if (*pp || *failed) return *pp;
  static char buf[32768];
  char name[48];
  snprintf(name, sizeof name, "ssr.trace%s%s%s%s", plane ? "_plane" : bd ? "_backdrop" : "", fl & TR_HIZ ? "_hiz" : fl & TR_NEAR ? "_near" : "", fl & TR_DIRECT ? "_direct" : "", fl & TR_AO ? "_ao" : "");
  const char *src = trace_src(wg, fl);
  bool ok = src != NULL;
#if CW_WGPU
  if (wg) {
    static char tr[24576];
    if (ok && plane) {
      const char *find[] = { "u_vr: vec4f };", "@fragment fn fs",
        "if (!found) { return vec4f(0.0, 0.0, 0.0, gb.b); }",
        "if (dist > maxd) { return vec4f(0.0, 0.0, 0.0, gb.b); }",
        "return vec4f(max(col, vec3f(0.0)), gb.b);" };
      const char *with[] = { "u_vr: vec4f, u_bd_rect: vec4f };", PLANAR_WG,
        "if (!found) { if (receiver(P,N)) { return vec4f(planar(R,I,uv,metal),gb.b); } return vec4f(0,0,0,gb.b); }",
        "if (dist > maxd) { if (receiver(P,N)) { return vec4f(planar(R,I,uv,metal),gb.b); } return vec4f(0,0,0,gb.b); }",
        "if (receiver(P,N)) { let mirrored = planar(R,I,uv,metal); "
        "let errorRGB = length(mirrored-col)/(0.01+length(mirrored)+length(col)); "
        "col = mix(mirrored,col,ratio*ratio*(1.0-smoothstep(0.03,0.25,errorRGB))); } return vec4f(max(col, vec3f(0.0)), gb.b);" };
      ok = splice(tr, sizeof tr, src, find, with, 5);
      src = tr;
    } else if (ok && bd) {
      const char *find[] = { "u_vr: vec4f };", "@fragment fn fs", "if (!found) { return vec4f(0.0, 0.0, 0.0, gb.b); }" };
      const char *with[] = { "u_vr: vec4f, u_bd_rect: vec4f };", NULL, "if (!found) { return vec4f(bd_miss(P, R, I, uv, metal), gb.b); }" };
      static char head[8192];
      snprintf(head, sizeof head, "%s@fragment fn fs", BD_WGSL);
      with[1] = head;
      ok = splice(tr, sizeof tr, src, find, with, 3);
      src = tr;
    }
    if (ok) snprintf(buf, sizeof buf, "%s%s", WGSL_COMMON, src);
    *pp = ok ? cw_pass_program_wgsl(name, buf) : 0;
  } else
#endif
  {
    if (ok && plane) {
      const char *find[] = { "void main() {", "if (!found) return;", "if (dist > maxd) return;",
        "o = vec4(max(col, vec3(0.0)), gb.b);" };
      const char *with[] = { PLANAR_GL,
        "if (!found) { if (receiver(P,N)) o = vec4(planar(R,I,uv,metal),gb.b); return; }",
        "if (dist > maxd) { if (receiver(P,N)) o = vec4(planar(R,I,uv,metal),gb.b); return; }",
        "if (receiver(P,N)) { vec3 mirrored = planar(R,I,uv,metal); "
        "float errorRGB = length(mirrored-col)/(0.01+length(mirrored)+length(col)); "
        "col = mix(mirrored,col,ratio*ratio*(1.0-smoothstep(0.03,0.25,errorRGB))); } o = vec4(max(col, vec3(0.0)), gb.b);" };
      ok = splice(buf, sizeof buf, src, find, with, 4);
    } else if (ok && bd) {
      static char head[8192];
      snprintf(head, sizeof head, "%svoid main() {", BD_GLSL);
      const char *find[] = { "void main() {", "if (!found) return;" };
      const char *with[] = { head, "if (!found) { o = vec4(bd_miss(P, R, I, uv, metal), gb.b); return; }" };
      ok = splice(buf, sizeof buf, src, find, with, 2);
    } else if (ok) snprintf(buf, sizeof buf, "%s", src);
    *pp = ok ? cw_pass_program(name, buf) : 0;
  }
  if (!*pp) {
    *failed = true;
    cw_error("ssr: the trace program %s did not build%s", name, fl || miss ? "; the plain trace runs" : "");
  }
  return *pp;
}

/* a run that took SSAO's occlusion in (fuse_ao_ssr) and draws no composite: the SSAO composite in its place, so the
 * colour goes on darkened as it would have; otherwise the colour goes on as it came */
static void ao_left(cw_pass_ctx *ctx, const cw_rt *aoh) {
  if (aoh) cw__ssao_composite(ctx, aoh);
}

/* Reproject the reflecting surface, then clip the old radiance to the
 * current neighbourhood. History alpha holds positive view depth. The
 * composite still takes roughness from the current unfiltered trace. */
static const char *HISTORY_GL = S(
  uniform sampler2D u_now;
  uniform sampler2D u_hist;
  uniform sampler2D u_velocity;
  uniform sampler2D u_depth;
  uniform mat4 u_reproject;
  uniform vec4 u_extent;
  uniform vec4 u_control;
  uniform vec4 u_rect;
  out vec4 o;
  void main() {
    ivec2 q = ivec2(gl_FragCoord.xy);
    vec2 uv = gl_FragCoord.xy / u_extent.zw;
    ivec2 dp = ivec2(u_rect.xy) + min(ivec2(uv * u_extent.xy), ivec2(u_extent.xy)-1);
    float d = texelFetch(u_depth, dp, 0).r;
    float z = (u_control.x*u_control.y) / (u_control.y - (u_control.y-u_control.x)*d);
    vec3 cur = texelFetch(u_now,q,0).rgb;
    o = vec4(cur,min(z,65504.0));
    if (u_control.z <= 0.0 || d >= 1.0) return;
    vec4 old = u_reproject * vec4(uv*2.0-1.0,d*2.0-1.0,1.0);
    if (old.w <= 0.0) return;
    vec2 prev = old.xy / old.w * 0.5 + 0.5;
    float trust = 1.0;
    if (u_control.w > 0.0) {
      vec2 tracked = uv - texelFetch(u_velocity,dp,0).xy + u_rect.zw;
      trust -= smoothstep(0.5,3.0,length((tracked-prev)*u_extent.zw));
      if (trust <= 0.0) return;
      prev = tracked;
    }
    if (any(lessThan(prev,vec2(0.0))) || any(greaterThanEqual(prev,vec2(1.0)))) return;
    vec2 hp = prev*u_extent.zw - 0.5;
    vec2 f = fract(hp);
    float expected = old.w*z;
    vec3 hist = vec3(0.0);
    float weight = 0.0;
    for (int y=0; y<2; y++) for (int x=0; x<2; x++) {
      ivec2 t = clamp(ivec2(floor(hp))+ivec2(x,y),ivec2(0),ivec2(u_extent.zw)-1);
      vec4 tap = texelFetch(u_hist,t,0);
      if (abs(tap.a-expected) > 0.02*expected + 0.005) continue;
      float w = (x == 0 ? 1.0-f.x : f.x)*(y == 0 ? 1.0-f.y : f.y);
      hist += w*tap.rgb;
      weight += w;
    }
    if (weight < 0.01) return;
    vec3 lo = cur, hi = cur;
    for (int y=-1; y<=1; ++y) for (int x=-1; x<=1; ++x) {
      vec3 c = texelFetch(u_now,clamp(q+ivec2(x,y),ivec2(0),ivec2(u_extent.zw)-1),0).rgb;
      lo = min(lo,c);
      hi = max(hi,c);
    }
    float motion = length((prev-uv)*u_extent.zw);
    float feedback = trust*u_control.z*weight*(1.0-smoothstep(1.0,12.0,motion));
    o.rgb = mix(cur,clamp(hist/weight,lo,hi),feedback);
  });
#if CW_WGPU
static const char *HISTORY_WG = S(
  struct U { u_reproject: mat4x4f, u_extent: vec4f, u_control: vec4f, u_rect: vec4f, u_pz: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_now: texture_2d<f32>;
  @group(0) @binding(2) var u_hist: texture_2d<f32>;
  @group(0) @binding(4) var u_velocity: texture_2d<f32>;
  @group(0) @binding(3) var u_depth: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv0: vec2f) -> @location(0) vec4f {
    let q = vec2i(cw_frag_coord(pos));
    let uv = (vec2f(q)+0.5) / u.u_extent.zw;
    let dp = vec2i(u.u_rect.xy) + min(vec2i(uv*u.u_extent.xy),vec2i(u.u_extent.xy)-1);
    let z = textureLoad(u_depth,dp,0).r;
    let cur = textureLoad(u_now,q,0).rgb;
    let result = vec4f(cur,min(z,65504.0));
    if (u.u_control.z <= 0.0 || z >= u.u_control.y) { return result; }
    let d = win_depth(z,u.u_pz);
    let old = u.u_reproject * vec4f(uv*2.0-1.0,d*2.0-1.0,1.0);
    if (old.w <= 0.0) { return result; }
    var prev = old.xy / old.w * 0.5 + 0.5;
    var trust = 1.0;
    if (u.u_control.w > 0.0) {
      let tracked = uv - textureLoad(u_velocity,dp,0).xy + u.u_rect.zw;
      trust -= smoothstep(0.5,3.0,length((tracked-prev)*u.u_extent.zw));
      if (trust <= 0.0) { return result; }
      prev = tracked;
    }
    if (any(prev < vec2f(0.0)) || any(prev >= vec2f(1.0))) { return result; }
    let hp = prev*u.u_extent.zw - 0.5;
    let f = fract(hp);
    let expected = old.w*z;
    var hist = vec3f(0.0);
    var weight = 0.0;
    for (var y=0; y<2; y++) { for (var x=0; x<2; x++) {
      let t = clamp(vec2i(floor(hp))+vec2i(x,y),vec2i(0),vec2i(u.u_extent.zw)-1);
      let tap = textureLoad(u_hist,t,0);
      if (abs(tap.a-expected) > 0.02*expected + 0.005) { continue; }
      let w = select(f.x,1.0-f.x,x==0)*select(f.y,1.0-f.y,y==0);
      hist += w*tap.rgb;
      weight += w;
    }}
    if (weight < 0.01) { return result; }
    var lo = cur;
    var hi = cur;
    for (var y=-1; y<=1; y++) { for (var x=-1; x<=1; x++) {
      let c = textureLoad(u_now,clamp(q+vec2i(x,y),vec2i(0),vec2i(u.u_extent.zw)-1),0).rgb;
      lo = min(lo,c);
      hi = max(hi,c);
    }}
    let motion = length((prev-uv)*u.u_extent.zw);
    let feedback = trust*u.u_control.z*weight*(1.0-smoothstep(1.0,12.0,motion));
    return vec4f(mix(cur,clamp(hist/weight,lo,hi),feedback),result.a);
  });
#endif

static const cw_rt *ssr_history(cw_pass_ctx *ctx, const gi_view *v, const cw_rt *raw, bool wg) {
  cw_pipeline *p = ctx->pipeline;
  const t3_camera *cam = ctx->camera;
  int k = ctx->view_count > 0 ? v->k : CW_MAX(p->view_i, 0);
  float weight = ctx->settings->ssr_history;
  if (!(weight > 0) || k >= CW_MAX_VIEWS || p->rt_scope || cam->projection_matrix.e[11] != -1.0f) return raw;
  static unsigned prog;
  if (!prog) {
#if CW_WGPU
    if (wg) {
      static char text[16384];
      snprintf(text,sizeof text,"%s%s",WGSL_COMMON,HISTORY_WG);
      prog = cw_pass_program_wgsl("ssr.history", text);
    } else
#endif
      prog = cw_pass_program("ssr.history", HISTORY_GL);
    if (!prog) return raw;
  }
  char name[40];
  bool fresh[2];
  const cw_rt *rt[2];
  for (int i=0; i<2; i++) {
    rt[i] = cw_pipeline_rt_persistent(p, cw__gi_rt_name(i ? "ssr.h1" : "ssr.h0", k, name),
                                      v->hw, v->hh, CW_RT_RGBA16F, &fresh[i]);
    if (!rt[i]) return raw;
  }
  struct cw__ssr_prev *prev = &p->ssr_prev[k];
  int now = (int)(ctx->frame & 1);
  t3_mat4 vp, inv, reproj;
  t3_mat4_multiply(&vp, &cam->projection_matrix, &ctx->view);
  t3_mat4_invert(&inv, &vp);
  bool motion = ctx->settings->ssr_object_motion && ctx->velocity;
  /* Velocity excludes projection jitter. Restore the offset between the two depth images. */
  float dx = (ctx->jitter[0]-prev->jitter[0])/v->rect[2];
  float dy = (ctx->jitter[1]-prev->jitter[1])/v->rect[3];
  bool reset = motion != prev->motion || fresh[0] || fresh[1] || prev->next != ctx->frame || prev->camera != cam->base.id ||
               prev->w != v->rect[2] || prev->h != v->rect[3] || prev->count != ctx->view_count;
  if (reset) t3_mat4_identity(&reproj);
  else t3_mat4_multiply(&reproj, &prev->vp, &inv);
  *prev = (struct cw__ssr_prev){ vp, ctx->frame+1, cam->base.id, v->rect[2], v->rect[3], ctx->view_count,
                                 motion, {ctx->jitter[0],ctx->jitter[1]} };
  cw_pass_bind_target(ctx,rt[now]);
  cw_pass_use(prog);
  cw_pass_bind_texture(0,raw->tex);
  cw_pass_bind_texture(3,motion ? ctx->velocity->tex : raw->tex);
  cw_pass_bind_texture(1,reset ? raw->tex : rt[1-now]->tex);
  cw_pass_bind_texture(2,ctx->depth_tex);
  if (wg) {
    const float *e = cam->projection_matrix.e;
    cw_pass_uniform4f(prog,"u_pz",e[10],e[14],e[11],e[15]);
  } else {
    cw_pass_uniform1i(prog,"u_now",0);
    cw_pass_uniform1i(prog,"u_velocity",3);
    cw_pass_uniform1i(prog,"u_hist",1);
    cw_pass_uniform1i(prog,"u_depth",2);
  }
  cw_pass_uniform_mat4(prog,"u_reproject",&reproj);
  cw_pass_uniform4f(prog,"u_control",cam->near,cam->far,reset ? 0 : CW_MIN(weight,0.95f),motion);
  cw_pass_uniform4f(prog,"u_extent",v->rect[2],v->rect[3],v->hw,v->hh);
  cw_pass_uniform4f(prog,"u_rect",v->rect[0],v->rect[1],dx,dy);
  cw_pass_fullscreen();
  return rt[now];
}

static bool ssr_active(const cw_pass_ctx *ctx, void *u) {
  (void)u;
  return ctx->settings->ssr && ctx->renderer && ctx->scene3d;
}

static void ssr_exec(cw_pass_ctx *ctx, void *u) {
  (void)u;
  const cw_post_settings *s = ctx->settings;
  bool wg = cw_gpu_backend() == CW_GPU_WEBGPU;
  /* SSAO's occlusion, for the composite to apply (pipeline_internal.h fuse_ao_ssr); a run that draws no composite has
   * the SSAO composite drawn instead (ao_left). CW_TEST_AO_SSR=2: fused, the occlusion never applied (the control) */
  const cw_rt *aoh = ctx->pipeline->fuse_ao_ssr ? ctx->pipeline->ao_half : NULL;
  ctx->pipeline->ao_half = NULL;
  if (!comp_prog) {
    static char buf[32768];
#if CW_WGPU
    if (wg) {
      trace_near = near_mode(ctx) != 0;
      trace_near_batch = near_mode(ctx) != 3;
      if (trace_near && !(near_prog = cw_pass_program_wgsl("ssr.near", NEAR_WGSL))) trace_near = false; /* (the trace without the test) */
      snprintf(buf, sizeof buf, "%s%s", COMP_WGSL_HEAD, COMP_WGSL);
      comp_prog = cw_pass_program_wgsl("ssr.composite", buf);
      snprintf(buf, sizeof buf, "%s%s%s%s%s", WGSL_COMMON, COMP_WGSL_AO_HEAD, WGSL_AO_COMP_BODY, COMP_WGSL_AO_IN, COMP_WGSL);
      comp_ao_prog = cw_pass_program_wgsl("ssr.composite_ao", buf);
    } else
#endif
    {
      snprintf(buf, sizeof buf, "#define SSR_AO_IN\n%s%s", COMP_GLSL_HEAD, COMP_GLSL_MAIN);
      comp_prog = cw_pass_program("ssr.composite", buf);
      snprintf(buf, sizeof buf, "#define SSR_AO_IN c = ao_apply(texture(u_src, v_uv));\n%s%s%s", COMP_GLSL_HEAD, cw__ssao_apply_glsl(), COMP_GLSL_MAIN);
      comp_ao_prog = cw_pass_program("ssr.composite_ao", buf);
      trace_near = near_mode(ctx) != 0;
      trace_near_batch = near_mode(ctx) != 3;
      if (trace_near && !(near_prog = cw_pass_program("ssr.near", NEAR_GLSL))) trace_near = false;
    }
  }
  if (!comp_prog || !ctx->depth_tex) { ao_left(ctx, aoh); return; }
  gi_tree *g = cw__gi_tree(ctx->tree);
  gi_view v = cw__gi_view(ctx);
  int hw = v.hw, hh = v.hh;
  /* A failed grid allocation must select the full-depth march. Binding
   * full depth at the grid slot would sample unrelated quarter coordinates. */
  char nm[40];
  int nw = (v.rect[2] + 3) / 4, nh = (v.rect[3] + 3) / 4;
  const cw_rt *near = NULL;
  if (trace_near && near_mode(ctx) != 4)
    near = cw_pipeline_rt_persistent(ctx->pipeline, cw__gi_rt_name("ssr.near", v.k, nm), nw, nh, CW__RT_R32F, NULL);
  if (near && !trace_program(wg, TR_NEAR, MISS_NONE)) near = NULL;
  int grid = near ? TR_NEAR : 0;
  const cw_rt *coarse = NULL;
  if (near && trace_near_batch && s->ssr_hierarchical && !coarse_failed) {
    if (!coarse_prog) {
#if CW_WGPU
      if (wg) coarse_prog = cw_pass_program_wgsl("ssr.coarse", COARSE_WGSL);
      else
#endif
        coarse_prog = cw_pass_program("ssr.coarse", COARSE_GLSL);
      coarse_failed = !coarse_prog;
    }
    /* Mode 7 simulates a failed allocation. The 4x4 trace remains valid. */
    if (coarse_prog && near_mode(ctx) != 7 && trace_program(wg, TR_NEAR | TR_HIZ, MISS_NONE)) {
      coarse = cw_pipeline_rt_persistent(ctx->pipeline, cw__gi_rt_name("ssr.coarse", v.k, nm), (nw + 7) / 8, (nh + 7) / 8, CW__RT_R32F, NULL);
      if (coarse) grid |= TR_HIZ;
    }
  }
  if (!grid && !trace_program(wg, 0, MISS_NONE)) { ao_left(ctx, aoh); return; }
  /* the G-buffer: WebGPU's attachments read straight (no SSGI), else the half-size copy (the scene pass's MRT output,
   * gi_mrt.c, or drawn by the gi pass, reflection_probe.c) */
  bool direct = trace_program(wg, grid | TR_DIRECT, MISS_NONE) && cw__gi_mrt_direct(ctx, g, &v);
  if (!direct) {
    cw__gi_mrt_resolve(ctx, g, &v);
    if (!g->gbuf_ok[v.k] || g->gbuf[v.k].w != hw || g->gbuf[v.k].h != hh) { ao_left(ctx, aoh); return; }
  }
  const cw_rt *tr = cw_pipeline_rt_persistent(ctx->pipeline, cw__gi_rt_name("ssr.trace", v.k, nm), hw, hh, CW_RT_RGBA16F, NULL);
  if (!tr) { ao_left(ctx, aoh); return; }
  static int ao_ctl = -1;
  if (ao_ctl < 0 && ctx->frame > 0) { const char *e = cw_test_env("CW_TEST_AO_SSR"); ao_ctl = e && !strcmp(e, "2"); }
  unsigned cp = aoh && comp_ao_prog && ao_ctl != 1 ? comp_ao_prog : comp_prog;
  static int ao_hit = -1; /* CW_TEST_AO_SSR_HIT=0: the trace takes no occlusion at its hits (the timing A/B of AO_HIT_WGSL) */
  if (ao_hit < 0 && ctx->frame > 0) { const char *e = cw_test_env("CW_TEST_AO_SSR_HIT"); ao_hit = e && *e ? atoi(e) != 0 : 1; }
  /* The receiver and hit use different visibility. Hit lighting already
   * includes SSAO when the composite ran separately. Do not apply it twice. */
  bool hit_ao = aoh && ao_ctl != 1 && ao_hit != 0;
  const cw_rt *receiver = ctx->pipeline->ssr_visibility;
  const cw_rt *visibility = hit_ao ? aoh : receiver;
  int fl = grid | (direct ? TR_DIRECT : 0) | (visibility ? TR_AO : 0);
  if (visibility && !trace_program(wg, fl, MISS_NONE) && !hit_ao) fl &= ~TR_AO;
  /* (a program the fusion needs did not build: the SSAO composite as before, the trace reads its colour) */
  if (aoh && ao_ctl != 1 && (cp == comp_prog || !trace_program(wg, fl, MISS_NONE))) {
    ao_left(ctx, aoh);
    return;
  }
  const t3_camera *cam = ctx->camera;
  const t3_mat4 *ip = ctx->view_count > 0 ? &ctx->inv_proj : &ctx->pipeline->inv_proj_jittered;
  float vr[4] = { (float)v.rect[0], (float)v.rect[1], (float)ctx->width, (float)ctx->height }, vu[4];
  cw_pass_view_uv(ctx, vu);
  /* the trace target is the view's own: no rectangle of the whole target to keep to */
  bool clip = cw__vclip.on;
  cw__vclip.on = false;
  /* the backdrops where a ray leaves the screen's scene (cw_post_settings.ssr_backdrop; backdrop.c makes the composite) */
  unsigned bd_tex = 0, tp0 = trace_program(wg, fl, MISS_NONE), tp = tp0;
  float bd_rect[4];
  if (g->planar_valid[v.k]) {
    unsigned bp = trace_program(wg, fl, MISS_PLANE);
    if (bp) {
      tp = bp;
      bd_tex = g->planar[v.k].tex;
      memcpy(bd_rect, g->planar_plane[v.k], sizeof bd_rect);
    }
  } else if (s->ssr_backdrop && cw__backdrop_ssr(ctx, &bd_tex, bd_rect)) {
    unsigned bp = trace_program(wg, fl, MISS_BACKDROP);
    if (bp) tp = bp;
  }
  if (near) {
    cw_pass_bind_target(ctx, near);
    cw_pass_use(near_prog);
    cw_pass_bind_texture(0, ctx->depth_tex);
    if (!wg) cw_pass_uniform1i(near_prog, "u_depth", 0);
    cw_pass_uniform4f(near_prog, "u_size", (float)v.rect[2], (float)v.rect[3], (float)nw, (float)nh);
    cw_pass_uniform4f(near_prog, "u_vr", vr[0], vr[1], vr[2], vr[3]);
    cw_pass_uniform4f(near_prog, "u_cam", cam->near, cam->far, 0, near_mode(ctx) == 2 ? 1.0f : 0.0f);
    cw_pass_fullscreen();
  }
  if (coarse) {
    cw_pass_bind_target(ctx, coarse);
    cw_pass_use(coarse_prog);
    cw_pass_bind_texture(0, near->tex);
    if (!wg) cw_pass_uniform1i(coarse_prog, "u_grid", 0);
    cw_pass_uniform4f(coarse_prog, "u_size", (float)nw, (float)nh, near_mode(ctx) == 6 ? 1.0f : 0.0f, 0);
    cw_pass_fullscreen();
  }
  cw_pass_bind_target(ctx, tr);
  cw_pass_use(tp);
  if (coarse) {
    cw_pass_bind_texture(7, coarse->tex);
    if (!wg) cw_pass_uniform1i(tp, "u_coarse", 7);
  }
  cw_pass_bind_texture(0, ctx->depth_tex);
  bool swap = direct && cw__gi_mrt_direct_mode() == 2;
  cw_pass_bind_texture(1, direct ? g->mrt_full[wg && swap ? 1 : 0].tex : g->gbuf[v.k].tex);
  cw_pass_bind_texture(2, ctx->src->tex);
  if (near) {
    cw_pass_bind_texture(4, near->tex);
    if (!wg) cw_pass_uniform1i(tp, "u_near", 4);
  }
  if (direct && wg) cw_pass_bind_texture(6, g->mrt_full[swap ? 0 : 1].tex);
  if (direct && !wg) cw_pass_uniform1f(tp, "u_gctl", swap ? 1.0f : 0.0f);
  if (fl & TR_AO) {
    int box[4] = { 0, 0, visibility->w, visibility->h };
    if (ctx->view_count > 0) cw__view_clip_rect(visibility->w, visibility->h, box);
    cw_pass_bind_texture(5, visibility->tex);
    if (!wg) cw_pass_uniform1i(tp, "u_ao", 5);
    cw_pass_uniform_mat4(tp, "u_ao_ip", &ctx->pipeline->inv_proj_jittered);
    cw_pass_uniform4f(tp, "u_ao_box", box[0], box[1], box[2], box[3]);
    float strength = receiver ? CW_CLAMP(s->ssr_specular_occlusion * s->ssao_intensity, 0, 1) : 0;
    cw_pass_uniform4f(tp, "u_ao_p", visibility->w, visibility->h, hit_ao ? ctx->pipeline->ao_k : 0, strength);
  }
  if (tp != tp0) {
    cw_pass_bind_texture(3, bd_tex);
    cw_pass_uniform4f(tp, "u_bd_rect", bd_rect[0], bd_rect[1], bd_rect[2], bd_rect[3]);
    if (!wg) cw_pass_uniform1i(tp, "u_bd", 3);
  }
  if (!wg) {
    cw_pass_uniform1i(tp, "u_depth", 0);
    cw_pass_uniform1i(tp, "u_gbuf", 1);
    cw_pass_uniform1i(tp, "u_color", 2);
  }
  cw_pass_uniform_mat4(tp, "u_proj", &cam->projection_matrix);
  cw_pass_uniform_mat4(tp, "u_inv_proj", ip);
  cw_pass_uniform4f(tp, "u_size", (float)v.rect[2], (float)v.rect[3], (float)hw, (float)hh);
  cw_pass_uniform4f(tp, "u_vr", vr[0], vr[1], vr[2], vr[3]);
  cw_pass_uniform4f(tp, "u_params", s->ssr_max_distance, s->ssr_thickness, s->ssr_quality, s->ssr_intensity);
  cw_pass_uniform4f(tp, "u_cam", cam->near, cam->far, 512, fminf(s->ssr_edge_fade, 0.5f));
  cw_pass_uniform4f(tp, "u_mask", s->ssr_max_roughness, s->ssr_rough_fade, s->ssr_fade_near, s->ssr_fade_far);
  {
    const float *e = cam->projection_matrix.e;
    cw_pass_uniform4f(tp, "u_pz", e[10], e[14], e[11], e[15]);
  }
  cw_pass_fullscreen();
  const cw_rt *filtered = ssr_history(ctx, &v, tr, wg);
  cw__vclip.on = clip;
  cw_pass_bind_target(ctx, ctx->dst);
  cw_pass_use(cp);
  cw_pass_bind_texture(0, ctx->src->tex);
  cw_pass_bind_texture(1, filtered->tex);
  cw_pass_bind_texture(4, tr->tex);
  if (!wg) cw_pass_uniform1i(cp, "u_raw", 4);
  cw_pass_bind_texture(2, ctx->depth_tex);
  if (!wg) {
    cw_pass_uniform1i(cp, "u_src", 0);
    cw_pass_uniform1i(cp, "u_ssr", 1);
    cw_pass_uniform1i(cp, "u_depth", 2);
  }
  cw_pass_uniform4f(cp, "u_size", (float)v.rect[2], (float)v.rect[3], (float)hw, (float)hh);
  cw_pass_uniform4f(cp, "u_cam", cam->near, cam->far, filtered != tr ? 1 : 0, s->ssr_roughness_filter ? 1 : 0);
  cw_pass_uniform4f(cp, "u_vr", vr[0], vr[1], vr[2], vr[3]);
  cw_pass_uniform4f(cp, "u_view", vu[0], vu[1], vu[2], vu[3]);
  if (cp == comp_ao_prog) {
    /* the SSAO composite's own values (pipeline_post.c ssao_exec): one view, the whole AO target */
    cw_pass_bind_texture(3, aoh->tex);
    if (!wg) cw_pass_uniform1i(cp, "u_ao", 3);
    const float *e = cam->projection_matrix.e;
    cw_pass_uniform4f(cp, "u_pz", e[10], e[14], e[11], e[15]);
    cw_pass_uniform_mat4(cp, "u_inv_proj", &ctx->pipeline->inv_proj_jittered);
    cw_pass_uniform2f(cp, "u_ao_size", (float)aoh->w, (float)aoh->h);
    cw_pass_uniform1f(cp, "u_intensity", ctx->pipeline->ao_k);
    cw_pass_uniform4f(cp, "u_ao_rect", 0, 0, (float)(aoh->w - 1), (float)(aoh->h - 1));
    cw_pass_uniform4f(cp, "u_ao_mode", cw__ssao_gather_mode(ctx), 0, 0, 0);
  }
  cw_pass_fullscreen();
}

void cw__gi_add_post_passes(cw_pipeline *p) {
  cw__gi_add_shadow_pass(p);
  cw__gi_add_ssgi_pass(p);
  cw_pipeline_add_pass(p, &(cw_pass_desc){ .name = "ssr", .phase = CW_PHASE_POST, .order = 150,
                                           .reads = CW_RES_COLOR | CW_RES_DEPTH, .writes = CW_RES_COLOR,
                                           .active = ssr_active, .execute = ssr_exec, .webgpu = true, .views = CW_PASS_VIEWS_EACH });
}
