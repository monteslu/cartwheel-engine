// The local highlight compression (cw_pipeline_set_scene_highlight_compression) on a beam's pool about 30 times white
// on a sandy floor beside a wall (native highlight_compression, GL and WebGPU, frame 30):
//   - the pool keeps its sand: in the pixels the curve alone clips (HC_MODE=off, luma >= 250) the grain's contrast
//     (the mean distance of a pixel's luma from its 3 x 3 mean) is over MIN_GRAIN with the compression, and at most
//     MAX_FLAT without it and with the roll-off alone (flat white, flat cream);
//   - no bright rim: the pool's pixels within 4 of its edge are on average no brighter than its pixels over 16 from it
//     (by MAX_RIM/255 at most): a base that mixes the dark round the pool in compresses its rim less;
//   - nothing dim changes: of the pixels the curve alone draws under 180/255 (their brightest channel) within 48
//     pixels of the pool (the floor and the wall beside it), at most MAX_DARK change by over 4/255;
//   - with the scene exposure read from a 1 x 1 texture (HC_MODE=texture: a scale of 2, the curve's exposure 1/2),
//     the picture of HC_MODE=on (at most MAX_TEX_GT2 of the pixels over 2/255, none over MAX_TEX_D), with the roll-off
//     after it too (HC_ROLL=1);
//   - the pool keeps the sand's colour: its mean saturation at least MIN_SAT of the unclipped sand's beside it and its
//     hue within MAX_HUE degrees (a compression that kept the clipped light's own ratios drew a pale cream);
//   - a detail gain of 3 (HC_DETAIL=3) brings the pool's grain up by MIN_DETAIL at least, its rim still no brighter;
//   - set and turned off again (HC_MODE=onoff), the picture of HC_MODE=off byte for byte, its highlight_base pass not run;
//   - the base from bloom's first level (its alpha) and from the highlight_base pass of its own (CW_TEST_HC_OWN=1, as
//     without bloom) draw the same picture (at most MAX_OWN_GT2 of the pixels over 2/255).
// CONTROLS: the tonemap pass without the compression (CW_TEST_HC=skip) must break the grain bound; no edge weight
// (CW_TEST_HC=noedge, a plain blur's base) must break the rim bound; a pivot under the dim floor (HC_PIVOT=0.02) must
// break the dim bound; the neighbourhood without the scene exposure's log (CW_TEST_HC=noexp) must break the texture bound;
// no saturation (HC_SAT=0) must break the colour bound; a detail gain of 1 (HC_DETAIL=1) must break the detail bound.
//
//   node tests/highlight-compression.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('highlight-compression.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'highlight-compression');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));
const MIN_DETAIL = 1.25, MIN_SAT = 0.8, MAX_HUE = 10, MIN_GRAIN = 2, MAX_FLAT = 1, MAX_DARK = 0.001, MAX_RIM = 1, MAX_TEX_GT2 = 0.005, MAX_OWN_GT2 = 0.0005, MAX_TEX_D = 8, MIN_POOL = 0.02;

function run(gpu, tag, extra) {
  const app = 'highlight_compression';
  let exe = join(PROJ, 'build/native/samples', app);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${app}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${app} (scripts/build.sh)`);
  const shot = join(OUT, `${gpu}-${tag}.png`);
  const env = { ...process.env, CW_GPU: gpu, CW_FRAMES: '30', CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy', CW_DEBUG_CMDS: 'pipeline',
    CW_ASSETS: exe + '.assets', ...(gpu === 'webgpu' ? wgpuPin().env : {}), ...extra };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${app} ${gpu} ${tag} exited ${code}: ${err.slice(-800)}`));
      const line = out.split('\n').find((l) => l.includes('"passes"'));
      const rep = line ? JSON.parse(line) : {};
      const passes = rep.passes || [];
      res({ img: readImage(shot), ran: passes.filter((q) => q.ran).map((q) => q.name) });
    });
  });
}

