/* WGSL ports of the built-in passes' GLSL (pipeline_post.c,
 * pipeline_smaa.c, fog.c), line for line: the same uniforms by name (members
 * of each module's `U` block), texture unit k at binding k + 1, GL's v_uv as
 * `uv`, gl_FragCoord as cw_frag_coord(pos) (cw_pass_program_wgsl's header).
 * Differences from the GLSL, all forced by WGSL or the WebGPU depth model:
 *   - textureSampleLevel(..., 0.0) instead of texture() (WGSL requires
 *     uniform control flow for implicit-LOD sampling; the targets have one
 *     level, so the result is the same);
 *   - depth: GL samples the window depth; here the R32F linear depth is read
 *     with textureLoad and turned back into GL's window depth by
 *     win_depth(z, u_pz) (u_pz = the projection's z rows), so the math after
 *     it is the GLSL's;
 *   - no swizzle assignment / inout swizzles: written out per component. */
#ifndef CW_PIPELINE_POST_WGSL_H
#define CW_PIPELINE_POST_WGSL_H

/* every user includes it; each uses a few */
#define WGSL_DECL __attribute__((unused)) static const char *

#ifndef S
#define S(...) #__VA_ARGS__ "\n"
#endif

/* the fog's uniform members (the fused SSAO composite's block takes them too) */
#define WGSL_FOG_FIELDS "u_inv_view_proj: mat4x4f, u_cam: vec3f, u_fog: vec4f, u_dist: vec4f, u_color: vec3f, u_sun_dir: vec3f, " \
                        "u_sun_color: vec3f, u_g: f32, "

WGSL_DECL WGSL_COMMON =
    "const PI = 3.14159265358979;\n"
    "const HALF_PI = 1.5707963267949;\n"
    S(fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
      fn hash_u(v0: vec3u) -> u32 {
        var v = v0 * 1664525u + vec3u(1013904223u);
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        v ^= v >> vec3u(16u);
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        return v.x;
      }
      fn hash01(v: vec3u) -> f32 { return f32(hash_u(v) >> 8u) / 16777216.0; }
      /* GL's window depth from the linear depth (3e38 = nothing drawn) */
      fn win_depth(zl: f32, pz: vec4f) -> f32 {
        if (zl > 1e30) { return 1.0; }
        let zv = -zl;
        return (pz.x * zv + pz.y) / (pz.z * zv + pz.w) * 0.5 + 0.5;
      });

/* post fusion (pipeline_post.c FUSE_ROUND): a half rounded toward zero (the
 * colour export and the blend), an RGBA8 unorm of a half; pack2x16float is
 * defined only in the half's range, so values are held to it first (beyond
 * it rounding toward zero gives the largest half too) */
WGSL_DECL WGSL_FUSE_ROUND = S(
  fn h16bits(v0: f32) -> u32 {
    let v = clamp(v0, -65504.0, 65504.0);
    var h = pack2x16float(vec2f(v, 0.0)) & 0xffffu;
    if (abs(unpack2x16float(h).x) > abs(v) && (h & 0x7fffu) != 0u) { h = h - 1u; }
    return h;
  }
  fn h16(v: f32) -> f32 { return unpack2x16float(h16bits(v)).x; }
  fn q16(v: vec3f) -> vec3f { return vec3f(h16(v.r), h16(v.g), h16(v.b)); }
  fn r16(v: f32) -> f32 { return h16(v); }
  fn q8(v: vec3f) -> vec3f { return floor(q16(clamp(v, vec3f(0.0), vec3f(1.0))) * 255.0 + 0.5) / 255.0; }
  fn q8a(v0: vec4f) -> vec4f {
    let v = clamp(v0, vec4f(0.0), vec4f(1.0));
    return floor(vec4f(h16(v.r), h16(v.g), h16(v.b), h16(v.a)) * 255.0 + 0.5) / 255.0;
  });
/* CW_TEST_FUSION_RAW=1: no rounding (the post-fusion test's control) */
WGSL_DECL WGSL_FUSE_ROUND_RAW = S(
  fn q16(v: vec3f) -> vec3f { return v; }
  fn r16(v: f32) -> f32 { return v; }
  fn q8(v: vec3f) -> vec3f { return v; }
  fn q8a(v: vec4f) -> vec4f { return v; });
/* the lens pass (WGSL_LENS, chromatic aberration off) on the RGBA8 value the pass before it wrote */
WGSL_DECL WGSL_FUSE_LENS = S(
  fn fuse_lens(c0: vec4f, uv: vec2f, pos: vec4f) -> vec4f {
    var c = q8a(c0);
    let d = uv - 0.5;
    if (u.u_on.y > 0.5) {
      let r = length(d * vec2f(u.u_on.w, 1.0)) / length(vec2f(0.5 * u.u_on.w, 0.5));
      let f = smoothstep(1.0 - u.u_amt.z, 1.0 + u.u_amt.z * 0.25, r * (1.0 + 0.5 * u.u_amt.z));
      c = vec4f(c.rgb * (1.0 - u.u_amt.y * f), c.a);
    }
    if (u.u_on.z > 0.5) {
      let n = hash01(vec3u(vec2u(cw_frag_coord(pos)), u32(u.u_frame))) - 0.5;
      let l = luma(c.rgb);
      c = vec4f(max(c.rgb + n * u.u_amt.w * (1.0 - 0.5 * l), vec3f(0.0)), c.a);
    }
    return c;
  });
/* the fog over the scene as the fog pass's blend leaves it */
WGSL_DECL WGSL_FUSE_FOG = S(
  fn fog_over(c: vec4f, f: vec4f) -> vec4f {
    if (f.a < 0.0) { return c; }
    let s = vec4f(q16(f.rgb), r16(f.a));
    return vec4f(q16(s.rgb + c.rgb * (1.0 - s.a)), r16(s.a + c.a * (1.0 - s.a)));
  });
/* bloom's composite before the tone curve, the grade after it */
WGSL_DECL WGSL_FUSE_BLOOM_GRADE = S(
  fn BG(p: vec2f) -> vec3f { return textureSampleLevel(u_bloom, cw_linear, p, 0.0).rgb; }
  fn fuse_bloom(c: vec4f, uv: vec2f) -> vec4f {
    let t = u.u_texel * u.u_radius;
    var s = BG(uv) * 4.0;
    s += (BG(uv + vec2f(-t.x, 0.0)) + BG(uv + vec2f(t.x, 0.0)) + BG(uv + vec2f(0.0, -t.y)) + BG(uv + vec2f(0.0, t.y))) * 2.0;
    s += BG(uv - t) + BG(uv + t) + BG(uv + vec2f(-t.x, t.y)) + BG(uv + vec2f(t.x, -t.y));
    let bloom = s / 16.0 * u.u_norm;
    return vec4f(q16(max(c.rgb + u.u_k * (bloom - prefilter(c.rgb)), vec3f(0.0))), c.a);
  }
  fn fuse_grade(c0: vec3f) -> vec3f {
    let c = q8(c0);
    let t = clamp((c - u.u_dmin) * u.u_dinv, vec3f(0.0), vec3f(1.0));
    let g = textureSampleLevel(u_lut, cw_linear, t * u.u_scale.x + u.u_scale.y, 0.0).rgb;
    return mix(c, g, u.u_scale.z);
  });

