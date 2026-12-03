// A CPU version of FSR 1's two passes (src/render/pipeline_fsr1.c, from three.js r187's FSR1Node, MIT; FSR 1 is
// AMD's, MIT) and the plain filters the tests hold it against. Images are { w, h, rgba } with 8-bit RGBA rows top
// down (tools/lib/png.mjs); results are Float64Array RGBA in 0..1. Texel reads clamp to the edge, as the shaders do.
// EASU and RCAS are symmetric under a vertical flip, so the top-down rows here and GL's bottom-up rows give the same
// picture.

const at = (img, x, y) => {
  const cx = x < 0 ? 0 : x >= img.w ? img.w - 1 : x, cy = y < 0 ? 0 : y >= img.h ? img.h - 1 : y;
  const i = 4 * (cy * img.w + cx), d = img.rgba;
  return [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, d[i + 3] / 255];
};
const luma = (s) => s[0] * 0.5 + s[1] + s[2] * 0.5;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** EASU: img up to ow x oh */
export function easu(img, ow, oh) {
  const out = new Float64Array(ow * oh * 4);
  for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
    const ppx = ((ox + 0.5) / ow) * img.w - 0.5, ppy = ((oy + 0.5) / oh) * img.h - 0.5;
    const fx0 = Math.floor(ppx), fy0 = Math.floor(ppy), fx = ppx - fx0, fy = ppy - fy0;
    const t = (dx, dy) => at(img, fx0 + dx, fy0 + dy);
    const sB = t(0, -1), sC = t(1, -1);
    const sE = t(-1, 0), sF = t(0, 0), sG = t(1, 0), sH = t(2, 0);
    const sI = t(-1, 1), sJ = t(0, 1), sK = t(1, 1), sL = t(2, 1);
    const sN = t(0, 2), sO = t(1, 2);
    const [bL, cL, eL, fL, gL, hL, iL, jL, kL, lL, nL, oL] = [sB, sC, sE, sF, sG, sH, sI, sJ, sK, sL, sN, sO].map(luma);
    let dirX = 0, dirY = 0, len = 0;
    const edge = (w, a, b, c, d, e) => {
      const lx = Math.max(Math.abs(d - c), Math.abs(c - b)), dx = d - b;
      const sx = clamp01(Math.abs(dx) / Math.max(lx, 1 / 65536));
      dirX += dx * w;
      len += sx * sx * w;
      const ly = Math.max(Math.abs(e - c), Math.abs(c - a)), dy = e - a;
      const sy = clamp01(Math.abs(dy) / Math.max(ly, 1 / 65536));
      dirY += dy * w;
      len += sy * sy * w;
    };
    edge((1 - fx) * (1 - fy), bL, eL, fL, gL, jL);
    edge(fx * (1 - fy), cL, fL, gL, hL, kL);
    edge((1 - fx) * fy, fL, iL, jL, kL, nL);
    edge(fx * fy, gL, jL, kL, lL, oL);
    const dsq = dirX * dirX + dirY * dirY, zro = dsq < 1 / 32768, rl = 1 / Math.sqrt(Math.max(dsq, 1 / 32768));
    if (zro) dirX = 1;
    const m = zro ? 1 : rl;
    dirX *= m;
    dirY *= m;
    len *= 0.5;
    len *= len;
    const st = (dirX * dirX + dirY * dirY) / Math.max(Math.abs(dirX), Math.abs(dirY));
    const l2x = 1 + (st - 1) * len, l2y = 1 - 0.5 * len;
    const lob = 0.5 + (1 / 4 - 0.04 - 0.5) * len, clp = 1 / lob;
    const ac = [0, 0, 0, 0];
    let aw = 0;
    const acc = (ox_, oy_, c) => {
      const offx = ox_ - fx, offy = oy_ - fy;
      const vx = offx * dirX + offy * dirY, vy = -offx * dirY + offy * dirX;
      const sx = vx * l2x, sy = vy * l2y;
      const d2 = Math.min(sx * sx + sy * sy, clp);
      const wb = d2 * (2 / 5) - 1, wa = d2 * lob - 1;
      const w = (wb * wb * (25 / 16) - (25 / 16 - 1)) * (wa * wa);
      for (let k = 0; k < 4; k++) ac[k] += c[k] * w;
      aw += w;
    };
    acc(0, -1, sB); acc(1, -1, sC); acc(-1, 0, sE); acc(0, 0, sF); acc(1, 0, sG); acc(2, 0, sH);
    acc(-1, 1, sI); acc(0, 1, sJ); acc(1, 1, sK); acc(2, 1, sL); acc(0, 2, sN); acc(1, 2, sO);
    const o = 4 * (oy * ow + ox);
    for (let k = 0; k < 4; k++) {
      const mn = Math.min(sF[k], sG[k], sJ[k], sK[k]), mx = Math.max(sF[k], sG[k], sJ[k], sK[k]);
      out[o + k] = Math.min(Math.max(ac[k] / aw, mn), mx);
    }
  }
  return out;
}

