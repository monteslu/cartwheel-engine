/* AMD FidelityFX Super Resolution 1 (FSR 1): the Upscaler setting's FSR 1
 * (cartwheel/quality.h). When the 3D scene renders at a share of the output
 * (the Resolution setting), src/platform/pixel.c scales it up into the output
 * as the overlay phase starts; with FSR 1 chosen it calls here instead of its
 * Catmull-Rom filter. Two full-output passes, on GL and WebGPU alike:
 *
 *   EASU (edge-adaptive spatial upsampling): 12 texels around the output
 *        pixel's position in the scene (b c / e f g h / i j k l / n o), the
 *        local edge direction and strength from their luma in the four
 *        bilinear quadrants, an approximate Lanczos-2 kernel stretched along
 *        the edge and shrunk across it, the result clamped to the four nearest
 *        texels (no ringing). Into an output-sized RGBA8 target.
 *   RCAS (robust contrast-adaptive sharpening): the EASU picture's centre and
 *        its four neighbours, a negative lobe limited per pixel by how far the
 *        neighbourhood can go before it clips; sharpness in stops (0 the most,
 *        2 a quarter of it), as FSR 1 defines it. Into the output.
 *
 * Where a channel's four neighbours are all 0 (or all 1) the limiter's division
 * is 0 / 0; FSR 1 relies on max() taking the other operand there, which GPUs
 * do not all promise, so that term is left out by an explicit select instead
 * (the same picture, on every GPU).
 *
 * Both read texels exactly (texelFetch / textureLoad, clamped to the edge) and
 * run on display values (after tone mapping and the sRGB transfer), as FSR 1
 * expects. Ported from three.js r187's FSR1Node
 * (examples/jsm/tsl/display/FSR1Node.js, MIT, Copyright 2010-2026 three.js
 * authors), with thanks: its clear port of AMD's ffx_fsr1.h is the source of
 * the math here, step for step. tests/fsr1.mjs checks both passes against a
 * CPU version of the same math (tests/lib/fsr1-ref.mjs).
 *
 * FSR 1 is AMD's, under the MIT license:
 *
 *   Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a
 *   copy of this software and associated documentation files (the
 *   "Software"), to deal in the Software without restriction, including
 *   without limitation the rights to use, copy, modify, merge, publish,
 *   distribute, sublicense, and/or sell copies of the Software, and to permit
 *   persons to whom the Software is furnished to do so, subject to the
 *   following conditions:
 *
 *   The above copyright notice and this permission notice shall be included
 *   in all copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
 *   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 *   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
 *   NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 *   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 *   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
 *   USE OR OTHER DEALINGS IN THE SOFTWARE. */
#include <math.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/gl.h"
#include "cartwheel/gpu.h"
#include "fsr1_internal.h"
#undef glBindFramebuffer /* binds the real window (0) as pixel.c does */

/* ── the shaders ────────────────────────────────────────────────────── */