WGSL_DECL WGSL_VEL = S(
  struct U { u_inv_vp_j: mat4x4f, u_vp: mat4x4f, u_prev_vp: mat4x4f, u_pz: vec4f, u_vm_depth: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let d = win_depth(cw_load(u_depth, uv).r, u.u_pz);
    if (d < u.u_vm_depth) { return vec4f(0.0, 0.0, 0.0, 1.0); }
    var w = u.u_inv_vp_j * vec4f(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    w = w / w.w;
    let c = u.u_vp * w;
    let p = u.u_prev_vp * w;
    return vec4f((c.xy / c.w - p.xy / p.w) * 0.5, 0.0, 1.0);
  });

WGSL_DECL WGSL_AO = S(
  struct U { u_inv_proj: mat4x4f, u_proj_scale: vec4f, u_params: vec4f, u_pz: vec4f, u_frame: i32, u_vrect: vec4f, u_pj: vec4f, u_pk: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  /* u_pk.x > 0: a perspective projection (no skew): the view position straight from the linear depth the texture holds,
   * x = zl (ndc.x + P[2][0]) / P[0][0] (u_pj: 1 / P[0][0], 1 / P[1][1], P[2][0], P[2][1]; u_pk.x: the far plane's
   * distance, where nothing was drawn), in place of the window depth and the inverse projection (two divisions and a
   * matrix a sample) */
  fn view_pos_px(q0: vec2i) -> vec3f {
    let q = clamp(q0, vec2i(0), vec2i(u.u_proj_scale.zw) - 1);
    let zl = textureLoad(u_depth, q + vec2i(u.u_vrect.xy), 0).r;
    let uv = (vec2f(q) + 0.5) / u.u_proj_scale.zw;
    if (u.u_pk.x > 0.0) {
      let z = min(zl, u.u_pk.x);
      return vec3f((uv * 2.0 - 1.0 + u.u_pj.zw) * u.u_pj.xy * z, -z);
    }
    let d = win_depth(zl, u.u_pz);
    let p = u.u_inv_proj * vec4f(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }
  fn view_pos(uv: vec2f) -> vec3f { return view_pos_px(vec2i(floor(uv * u.u_proj_scale.zw))); }
  /* the 4x4 Bayer order of the slice rotations (0, 8, 2, 10 / 12, 4, 14, 6 / 3, 11, 1, 9 / 15, 7, 13, 5) from the
   * pixel's place by its bits, not read from a local table: a table indexed by the pixel went to scratch memory on
   * some drivers. The same integers (pipeline_post.c AO_FS) */
  fn ao_bayer(ip: vec2i) -> i32 {
    let x = ip.x ^ ip.y;
    return ((x & 1) << 3u) | ((ip.y & 1) << 2u) | (((x >> 1u) & 1) << 1u) | ((ip.y >> 1u) & 1);
  }
  /* one horizon sample: the highest cosine so far, against the point at suv */
  fn ao_horizon(h: f32, suv: vec2f, P: vec3f, V: vec3f, R: f32) -> f32 {
    let H = view_pos(suv) - P;
    let len = length(H);
    let c = dot(H, V) / max(len, 1e-5);
    let fall = clamp(1.0 - (len * len) / (R * R), 0.0, 1.0);
    return max(h, mix(-1.0, c, fall));
  }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv0: vec2f) -> @location(0) vec4f {
    let fc = vec2i(cw_frag_coord(pos)) - vec2i(u.u_vrect.zw);
    let q = fc * 2;
    let uv = (vec2f(q) + 0.5) / u.u_proj_scale.zw;
    let d = win_depth(textureLoad(u_depth, clamp(q, vec2i(0), vec2i(u.u_proj_scale.zw) - 1) + vec2i(u.u_vrect.xy), 0).r, u.u_pz);
    if (d >= 1.0) { return vec4f(1.0, 1e6, 0.0, 1.0); }
    let P = view_pos_px(q);
    let pr = view_pos_px(q + vec2i(1, 0));
    let pl = view_pos_px(q - vec2i(1, 0));
    let pu = view_pos_px(q + vec2i(0, 1));
    let pd = view_pos_px(q - vec2i(0, 1));
    /* the smaller depth step of the two sides; at the frame's edge the side
     * outside it is never taken (pipeline_post.c AO_FS) */
    let lim = vec2i(u.u_proj_scale.zw) - 1;
    let xr = q.x >= lim.x || (q.x > 0 && abs(pl.z - P.z) <= abs(pr.z - P.z));
    let yr = q.y >= lim.y || (q.y > 0 && abs(pd.z - P.z) <= abs(pu.z - P.z));
    let dx = select(pr - P, P - pl, xr);
    let dy = select(pu - P, P - pd, yr);
    var N = normalize(cross(dx, dy));
    let V = normalize(-P);
    if (dot(N, V) < 0.0) { N = -N; }
    let R = u.u_params.x;
    let ruv = vec2f(u.u_proj_scale.x, u.u_proj_scale.y) * 0.5 * R / max(-P.z, 1e-4);
    let slices = i32(u.u_params.z);
    let steps = i32(u.u_params.w);
    let ip = fc & vec2i(3);
    let idx = ip.x + ip.y * 4;
    let rot = (f32(ao_bayer(ip)) + 0.5) / 16.0;
    let jit = f32((idx * 7 + u.u_frame * 5) & 15) / 16.0;
    var vis = 0.0;
    for (var s = 0; s < 8; s++) {
      if (s >= slices) { break; }
      let phi = (f32(s) + rot) / f32(slices) * PI;
      let dir = vec2f(cos(phi), sin(phi));
      let d3 = vec3f(dir, 0.0);
      let ortho = d3 - dot(d3, V) * V;
      let axis = normalize(cross(d3, V));
      let pn = N - axis * dot(N, axis);
      let pl2 = max(length(pn), 1e-4);
      let cosn = clamp(dot(pn, V) / pl2, -1.0, 1.0);
      let n = sign(dot(ortho, pn)) * acos(cosn);
      /* both sides at once (pipeline_post.c AO_FS): a step's offset worked out once for the two */
      var hc = array<f32, 2>(-1.0, -1.0);
      var live = array<bool, 2>(true, true);
      for (var k = 0; k < 16; k++) {
        if (k >= steps || !(live[0] || live[1])) { break; }
        var t = (f32(k) + 1.0 - jit) / f32(steps);
        t = t * t * 0.9 + 0.1 * t;
        var off = dir * ruv * t;
        let opx = length(off * u.u_proj_scale.zw);
        if (opx < 1.5) { off *= 1.5 / max(opx, 1e-4); }
        let s0 = uv - off;
        if (live[0]) { if (any(s0 < vec2f(0.0)) || any(s0 > vec2f(1.0))) { live[0] = false; } else { hc[0] = ao_horizon(hc[0], s0, P, V, R); } }
        let s1 = uv + off;
        if (live[1]) { if (any(s1 < vec2f(0.0)) || any(s1 > vec2f(1.0))) { live[1] = false; } else { hc[1] = ao_horizon(hc[1], s1, P, V, R); } }
      }
      let h0 = n + max(-acos(hc[0]) - n, -HALF_PI);
      let h1 = n + min(acos(hc[1]) - n, HALF_PI);
      let sn = sin(n);
      let cn = cos(n);
      let a = 0.25 * (-cos(2.0 * h0 - n) + cn + 2.0 * h0 * sn) + 0.25 * (-cos(2.0 * h1 - n) + cn + 2.0 * h1 * sn);
      vis += pl2 * a;
    }
    vis = clamp(vis / f32(slices), 0.0, 1.0);
    return vec4f(pow(vis, u.u_params.y), -P.z, 0.0, 1.0);
  });

#define WGSL_AO_COMP_BINDINGS \
  S(@group(0) @binding(0) var<uniform> u: U; \
    @group(0) @binding(1) var u_src: texture_2d<f32>; \
    @group(0) @binding(2) var u_ao: texture_2d<f32>; \
    @group(0) @binding(3) var u_depth: texture_2d<f32>;)
WGSL_DECL WGSL_AO_COMP_HEAD = "struct U { u_inv_proj: mat4x4f, u_ao_size: vec2f, u_intensity: f32, u_pz: vec4f, u_view: vec4f, u_ao_rect: vec4f, u_ao_mode: vec4f };\n"
  WGSL_AO_COMP_BINDINGS S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let d = win_depth(cw_load(u_depth, uv).r, u.u_pz);
    return ao_composite(uv, textureSampleLevel(u_src, cw_linear, uv, 0.0), d);
  });
/* the composite with the height fog fused in (pipeline_post.c ao_fog_program) */
WGSL_DECL WGSL_AO_COMP_FOG_HEAD = "struct U { u_inv_proj: mat4x4f, u_ao_size: vec2f, u_intensity: f32, " WGSL_FOG_FIELDS
  "u_pz: vec4f, u_view: vec4f, u_ao_rect: vec4f, u_ao_mode: vec4f };\n" WGSL_AO_COMP_BINDINGS;
WGSL_DECL WGSL_AO_COMP_FOG_IN = S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let d = win_depth(cw_load(u_depth, uv).r, u.u_pz);
    return ao_composite(uv, fog_over(textureSampleLevel(u_src, cw_linear, uv, 0.0), fog_eval((uv - u.u_view.xy) / u.u_view.zw, d)), d);
  });
