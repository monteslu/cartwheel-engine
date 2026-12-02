// The Upscaler setting's FSR 1 (cartwheel/quality.h, src/render/pipeline_fsr1.c) against a CPU version of the same
// math (tests/lib/fsr1-ref.mjs), on samples/fsr1_check's test image (hard edges at angles, one-pixel lines, a zone
// plate) under an opaque HUD panel, at Resolution 50% and 67% of the host's output (1920x1080 on the test hosts).
//
// Per host and GPU API (native and romdev, GL and WebGPU), per scale:
//   input  `quality fsr_stage input`: the scene's own pixels copied 1:1 into the frame's top-left corner; the frame is
//          scene-sized there (render.size) and the input every reference below starts from
//   EASU   `quality fsr_stage easu` (EASU straight into the output): within 2/255 of the CPU EASU on 99.9% of the
//          pixels outside the HUD, mean error under 0.25/255
//   RCAS   the full chain at sharpness 0.2 against CPU RCAS of the EASU frame the GPU drew (RCAS alone): within 2/255
//          on 99.9%, mean under 0.25/255; and against CPU RCAS(CPU EASU) (the chain): mean under 0.25/255 (one-level
//          differences in EASU's 8-bit target are sharpened, so only the mean is bound there)
//   HUD    the HUD panel's pixels are the same as at Resolution 100% (drawn after the upscale, at the output's size)
// CONTROLS (each must FAIL the bound it names):
//   - plain bilinear from the same input (CPU) against the EASU frame: the edge test
//   - the Bicubic upscaler's frame (the engine's own filter, FSR 1 off) against the CPU EASU
//   - the HUD panel (a one-pixel checker) drawn into the scene before the upscale (hud_early 1): the HUD check
//
//   node tests/fsr1.mjs [--hosts native,romdev] [--gpus gl,webgpu] [--scales 50,67] [--keep]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, writePng } from '../tools/lib/png.mjs';
import { easu, rcas, bilinear, compare, toImage } from './lib/fsr1-ref.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'fsr1');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const hosts = opt('--hosts', 'native,romdev').split(',');
const gpus = opt('--gpus', 'gl,webgpu').split(',');
const scales = opt('--scales', '50,67').split(',');
const keep = argv.includes('--keep');
const FRAMES = 12;
const TOL = 2, MAX_OVER = 0.001, MAX_MEAN = 0.25;

function run(host, gpu, tag, cmds, env) {
  const shot = join(OUT, `${tag}.png`), state = join(OUT, `${tag}.json`);
  const a = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--gpu', gpu, '--app', 'fsr1_check', '--frames', String(FRAMES),
    '--shot', shot, '--state', state, '--start-cmds', ['pattern 1', ...cmds].join(';')];
  if (env) a.push('--env', JSON.stringify(env));
  const r = spawnSync('node', a, { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`${tag}: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ')}`);
  const img = readImage(shot), st = JSON.parse(readFileSync(state, 'utf8'));
  if (!keep) rmSync(state, { force: true });
  const field = (n) => st[n] ?? (st.fields || []).find((f) => f.name === n)?.values ?? (st.fields || []).find((f) => f.name === n)?.value;
  return { img, shot, render: field('render.size'), hud: field('hud.rect') };
}
const crop = (img, w, h) => {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) rgba.set(img.rgba.subarray(4 * y * img.w, 4 * (y * img.w + w)), 4 * y * w);
  return { w, h, rgba };
};
const fmt = (c) => `max ${c.max.toFixed(1)}/255, mean ${c.mean.toFixed(3)}/255, ${(c.over * 100).toFixed(3)}% over ${TOL}/255`;
const within = (c) => c.n > 0 && c.over <= MAX_OVER && c.mean <= MAX_MEAN;
const differs = (c) => c.n > 0 && !(c.over <= MAX_OVER && c.mean <= MAX_MEAN);
/** HUD text drawn: near-white pixels inside the panel */
const textPx = (img, [hx, hy, hw, hh]) => {
  let n = 0;
  for (let y = hy; y < hy + hh; y++) for (let x = hx; x < hx + hw; x++) { const i = 4 * (y * img.w + x); if (img.rgba[i] > 200 && img.rgba[i + 1] > 200 && img.rgba[i + 2] > 200) n++; }
  return n;
};