const luma = (img) => {
  const n = img.w * img.h, l = new Float32Array(n);
  for (let i = 0; i < n; i++) l[i] = 0.2126 * img.rgba[4 * i] + 0.7152 * img.rgba[4 * i + 1] + 0.0722 * img.rgba[4 * i + 2];
  return l;
};
// the pool (clipped by the curve alone) and the dark pixels near it, from the HC_MODE=off picture
function masks(off) {
  const { w, h } = off, l = luma(off), pool = new Uint8Array(w * h), near = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) pool[i] = l[i] >= 250 ? 1 : 0;
  const R = 48;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!pool[y * w + x]) continue;
      for (let dy = -R; dy <= R; dy += 4)
        for (let dx = -R; dx <= R; dx += 4) {
          const X = x + dx, Y = y + dy;
          if (X >= 0 && Y >= 0 && X < w && Y < h) near[Y * w + X] = 1;
        }
    }
  const dark = new Uint8Array(w * h);
  let nd = 0, np = 0;
  for (let i = 0; i < w * h; i++) {
    if (near[i] && !pool[i] && Math.max(off.rgba[4 * i], off.rgba[4 * i + 1], off.rgba[4 * i + 2]) < 180) dark[i] = 1, nd++;
    np += pool[i];
  }
  // the rim (pool pixels with a pixel outside within 4) and the inside (none within 16)
  const out = (i, r) => {
    const x = i % w, y = (i / w) | 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h || !pool[Y * w + X]) return true; }
    return false;
  };
  const rim = [], inner = [];
  for (let i = 0; i < w * h; i++) if (pool[i]) { if (out(i, 4)) rim.push(i); else if (!out(i, 16)) inner.push(i); }
  return { pool, dark, nd, np: np / (w * h), rim, inner };
}
// the grain: the mean distance of a pool pixel's luma from its 3 x 3 mean (pixels inside the pool's interior)
function grain(img, pool) {
  const { w, h } = img, l = luma(img);
  let s = 0, n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      let all = true, m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const i = (y + dy) * w + x + dx; all &&= pool[i] === 1; m += l[i]; }
      if (!all) continue;
      s += Math.abs(l[y * w + x] - m / 9), n++;
    }
  return n ? s / n : 0;
}
function rimOver(img, m) {
  const l = luma(img), mean = (a) => a.reduce((s, i) => s + l[i], 0) / a.length;
  return mean(m.rim) - mean(m.inner);
}
// the pool's colour against the lit sand's: the mean hue (degrees) and saturation ((max - min) / max) of the pool's
// pixels in img, and of the dim set's in the off picture (the sand beside the pool the curve does not clip)
function hueSat(img, mask) {
  let hx = 0, hy = 0, s = 0, n = 0;
  for (let i = 0; i < img.w * img.h; i++) {
    if (!mask[i]) continue;
    const r = img.rgba[4 * i], g = img.rgba[4 * i + 1], b = img.rgba[4 * i + 2], M = Math.max(r, g, b), m = Math.min(r, g, b);
    if (M > m) {
      const h = M === r ? (g - b) / (M - m) : M === g ? 2 + (b - r) / (M - m) : 4 + (r - g) / (M - m);
      hx += Math.cos((h * Math.PI) / 3), hy += Math.sin((h * Math.PI) / 3);
    }
    s += M ? (M - m) / M : 0, n++;
  }
  return { hue: ((Math.atan2(hy, hx) * 180) / Math.PI + 360) % 360, sat: n ? s / n : 0 };
}
function darkChanged(a, b, dark, nd) {
  let c = 0;
  for (let i = 0; i < a.w * a.h; i++) {
    if (!dark[i]) continue;
    let d = 0;
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.rgba[4 * i + k] - b.rgba[4 * i + k]));
    if (d > 4) c++;
  }
  return nd ? c / nd : 0;
}