WGSL_DECL WGSL_AO_COMP_BODY = S(
  /* one tap of the 4x4 filter: the AO texel a at t (its place, clamped to the view), into acc (sum, weight sum) */
  fn ao_tap(acc: vec2f, a: vec2f, t: vec2f, base: vec2f, z: f32) -> vec2f {
    let dd = base - t;
    let ws = exp(-dot(dd, dd) * 0.35);
    let rz = abs(a.y - z) / (0.06 * max(z, 1e-3));
    let wz = exp(-rz * rz);
    let w = ws * wz;
    return vec2f(acc.x + a.x * w, acc.y + w);
  }
  /* the taps of row j (-1..2) from the gathers of its 2x2 blocks, in the loop's order (i = -1..2): gr/gg hold the
   * row pair's AO and depth (x: (u0, v1), y: (u1, v1), z: (u1, v0), w: (u0, v0)), lo the row's place in the pair */
  fn ao_row(acc0: vec2f, ra: vec4f, ga: vec4f, rb: vec4f, gb: vec4f, lo: bool, f: vec2f, j: f32, base: vec2f, z: f32) -> vec2f {
    let ty = clamp(f.y + j, u.u_ao_rect.y, u.u_ao_rect.w);
    var acc = acc0;
    acc = ao_tap(acc, select(vec2f(ra.x, ga.x), vec2f(ra.w, ga.w), lo), vec2f(clamp(f.x - 1.0, u.u_ao_rect.x, u.u_ao_rect.z), ty), base, z);
    acc = ao_tap(acc, select(vec2f(ra.y, ga.y), vec2f(ra.z, ga.z), lo), vec2f(clamp(f.x, u.u_ao_rect.x, u.u_ao_rect.z), ty), base, z);
    acc = ao_tap(acc, select(vec2f(rb.x, gb.x), vec2f(rb.w, gb.w), lo), vec2f(clamp(f.x + 1.0, u.u_ao_rect.x, u.u_ao_rect.z), ty), base, z);
    acc = ao_tap(acc, select(vec2f(rb.y, gb.y), vec2f(rb.z, gb.z), lo), vec2f(clamp(f.x + 2.0, u.u_ao_rect.x, u.u_ao_rect.z), ty), base, z);
    return acc;
  }
  fn ao_composite(uv: vec2f, c: vec4f, d: f32) -> vec4f {
    if (d >= 1.0) { return c; }
    let lq = (uv - u.u_view.xy) / u.u_view.zw;
    let p = u.u_inv_proj * vec4f(lq * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    let z = -p.z / p.w;
    let base = uv * u.u_ao_size - 0.5;
    let f = floor(base);
    var sum = 0.0;
    var wsum = 0.0;
    /* the whole target is the view's (no split screen): the 16 texels from 8 gathers (2x2 blocks round f, the
     * sampler's clamp at the target's edge doing the view clamp), the same values summed in the same order as the
     * loop below (u_ao_mode.x 1: CW_TEST_AO_GATHER=0 keeps the loop, the gate's reference; 2: CW_TEST_AO_GATHER=2
     * reads each block's rows the wrong way round, the gate's control) */
    if (u.u_ao_mode.x != 1.0 && all(u.u_ao_rect == vec4f(0.0, 0.0, u.u_ao_size - 1.0))) {
      let fl = u.u_ao_mode.x == 2.0;
      let c00 = f / u.u_ao_size;
      let c10 = (f + vec2f(2.0, 0.0)) / u.u_ao_size;
      let c01 = (f + vec2f(0.0, 2.0)) / u.u_ao_size;
      let c11 = (f + vec2f(2.0, 2.0)) / u.u_ao_size;
      let r00 = textureGather(0, u_ao, cw_linear, c00);
      let g00 = textureGather(1, u_ao, cw_linear, c00);
      let r10 = textureGather(0, u_ao, cw_linear, c10);
      let g10 = textureGather(1, u_ao, cw_linear, c10);
      let r01 = textureGather(0, u_ao, cw_linear, c01);
      let g01 = textureGather(1, u_ao, cw_linear, c01);
      let r11 = textureGather(0, u_ao, cw_linear, c11);
      let g11 = textureGather(1, u_ao, cw_linear, c11);
      var acc = vec2f(0.0);
      acc = ao_row(acc, r00, g00, r10, g10, !fl, f, -1.0, base, z);
      acc = ao_row(acc, r00, g00, r10, g10, fl, f, 0.0, base, z);
      acc = ao_row(acc, r01, g01, r11, g11, !fl, f, 1.0, base, z);
      acc = ao_row(acc, r01, g01, r11, g11, fl, f, 2.0, base, z);
      sum = acc.x;
      wsum = acc.y;
    } else {
    /* each texel read exactly (textureLoad at t, already clamped to the view): a linear sample at the texel's centre is
     * not exact everywhere (lavapipe's filter weights put up to 1/255 of a neighbour in), and the gathers above read
     * exact texels */
    for (var j = -1; j <= 2; j++) {
      for (var i = -1; i <= 2; i++) {
        let t = clamp(f + vec2f(f32(i), f32(j)), u.u_ao_rect.xy, u.u_ao_rect.zw);
        let a = textureLoad(u_ao, vec2i(t), 0).rg;
        let dd = base - t;
        let ws = exp(-dot(dd, dd) * 0.35);
        let rz = abs(a.y - z) / (0.06 * max(z, 1e-3));
        let wz = exp(-rz * rz);
        let w = ws * wz;
        sum += a.x * w;
        wsum += w;
      }
    }
    }
    let ao = select(1.0, sum / wsum, wsum > 1e-4);
    return vec4f(c.rgb * mix(1.0, ao, u.u_intensity), c.a);
  });

/* glints (pipeline_post.c): the bright part of the frame at a quarter of its size, a streak along one direction
 * (7 reads back toward the light; run twice a ray, the second with 7 times the step), and the sum added to the frame */
WGSL_DECL WGSL_GLINT_BRIGHT = S(
  struct U { u_texel: vec2f, u_threshold: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    var c = vec3f(0.0);
    for (var j = 0; j < 2; j++) {
      for (var i = 0; i < 2; i++) {
        c += textureSampleLevel(u_src, cw_linear, uv + (vec2f(f32(i), f32(j)) * 2.0 - 1.0) * u.u_texel, 0.0).rgb;
      }
    }
    c = max(c * 0.25, vec3f(0.0));
    let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
    return vec4f(c * (clamp(l - u.u_threshold, 0.0, 2.0 * u.u_threshold) / max(l, 1e-4)), 1.0);
  });
WGSL_DECL WGSL_GLINT_STREAK = S(
  struct U { u_step: vec2f, u_fall: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    var s = vec3f(0.0);
    var ws = 0.0;
    for (var i = 0; i < 7; i++) {
      let w = pow(u.u_fall, f32(i));
      s += textureSampleLevel(u_src, cw_linear, uv + u.u_step * f32(i), 0.0).rgb * w;
      ws += w;
    }
    return vec4f(s / ws, 1.0);
  });
WGSL_DECL WGSL_GLINT_ADD = S(
  struct U { u_k: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_glint: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let c = textureSampleLevel(u_src, cw_linear, uv, 0.0);
    return vec4f(c.rgb + textureSampleLevel(u_glint, cw_linear, uv, 0.0).rgb * u.u_k, c.a);
  });

/* motion blur (pipeline_post.c): the largest motion of each 4 x 4 block (run twice: 16 x 16 pixel tiles), the
 * largest of a tile's 3 x 3 neighbours, then the gather along it */
WGSL_DECL WGSL_MB_TILE = S(
  struct U { u_texel: vec2f, u_span: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_vel: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    var best = vec2f(0.0);
    var bl = -1.0;
    let n = i32(u.u_span);
    for (var j = 0; j < n; j++) {
      for (var i = 0; i < n; i++) {
        let v = textureSampleLevel(u_vel, cw_linear, uv + (vec2f(f32(i), f32(j)) - 0.5 * (u.u_span - 1.0)) * u.u_texel, 0.0).rg;
        let l = dot(v, v);
        if (l > bl) { bl = l; best = v; }
      }
    }
    return vec4f(best, 0.0, 1.0);
  });
WGSL_DECL WGSL_MB = S(
  struct U { u_pz: vec4f, u_mb: vec4f, u_size: vec2f, u_tiles: vec2f, u_frame: i32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_vel: texture_2d<f32>;
  @group(0) @binding(3) var u_tile: texture_2d<f32>;
  @group(0) @binding(4) var u_depth: texture_2d<f32>;
  fn vdepth(uv: vec2f) -> f32 {
    let zl = cw_load(u_depth, uv).r;
    return select(zl, 1e6, zl > 1e30);
  }
  /* a pixel's motion over the open shutter, in pixels, held to the longest blur */
  fn motion(v: vec2f) -> vec2f {
    let p = v * u.u_mb.x * u.u_size;
    let l = length(p);
    return select(p, p * (u.u_mb.y / max(l, 1e-6)), l > u.u_mb.y);
  }
  fn cone(d: f32, l: f32) -> f32 { return clamp(1.0 - d / (0.5 * l + 1e-4), 0.0, 1.0); }
  fn cyl(d: f32, l: f32) -> f32 { return 1.0 - smoothstep(0.475 * l, 0.525 * l + 1e-4, d); }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let c0 = textureSampleLevel(u_src, cw_linear, uv, 0.0);
    let tuv = (floor(uv * u.u_tiles) + 0.5) / u.u_tiles;
    let vmax = motion(textureSampleLevel(u_tile, cw_linear, tuv, 0.0).rg);
    let len = length(vmax);
    if (len < 0.5) { return c0; }
    let lp = length(motion(cw_load(u_vel, uv).rg));
    let zp = vdepth(uv);
    let ext = max(0.02 * zp, 0.01);
    let n = i32(u.u_mb.z);
    let fc = cw_frag_coord(pos);
    let jit = hash01(vec3u(u32(fc.x), u32(fc.y), u32(u.u_frame))) - 0.5;
    let w0 = 1.0 / max(lp, 1.0);
    var sum = c0.rgb * w0;
    var wsum = w0;
    let step_uv = vmax / u.u_size;
    for (var i = 0; i < 32; i++) {
      if (i >= n) { break; }
      let t = ((f32(i) + 0.5 + jit) / f32(n)) * 2.0 - 1.0;
      let q = uv + step_uv * (t * 0.5);
      let d = abs(t) * len * 0.5;
      let ls = length(motion(cw_load(u_vel, q).rg));
      let zs = vdepth(q);
      let fore = clamp(1.0 - (zs - zp) / ext, 0.0, 1.0);
      let back = clamp(1.0 - (zp - zs) / ext, 0.0, 1.0);
      let w = fore * cone(d, ls) + back * cone(d, lp) + cyl(d, ls) * cyl(d, lp) * 2.0;
      sum += textureSampleLevel(u_src, cw_linear, q, 0.0).rgb * w;
      wsum += w;
    }
    return vec4f(sum / wsum, c0.a);
  });

/* automatic exposure (pipeline_post.c): the picture's average log2 luminance through a chain of 8x reductions
 * (16 bilinear reads each: an 8 x 8 box), then the 1x1 adaptation state */
WGSL_DECL WGSL_EXP_LOG = S(
  struct U { u_texel: vec2f, u_first: i32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    var s = 0.0;
    if (u.u_first != 0) {
      for (var j = 0; j < 2; j++) {
        for (var i = 0; i < 2; i++) {
          let c = textureSampleLevel(u_src, cw_linear, uv + (vec2f(f32(i), f32(j)) * 4.0 - 2.0) * u.u_texel, 0.0);
          s += log2(max(dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722)), 1.0 / 65536.0)) * 4.0;
        }
      }
    } else {
      for (var j = 0; j < 4; j++) {
        for (var i = 0; i < 4; i++) {
          s += textureSampleLevel(u_src, cw_linear, uv + (vec2f(f32(i), f32(j)) * 2.0 - 3.0) * u.u_texel, 0.0).r;
        }
      }
    }
    return vec4f(clamp(s / 16.0, -16.0, 16.0), 0.0, 0.0, 1.0);
  });
WGSL_DECL WGSL_EXP_ADAPT = S(
  struct U { u_p: vec4f, u_k: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_avg: texture_2d<f32>;
  @group(0) @binding(2) var u_prev: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let avg = textureLoad(u_avg, vec2i(0), 0).r;
    let goal = clamp(log2(u.u_p.x) - avg, u.u_p.y, u.u_p.z);
    let pr = textureLoad(u_prev, vec2i(0), 0).rg;
    let prev = pr.r + pr.g / 1024.0;
    var k = u.u_k.y;
    if (goal < prev) { k = u.u_k.x; }
    var ev = prev + (goal - prev) * k;
    if (u.u_p.w > 0.5) { ev = goal; }
    let hi = floor(ev * 16.0 + 0.5) / 16.0;
    return vec4f(hi, (ev - hi) * 1024.0, 0.0, 1.0);
  });

WGSL_DECL WGSL_TAA_MASK = S(
  struct U { u_gain: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_base: texture_2d<f32>;
  @group(0) @binding(2) var u_all: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let a = textureLoad(u_base, vec2i(pos.xy), 0).rgb;
    let b = textureLoad(u_all, vec2i(pos.xy), 0).rgb;
    let d = abs(a - b) / (1.0 + max(abs(a), abs(b)));
    return vec4f(clamp(u.u_gain * max(max(d.x, d.y), d.z), 0.0, 1.0), 0.0, 0.0, 1.0);
  });

WGSL_DECL WGSL_TAA_DEPTH = S(
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let z = cw_load(u_depth, uv).r;
    return vec4f(select(log2(max(z, 1e-6)), 64.0, z > 1e30), 0.0, 0.0, 1.0);
  });