/** RCAS on a w x h float image (as quantized to 8 bits first: the engine's EASU target is RGBA8) */
export function rcas(src, w, h, sharpness = 0.2, denoise = false) {
  const q = { w, h, rgba: new Uint8Array(w * h * 4) };
  for (let i = 0; i < src.length; i++) q.rgba[i] = Math.round(clamp01(src[i]) * 255);
  const con = Math.pow(2, -sharpness), out = new Float64Array(w * h * 4);
  const l2 = (s) => s[1] + (s[2] + s[0]) * 0.5;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const e = at(q, x, y), b = at(q, x, y - 1), d = at(q, x - 1, y), f = at(q, x + 1, y), hh = at(q, x, y + 1);
    let lobeMax = -Infinity;
    for (let k = 0; k < 3; k++) {
      const mn4 = Math.min(b[k], d[k], f[k], hh[k]), mx4 = Math.max(b[k], d[k], f[k], hh[k]);
      // a ring of all 0 (or all 1) leaves that limiter out, as the shaders select (no 0 / 0)
      const negHitMin = mx4 > 0 ? -Math.min(mn4, e[k]) / (4 * mx4) : -1e9;
      const hitMax = mn4 < 1 ? (1 - Math.max(mx4, e[k])) / (4 * mn4 - 4) : -1e9;
      lobeMax = Math.max(lobeMax, Math.max(negHitMin, hitMax));
    }
    let lobe = Math.max(-(0.25 - 1 / 16), Math.min(lobeMax, 0)) * con;
    if (denoise) {
      const [bL, dL, eL, fL, hL] = [b, d, e, f, hh].map(l2);
      const nz = (bL + dL + fL + hL) * 0.25 - eL;
      const nr = Math.max(bL, dL, eL, fL, hL) - Math.min(bL, dL, eL, fL, hL);
      lobe *= 1 - clamp01(Math.abs(nz) / Math.max(nr, 1 / 65536)) * 0.5;
    }
    const o = 4 * (y * w + x);
    for (let k = 0; k < 3; k++) out[o + k] = ((b[k] + d[k] + f[k] + hh[k]) * lobe + e[k]) / (lobe * 4 + 1);
    out[o + 3] = e[3];
  }
  return out;
}

/** plain bilinear: img up to ow x oh (the control a spatial upscaler must beat at edges) */
export function bilinear(img, ow, oh) {
  const out = new Float64Array(ow * oh * 4);
  for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
    const px = ((ox + 0.5) / ow) * img.w - 0.5, py = ((oy + 0.5) / oh) * img.h - 0.5;
    const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
    const a = at(img, x0, y0), b = at(img, x0 + 1, y0), c = at(img, x0, y0 + 1), d = at(img, x0 + 1, y0 + 1);
    const o = 4 * (oy * ow + ox);
    for (let k = 0; k < 4; k++) out[o + k] = (a[k] * (1 - fx) + b[k] * fx) * (1 - fy) + (c[k] * (1 - fx) + d[k] * fx) * fy;
  }
  return out;
}

/** a float result against a captured 8-bit image over the pixels keep(x, y) allows: max and mean error in 1/255
 * units (RGB), and the share of pixels off by more than tol/255 */
export function compare(ref, img, keep = () => true, tol = 2) {
  let max = 0, sum = 0, n = 0, over = 0;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    if (!keep(x, y)) continue;
    const o = 4 * (y * img.w + x);
    let m = 0;
    for (let k = 0; k < 3; k++) {
      const e = Math.abs(ref[o + k] * 255 - img.rgba[o + k]);
      sum += e;
      if (e > m) m = e;
    }
    if (m > max) max = m;
    if (m > tol) over++;
    n++;
  }
  return { max, mean: sum / (3 * n), over: over / n, n };
}

/** a float image to 8-bit { w, h, rgba } (for writing a PNG of the reference) */
export function toImage(f, w, h) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < f.length; i++) rgba[i] = Math.round(clamp01(f[i]) * 255);
  return { w, h, rgba };
}