/* EASU's body, shared by GLSL and WGSL through these spellings */
#define FSR_EASU_GLSL                                                                                                          \
  "vec4 tap(ivec2 p) { return texelFetch(u_tex, clamp(p, ivec2(0), textureSize(u_tex, 0) - 1), 0); }\n"                   \
  "float luma(vec4 s) { return s.r * 0.5 + s.g + s.b * 0.5; }\n"                                                              \
  "void edge(inout vec2 dir, inout float len, float w, float a, float b, float c, float d, float e) {\n"                     \
  "  float dc = d - c, cb = c - b, dx = d - b;\n"                                                                             \
  "  float lx = max(abs(dc), abs(cb));\n"                                                                                     \
  "  float sx = clamp(abs(dx) / max(lx, 1.0 / 65536.0), 0.0, 1.0);\n"                                                        \
  "  dir.x += dx * w;\n"                                                                                                      \
  "  len += sx * sx * w;\n"                                                                                                   \
  "  float ec = e - c, ca = c - a, dy = e - a;\n"                                                                             \
  "  float ly = max(abs(ec), abs(ca));\n"                                                                                     \
  "  float sy = clamp(abs(dy) / max(ly, 1.0 / 65536.0), 0.0, 1.0);\n"                                                        \
  "  dir.y += dy * w;\n"                                                                                                      \
  "  len += sy * sy * w;\n"                                                                                                   \
  "}\n"                                                                                                                       \
  "void acc(inout vec4 ac, inout float aw, vec2 off, vec2 dir, vec2 len2, float lob, float clp, vec4 c) {\n"                 \
  "  float vx = off.x * dir.x + off.y * dir.y;\n"                                                                             \
  "  float vy = -off.x * dir.y + off.y * dir.x;\n"                                                                            \
  "  float sx = vx * len2.x, sy = vy * len2.y;\n"                                                                             \
  "  float d2 = min(sx * sx + sy * sy, clp);\n"                                                                               \
  "  float wb = d2 * (2.0 / 5.0) - 1.0;\n"                                                                                    \
  "  float wa = d2 * lob - 1.0;\n"                                                                                            \
  "  float w = (wb * wb * (25.0 / 16.0) - (25.0 / 16.0 - 1.0)) * (wa * wa);\n"                                                \
  "  ac += c * w;\n"                                                                                                          \
  "  aw += w;\n"                                                                                                              \
  "}\n"                                                                                                                       \
  "vec4 easu(vec2 pos) {\n"                                                                                                   \
  "  vec2 pp = pos * vec2(textureSize(u_tex, 0)) - 0.5;\n"                                                                    \
  "  vec2 fp = floor(pp), f = pp - fp;\n"                                                                                     \
  "  ivec2 i = ivec2(fp);\n"                                                                                                  \
  "  vec4 sB = tap(i + ivec2(0, -1)), sC = tap(i + ivec2(1, -1));\n"                                                         \
  "  vec4 sE = tap(i + ivec2(-1, 0)), sF = tap(i), sG = tap(i + ivec2(1, 0)), sH = tap(i + ivec2(2, 0));\n"                 \
  "  vec4 sI = tap(i + ivec2(-1, 1)), sJ = tap(i + ivec2(0, 1)), sK = tap(i + ivec2(1, 1)), sL = tap(i + ivec2(2, 1));\n"   \
  "  vec4 sN = tap(i + ivec2(0, 2)), sO = tap(i + ivec2(1, 2));\n"                                                           \
  "  float bL = luma(sB), cL = luma(sC), eL = luma(sE), fL = luma(sF), gL = luma(sG), hL = luma(sH);\n"                     \
  "  float iL = luma(sI), jL = luma(sJ), kL = luma(sK), lL = luma(sL), nL = luma(sN), oL = luma(sO);\n"                     \
  "  vec2 dir = vec2(0.0);\n"                                                                                                 \
  "  float len = 0.0;\n"                                                                                                      \
  "  edge(dir, len, (1.0 - f.x) * (1.0 - f.y), bL, eL, fL, gL, jL);\n"                                                        \
  "  edge(dir, len, f.x * (1.0 - f.y), cL, fL, gL, hL, kL);\n"                                                                \
  "  edge(dir, len, (1.0 - f.x) * f.y, fL, iL, jL, kL, nL);\n"                                                                \
  "  edge(dir, len, f.x * f.y, gL, jL, kL, lL, oL);\n"                                                                        \
  "  float dsq = dir.x * dir.x + dir.y * dir.y;\n"                                                                            \
  "  bool zro = dsq < 1.0 / 32768.0;\n"                                                                                       \
  "  float rl = 1.0 / sqrt(max(dsq, 1.0 / 32768.0));\n"                                                                       \
  "  dir.x = zro ? 1.0 : dir.x;\n"                                                                                            \
  "  dir *= zro ? 1.0 : rl;\n"                                                                                                \
  "  len = len * 0.5;\n"                                                                                                      \
  "  len *= len;\n"                                                                                                           \
  "  float st = (dir.x * dir.x + dir.y * dir.y) / max(abs(dir.x), abs(dir.y));\n"                                            \
  "  vec2 len2 = vec2(1.0 + (st - 1.0) * len, 1.0 - 0.5 * len);\n"                                                            \
  "  float lob = 0.5 + (1.0 / 4.0 - 0.04 - 0.5) * len;\n"                                                                     \
  "  float clp = 1.0 / lob;\n"                                                                                                \
  "  vec4 ac = vec4(0.0);\n"                                                                                                  \
  "  float aw = 0.0;\n"                                                                                                       \
  "  acc(ac, aw, vec2(0.0, -1.0) - f, dir, len2, lob, clp, sB);\n"                                                            \
  "  acc(ac, aw, vec2(1.0, -1.0) - f, dir, len2, lob, clp, sC);\n"                                                            \
  "  acc(ac, aw, vec2(-1.0, 0.0) - f, dir, len2, lob, clp, sE);\n"                                                            \
  "  acc(ac, aw, vec2(0.0, 0.0) - f, dir, len2, lob, clp, sF);\n"                                                             \
  "  acc(ac, aw, vec2(1.0, 0.0) - f, dir, len2, lob, clp, sG);\n"                                                             \
  "  acc(ac, aw, vec2(2.0, 0.0) - f, dir, len2, lob, clp, sH);\n"                                                             \
  "  acc(ac, aw, vec2(-1.0, 1.0) - f, dir, len2, lob, clp, sI);\n"                                                            \
  "  acc(ac, aw, vec2(0.0, 1.0) - f, dir, len2, lob, clp, sJ);\n"                                                             \
  "  acc(ac, aw, vec2(1.0, 1.0) - f, dir, len2, lob, clp, sK);\n"                                                             \
  "  acc(ac, aw, vec2(2.0, 1.0) - f, dir, len2, lob, clp, sL);\n"                                                             \
  "  acc(ac, aw, vec2(0.0, 2.0) - f, dir, len2, lob, clp, sN);\n"                                                             \
  "  acc(ac, aw, vec2(1.0, 2.0) - f, dir, len2, lob, clp, sO);\n"                                                             \
  "  ac /= aw;\n"                                                                                                             \
  "  vec4 mn = min(min(sF, sG), min(sJ, sK)), mx = max(max(sF, sG), max(sJ, sK));\n"                                          \
  "  return clamp(ac, mn, mx);\n"                                                                                             \
  "}\n"