const failed = [];
let total = 0;
const report = (name, ok, detail) => {
  total++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} fsr1 ${name}: ${detail}`);
  if (!ok) failed.push(name);
};
const shots = [];

for (const host of hosts) for (const gpu of gpus) for (const pct of scales) {
  const id = `${host}-${gpu}-${pct}`;
  const res = `quality set resolution ${pct}`;
  try {
    const inp = run(host, gpu, `${id}-input`, [res, 'quality set upscaler fsr1', 'quality fsr_stage input']);
    const [sw, sh] = inp.render || [];
    const W = inp.img.w, H = inp.img.h, k = pct === '67' ? 2 / 3 : +pct / 100;
    const want = [Math.round(W * k), Math.round(H * k)];
    report(`${id} scene size`, sw === want[0] && sh === want[1], `render.size ${sw}x${sh} (want ${want.join('x')} of the ${W}x${H} frame)`);
    const input = crop(inp.img, sw, sh);
    const [hx, hy, hw, hh] = inp.hud;
    const outside = (x, y) => !(x >= hx - 2 && x < hx + hw + 2 && y >= hy - 2 && y < hy + hh + 2);
    const e = run(host, gpu, `${id}-easu`, [res, 'quality set upscaler fsr1', 'quality fsr_stage easu']);
    const easuRef = easu(input, W, H);
    const ce = compare(easuRef, e.img, outside, TOL);
    report(`${id} EASU vs CPU`, within(ce), fmt(ce));
    const ctl = compare(bilinear(input, W, H), e.img, outside, TOL);
    report(`${id} CONTROL bilinear vs EASU frame must fail`, differs(ctl), fmt(ctl));
    const f = run(host, gpu, `${id}-full`, [res, 'quality set upscaler fsr1', 'quality fsr 0.2']);
    const rcasRef = rcas(easuRef, W, H, 0.2);
    const ra = compare(rcas(Float64Array.from(e.img.rgba, (v) => v / 255), W, H, 0.2), f.img, outside, TOL);
    report(`${id} RCAS vs CPU RCAS of the GPU EASU frame`, within(ra), fmt(ra));
    const cr = compare(rcasRef, f.img, outside, TOL);
    report(`${id} EASU+RCAS chain vs CPU`, cr.n > 0 && cr.mean <= MAX_MEAN, fmt(cr));
    const rc = compare(easuRef, f.img, outside, TOL);
    report(`${id} CONTROL EASU alone vs the sharpened frame must fail`, differs(rc), fmt(rc));
    const b = run(host, gpu, `${id}-bicubic`, [res, 'quality set upscaler bicubic']);
    const cb = compare(easuRef, b.img, outside, TOL);
    report(`${id} CONTROL Bicubic frame vs CPU EASU must fail`, differs(cb), fmt(cb));
    const full = run(host, gpu, `${id}-res100`, ['quality set resolution 100', 'quality set upscaler fsr1']);
    const inHud = (x, y) => !outside(x + 2, y + 2) && x >= hx && y >= hy && x < hx + hw && y < hy + hh;
    const ch = compare(Float64Array.from(full.img.rgba, (v) => v / 255), f.img, inHud, 0);
    const tp = textPx(f.img, f.hud);
    report(`${id} HUD at full resolution (vs 100%)`, ch.n > 0 && ch.max === 0 && tp > 200, `${(ch.over * 100).toFixed(2)}% of the panel's ${ch.n} pixels differ, max ${ch.max}; ${tp} text pixels`);
    if (keep || host === hosts[0]) {
      writePng(join(OUT, `${id}-easu-ref.png`), W, H, toImage(easuRef, W, H).rgba);
      writePng(join(OUT, `${id}-rcas-ref.png`), W, H, toImage(rcasRef, W, H).rgba);
      writePng(join(OUT, `${id}-bilinear-ref.png`), W, H, toImage(bilinear(input, W, H), W, H).rgba);
      writePng(join(OUT, `${id}-input-crop.png`), sw, sh, input.rgba);
      shots.push(id);
    }
    if (!keep && host !== hosts[0]) for (const r of [inp, e, f, b, full]) rmSync(r.shot, { force: true });
  } catch (err) {
    report(`${id}`, false, err.message);
  }
}
// CONTROL: a HUD drawn into the scene before the upscale must differ from the 100% frame
{
  const host = hosts[0], gpu = gpus[0];
  try {
    const f = run(host, gpu, 'ctl-hud-scaled', ['hud_early 1', 'quality set resolution 50', 'quality set upscaler fsr1']);
    const full = run(host, gpu, 'ctl-hud-100', ['hud_early 1', 'quality set resolution 100']);
    const [hx, hy, hw, hh] = full.hud;
    const inHud = (x, y) => x >= hx && y >= hy && x < hx + hw && y < hy + hh;
    const ch = compare(Float64Array.from(full.img.rgba, (v) => v / 255), f.img, inHud, 0);
    report('CONTROL HUD on the scaled target must differ', ch.n > 0 && ch.max > 0, `${(ch.over * 100).toFixed(2)}% of the panel's pixels differ`);
    if (!keep) for (const r of [f, full]) rmSync(r.shot, { force: true });
  } catch (err) {
    report('CONTROL HUD on the scaled target', false, err.message);
  }
}
console.log(`fsr1: ${total - failed.length}/${total} pass` + (failed.length ? `; failed: ${failed.join(', ')}` : '') + ` (frames in ${OUT})`);
process.exit(failed.length ? 1 : 0);