WGSL_DECL WGSL_TAA = S(
  struct U { u_size: vec2f, u_jit: vec2f, u_motion: vec4f, u_feedback: f32, u_fresh: i32, u_has_prev: i32, u_ao_on: i32, u_ao_size: vec2f,
             u_ao_k: f32, u_tol: f32, u_to_old: mat4x4f, u_pz: vec4f, u_masks: i32, u_up: i32, u_out_size: vec2f };
  @group(0) @binding(8) var u_mask_now: texture_2d<f32>;
  @group(0) @binding(9) var u_mask_prev: texture_2d<f32>;
  @group(0) @binding(7) var u_old_z: texture_2d<f32>;
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_hist: texture_2d<f32>;
  @group(0) @binding(3) var u_vel: texture_2d<f32>;
  @group(0) @binding(4) var u_depth: texture_2d<f32>;
  @group(0) @binding(5) var u_vel_prev: texture_2d<f32>;
  /* SSAO fused in (pipeline_post.c TAA_FS): the half-size occlusion, filtered at this pixel, its factor on every colour */
  @group(0) @binding(6) var u_ao: texture_2d<f32>;
  var<private> g_aof: f32 = 1.0;
  fn ao_factor(uv: vec2f, z: f32) -> f32 {
    if (z > 1e30) { return 1.0; }
    let base = uv * u.u_ao_size - 0.5;
    let f = floor(base);
    var sum = 0.0;
    var wsum = 0.0;
    for (var j = -1; j <= 2; j++) {
      for (var i = -1; i <= 2; i++) {
        let t = clamp(f + vec2f(f32(i), f32(j)), vec2f(0.0), u.u_ao_size - 1.0);
        let a = textureLoad(u_ao, vec2i(t), 0).rg;
        let dd = base - t;
        let rz = abs(a.y - z) / (0.06 * max(z, 1e-3));
        let w = exp(-dot(dd, dd) * 0.35 - rz * rz);
        sum += a.x * w;
        wsum += w;
      }
    }
    return mix(1.0, select(1.0, sum / wsum, wsum > 1e-4), u.u_ao_k);
  }
  fn to_ycocg(c: vec3f) -> vec3f { return vec3f(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b); }
  fn from_ycocg(c: vec3f) -> vec3f { return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }
  fn H(p: vec2f) -> vec3f { return textureSampleLevel(u_hist, cw_linear, p, 0.0).rgb; }
  fn hist_catmull(uv: vec2f) -> vec3f {
    let pos = uv * u.u_out_size;
    let c = floor(pos - 0.5) + 0.5;
    let f = pos - c;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    let w12 = w1 + w2;
    let t0 = (c - 1.0) / u.u_out_size;
    let t3 = (c + 2.0) / u.u_out_size;
    let t12 = (c + w2 / w12) / u.u_out_size;
    let r = H(vec2f(t12.x, t0.y)) * (w12.x * w0.y) + H(vec2f(t0.x, t12.y)) * (w0.x * w12.y) +
            H(vec2f(t12.x, t12.y)) * (w12.x * w12.y) + H(vec2f(t3.x, t12.y)) * (w3.x * w12.y) +
            H(vec2f(t12.x, t3.y)) * (w12.x * w3.y);
    let ws = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    return max(r / ws, vec3f(0.0));
  }
  fn unjittered(uv: vec2f) -> vec3f {
    let pos = uv * u.u_size - u.u_jit - 0.5;
    let b0 = floor(pos);
    let f = pos - b0;
    var w: array<vec2f, 4>;
    w[0] = f * (-0.5 + f * (1.0 - 0.5 * f));
    w[1] = 1.0 + f * f * (-2.5 + 1.5 * f);
    w[2] = f * (0.5 + f * (2.0 - 1.5 * f));
    w[3] = f * f * (-0.5 + 0.5 * f);
    var acc = vec3f(0.0);
    var lo = vec3f(1e9);
    var hi = vec3f(-1e9);
    let top = vec2i(u.u_size) - 1;
    for (var j = 0; j < 4; j++) {
      for (var i = 0; i < 4; i++) {
        var s = textureLoad(u_src, clamp(vec2i(b0) + vec2i(i - 1, j - 1), vec2i(0), top), 0).rgb * g_aof;
        s = s / (1.0 + max(s.r, max(s.g, s.b)));
        acc += (w[i].x * w[j].y) * s;
        if (i >= 1 && i <= 2 && j >= 1 && j <= 2) { lo = min(lo, s); hi = max(hi, s); }
      }
    }
    acc = clamp(acc, lo, hi);
    return acc / max(1.0 - max(acc.r, max(acc.g, acc.b)), 1e-4);
  }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    /* the taps at texel centres are texel loads (pipeline_post.c TAA_FS), the pixel from the fragment's position */
    let top = vec2i(u.u_size) - 1;
    let grid = uv * u.u_size - u.u_jit;
    let px0 = clamp(vec2i(select(pos.xy, grid, u.u_up != 0)), vec2i(0), top);
    var cur = textureLoad(u_src, px0, 0);
    if (u.u_ao_on != 0) { g_aof = ao_factor(uv, cw_load(u_depth, uv).r); }
    cur = vec4f(cur.rgb * g_aof, cur.a);
    if (u.u_fresh != 0) {
      if (u.u_up != 0) { return vec4f(unjittered(uv), cur.a); }
      return cur;
    }
    var m1 = vec3f(0.0);
    var m2 = vec3f(0.0);
    var mn = vec3f(1e9);
    var mx = vec3f(-1e9);
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let c = to_ycocg(textureLoad(u_src, clamp(px0 + vec2i(i, j), vec2i(0), top), 0).rgb * g_aof);
        m1 += c; m2 += c * c; mn = min(mn, c); mx = max(mx, c);
      }
    }
    m1 = m1 / 9.0;
    let sigma = sqrt(max(m2 / 9.0 - m1 * m1, vec3f(0.0)));
    let bmin = max(mn, m1 - sigma * 1.25);
    let bmax = min(mx, m1 + sigma * 1.25);
    var near_px = px0;
    let dtop = vec2i(textureDimensions(u_depth)) - 1;
    var near_d = cw_load(u_depth, uv).r;
    if (u.u_up != 0) { near_d = textureLoad(u_depth, min(px0, dtop), 0).r; }
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let q = clamp(px0 + vec2i(i, j), vec2i(0), top);
        let d = textureLoad(u_depth, min(q, dtop), 0).r;
        if (d < near_d) { near_d = d; near_px = q; }
      }
    }
    let vel = textureLoad(u_vel, near_px, 0).xy;
    let prev = uv - vel;
    let speed = length(vel * u.u_size);
    var gone = false;
    if (u.u_has_prev != 0 && u.u_motion.w > 0.0) {
      let vq = textureSampleLevel(u_vel_prev, cw_linear, prev, 0.0).xy;
      gone = length((vel - vq) * u.u_size) > max(0.5, u.u_motion.w * max(speed, length(vq * u.u_size)));
    }
    if (u.u_tol > 0.0 && !gone) {
      let depth = textureLoad(u_depth, min(px0, dtop), 0).r;
      let p = u.u_to_old * vec4f(uv * 2.0 - 1.0, win_depth(depth, u.u_pz) * 2.0 - 1.0, 1.0);
      let z = select(-p.z / p.w, exp2(64.0), depth > 1e30);
      let old = exp2(textureLoad(u_old_z, clamp(vec2i(prev * u.u_size), vec2i(0), top), 0).r);
      gone = abs(old - z) > u.u_tol * max(z, 1e-6);
    }
    var moving = clamp(speed * u.u_motion.z, 0.0, 1.0);
    if (u.u_motion.z < 0.0) { moving = 1.0; }
    var mask = 0.0;
    if (u.u_masks > 0) {
      mask = textureLoad(u_mask_now, px0, 0).r;
      if (u.u_masks == 2) { mask = max(mask, textureSampleLevel(u_mask_prev, cw_linear, prev, 0.0).r); }
      moving = max(moving, mask);
    }
    if (u.u_up != 0) { moving = 1.0; }
    var now = cur.rgb;
    if (u.u_up != 0 && (gone || speed > 1.0)) { now = textureSampleLevel(u_src, cw_linear, grid / u.u_size, 0.0).rgb; }
    else if (moving > 0.0 || gone) {
      var k = moving;
      if (gone) { k = 1.0; }
      now = mix(cur.rgb, unjittered(uv), k);
    }
    let c0 = to_ycocg(now);
    var h: vec3f;
    if (gone || any(prev < vec2f(0.0)) || any(prev > vec2f(1.0))) { h = c0; }
    else {
      h = to_ycocg(hist_catmull(prev));
      let ctr = 0.5 * (bmax + bmin);
      let ext = 0.5 * (bmax - bmin) + 1e-5;
      let v = h - ctr;
      let a = abs(v / ext);
      let m = max(a.x, max(a.y, a.z));
      if (m > 1.0) { h = ctr + v / m; }
    }
    var slow = clamp(speed * u.u_motion.x, 0.0, 1.0);
    if (u.u_motion.x < 0.0) { slow = 1.0; }
    var fb = mix(u.u_feedback, min(u.u_feedback, u.u_motion.y), slow);
    if (u.u_up != 0) {
      let d = grid - vec2f(px0) - 0.5;
      let confidence = exp(-6.0 * dot(d, d));
      fb = mix(fb, 0.98, (1.0 - confidence) * fb);
    }
    fb *= 1.0 - mask;
    let wc = (1.0 - fb) / (1.0 + c0.x);
    let wh = fb / (1.0 + h.x);
    let r = (c0 * wc + h * wh) / (wc + wh);
    return vec4f(from_ycocg(r), cur.a);
  });

WGSL_DECL WGSL_BL_PREFILTER = S(
  fn prefilter(c: vec3f) -> vec3f {
    let br = max(c.r, max(c.g, c.b));
    var rq = clamp(br - u.u_thresh.y, 0.0, u.u_thresh.z);
    rq = u.u_thresh.w * rq * rq;
    let w = max(rq, br - u.u_thresh.x) / max(br, 1e-5);
    return c * w;
  });

WGSL_DECL WGSL_BL_DOWN = S(
  struct U { u_thresh: vec4f, u_texel: vec2f, u_first: i32, u_pre: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  fn tap(p: vec2f) -> vec3f {
    let c = textureSampleLevel(u_src, cw_linear, p, 0.0).rgb * u.u_pre.rgb;
    return select(c, prefilter(c), u.u_first != 0);
  }
  fn karis(a: vec3f, b: vec3f, c: vec3f, d: vec3f) -> vec3f {
    let wa = 1.0 / (1.0 + luma(a));
    let wb = 1.0 / (1.0 + luma(b));
    let wc = 1.0 / (1.0 + luma(c));
    let wd = 1.0 / (1.0 + luma(d));
    return (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd);
  }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let t = u.u_texel;
    let A = tap(uv + t * vec2f(-2.0, 2.0)); let B = tap(uv + t * vec2f(0.0, 2.0)); let C = tap(uv + t * vec2f(2.0, 2.0));
    let D = tap(uv + t * vec2f(-1.0, 1.0)); let E = tap(uv + t * vec2f(1.0, 1.0));
    let F = tap(uv + t * vec2f(-2.0, 0.0)); let G = tap(uv); let H = tap(uv + t * vec2f(2.0, 0.0));
    let I = tap(uv + t * vec2f(-1.0, -1.0)); let J = tap(uv + t * vec2f(1.0, -1.0));
    let K = tap(uv + t * vec2f(-2.0, -2.0)); let L = tap(uv + t * vec2f(0.0, -2.0)); let M = tap(uv + t * vec2f(2.0, -2.0));
    var r: vec3f;
    if (u.u_first != 0) {
      r = karis(D, E, I, J) * 0.5 + karis(A, B, F, G) * 0.125 + karis(B, C, G, H) * 0.125 + karis(F, G, K, L) * 0.125 +
          karis(G, H, L, M) * 0.125;
    } else {
      r = (D + E + I + J) * 0.125 + (A + C + K + M) * 0.03125 + (B + F + H + L) * 0.0625 + G * 0.125;
    }
    return vec4f(r, 1.0);
  });

WGSL_DECL WGSL_BL_UP = S(
  struct U { u_texel: vec2f, u_radius: f32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_coarse: texture_2d<f32>;
  @group(0) @binding(2) var u_fine: texture_2d<f32>;
  fn C(p: vec2f) -> vec3f { return textureSampleLevel(u_coarse, cw_linear, p, 0.0).rgb; }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let t = u.u_texel * u.u_radius;
    var s = C(uv) * 4.0;
    s += (C(uv + vec2f(-t.x, 0.0)) + C(uv + vec2f(t.x, 0.0)) + C(uv + vec2f(0.0, -t.y)) + C(uv + vec2f(0.0, t.y))) * 2.0;
    s += C(uv - t) + C(uv + t) + C(uv + vec2f(-t.x, t.y)) + C(uv + vec2f(t.x, -t.y));
    return vec4f(textureSampleLevel(u_fine, cw_linear, uv, 0.0).rgb + s / 16.0, 1.0);
  });

WGSL_DECL WGSL_BL_COMP = S(
  struct U { u_thresh: vec4f, u_texel: vec2f, u_radius: f32, u_k: f32, u_norm: f32, u_pre: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_bloom: texture_2d<f32>;
  fn B(p: vec2f) -> vec3f { return textureSampleLevel(u_bloom, cw_linear, p, 0.0).rgb; }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let c0 = textureSampleLevel(u_src, cw_linear, uv, 0.0);
    let c = vec4f(c0.rgb * u.u_pre.rgb, c0.a);
    let t = u.u_texel * u.u_radius;
    var s = B(uv) * 4.0;
    s += (B(uv + vec2f(-t.x, 0.0)) + B(uv + vec2f(t.x, 0.0)) + B(uv + vec2f(0.0, -t.y)) + B(uv + vec2f(0.0, t.y))) * 2.0;
    s += B(uv - t) + B(uv + t) + B(uv + vec2f(-t.x, t.y)) + B(uv + vec2f(t.x, -t.y));
    let bloom = s / 16.0 * u.u_norm;
    return vec4f(max(c.rgb + u.u_k * (bloom - prefilter(c.rgb)), vec3f(0.0)), c.a);
  });