static const char *const VS_GLSL = "#version 300 es\n"
                                   "void main() {\n"
                                   "  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n"
                                   "  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n"
                                   "}\n";

static const char *const EASU_FS_GLSL = "#version 300 es\n"
                                        "precision highp float;\n"
                                        "precision highp int;\n"
                                        "uniform highp sampler2D u_tex;\n"
                                        "uniform vec2 u_origin, u_size;\n"
                                        "out vec4 o;\n" FSR_EASU_GLSL
                                        "void main() { o = easu((gl_FragCoord.xy - u_origin) / u_size); }\n";

#define FSR_RCAS_GLSL                                                                                                    \
  "vec4 at(ivec2 p) { return texelFetch(u_tex, clamp(p, ivec2(0), textureSize(u_tex, 0) - 1), 0); }\n"              \
  "float luma2(vec3 s) { return s.g + (s.b + s.r) * 0.5; }\n"                                                            \
  "vec4 rcas(ivec2 p) {\n"                                                                                               \
  "  vec4 e = at(p);\n"                                                                                                  \
  "  vec3 b = at(p + ivec2(0, -1)).rgb, d = at(p + ivec2(-1, 0)).rgb, f = at(p + ivec2(1, 0)).rgb;\n"                   \
  "  vec3 h = at(p + ivec2(0, 1)).rgb;\n"                                                                                \
  "  float bL = luma2(b), dL = luma2(d), eL = luma2(e.rgb), fL = luma2(f), hL = luma2(h);\n"                           \
  "  vec3 mn4 = min(min(b, d), min(f, h)), mx4 = max(max(b, d), max(f, h));\n"                                           \
  "  vec3 hitMin = min(mn4, e.rgb) / max(4.0 * mx4, vec3(1e-30));\n"                                                    \
  "  vec3 hitMax = (vec3(1.0) - max(mx4, e.rgb)) / min(4.0 * mn4 - 4.0, vec3(-1e-30));\n"                               \
  "  vec3 lobeRGB = max(mix(vec3(-1e9), -hitMin, greaterThan(mx4, vec3(0.0))), mix(vec3(-1e9), hitMax, lessThan(mn4, vec3(1.0))));\n" \
  "  float lobe = max(-(0.25 - 1.0 / 16.0), min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * u_rcas.x;\n"         \
  "  float nz = (bL + dL + fL + hL) * 0.25 - eL;\n"                                                                      \
  "  float nr = max(max(bL, dL), max(eL, max(fL, hL))) - min(min(bL, dL), min(eL, min(fL, hL)));\n"                      \
  "  float nzf = 1.0 - clamp(abs(nz) / max(nr, 1.0 / 65536.0), 0.0, 1.0) * 0.5;\n"                                      \
  "  lobe = u_rcas.y > 0.5 ? lobe * nzf : lobe;\n"                                                                        \
  "  return vec4(((b + d + f + h) * lobe + e.rgb) / (lobe * 4.0 + 1.0), e.a);\n"                                         \
  "}\n"

static const char *const RCAS_FS_GLSL = "#version 300 es\n"
                                        "precision highp float;\n"
                                        "precision highp int;\n"
                                        "uniform highp sampler2D u_tex;\n"
                                        "uniform vec2 u_origin;\n"
                                        "uniform vec2 u_rcas;\n" /* x: 2^-sharpness, y: denoise */
                                        "out vec4 o;\n" FSR_RCAS_GLSL
                                        "void main() { o = rcas(ivec2(floor(gl_FragCoord.xy - u_origin))); }\n";