let fail = 0;
for (const gpu of GPUS) {
  const off = await run(gpu, 'off', { HC_MODE: 'off' });
  const on = await run(gpu, 'on', { HC_MODE: 'on' });
  const roll = await run(gpu, 'rolloff', { HC_MODE: 'rolloff' });
  const tex = await run(gpu, 'texture', { HC_MODE: 'texture' });
  const onR = await run(gpu, 'on-roll', { HC_MODE: 'on', HC_ROLL: '1' });
  const texR = await run(gpu, 'texture-roll', { HC_MODE: 'texture', HC_ROLL: '1' });
  const onoff = await run(gpu, 'onoff', { HC_MODE: 'onoff' });
  const cSkip = await run(gpu, 'control-skip', { HC_MODE: 'on', CW_TEST_HC: 'skip' });
  const cEdge = await run(gpu, 'control-noedge', { HC_MODE: 'on', CW_TEST_HC: 'noedge' });
  const cExp = await run(gpu, 'control-noexp', { HC_MODE: 'texture', CW_TEST_HC: 'noexp' });
  const own = await run(gpu, 'own-pass', { HC_MODE: 'on', CW_TEST_HC_OWN: '1' });
  const cPivot = await run(gpu, 'control-pivot', { HC_MODE: 'on', HC_PIVOT: '0.02' });
  const cSat = await run(gpu, 'control-sat', { HC_MODE: 'on', HC_SAT: '0' });
  const det = await run(gpu, 'detail', { HC_MODE: 'on', HC_DETAIL: '3' });
  const cDet = await run(gpu, 'control-detail', { HC_MODE: 'on', HC_DETAIL: '1' });
  const problems = [];
  const m = masks(off.img);
  if (!(m.np > MIN_POOL)) problems.push(`the pool is too small to measure: ${(m.np * 100).toFixed(2)}% of the frame clips`);
  const g = { off: grain(off.img, m.pool), on: grain(on.img, m.pool), roll: grain(roll.img, m.pool), onR: grain(onR.img, m.pool), skip: grain(cSkip.img, m.pool) };
  if (!(g.on > MIN_GRAIN)) problems.push(`the pool's grain with the compression ${g.on.toFixed(2)} (want over ${MIN_GRAIN})`);
  if (!(g.onR > MIN_GRAIN)) problems.push(`the pool's grain with the compression and the roll-off ${g.onR.toFixed(2)} (want over ${MIN_GRAIN})`);
  if (!(g.off <= MAX_FLAT && g.roll <= MAX_FLAT)) problems.push(`the pool is not flat without the compression (off ${g.off.toFixed(2)}, roll-off ${g.roll.toFixed(2)}): the scene does not test it`);
  if (g.skip > MIN_GRAIN) problems.push(`CONTROL PASSED: without the compression (CW_TEST_HC=skip) the grain is ${g.skip.toFixed(2)}, the check sees nothing`);
  const rOn = rimOver(on.img, m), rEdge = rimOver(cEdge.img, m);
  if (!(m.rim.length > 500 && m.inner.length > 2000)) problems.push(`the pool's rim (${m.rim.length}) or inside (${m.inner.length}) is too small`);
  if (!(rOn <= MAX_RIM)) problems.push(`the pool's rim is ${rOn.toFixed(1)}/255 brighter than its inside (at most ${MAX_RIM})`);
  if (!(rEdge > MAX_RIM)) problems.push(`CONTROL PASSED: without the edge weight (CW_TEST_HC=noedge) the rim is ${rEdge.toFixed(1)}/255 over the inside, the check sees nothing`);
  const dOn = darkChanged(off.img, on.img, m.dark, m.nd), dPivot = darkChanged(off.img, cPivot.img, m.dark, m.nd);
  if (!(m.nd > 500)) problems.push(`only ${m.nd} dim pixels near the pool`);
  if (!(dOn <= MAX_DARK)) problems.push(`${(dOn * 100).toFixed(2)}% of the dim pixels near the pool change by over 4/255 (at most ${MAX_DARK * 100}%)`);
  if (!(dPivot > MAX_DARK)) problems.push(`CONTROL PASSED: with a pivot under the floor (HC_PIVOT=0.02) ${(dPivot * 100).toFixed(2)}% of the dim pixels change, the check sees nothing`);
  const t = diffImages(on.img, tex.img), tR = diffImages(onR.img, texR.img), tC = diffImages(on.img, cExp.img);
  for (const [name, d] of [['texture', t], ['texture with the roll-off', tR]])
    if (!d.comparable || d.gt2 > MAX_TEX_GT2 || d.max > MAX_TEX_D) problems.push(`${name} against on: ${(d.gt2 * 100).toFixed(3)}% of pixels over 2/255, max ${d.max}`);
  if (!(tC.gt2 > MAX_TEX_GT2 || tC.max > MAX_TEX_D)) problems.push('CONTROL PASSED: the neighbourhood without the exposure\'s log (CW_TEST_HC=noexp) matches, the check sees nothing');
  // the pool keeps the sand's colour: its saturation at least MIN_SAT of the lit sand's beside it, its hue within MAX_HUE
  const sand = hueSat(off.img, m.dark), cOn = hueSat(on.img, m.pool), cS = hueSat(cSat.img, m.pool);
  const dh = Math.abs(((cOn.hue - sand.hue + 540) % 360) - 180);
  if (!(cOn.sat >= MIN_SAT * sand.sat && dh <= MAX_HUE)) problems.push(`the pool's colour: saturation ${cOn.sat.toFixed(3)} against the sand's ${sand.sat.toFixed(3)}, hue ${cOn.hue.toFixed(1)} against ${sand.hue.toFixed(1)}`);
  if (cS.sat >= MIN_SAT * sand.sat) problems.push(`CONTROL PASSED: with no saturation (HC_SAT=0) the pool's saturation is ${cS.sat.toFixed(3)}, the check sees nothing`);
  // a detail gain of 3 (cw_pipeline_set_scene_highlight_detail) brings the grain up by MIN_DETAIL, the rim still no brighter
  const gD = grain(det.img, m.pool), gC = grain(cDet.img, m.pool), rD = rimOver(det.img, m);
  if (!(gD >= MIN_DETAIL * g.on && rD <= MAX_RIM)) problems.push(`detail 3: grain ${gD.toFixed(2)} against ${g.on.toFixed(2)}, rim ${rD.toFixed(1)}/255`);
  if (gC >= MIN_DETAIL * g.on) problems.push(`CONTROL PASSED: detail 1 (HC_DETAIL=1) has grain ${gC.toFixed(2)}, the check sees nothing`);
  const o = diffImages(off.img, onoff.img);
  if (!(o.comparable && o.any === 0)) problems.push(`set and turned off: ${(o.any * 100).toFixed(3)}% of pixels differ from off (max ${o.max})`);
  if (onoff.ran.includes('highlight_base') || off.ran.includes('highlight_base')) problems.push('highlight_base ran with the compression off');
  const ow = diffImages(on.img, own.img);
  if (!ow.comparable || ow.gt2 > MAX_OWN_GT2) problems.push(`the base from its own pass against bloom's: ${(ow.gt2 * 100).toFixed(3)}% of pixels over 2/255, max ${ow.max}`);
  if (problems.length) {
    fail++;
    console.log(`FAIL highlight-compression ${gpu}\n  ${problems.join('\n  ')}`);
  } else
    console.log(`ok   highlight-compression ${gpu}: pool ${(m.np * 100).toFixed(1)}% of the frame, grain off ${g.off.toFixed(2)} / roll-off ${g.roll.toFixed(2)} / on ${g.on.toFixed(2)} / on+roll-off ${g.onR.toFixed(2)} (control ${g.skip.toFixed(2)}); rim over inside ${rOn.toFixed(1)}/255 (control ${rEdge.toFixed(1)}); dim near the pool changed ${(dOn * 100).toFixed(2)}% of ${m.nd} (control ${(dPivot * 100).toFixed(1)}%); texture vs on ${(t.gt2 * 100).toFixed(3)}% over 2/255 max ${t.max}, with the roll-off ${(tR.gt2 * 100).toFixed(3)}% max ${tR.max} (control ${(tC.gt2 * 100).toFixed(1)}% max ${tC.max}); set and off: byte for byte; own pass vs bloom's alpha ${(ow.any * 100).toFixed(3)}% differ, max ${ow.max}; pool saturation ${cOn.sat.toFixed(3)} hue ${cOn.hue.toFixed(1)} against the sand's ${sand.sat.toFixed(3)} ${sand.hue.toFixed(1)} (control ${cS.sat.toFixed(3)}); detail 3 grain ${gD.toFixed(2)} rim ${rD.toFixed(1)} (control ${gC.toFixed(2)})`);
}
process.exit(fail ? 1 : 0);