/* the exposure the curves use: the settings' (u_tm_exposure) times 2^(automatic exposure), read from the 1x1
 * adaptation state (r + g / 1024 stops; a texture of zeros when automatic exposure is off) */
#define WGSL_TM_FNS_SRC S(\
  @group(0) @binding(6) var u_auto: texture_2d<f32>; \
  var<private> tm_exp: f32; \
  fn tm_exposure_set() { tm_exp = u.u_tm_exposure * exp2(dot(textureLoad(u_auto, vec2i(0), 0).rg, vec2f(1.0, 1.0 / 1024.0))); } \
  fn LinearToneMapping(color: vec3f) -> vec3f { return tm_exp * color; } \
  fn ReinhardToneMapping(c0: vec3f) -> vec3f { \
    let color = c0 * tm_exp; \
    return clamp(color / (vec3f(1.0) + color), vec3f(0.0), vec3f(1.0)); \
  } \
  fn OptimizedCineonToneMapping(c0: vec3f) -> vec3f { \
    var color = c0 * tm_exp; \
    color = max(vec3f(0.0), color - 0.004); \
    return pow((color * (6.2 * color + 0.5)) / (color * (6.2 * color + 1.7) + 0.06), vec3f(2.2)); \
  } \
  fn RRTAndODTFit(v: vec3f) -> vec3f { \
    let a = v * (v + 0.0245786) - 0.000090537; \
    let b = v * (0.983729 * v + 0.4329510) + 0.238081; \
    return a / b; \
  } \
  fn ACESFilmicToneMapping(c0: vec3f) -> vec3f { \
    let ACESInputMat = mat3x3f(vec3f(0.59719, 0.07600, 0.02840), vec3f(0.35458, 0.90834, 0.13383), vec3f(0.04823, 0.01566, 0.83777)); \
    let ACESOutputMat = mat3x3f(vec3f(1.60475, -0.10208, -0.00327), vec3f(-0.53108, 1.10813, -0.07276), vec3f(-0.07367, -0.00605, 1.07602)); \
    var color = c0 * (tm_exp / 0.6); \
    color = ACESInputMat * color; \
    color = RRTAndODTFit(color); \
    color = ACESOutputMat * color; \
    return clamp(color, vec3f(0.0), vec3f(1.0)); \
  } \
  fn agxDefaultContrastApprox(x: vec3f) -> vec3f { \
    let x2 = x * x; \
    let x4 = x2 * x2; \
    return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; \
  } \
  fn AgXToneMapping(c0: vec3f) -> vec3f { \
    let LINEAR_SRGB_TO_LINEAR_REC2020 = mat3x3f(vec3f(0.6274, 0.0691, 0.0164), vec3f(0.3293, 0.9195, 0.0880), vec3f(0.0433, 0.0113, 0.8956)); \
    let LINEAR_REC2020_TO_LINEAR_SRGB = mat3x3f(vec3f(1.6605, -0.1246, -0.0182), vec3f(-0.5876, 1.1329, -0.1006), vec3f(-0.0728, -0.0083, 1.1187)); \
    let AgXInsetMatrix = mat3x3f(vec3f(0.856627153315983, 0.137318972929847, 0.11189821299995), \
                                 vec3f(0.0951212405381588, 0.761241990602591, 0.0767994186031903), \
                                 vec3f(0.0482516061458583, 0.101439036467562, 0.811302368396859)); \
    let AgXOutsetMatrix = mat3x3f(vec3f(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), \
                                  vec3f(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), \
                                  vec3f(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405)); \
    let AgxMinEv = -12.47393; \
    let AgxMaxEv = 4.026069; \
    var color = c0 * tm_exp; \
    color = LINEAR_SRGB_TO_LINEAR_REC2020 * color; \
    color = AgXInsetMatrix * color; \
    color = max(color, vec3f(1e-10)); \
    color = log2(color); \
    color = (color - AgxMinEv) / (AgxMaxEv - AgxMinEv); \
    color = clamp(color, vec3f(0.0), vec3f(1.0)); \
    color = agxDefaultContrastApprox(color); \
    color = AgXOutsetMatrix * color; \
    color = pow(max(vec3f(0.0), color), vec3f(2.2)); \
    color = LINEAR_REC2020_TO_LINEAR_SRGB * color; \
    return clamp(color, vec3f(0.0), vec3f(1.0)); \
  } \
  fn NeutralToneMapping(c0: vec3f) -> vec3f { \
    let StartCompression = 0.8 - 0.04; \
    let Desaturation = 0.15; \
    var color = c0 * tm_exp; \
    let x = min(color.r, min(color.g, color.b)); \
    let offset = select(0.04, x - 6.25 * x * x, x < 0.08); \
    color -= offset; \
    let peak = max(color.r, max(color.g, color.b)); \
    if (peak < StartCompression) { return color; } \
    let d = 1.0 - StartCompression; \
    let newPeak = 1.0 - d * d / (peak + d - StartCompression); \
    color *= newPeak / peak; \
    let g = 1.0 - 1.0 / (Desaturation * (peak - newPeak) + 1.0); \
    return mix(color, vec3f(newPeak), g); \
  } \
  fn LinearTosRGB(v: vec3f) -> vec3f { \
    return select(pow(v, vec3f(0.41666)) * 1.055 - vec3f(0.055), v * 12.92, v <= vec3f(0.0031308)); \
  } \
)
WGSL_DECL WGSL_TM = S(
  struct U { u_tm_exposure: f32, u_curve: i32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
) WGSL_TM_FNS_SRC S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    tm_exposure_set();
    let c = textureSampleLevel(u_src, cw_linear, uv, 0.0);
    var x = max(c.rgb, vec3f(0.0));
    let k = u.u_curve;
    if (k == 0) { x = clamp(x * tm_exp, vec3f(0.0), vec3f(1.0)); }
    else if (k == 1) { x = clamp(LinearToneMapping(x), vec3f(0.0), vec3f(1.0)); }
    else if (k == 2) { x = ReinhardToneMapping(x); }
    else if (k == 3) { x = OptimizedCineonToneMapping(x); }
    else if (k == 4) { x = ACESFilmicToneMapping(x); }
    else if (k == 5) { x = AgXToneMapping(x); }
    else { x = clamp(NeutralToneMapping(x), vec3f(0.0), vec3f(1.0)); }
    x = LinearTosRGB(x); // r187: the output transfer after every curve (Cineon's pow 2.2 returns to linear first)
    return vec4f(x, 1.0);
  });
WGSL_DECL WGSL_TM_FNS = WGSL_TM_FNS_SRC;
/* the tonemap pass with bloom's composite, the grade and / or the lens fused in (pipeline_post.c tm_variant) */
WGSL_DECL WGSL_TM_FUSED_HEAD = S(
  struct U { u_tm_exposure: f32, u_curve: i32, u_thresh: vec4f, u_texel: vec2f, u_radius: f32, u_k: f32, u_norm: f32,
             u_scale: vec4f, u_dmin: vec3f, u_dinv: vec3f, u_on: vec4f, u_amt: vec4f, u_frame: i32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_bloom: texture_2d<f32>;
  @group(0) @binding(3) var u_lut: texture_3d<f32>;);
WGSL_DECL WGSL_TM_FUSED_FS = S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    tm_exposure_set();
    var c = textureSampleLevel(u_src, cw_linear, uv, 0.0););
WGSL_DECL WGSL_TM_FUSED_CURVES = S(
    var x = max(c.rgb, vec3f(0.0));
    let k = u.u_curve;
    if (k == 0) { x = clamp(x * tm_exp, vec3f(0.0), vec3f(1.0)); }
    else if (k == 1) { x = clamp(LinearToneMapping(x), vec3f(0.0), vec3f(1.0)); }
    else if (k == 2) { x = ReinhardToneMapping(x); }
    else if (k == 3) { x = OptimizedCineonToneMapping(x); }
    else if (k == 4) { x = ACESFilmicToneMapping(x); }
    else if (k == 5) { x = AgXToneMapping(x); }
    else { x = clamp(NeutralToneMapping(x), vec3f(0.0), vec3f(1.0)); }
    x = LinearTosRGB(x););

WGSL_DECL WGSL_GRADE = S(
  struct U { u_scale: vec4f, u_dmin: vec3f, u_dinv: vec3f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_lut: texture_3d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let c = textureSampleLevel(u_src, cw_linear, uv, 0.0);
    let t = clamp((c.rgb - u.u_dmin) * u.u_dinv, vec3f(0.0), vec3f(1.0));
    let g = textureSampleLevel(u_lut, cw_linear, t * u.u_scale.x + u.u_scale.y, 0.0).rgb;
    return vec4f(mix(c.rgb, g, u.u_scale.z), c.a);
  });

/* FXAA: the program is a head (its uniforms), fxaa() and an entry point:
 * plain, or with the lens fused in (pipeline_post.c aa_exec) */
WGSL_DECL WGSL_FXAA_HEAD = S(
  struct U { u_rcp: vec2f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;);
WGSL_DECL WGSL_FXAA_FS = S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f { return fxaa(uv); });
WGSL_DECL WGSL_FXAA_LENS_HEAD = S(
  struct U { u_rcp: vec2f, u_on: vec4f, u_amt: vec4f, u_frame: i32 };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;);
WGSL_DECL WGSL_FXAA_LENS_FS = S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    return fuse_lens(fxaa(uv), uv, pos);
  });