/* WGSL: the same math, the same order of operations */
static const char *const EASU_WGSL =
  "struct U { origin: vec2f, size: vec2f };\n"
  "@group(0) @binding(0) var t: texture_2d<f32>;\n"
  "@group(0) @binding(1) var<uniform> u: U;\n"
  "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n"
  "  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n"
  "  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);\n"
  "}\n"
  "fn tap(p: vec2i) -> vec4f { return textureLoad(t, clamp(p, vec2i(0), vec2i(textureDimensions(t)) - 1), 0); }\n"
  "fn luma(s: vec4f) -> f32 { return s.r * 0.5 + s.g + s.b * 0.5; }\n"
  "fn edge(dl: vec3f, w: f32, a: f32, b: f32, c: f32, d: f32, e: f32) -> vec3f {\n" /* (dir.x, dir.y, len) */
  "  let dc = d - c; let cb = c - b; let dx = d - b;\n"
  "  let lx = max(abs(dc), abs(cb));\n"
  "  let sx = clamp(abs(dx) / max(lx, 1.0 / 65536.0), 0.0, 1.0);\n"
  "  let ec = e - c; let ca = c - a; let dy = e - a;\n"
  "  let ly = max(abs(ec), abs(ca));\n"
  "  let sy = clamp(abs(dy) / max(ly, 1.0 / 65536.0), 0.0, 1.0);\n"
  "  return vec3f(dl.x + dx * w, dl.y + dy * w, dl.z + sx * sx * w + sy * sy * w);\n"
  "}\n"
  "fn wt(off: vec2f, dir: vec2f, len2: vec2f, lob: f32, clp: f32) -> f32 {\n"
  "  let vx = off.x * dir.x + off.y * dir.y;\n"
  "  let vy = -off.x * dir.y + off.y * dir.x;\n"
  "  let sx = vx * len2.x; let sy = vy * len2.y;\n"
  "  let d2 = min(sx * sx + sy * sy, clp);\n"
  "  let wb = d2 * (2.0 / 5.0) - 1.0;\n"
  "  let wa = d2 * lob - 1.0;\n"
  "  return (wb * wb * (25.0 / 16.0) - (25.0 / 16.0 - 1.0)) * (wa * wa);\n"
  "}\n"
  "@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {\n"
  "  let pp = (pos.xy - u.origin) / u.size * vec2f(textureDimensions(t)) - 0.5;\n"
  "  let fp = floor(pp); let f = pp - fp;\n"
  "  let i = vec2i(fp);\n"
  "  let sB = tap(i + vec2i(0, -1)); let sC = tap(i + vec2i(1, -1));\n"
  "  let sE = tap(i + vec2i(-1, 0)); let sF = tap(i); let sG = tap(i + vec2i(1, 0)); let sH = tap(i + vec2i(2, 0));\n"
  "  let sI = tap(i + vec2i(-1, 1)); let sJ = tap(i + vec2i(0, 1)); let sK = tap(i + vec2i(1, 1)); let sL = tap(i + vec2i(2, 1));\n"
  "  let sN = tap(i + vec2i(0, 2)); let sO = tap(i + vec2i(1, 2));\n"
  "  let bL = luma(sB); let cL = luma(sC); let eL = luma(sE); let fL = luma(sF); let gL = luma(sG); let hL = luma(sH);\n"
  "  let iL = luma(sI); let jL = luma(sJ); let kL = luma(sK); let lL = luma(sL); let nL = luma(sN); let oL = luma(sO);\n"
  "  var dl = vec3f(0.0);\n"
  "  dl = edge(dl, (1.0 - f.x) * (1.0 - f.y), bL, eL, fL, gL, jL);\n"
  "  dl = edge(dl, f.x * (1.0 - f.y), cL, fL, gL, hL, kL);\n"
  "  dl = edge(dl, (1.0 - f.x) * f.y, fL, iL, jL, kL, nL);\n"
  "  dl = edge(dl, f.x * f.y, gL, jL, kL, lL, oL);\n"
  "  var dir = dl.xy;\n"
  "  let dsq = dir.x * dir.x + dir.y * dir.y;\n"
  "  let zro = dsq < 1.0 / 32768.0;\n"
  "  let rl = 1.0 / sqrt(max(dsq, 1.0 / 32768.0));\n"
  "  dir.x = select(dir.x, 1.0, zro);\n"
  "  dir = dir * select(rl, 1.0, zro);\n"
  "  var len = dl.z * 0.5;\n"
  "  len = len * len;\n"
  "  let st = (dir.x * dir.x + dir.y * dir.y) / max(abs(dir.x), abs(dir.y));\n"
  "  let len2 = vec2f(1.0 + (st - 1.0) * len, 1.0 - 0.5 * len);\n"
  "  let lob = 0.5 + (1.0 / 4.0 - 0.04 - 0.5) * len;\n"
  "  let clp = 1.0 / lob;\n"
  "  var ac = vec4f(0.0); var aw = 0.0; var w = 0.0;\n"
  "  w = wt(vec2f(0.0, -1.0) - f, dir, len2, lob, clp); ac += sB * w; aw += w;\n"
  "  w = wt(vec2f(1.0, -1.0) - f, dir, len2, lob, clp); ac += sC * w; aw += w;\n"
  "  w = wt(vec2f(-1.0, 0.0) - f, dir, len2, lob, clp); ac += sE * w; aw += w;\n"
  "  w = wt(vec2f(0.0, 0.0) - f, dir, len2, lob, clp); ac += sF * w; aw += w;\n"
  "  w = wt(vec2f(1.0, 0.0) - f, dir, len2, lob, clp); ac += sG * w; aw += w;\n"
  "  w = wt(vec2f(2.0, 0.0) - f, dir, len2, lob, clp); ac += sH * w; aw += w;\n"
  "  w = wt(vec2f(-1.0, 1.0) - f, dir, len2, lob, clp); ac += sI * w; aw += w;\n"
  "  w = wt(vec2f(0.0, 1.0) - f, dir, len2, lob, clp); ac += sJ * w; aw += w;\n"
  "  w = wt(vec2f(1.0, 1.0) - f, dir, len2, lob, clp); ac += sK * w; aw += w;\n"
  "  w = wt(vec2f(2.0, 1.0) - f, dir, len2, lob, clp); ac += sL * w; aw += w;\n"
  "  w = wt(vec2f(0.0, 2.0) - f, dir, len2, lob, clp); ac += sN * w; aw += w;\n"
  "  w = wt(vec2f(1.0, 2.0) - f, dir, len2, lob, clp); ac += sO * w; aw += w;\n"
  "  ac = ac / aw;\n"
  "  let mn = min(min(sF, sG), min(sJ, sK)); let mx = max(max(sF, sG), max(sJ, sK));\n"
  "  return clamp(ac, mn, mx);\n"
  "}\n";

static const char *const RCAS_WGSL =
  "struct U { origin: vec2f, rcas: vec2f };\n"
  "@group(0) @binding(0) var t: texture_2d<f32>;\n"
  "@group(0) @binding(1) var<uniform> u: U;\n"
  "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n"
  "  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n"
  "  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);\n"
  "}\n"
  "fn at(p: vec2i) -> vec4f { return textureLoad(t, clamp(p, vec2i(0), vec2i(textureDimensions(t)) - 1), 0); }\n"
  "fn luma2(s: vec3f) -> f32 { return s.g + (s.b + s.r) * 0.5; }\n"
  "@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {\n"
  "  let p = vec2i(floor(pos.xy - u.origin));\n"
  "  let e = at(p);\n"
  "  let b = at(p + vec2i(0, -1)).rgb; let d = at(p + vec2i(-1, 0)).rgb; let f = at(p + vec2i(1, 0)).rgb;\n"
  "  let h = at(p + vec2i(0, 1)).rgb;\n"
  "  let bL = luma2(b); let dL = luma2(d); let eL = luma2(e.rgb); let fL = luma2(f); let hL = luma2(h);\n"
  "  let mn4 = min(min(b, d), min(f, h)); let mx4 = max(max(b, d), max(f, h));\n"
  "  let hitMin = min(mn4, e.rgb) / max(4.0 * mx4, vec3f(1e-30));\n"
  "  let hitMax = (vec3f(1.0) - max(mx4, e.rgb)) / min(4.0 * mn4 - 4.0, vec3f(-1e-30));\n"
  "  let lobeRGB = max(select(vec3f(-1e9), -hitMin, mx4 > vec3f(0.0)), select(vec3f(-1e9), hitMax, mn4 < vec3f(1.0)));\n"
  "  var lobe = max(-(0.25 - 1.0 / 16.0), min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * u.rcas.x;\n"
  "  let nz = (bL + dL + fL + hL) * 0.25 - eL;\n"
  "  let nr = max(max(bL, dL), max(eL, max(fL, hL))) - min(min(bL, dL), min(eL, min(fL, hL)));\n"
  "  let nzf = 1.0 - clamp(abs(nz) / max(nr, 1.0 / 65536.0), 0.0, 1.0) * 0.5;\n"
  "  lobe = select(lobe, lobe * nzf, u.rcas.y > 0.5);\n"
  "  return vec4f(((b + d + f + h) * lobe + e.rgb) / (lobe * 4.0 + 1.0), e.a);\n"
  "}\n";

/* the RCAS uniform: 2^-sharpness (con), denoise */
static void rcas_params(float sharpness, bool denoise, float out[2]) {
  out[0] = exp2f(-CW_CLAMP(sharpness, 0.0f, 8.0f));
  out[1] = denoise ? 1.0f : 0.0f;
}

/* ── GL ─────────────────────────────────────────────────────────────── */

static struct {
  GLuint easu, rcas, vao;
  GLint e_tex, e_origin, e_size, r_tex, r_origin, r_rcas;
  GLuint fbo, tex; /* EASU's output-sized target */
  int w, h;
  bool failed;
} G;

static GLuint gl_shader(GLenum type, const char *src, const char *what) {
  GLuint s = glCreateShader(type);
  glShaderSource(s, 1, &src, NULL);
  glCompileShader(s);
  GLint ok = 0;
  glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    char log[1024] = { 0 };
    glGetShaderInfoLog(s, sizeof log, NULL, log);
    cw_error("FSR 1 %s: %s", what, log);
  }
  return s;
}