WGSL_DECL WGSL_FXAA = S(
  fn T(p: vec2f) -> vec4f { return textureSampleLevel(u_src, cw_linear, p, 0.0); }
  fn L(p: vec2f) -> f32 { return dot(T(p).rgb, vec3f(0.299, 0.587, 0.114)); }
  fn fxaa(uv: vec2f) -> vec4f {
    var posM = uv;
    let rgbyM = T(posM);
    let lumaM = dot(rgbyM.rgb, vec3f(0.299, 0.587, 0.114));
    var lumaS = L(posM + vec2f(0.0, 1.0) * u.u_rcp);
    var lumaE = L(posM + vec2f(1.0, 0.0) * u.u_rcp);
    var lumaN = L(posM + vec2f(0.0, -1.0) * u.u_rcp);
    var lumaW = L(posM + vec2f(-1.0, 0.0) * u.u_rcp);
    let maxSM = max(lumaS, lumaM); let minSM = min(lumaS, lumaM);
    let maxESM = max(lumaE, maxSM); let minESM = min(lumaE, minSM);
    let maxWN = max(lumaN, lumaW); let minWN = min(lumaN, lumaW);
    let rangeMax = max(maxWN, maxESM); let rangeMin = min(minWN, minESM);
    let range = rangeMax - rangeMin;
    if (range < max(0.0312, rangeMax * 0.125)) { return rgbyM; }
    let lumaNW = L(posM + vec2f(-1.0, -1.0) * u.u_rcp); let lumaSE = L(posM + vec2f(1.0, 1.0) * u.u_rcp);
    let lumaNE = L(posM + vec2f(1.0, -1.0) * u.u_rcp); let lumaSW = L(posM + vec2f(-1.0, 1.0) * u.u_rcp);
    let lumaNS = lumaN + lumaS; let lumaWE = lumaW + lumaE;
    let subpixRcpRange = 1.0 / range;
    let subpixNSWE = lumaNS + lumaWE;
    let edgeHorz1 = -2.0 * lumaM + lumaNS; let edgeVert1 = -2.0 * lumaM + lumaWE;
    let lumaNESE = lumaNE + lumaSE; let lumaNWNE = lumaNW + lumaNE;
    let edgeHorz2 = -2.0 * lumaE + lumaNESE; let edgeVert2 = -2.0 * lumaN + lumaNWNE;
    let lumaNWSW = lumaNW + lumaSW; let lumaSWSE = lumaSW + lumaSE;
    let edgeHorz4 = abs(edgeHorz1) * 2.0 + abs(edgeHorz2); let edgeVert4 = abs(edgeVert1) * 2.0 + abs(edgeVert2);
    let edgeHorz3 = -2.0 * lumaW + lumaNWSW; let edgeVert3 = -2.0 * lumaS + lumaSWSE;
    let edgeHorz = abs(edgeHorz3) + edgeHorz4; let edgeVert = abs(edgeVert3) + edgeVert4;
    let subpixNWSWNESE = lumaNWSW + lumaNESE;
    var lengthSign = u.u_rcp.x;
    let horzSpan = edgeHorz >= edgeVert;
    let subpixA = subpixNSWE * 2.0 + subpixNWSWNESE;
    if (!horzSpan) { lumaN = lumaW; lumaS = lumaE; }
    if (horzSpan) { lengthSign = u.u_rcp.y; }
    let subpixB = subpixA * (1.0 / 12.0) - lumaM;
    let gradientN = lumaN - lumaM; let gradientS = lumaS - lumaM;
    var lumaNN = lumaN + lumaM; let lumaSS = lumaS + lumaM;
    let pairN = abs(gradientN) >= abs(gradientS);
    let gradient = max(abs(gradientN), abs(gradientS));
    if (pairN) { lengthSign = -lengthSign; }
    let subpixC = clamp(abs(subpixB) * subpixRcpRange, 0.0, 1.0);
    var posB = posM;
    let offNP = select(vec2f(0.0, u.u_rcp.y), vec2f(u.u_rcp.x, 0.0), horzSpan);
    if (!horzSpan) { posB.x += lengthSign * 0.5; }
    if (horzSpan) { posB.y += lengthSign * 0.5; }
    var posN = posB - offNP;
    var posP = posB + offNP;
    let subpixD = -2.0 * subpixC + 3.0;
    var lumaEndN = L(posN);
    let subpixE = subpixC * subpixC;
    var lumaEndP = L(posP);
    if (!pairN) { lumaNN = lumaSS; }
    let gradientScaled = gradient * 0.25;
    let lumaMM = lumaM - lumaNN * 0.5;
    let subpixF = subpixD * subpixE;
    let lumaMLTZero = lumaMM < 0.0;
    lumaEndN -= lumaNN * 0.5;
    lumaEndP -= lumaNN * 0.5;
    var doneN = abs(lumaEndN) >= gradientScaled;
    var doneP = abs(lumaEndP) >= gradientScaled;
    if (!doneN) { posN -= offNP * 1.5; }
    if (!doneP) { posP += offNP * 1.5; }
    var qs = array<f32, 3>(2.0, 4.0, 12.0);
    for (var i = 0; i < 3; i++) {
      if (doneN && doneP) { break; }
      if (!doneN) { lumaEndN = L(posN) - lumaNN * 0.5; }
      if (!doneP) { lumaEndP = L(posP) - lumaNN * 0.5; }
      doneN = abs(lumaEndN) >= gradientScaled;
      doneP = abs(lumaEndP) >= gradientScaled;
      if (!doneN) { posN -= offNP * qs[i]; }
      if (!doneP) { posP += offNP * qs[i]; }
    }
    let dstN = select(posM.y - posN.y, posM.x - posN.x, horzSpan);
    let dstP = select(posP.y - posM.y, posP.x - posM.x, horzSpan);
    let goodSpanN = (lumaEndN < 0.0) != lumaMLTZero;
    let goodSpanP = (lumaEndP < 0.0) != lumaMLTZero;
    let spanLengthRcp = 1.0 / (dstP + dstN);
    let directionN = dstN < dstP;
    let dst = min(dstN, dstP);
    let goodSpan = select(goodSpanP, goodSpanN, directionN);
    let subpixG = subpixF * subpixF;
    let pixelOffset = dst * (-spanLengthRcp) + 0.5;
    let subpixH = subpixG * 0.75;
    let pixelOffsetGood = select(0.0, pixelOffset, goodSpan);
    let pixelOffsetSubpix = max(pixelOffsetGood, subpixH);
    if (!horzSpan) { posM.x += pixelOffsetSubpix * lengthSign; }
    if (horzSpan) { posM.y += pixelOffsetSubpix * lengthSign; }
    return vec4f(T(posM).rgb, rgbyM.a);
  });

/* FXAA 3.11's console variant inside the tonemap pass (pipeline_post.c FXAA_CONSOLE_GLSL; dluma and D are the pass's) */
WGSL_DECL WGSL_FXAA_CONSOLE = S(
  fn T(p: vec2f) -> vec4f { return textureSampleLevel(u_src, cw_linear, p, 0.0); }
  fn KC(c0: vec3f) -> vec3f { let c = max(c0, vec3f(0.0)); return c / (1.0 + dot(c, vec3f(0.299, 0.587, 0.114)) * tm_exp); }
  fn KU(x: vec3f) -> vec3f { return x / max(1.0 - dot(x, vec3f(0.299, 0.587, 0.114)) * tm_exp, 1e-4); }
  fn fxaa_disp(uv: vec2f) -> vec3f {
    let rgbM = T(uv).rgb;
    let lumaM = dluma(rgbM);
    let lumaNw = dluma(T(uv + vec2f(-0.5, -0.5) * u.u_rcp).rgb);
    let lumaSw = dluma(T(uv + vec2f(-0.5, 0.5) * u.u_rcp).rgb);
    let lumaNe = dluma(T(uv + vec2f(0.5, -0.5) * u.u_rcp).rgb) + 1.0 / 384.0;
    let lumaSe = dluma(T(uv + vec2f(0.5, 0.5) * u.u_rcp).rgb);
    let lumaMax = max(max(lumaNe, lumaSe), max(lumaNw, lumaSw));
    let lumaMin = min(min(lumaNe, lumaSe), min(lumaNw, lumaSw));
    let lumaMaxM = max(lumaMax, lumaM);
    let lumaMinM = min(lumaMin, lumaM);
    if (lumaMaxM - lumaMinM < max(0.0312, lumaMax * 0.125)) { return D(rgbM); }
    let dirSwMinusNe = lumaSw - lumaNe;
    let dirSeMinusNw = lumaSe - lumaNw;
    let dir1 = normalize(vec2f(dirSwMinusNe + dirSeMinusNw, dirSwMinusNe - dirSeMinusNw) + vec2f(1e-8));
    let dir2 = clamp(dir1 / (min(abs(dir1.x), abs(dir1.y)) * 8.0), vec2f(-2.0), vec2f(2.0));
    let rgbA = (KC(F(T(uv - dir1 * u.u_rcp * 0.5).rgb)) + KC(F(T(uv + dir1 * u.u_rcp * 0.5).rgb))) * 0.5;
    let rgbB = rgbA * 0.5 + (KC(F(T(uv - dir2 * u.u_rcp * 2.0).rgb)) + KC(F(T(uv + dir2 * u.u_rcp * 2.0).rgb))) * 0.25;
    let lumaB = sqrt(max(dot(rgbB, vec3f(0.299, 0.587, 0.114)), 0.0) * tm_exp);
    return tmap(KU(select(rgbB, rgbA, lumaB < lumaMin || lumaB > lumaMax)));
  });

WGSL_DECL WGSL_DOF = S(
  struct U { u_pz: vec4f, u_dof: vec4f, u_texel: vec2f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  @group(0) @binding(2) var u_depth: texture_2d<f32>;
  fn vdepth(uv: vec2f) -> f32 { /* the depth copy holds the linear view depth on WebGPU (3e38: nothing drawn) */
    let sz = vec2f(textureDimensions(u_depth));
    let q = clamp(vec2i(uv * sz), vec2i(0), vec2i(sz) - 1);
    let zl = textureLoad(u_depth, q, 0).r;
    return select(zl, 1e6, zl > 1e30);
  }
  fn coc(z: f32) -> f32 {
    let dz = z - u.u_dof.x; let a = max(abs(dz) - u.u_dof.y, 0.0);
    let k = a / (a + max(u.u_dof.x, 0.05) * 0.5);
    return k * select(u.u_dof.w, u.u_dof.z, dz > 0.0);
  }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let c0 = textureSampleLevel(u_src, cw_linear, uv, 0.0);
    let z0 = vdepth(uv); let r0 = coc(z0);
    let maxr = max(u.u_dof.z, u.u_dof.w);
    if (maxr < 0.5) { return c0; }
    var acc = c0.rgb; var wsum = 1.0;
    for (var i = 0; i < 32; i++) {
      let fi = f32(i) + 0.5; let rr = sqrt(fi / 32.0) * maxr; let a = fi * 2.39996323;
      let p = uv + vec2f(cos(a), sin(a)) * rr * u.u_texel;
      let z = vdepth(p);
      var r = coc(z);
      if (z > z0) { r = min(r, r0); }
      let w = clamp(r - rr + 1.0, 0.0, 1.0);
      acc += textureSampleLevel(u_src, cw_linear, p, 0.0).rgb * w; wsum += w;
    }
    return vec4f(acc / wsum, c0.a);
  });