static GLuint gl_program(const char *fs, const char *what) {
  GLuint v = gl_shader(GL_VERTEX_SHADER, VS_GLSL, what), f = gl_shader(GL_FRAGMENT_SHADER, fs, what);
  GLuint p = glCreateProgram();
  glAttachShader(p, v);
  glAttachShader(p, f);
  glLinkProgram(p);
  glDeleteShader(v);
  glDeleteShader(f);
  GLint ok = 0;
  glGetProgramiv(p, GL_LINK_STATUS, &ok);
  if (!ok) {
    cw_error("FSR 1: the %s program did not link", what);
    glDeleteProgram(p);
    return 0;
  }
  return p;
}

static bool gl_ensure(int w, int h) {
  if (G.failed) return false;
  if (!G.easu) {
    G.easu = gl_program(EASU_FS_GLSL, "EASU");
    G.rcas = gl_program(RCAS_FS_GLSL, "RCAS");
    if (!G.easu || !G.rcas) {
      G.failed = true; /* logged; the upscale falls back to its own filter */
      return false;
    }
    G.e_tex = glGetUniformLocation(G.easu, "u_tex");
    G.e_origin = glGetUniformLocation(G.easu, "u_origin");
    G.e_size = glGetUniformLocation(G.easu, "u_size");
    G.r_tex = glGetUniformLocation(G.rcas, "u_tex");
    G.r_origin = glGetUniformLocation(G.rcas, "u_origin");
    G.r_rcas = glGetUniformLocation(G.rcas, "u_rcas");
    glGenVertexArrays(1, &G.vao);
  }
  if (G.fbo && G.w == w && G.h == h) return true;
  if (G.fbo) glDeleteFramebuffers(1, &G.fbo);
  if (G.tex) glDeleteTextures(1, &G.tex);
  glGenTextures(1, &G.tex);
  glBindTexture(GL_TEXTURE_2D, G.tex);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
  glBindTexture(GL_TEXTURE_2D, 0);
  glGenFramebuffers(1, &G.fbo);
  glBindFramebuffer(GL_FRAMEBUFFER, G.fbo);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, G.tex, 0);
  GLenum st = glCheckFramebufferStatus(GL_FRAMEBUFFER);
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  if (st != GL_FRAMEBUFFER_COMPLETE) {
    cw_error("FSR 1: EASU target %dx%d incomplete (0x%x)", w, h, (unsigned)st);
    glDeleteFramebuffers(1, &G.fbo);
    glDeleteTextures(1, &G.tex);
    G.fbo = G.tex = 0;
    return false;
  }
  G.w = w;
  G.h = h;
  return true;
}

static void gl_state(GLuint fbo, int x, int y, int w, int h) {
  glBindFramebuffer(GL_FRAMEBUFFER, fbo);
  glDisable(GL_SCISSOR_TEST);
  glDisable(GL_BLEND);
  glDisable(GL_DEPTH_TEST);
  glDisable(GL_STENCIL_TEST);
  glDisable(GL_CULL_FACE);
  glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
  glViewport(x, y, w, h);
}

bool cw__fsr1_gl(unsigned src_tex, unsigned dst_fbo, int x, int y_gl, int w, int h, const cw_fsr1_params *prm) {
  if (w <= 0 || h <= 0 || !gl_ensure(w, h)) return false;
  bool easu_only = prm && prm->stage == CW_FSR1_STAGE_EASU;
  /* EASU: into its own target (or straight into dst when RCAS is left out) */
  if (easu_only) gl_state(dst_fbo, x, y_gl, w, h);
  else gl_state(G.fbo, 0, 0, w, h);
  glUseProgram(G.easu);
  glActiveTexture(GL_TEXTURE0);
  glBindTexture(GL_TEXTURE_2D, src_tex);
  glUniform1i(G.e_tex, 0);
  glUniform2f(G.e_origin, easu_only ? (float)x : 0.0f, easu_only ? (float)y_gl : 0.0f);
  glUniform2f(G.e_size, (float)w, (float)h);
  glBindVertexArray(G.vao);
  glDrawArrays(GL_TRIANGLES, 0, 3);
  if (!easu_only) {
    float r[2];
    rcas_params(prm ? prm->sharpness : 0.2f, prm && prm->denoise, r);
    gl_state(dst_fbo, x, y_gl, w, h);
    glUseProgram(G.rcas);
    glBindTexture(GL_TEXTURE_2D, G.tex);
    glUniform1i(G.r_tex, 0);
    glUniform2f(G.r_origin, (float)x, (float)y_gl);
    glUniform2f(G.r_rcas, r[0], r[1]);
    glDrawArrays(GL_TRIANGLES, 0, 3);
  }
  glBindVertexArray(0);
  glBindTexture(GL_TEXTURE_2D, 0);
  glUseProgram(0);
  return true;
}