WGSL_DECL WGSL_LENS = S(
  struct U { u_on: vec4f, u_amt: vec4f, u_frame: i32, u_vr0: vec4f, u_vr1: vec4f, u_vr2: vec4f, u_vr3: vec4f, u_vrn: vec4f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_src: texture_2d<f32>;
  fn inr(r: vec4f, q: vec2f) -> bool { return q.x >= r.x && q.y >= r.y && q.x < r.x + r.z && q.y < r.y + r.w; }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    var c = textureSampleLevel(u_src, cw_linear, uv, 0.0);
    var vr = vec4f(0.0, 0.0, 1.0, 1.0);
    var on = u.u_on;
    var org = vec2f(0.0);
    if (u.u_vrn.x > 0.5) {
      if (inr(u.u_vr0, uv)) { vr = u.u_vr0; }
      else if (u.u_vrn.x > 1.5 && inr(u.u_vr1, uv)) { vr = u.u_vr1; }
      else if (u.u_vrn.x > 2.5 && inr(u.u_vr2, uv)) { vr = u.u_vr2; }
      else if (u.u_vrn.x > 3.5 && inr(u.u_vr3, uv)) { vr = u.u_vr3; }
      else { return c; }
      on.w = vr.z * u.u_vrn.y / max(vr.w * u.u_vrn.z, 1.0);
      org = floor(vr.xy * u.u_vrn.yz + 0.5);
    }
    let d = (uv - vr.xy) / vr.zw - 0.5;
    if (on.x > 0.5) {
      let off = d * (u.u_amt.x * 2.0) * vr.zw;
      c.r = textureSampleLevel(u_src, cw_linear, uv - off, 0.0).r;
      c.b = textureSampleLevel(u_src, cw_linear, uv + off, 0.0).b;
    }
    if (on.y > 0.5) {
      let r = length(d * vec2f(on.w, 1.0)) / length(vec2f(0.5 * on.w, 0.5));
      let f = smoothstep(1.0 - u.u_amt.z, 1.0 + u.u_amt.z * 0.25, r * (1.0 + 0.5 * u.u_amt.z));
      c = vec4f(c.rgb * (1.0 - u.u_amt.y * f), c.a);
    }
    if (u.u_on.z > 0.5) {
      let n = hash01(vec3u(vec2u(max(cw_frag_coord(pos) - org, vec2f(0.0))), u32(u.u_frame))) - 0.5;
      let l = luma(c.rgb);
      c = vec4f(max(c.rgb + n * u.u_amt.w * (1.0 - 0.5 * l), vec3f(0.0)), c.a);
    }
    return c;
  });

WGSL_DECL WGSL_VIEW = S(
  struct U { u_inv_proj: mat4x4f, u_size: vec2f, u_view: i32, u_norm: f32, u_pz: vec4f, u_camera_world: mat4x4f, u_grid: vec4f, u_slice: vec2f };
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  @group(0) @binding(2) var u_buf: texture_2d<f32>;
  fn vpos(q0: vec2i) -> vec3f {
    let q = clamp(q0, vec2i(0), vec2i(u.u_size) - 1);
    let d = win_depth(textureLoad(u_depth, q, 0).r, u.u_pz);
    let p = u.u_inv_proj * vec4f((vec2f(q) + 0.5) / u.u_size * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let q = vec2i(cw_frag_coord(pos));
    let buf = textureSampleLevel(u_buf, cw_linear, uv, 0.0);
    if (u.u_view == 1) { let z = -vpos(q).z; return vec4f(vec3f(1.0 / (1.0 + z / 4.0)), 1.0); }
    if (u.u_view == 2 || u.u_view == 6) {
      if (u.u_view == 6 && textureLoad(u_depth, q, 0).r > 1e30) { return vec4f(0.0, 0.0, 0.0, 1.0); }
      let P = vpos(q); let pr = vpos(q + vec2i(1, 0)); let pl = vpos(q - vec2i(1, 0));
      let pu = vpos(q + vec2i(0, 1)); let pd = vpos(q - vec2i(0, 1));
      let lim = vec2i(u.u_size) - 1;
      let dx = select(pr - P, P - pl, q.x >= lim.x || (q.x > 0 && abs(pl.z - P.z) <= abs(pr.z - P.z)));
      let dy = select(pu - P, P - pd, q.y >= lim.y || (q.y > 0 && abs(pd.z - P.z) <= abs(pu.z - P.z)));
      var N = normalize(cross(dx, dy));
      if (dot(N, -P) < 0.0) { N = -N; }
      if (u.u_view == 6) {
        let W = cross((u.u_camera_world * vec4f(dx, 0.0)).xyz, (u.u_camera_world * vec4f(dy, 0.0)).xyz);
        if (dot(W, W) == 0.0) { return vec4f(0.0, 0.0, 0.0, 1.0); }
        N = normalize(W);
        if (dot(N, (u.u_camera_world * vec4f(P, 0.0)).xyz) > 0.0) { N = -N; }
      }
      return vec4f(N * 0.5 + 0.5, 1.0);
    }
    if (u.u_view == 3) { return vec4f(vec3f(buf.r), 1.0); }
    if (u.u_view == 4) { return vec4f(buf.xy * 20.0 + 0.5, 0.5, 1.0); }
    if (u.u_view == 14) {
      let code = vec2u(clamp(floor(buf.xy * 2047.0 + 2048.5), vec2f(0.0), vec2f(4095.0)));
      return vec4f(f32(code.x & 255u), f32(code.y & 255u), f32((code.x >> 8u) + (code.y >> 8u) * 16u), 255.0) / 255.0;
    }
    if (u.u_view == 7) { return vec4f(vec3f(buf.b), 1.0); }
    if (u.u_view == 8) { return vec4f(vec3f(buf.a), 1.0); }
    if (u.u_view == 12) {
      let depth = textureLoad(u_depth, q, 0).r;
      if (u.u_grid.x < 1.0 || depth > 1e30) { return vec4f(0.0, 0.0, 0.0, 1.0); }
      let xy = vec2i(floor(uv * u.u_grid.xy));
      let z = log(max(depth, 0.0001)) * u.u_slice.x + u.u_slice.y;
      let cell = xy.x + i32(u.u_grid.x) * (xy.y + i32(u.u_grid.y) * i32(clamp(z, 0.0, u.u_grid.z-1.0)));
      let w = i32(u.u_grid.w);
      let b = textureLoad(u_buf, vec2i(cell % w, cell / w), 0).r;
      let n = round(b * 255.0);
      return vec4f(clamp(n/24.0,0.0,1.0), clamp(min(n/6.0,(48.0-n)/24.0),0.0,1.0), b, 1.0);
    }
    if (u.u_view == 11) {
      let b = textureLoad(u_buf, vec2i(uv * vec2f(textureDimensions(u_buf))), 0).b;
      let n = round(b * 255.0);
      return vec4f(clamp((n-1.0)*0.25,0.0,1.0), clamp(min(n, (9.0-n)*0.2),0.0,1.0)*0.8, b, 1.0);
    }
    if (u.u_view == 10) { return vec4f(textureLoad(u_buf, vec2i(uv * vec2f(textureDimensions(u_buf))), 0).rgb, 1.0); }
    if (u.u_view == 9) { return vec4f(buf.rgb, 1.0); }
    let b = buf.rgb * u.u_norm;
    return vec4f(b / (1.0 + b), 1.0);
  });

/* ── SMAA (pipeline_smaa.c) ─────────────────────────────────────────── */

/* the SMAA programs' uniform block: plain, and the blend's with the lens fused in */
WGSL_DECL WGSL_SMAA_U = S(struct U { SMAA_RT_METRICS: vec4f };);
WGSL_DECL WGSL_SMAA_LENS_U = S(struct U { SMAA_RT_METRICS: vec4f, u_on: vec4f, u_amt: vec4f, u_frame: i32 };);
WGSL_DECL WGSL_SMAA_COMMON =
    "const SMAA_THRESHOLD = 0.1;\n"
    "const SMAA_MAX_SEARCH_STEPS = 16;\n"
    "const SMAA_CORNER_ROUNDING_NORM = 0.25;\n"
    "const SMAA_LOCAL_CONTRAST_ADAPTATION_FACTOR = 2.0;\n"
    "const SMAA_AREATEX_MAX_DISTANCE = 16.0;\n"
    S(@group(0) @binding(0) var<uniform> u: U;
      fn FL(c: vec2f) -> vec2f { return vec2f(c.x, 1.0 - c.y); }
      fn SMP(t: texture_2d<f32>, c: vec2f) -> vec4f { return textureSampleLevel(t, cw_linear, FL(c), 0.0); }
      fn SMPO(t: texture_2d<f32>, c: vec2f, o: vec2f) -> vec4f { return textureSampleLevel(t, cw_linear, FL(c + o * u.SMAA_RT_METRICS.xy), 0.0); });

WGSL_DECL WGSL_SMAA_EDGE = S(
  @group(0) @binding(1) var u_color: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let M = u.SMAA_RT_METRICS;
    let texcoord = FL(uv);
    let offset0 = M.xyxy * vec4f(-1.0, 0.0, 0.0, -1.0) + texcoord.xyxy;
    let offset1 = M.xyxy * vec4f(1.0, 0.0, 0.0, 1.0) + texcoord.xyxy;
    let offset2 = M.xyxy * vec4f(-2.0, 0.0, 0.0, -2.0) + texcoord.xyxy;
    let threshold = vec2f(SMAA_THRESHOLD);
    let weights = vec3f(0.2126, 0.7152, 0.0722);
    let L = dot(SMP(u_color, texcoord).rgb, weights);
    let Lleft = dot(SMP(u_color, offset0.xy).rgb, weights);
    let Ltop = dot(SMP(u_color, offset0.zw).rgb, weights);
    let dxy = abs(L - vec2f(Lleft, Ltop));
    var edges = step(threshold, dxy);
    if (dot(edges, vec2f(1.0)) == 0.0) { discard; }
    let Lright = dot(SMP(u_color, offset1.xy).rgb, weights);
    let Lbottom = dot(SMP(u_color, offset1.zw).rgb, weights);
    var maxDelta = max(dxy, abs(L - vec2f(Lright, Lbottom)));
    let Lleftleft = dot(SMP(u_color, offset2.xy).rgb, weights);
    let Ltoptop = dot(SMP(u_color, offset2.zw).rgb, weights);
    let dzw = abs(vec2f(Lleft, Ltop) - vec2f(Lleftleft, Ltoptop));
    maxDelta = max(maxDelta, dzw);
    let finalDelta = max(maxDelta.x, maxDelta.y);
    edges = edges * step(vec2f(finalDelta), SMAA_LOCAL_CONTRAST_ADAPTATION_FACTOR * dxy);
    return vec4f(edges, 0.0, 1.0);
  });