void cw__fsr1_gl_shutdown(void) {
  if (G.easu) glDeleteProgram(G.easu);
  if (G.rcas) glDeleteProgram(G.rcas);
  if (G.vao) glDeleteVertexArrays(1, &G.vao);
  if (G.fbo) glDeleteFramebuffers(1, &G.fbo);
  if (G.tex) glDeleteTextures(1, &G.tex);
  memset(&G, 0, sizeof G);
}

/* ── WebGPU ─────────────────────────────────────────────────────────── */

#if CW_WGPU
#include "../platform/wgpu.h"

static struct {
  WGPURenderPipeline easu, easu_out, rcas; /* easu: into its RGBA8 target; easu_out: into the frame's format */
  WGPUBindGroupLayout bgl;
  WGPUBuffer ue, ur;
  WGPUTexture tex;
  WGPUTextureView view;
  WGPUTextureFormat out_fmt;
  int w, h;
  bool failed;
} W;

static WGPURenderPipeline wg_pipe(WGPUShaderModule m, WGPUPipelineLayout pl, WGPUTextureFormat fmt, const char *label) {
  WGPUColorTargetState ct = { .format = fmt, .writeMask = WGPUColorWriteMask_All };
  WGPUFragmentState fs = { .module = m, .entryPoint = CW_WGPU_SV("fs"), .targetCount = 1, .targets = &ct };
  WGPURenderPipelineDescriptor rd = { .label = CW_WGPU_SV(label), .layout = pl,
                                      .vertex = { .module = m, .entryPoint = CW_WGPU_SV("vs") },
                                      .primitive = { .topology = WGPUPrimitiveTopology_TriangleList },
                                      .multisample = { .count = 1, .mask = 0xFFFFFFFFu }, .fragment = &fs };
  return wgpuDeviceCreateRenderPipeline(cw__wgpu_device(), &rd);
}

static bool wg_ensure(int w, int h, WGPUTextureFormat out_fmt) {
  if (W.failed) return false;
  WGPUDevice dev = cw__wgpu_device();
  if (!W.bgl) {
    WGPUBindGroupLayoutEntry e[2] = {
      { .binding = 0, .visibility = WGPUShaderStage_Fragment,
        .texture = { .sampleType = WGPUTextureSampleType_UnfilterableFloat, .viewDimension = WGPUTextureViewDimension_2D } },
      { .binding = 1, .visibility = WGPUShaderStage_Fragment, .buffer = { .type = WGPUBufferBindingType_Uniform, .minBindingSize = 16 } },
    };
    WGPUBindGroupLayoutDescriptor bd = { .entryCount = 2, .entries = e };
    W.bgl = wgpuDeviceCreateBindGroupLayout(dev, &bd);
    for (int i = 0; i < 2; i++) {
      WGPUBufferDescriptor b = { .usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst, .size = 16 };
      *(i ? &W.ur : &W.ue) = wgpuDeviceCreateBuffer(dev, &b);
    }
  }
  if (!W.easu || W.out_fmt != out_fmt) {
    if (W.easu) wgpuRenderPipelineRelease(W.easu);
    if (W.easu_out) wgpuRenderPipelineRelease(W.easu_out);
    if (W.rcas) wgpuRenderPipelineRelease(W.rcas);
    W.easu = W.easu_out = W.rcas = NULL;
    WGPUShaderModule me = cw__wgpu_shader("cw FSR 1 EASU", EASU_WGSL), mr = cw__wgpu_shader("cw FSR 1 RCAS", RCAS_WGSL);
    if (!me || !mr) {
      if (me) wgpuShaderModuleRelease(me);
      if (mr) wgpuShaderModuleRelease(mr);
      W.failed = true; /* logged; the upscale falls back to its own filter */
      return false;
    }
    WGPUPipelineLayoutDescriptor pd = { .bindGroupLayoutCount = 1, .bindGroupLayouts = &W.bgl };
    WGPUPipelineLayout pl = wgpuDeviceCreatePipelineLayout(dev, &pd);
    W.easu = wg_pipe(me, pl, WGPUTextureFormat_RGBA8Unorm, "cw FSR 1 EASU");
    W.easu_out = wg_pipe(me, pl, out_fmt, "cw FSR 1 EASU (output)");
    W.rcas = wg_pipe(mr, pl, out_fmt, "cw FSR 1 RCAS");
    wgpuPipelineLayoutRelease(pl);
    wgpuShaderModuleRelease(me);
    wgpuShaderModuleRelease(mr);
    W.out_fmt = out_fmt;
    if (!W.easu || !W.easu_out || !W.rcas) {
      W.failed = true;
      return false;
    }
  }
  if (W.tex && W.w == w && W.h == h) return true;
  if (W.view) wgpuTextureViewRelease(W.view);
  if (W.tex) wgpuTextureRelease(W.tex);
  WGPUTextureDescriptor d = { .label = CW_WGPU_SV("cw FSR 1 EASU target"),
                              .usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding,
                              .dimension = WGPUTextureDimension_2D, .size = { (uint32_t)w, (uint32_t)h, 1 },
                              .format = WGPUTextureFormat_RGBA8Unorm, .mipLevelCount = 1, .sampleCount = 1 };
  W.tex = wgpuDeviceCreateTexture(dev, &d);
  W.view = W.tex ? wgpuTextureCreateView(W.tex, NULL) : NULL;
  W.w = W.view ? w : 0;
  W.h = W.view ? h : 0;
  return W.view != NULL;
}