WGSL_DECL WGSL_SMAA_WEIGHT = S(
  @group(0) @binding(1) var u_edges: texture_2d<f32>;
  @group(0) @binding(2) var u_area: texture_2d<f32>;
  fn decode4(v: f32) -> vec4f {
    var best = 1e9;
    var bits = vec4f(0.0);
    for (var i = 0; i < 16; i++) {
      let b = vec4f(f32(i & 1), f32((i >> 1u) & 1), f32((i >> 2u) & 1), f32((i >> 3u) & 1));
      let f = 0.125 * (0.25 * b.x + 0.75 * b.y) + 0.875 * (0.25 * b.z + 0.75 * b.w);
      let d = abs(f - v);
      if (d < best) { best = d; bits = b; }
    }
    return bits;
  }
  fn searchCorrection(e: vec2f, right: bool) -> f32 {
    let left = decode4(e.x);
    let top = decode4(e.y);
    var d = 0.0;
    if (!right) {
      if (top.w > 0.5) { d += 1.0; }
      if (d == 1.0 && top.z > 0.5 && left.y < 0.5 && left.w < 0.5) { d += 1.0; }
    } else {
      if (top.w > 0.5 && left.y < 0.5 && left.w < 0.5) { d += 1.0; }
      if (d == 1.0 && top.z > 0.5 && left.x < 0.5 && left.z < 0.5) { d += 1.0; }
    }
    return 3.25 - d;
  }
  fn SMAASearchXLeft(tc: vec2f, end: f32) -> f32 {
    var texcoord = tc;
    var e = vec2f(0.0, 1.0);
    for (var i = 0; i < 64; i++) {
      if (!(texcoord.x > end && e.g > 0.8281 && e.r == 0.0)) { break; }
      e = SMP(u_edges, texcoord).rg;
      texcoord = -vec2f(2.0, 0.0) * u.SMAA_RT_METRICS.xy + texcoord;
    }
    return u.SMAA_RT_METRICS.x * searchCorrection(e, false) + texcoord.x;
  }
  fn SMAASearchXRight(tc: vec2f, end: f32) -> f32 {
    var texcoord = tc;
    var e = vec2f(0.0, 1.0);
    for (var i = 0; i < 64; i++) {
      if (!(texcoord.x < end && e.g > 0.8281 && e.r == 0.0)) { break; }
      e = SMP(u_edges, texcoord).rg;
      texcoord = vec2f(2.0, 0.0) * u.SMAA_RT_METRICS.xy + texcoord;
    }
    return -u.SMAA_RT_METRICS.x * searchCorrection(e, true) + texcoord.x;
  }
  fn SMAASearchYUp(tc: vec2f, end: f32) -> f32 {
    var texcoord = tc;
    var e = vec2f(1.0, 0.0);
    for (var i = 0; i < 64; i++) {
      if (!(texcoord.y > end && e.r > 0.8281 && e.g == 0.0)) { break; }
      e = SMP(u_edges, texcoord).rg;
      texcoord = -vec2f(0.0, 2.0) * u.SMAA_RT_METRICS.xy + texcoord;
    }
    return u.SMAA_RT_METRICS.y * searchCorrection(e.gr, false) + texcoord.y;
  }
  fn SMAASearchYDown(tc: vec2f, end: f32) -> f32 {
    var texcoord = tc;
    var e = vec2f(1.0, 0.0);
    for (var i = 0; i < 64; i++) {
      if (!(texcoord.y < end && e.r > 0.8281 && e.g == 0.0)) { break; }
      e = SMP(u_edges, texcoord).rg;
      texcoord = vec2f(0.0, 2.0) * u.SMAA_RT_METRICS.xy + texcoord;
    }
    return -u.SMAA_RT_METRICS.y * searchCorrection(e.gr, true) + texcoord.y;
  }
  fn SMAAArea(dist: vec2f, e1: f32, e2: f32) -> vec2f {
    var tc = vec2f(SMAA_AREATEX_MAX_DISTANCE) * floor(4.0 * vec2f(e1, e2) + 0.5) + dist;
    tc = (tc + 0.5) / (5.0 * SMAA_AREATEX_MAX_DISTANCE);
    return textureSampleLevel(u_area, cw_linear, tc, 0.0).rg;
  }
  fn SMAADetectHorizontalCornerPattern(w: vec2f, texcoord: vec4f, d: vec2f) -> vec2f {
    let leftRight = step(d.xy, d.yx);
    var rounding = (1.0 - SMAA_CORNER_ROUNDING_NORM) * leftRight;
    rounding = rounding / (leftRight.x + leftRight.y);
    var factor = vec2f(1.0);
    factor.x -= rounding.x * SMPO(u_edges, texcoord.xy, vec2f(0.0, 1.0)).r;
    factor.x -= rounding.y * SMPO(u_edges, texcoord.zw, vec2f(1.0, 1.0)).r;
    factor.y -= rounding.x * SMPO(u_edges, texcoord.xy, vec2f(0.0, -2.0)).r;
    factor.y -= rounding.y * SMPO(u_edges, texcoord.zw, vec2f(1.0, -2.0)).r;
    return w * clamp(factor, vec2f(0.0), vec2f(1.0));
  }
  fn SMAADetectVerticalCornerPattern(w: vec2f, texcoord: vec4f, d: vec2f) -> vec2f {
    let leftRight = step(d.xy, d.yx);
    var rounding = (1.0 - SMAA_CORNER_ROUNDING_NORM) * leftRight;
    rounding = rounding / (leftRight.x + leftRight.y);
    var factor = vec2f(1.0);
    factor.x -= rounding.x * SMPO(u_edges, texcoord.xy, vec2f(1.0, 0.0)).g;
    factor.x -= rounding.y * SMPO(u_edges, texcoord.zw, vec2f(1.0, 1.0)).g;
    factor.y -= rounding.x * SMPO(u_edges, texcoord.xy, vec2f(-2.0, 0.0)).g;
    factor.y -= rounding.y * SMPO(u_edges, texcoord.zw, vec2f(-2.0, 1.0)).g;
    return w * clamp(factor, vec2f(0.0), vec2f(1.0));
  }
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let M = u.SMAA_RT_METRICS;
    let texcoord = FL(uv);
    let pixcoord = texcoord * M.zw;
    let offset0 = M.xyxy * vec4f(-0.25, -0.125, 1.25, -0.125) + texcoord.xyxy;
    let offset1 = M.xyxy * vec4f(-0.125, -0.25, -0.125, 1.25) + texcoord.xyxy;
    let offset2 = M.xxyy * (vec4f(-2.0, 2.0, -2.0, 2.0) * f32(SMAA_MAX_SEARCH_STEPS)) + vec4f(offset0.xz, offset1.yw);
    var weights = vec4f(0.0);
    let e = SMP(u_edges, texcoord).rg;
    if (e.r <= 0.0 && e.g <= 0.0) { discard; } /* no edge: the cleared target's zero weights */
    if (e.g > 0.0) {
      var coords: vec3f;
      coords.x = SMAASearchXLeft(offset0.xy, offset2.x);
      coords.y = offset1.y;
      var d: vec2f;
      d.x = coords.x;
      let e1 = SMP(u_edges, coords.xy).r;
      coords.z = SMAASearchXRight(offset0.zw, offset2.y);
      d.y = coords.z;
      d = floor(abs(M.zz * d - pixcoord.xx) + 0.5);
      let sqrt_d = sqrt(d);
      let e2 = SMPO(u_edges, coords.zy, vec2f(1.0, 0.0)).r;
      var w = SMAAArea(sqrt_d, e1, e2);
      coords.y = texcoord.y;
      w = SMAADetectHorizontalCornerPattern(w, coords.xyzy, d);
      weights.r = w.x;
      weights.g = w.y;
    }
    if (e.r > 0.0) {
      var coords: vec3f;
      coords.y = SMAASearchYUp(offset1.xy, offset2.z);
      coords.x = offset0.x;
      var d: vec2f;
      d.x = coords.y;
      let e1 = SMP(u_edges, coords.xy).g;
      coords.z = SMAASearchYDown(offset1.zw, offset2.w);
      d.y = coords.z;
      d = floor(abs(M.ww * d - pixcoord.yy) + 0.5);
      let sqrt_d = sqrt(d);
      let e2 = SMPO(u_edges, coords.xz, vec2f(0.0, 1.0)).g;
      var w = SMAAArea(sqrt_d, e1, e2);
      coords.x = texcoord.x;
      w = SMAADetectVerticalCornerPattern(w, coords.xyxz, d);
      weights.b = w.x;
      weights.a = w.y;
    }
    return weights;
  });

WGSL_DECL WGSL_SMAA_BLEND_FS = S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f { return smaa_blend(uv); });
/* the blend with the lens fused in (its block: WGSL_SMAA_LENS_U) */
WGSL_DECL WGSL_SMAA_BLEND_LENS_FS = S(
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    return fuse_lens(smaa_blend(uv), uv, pos);
  });
WGSL_DECL WGSL_SMAA_BLEND = S(
  @group(0) @binding(1) var u_color: texture_2d<f32>;
  @group(0) @binding(2) var u_blend: texture_2d<f32>;
  fn smaa_blend(uv: vec2f) -> vec4f {
    let M = u.SMAA_RT_METRICS;
    let texcoord = FL(uv);
    let offset = M.xyxy * vec4f(1.0, 0.0, 0.0, 1.0) + texcoord.xyxy;
    var a: vec4f;
    a.x = SMP(u_blend, offset.xy).a;
    a.y = SMP(u_blend, offset.zw).g;
    let s = SMP(u_blend, texcoord);
    a.w = s.x;
    a.z = s.z;
    if (dot(a, vec4f(1.0)) < 1e-5) { return SMP(u_color, texcoord); }
    let h = max(a.x, a.z) > max(a.y, a.w);
    let blendingOffset = select(vec4f(0.0, a.y, 0.0, a.w), vec4f(a.x, 0.0, a.z, 0.0), h);
    var blendingWeight = select(a.yw, a.xz, h);
    blendingWeight = blendingWeight / dot(blendingWeight, vec2f(1.0));
    let blendingCoord = blendingOffset * vec4f(M.xy, -M.xy) + texcoord.xyxy;
    var color = blendingWeight.x * SMP(u_color, blendingCoord.xy);
    color += blendingWeight.y * SMP(u_color, blendingCoord.zw);
    return color;
  });

/* ── height fog (fog.c) ─────────────────────────────────────────────── */

/* (in-scattered light, opacity) premultiplied, or alpha -1 where there is no fog */
WGSL_DECL WGSL_FOG_FN = S(
  fn opticalDepth(v: vec3f, l: f32) -> f32 {
    let a = u.u_fog.x * exp(-u.u_fog.y * (u.u_cam.y - u.u_fog.z));
    let k = u.u_fog.y * v.y * l;
    return a * l * select(1.0 - 0.5 * k, (1.0 - exp(-k)) / k, abs(k) > 1e-4);
  }
  fn fog_eval(uv: vec2f, d: f32) -> vec4f {
    let a = u.u_inv_view_proj * vec4f(uv * 2.0 - 1.0, -1.0, 1.0);
    let b = u.u_inv_view_proj * vec4f(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    let p0 = a.xyz / a.w;
    let ray = b.xyz / b.w - u.u_cam;
    var len = length(ray);
    var v = ray / max(len, 1e-6);
    if (d >= 1.0) {
      if (u.u_dist.y <= 0.0) { return vec4f(-1.0); }
      v = normalize(b.xyz / b.w - p0);
      len = u.u_dist.y;
    }
    let l = max(len - u.u_dist.x, 0.0);
    if (l <= 0.0) { return vec4f(-1.0); }
    let tau = opticalDepth(v, l);
    let fog = min(1.0 - exp(-tau), u.u_fog.w);
    let mu = dot(v, u.u_sun_dir);
    let g = u.u_g;
    let g2 = g * g;
    let hg = (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5));
    let sun = u.u_sun_color * hg * 4.0 * 3.14159265;
    let inscatter = (u.u_color + sun) * fog;
    return vec4f(inscatter, fog);
  });

WGSL_DECL WGSL_FOG = "struct U { " WGSL_FOG_FIELDS "u_pz: vec4f, u_view: vec4f };\n" S(
  @group(0) @binding(0) var<uniform> u: U;
  @group(0) @binding(1) var u_depth: texture_2d<f32>;
  @fragment fn fs(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let f = fog_eval((uv - u.u_view.xy) / u.u_view.zw, win_depth(cw_load(u_depth, uv).r, u.u_pz));
    if (f.a < 0.0) { discard; }
    return f;
  });

#endif