/* one full-screen pass of pipe reading src into dst at (x, y) w x h */
static void wg_pass(WGPUCommandEncoder enc, WGPURenderPipeline pipe, WGPUBuffer ub, WGPUTextureView src, WGPUTextureView dst,
                    bool clear, int x, int y, int w, int h) {
  WGPUBindGroupEntry be[2] = { { .binding = 0, .textureView = src }, { .binding = 1, .buffer = ub, .size = 16 } };
  WGPUBindGroupDescriptor bgd = { .layout = W.bgl, .entryCount = 2, .entries = be };
  WGPUBindGroup bg = wgpuDeviceCreateBindGroup(cw__wgpu_device(), &bgd);
  WGPURenderPassColorAttachment ca = { .view = dst, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED,
                                       .loadOp = clear ? WGPULoadOp_Clear : WGPULoadOp_Load, .storeOp = WGPUStoreOp_Store,
                                       .clearValue = { 0, 0, 0, 1 } };
  WGPURenderPassDescriptor rp = { .label = CW_WGPU_SV("cw FSR 1"), .colorAttachmentCount = 1, .colorAttachments = &ca };
  WGPURenderPassEncoder p = wgpuCommandEncoderBeginRenderPass(enc, &rp);
  wgpuRenderPassEncoderSetPipeline(p, pipe);
  wgpuRenderPassEncoderSetBindGroup(p, 0, bg, 0, NULL);
  wgpuRenderPassEncoderSetViewport(p, (float)x, (float)y, (float)w, (float)h, 0, 1);
  wgpuRenderPassEncoderDraw(p, 3, 1, 0, 0);
  wgpuRenderPassEncoderEnd(p);
  wgpuRenderPassEncoderRelease(p);
  wgpuBindGroupRelease(bg);
}

bool cw__fsr1_wgpu(void *src_view, void *dst_view, int x, int y, int w, int h, const cw_fsr1_params *prm) {
  WGPUTextureView src = (WGPUTextureView)src_view, dst = (WGPUTextureView)dst_view;
  if (!src || !dst || w <= 0 || h <= 0 || !wg_ensure(w, h, cw__wgpu_frame_format())) return false;
  bool easu_only = prm && prm->stage == CW_FSR1_STAGE_EASU;
  float ue[4] = { easu_only ? (float)x : 0.0f, easu_only ? (float)y : 0.0f, (float)w, (float)h };
  wgpuQueueWriteBuffer(cw__wgpu_queue(), W.ue, 0, ue, sizeof ue);
  float ur[4] = { (float)x, (float)y, 0, 0 };
  rcas_params(prm ? prm->sharpness : 0.2f, prm && prm->denoise, &ur[2]);
  wgpuQueueWriteBuffer(cw__wgpu_queue(), W.ur, 0, ur, sizeof ur);
  WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(cw__wgpu_device(), NULL);
  if (easu_only) wg_pass(enc, W.easu_out, W.ue, src, dst, true, x, y, w, h);
  else {
    wg_pass(enc, W.easu, W.ue, src, W.view, false, 0, 0, w, h);
    wg_pass(enc, W.rcas, W.ur, W.view, dst, true, x, y, w, h);
  }
  WGPUCommandBuffer cb = wgpuCommandEncoderFinish(enc, NULL);
  wgpuQueueSubmit(cw__wgpu_queue(), 1, &cb);
  wgpuCommandBufferRelease(cb);
  wgpuCommandEncoderRelease(enc);
  return true;
}

void cw__fsr1_wgpu_shutdown(void) {
  if (W.easu) wgpuRenderPipelineRelease(W.easu);
  if (W.easu_out) wgpuRenderPipelineRelease(W.easu_out);
  if (W.rcas) wgpuRenderPipelineRelease(W.rcas);
  if (W.bgl) wgpuBindGroupLayoutRelease(W.bgl);
  if (W.ue) wgpuBufferRelease(W.ue);
  if (W.ur) wgpuBufferRelease(W.ur);
  if (W.view) wgpuTextureViewRelease(W.view);
  if (W.tex) wgpuTextureRelease(W.tex);
  memset(&W, 0, sizeof W);
}
#endif
