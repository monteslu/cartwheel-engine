// A surface reads a geometry attribute of the game's own by name and the camera's place (samples/surface_inputs,
// cartwheel/surface.h): on a Lambert ground with vertex colours and a light map (a baked world's material), the
// "heatmix" surface glows blue to red by the geometry's 'heat' attribute while cameraPosition.x > 0.
//
// On every host and backend given: the ground's left (heat about 0.25) is blue over red, its right (about 0.75) red
// over blue, nothing is skipped and no WebGPU error is counted; GL and WebGPU draw the same picture on each host.
// Controls that must FAIL the colour check:
//   SI_CAMERA_X=-2   the camera on the -x side: the surface turns the ground green (cameraPosition reaches it)
//   SI_ATTR=warmth   the geometry's attribute under another name: the program finds no 'heat', the draw is skipped
//
//   node tests/surface-inputs.mjs [--hosts native,romdev] [--gpus gl,webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1].split(',') : d);
const hosts = opt('--hosts', ['native', 'romdev']), gpus = opt('--gpus', opt('--gpu', ['gl', 'webgpu']));
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} surface-inputs: ${msg}`); if (!ok) fail++; };

function run(host, gpu, tag, env) {
  const shot = join(OUT, `surface-inputs.${host}.${gpu}.${tag}.png`), state = join(OUT, `surface-inputs.${host}.${gpu}.${tag}.json`);
  const a = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--gpu', gpu, '--app', 'surface_inputs', '--frames', '12', '--shot', shot,
    '--state', state, '--allow-skipped', ...(Object.keys(env).length ? ['--env', JSON.stringify(env)] : []),
    ...(host === 'romdev' && gpu === 'gl' ? ['--dual-gl'] : [])];
  const r = spawnSync(process.execPath, a, { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 600000 });
  if (r.status !== 0) return { err: (r.stdout + r.stderr).trim().split('\n').slice(-3).join(' | ') };
  return { img: readImage(shot), st: JSON.parse(readFileSync(state, 'utf8')) };
}
/** the mean colour of a small box around (fx, fy), fractions of the picture */
function at(img, fx, fy) {
  const cx = Math.round(fx * img.w), cy = Math.round(fy * img.h), s = [0, 0, 0];
  let n = 0;
  for (let y = cy - 3; y <= cy + 3; y++) for (let x = cx - 3; x <= cx + 3; x++) {
    const o = 4 * (y * img.w + x);
    for (let k = 0; k < 3; k++) s[k] += img.rgba[o + k];
    n++;
  }
  return s.map((v) => Math.round(v / n));
}
function colours(r) {
  const L = at(r.img, 0.36, 0.62), R = at(r.img, 0.64, 0.62);
  const ok = L[2] > L[0] + 40 && L[2] > L[1] + 20 && R[0] > R[2] + 40 && R[0] > R[1] + 20 && r.st['si.ready'] === 1 && r.st['si.skipped'] === 0;
  return { ok, L, R };
}

// Detect the red square independently of its pixel position. Depth moves
// it down the screen. A ridge must hide it only from the side facing it.
function relief(host, gpu) {
  const cases = [[4,4], [5,4], [6,4], [6,-4], [7,4], [8,4]];
  const shots = cases.map(([mode, x]) => run(host, gpu, 'relief' + mode + '_' + x,
    { SI_LAYER: String(mode), SI_CAMERA_X: String(x) }));
  const bad = shots.find(r => r.err || r.st['si.skipped'] || r.st['cw.gpu.errors'] || !r.st['si.draws']);
  if (bad) { say(false, `${host} ${gpu} relief draw failed: ${bad.err || 'check state'}`); return; }
  const marks = shots.map(({ img }) => {
    let count = 0, sum = 0;
    for (let i = 0; i < img.w * img.h; i++) {
      if (img.rgba[4*i] > img.rgba[4*i+2] + 50) { count++; sum += Math.floor(i / img.w); }
    }
    return { count, y: sum / Math.max(count, 1) };
  });
  const [flat, deep, hidden, exposed, distant, half] = marks;
  say(flat.count > 30 && deep.count > 30 && deep.y > flat.y + 10 &&
    hidden.count < deep.count * 0.05 && exposed.count > deep.count * 0.8 &&
    half.count > 30 && Math.abs(half.y - (flat.y + deep.y) / 2) < 3 && distant.count === flat.count &&
    Math.abs(exposed.y - deep.y) < 2 && diffImages(shots[0].img, shots[4].img).gt16 === 0,
    `${host} ${gpu} relief: flat, recessed, occluded, reverse, distant, half ${marks.map(m => m.count + '@' + m.y.toFixed(1)).join(' ')}`);
}

function scatter(host, gpu) {
  const results = ['0.15', '1.5', '12', '1.5'].map((mm, i) => run(host, gpu, 'sss' + i,
    { SI_THICKNESS: mm, ...(i === 3 ? { SI_NEUTRAL: '1' } : {}) }));
  const bad = results.find(r => r.err || r.st['si.skipped'] || r.st['cw.gpu.errors'] || !r.st['si.draws']);
  if (bad) { say(false, `${host} ${gpu} scattering draw failed: ${bad.err || 'check state'}`); return; }
  const [thin, mid, thick, neutral] = results.map(r => at(r.img, 0.5, 0.5));
  say(mid[0] > mid[1] + 15 && mid[1] > mid[2] + 15 && thin[0] > mid[0] + 10 &&
    thick[0] < mid[0] - 50 && neutral[0] > 60 && Math.max(...neutral) - Math.min(...neutral) <= 2,
    `${host} ${gpu} backlit thickness: thin ${thin}, mid ${mid}, thick ${thick}, equal radii ${neutral}`);
}

function fabric(host, gpu) {
  const shots = [0, 1, 2, 3].map(i => run(host, gpu, 'fabric' + i, { SI_FIBER: String(i), SI_CAMERA_X: '4' }));
  const bad = shots.find(r => r.err || r.st['si.skipped'] || r.st['cw.gpu.errors'] || !r.st['si.draws']);
  if (bad) { say(false, `${host} ${gpu} fabric draw failed: ${bad.err || 'check state'}`); return; }
  const [forward, reverse, brushed, physical] = shots.map(r => r.img);
  const change = diffImages(forward, reverse).gt16;
  const a = diffImages(forward, brushed).gt16, b = diffImages(reverse, brushed).gt16;
  const native = diffImages(forward, physical).gt16;
  say(change > 0.02 && a > 0.005 && b > 0.005 && a < change && b < change && native < 0.001,
    `${host} ${gpu} fabric: reverse ${change}, brushed ${a} / ${b}, physical ${native}`);
}

function hair(host, gpu) {
  const shots = [0, 1, 2, 3, 4].map(i => run(host, gpu, 'hair' + i, { SI_HAIR: String(i) }));
  const bad = shots.find(r => r.err || r.st['si.skipped'] || r.st['cw.gpu.errors'] || !r.st['si.draws']);
  if (bad) { say(false, `${host} ${gpu} hair draw failed: ${bad.err || 'check state'}`); return; }
  const [base, glint, dye, both, rotated] = shots.map(r => r.img);
  // Each reflection must survive composition and peak in a different part of the card.
  function peak(img) {
    let count = 0, y = 0;
    for (let i = 0; i < img.w * img.h; i++) {
      if (img.rgba[4*i] - base.rgba[4*i] > 20) { count++; y += Math.floor(i / img.w); }
    }
    return { count, y: y / Math.max(1, count) };
  }
  const a = peak(glint), b = peak(dye), c = peak(both);
  const turn = diffImages(both, rotated).gt16;
  say(a.count > 500 && b.count > 500 && Math.abs(a.y - b.y) > 20 && c.count > 0.9 * (a.count + b.count) && turn > 0.02,
    `${host} ${gpu} hair: ${[a,b,c].map(v => v.count + '@' + v.y.toFixed(1)).join(' ')}, rotation ${turn}`);
}

for (const host of hosts) {
  const pics = {};
  for (const gpu of gpus) {
    const r = run(host, gpu, 'heat', {});
    if (r.err) { say(false, `${host} ${gpu}: run failed: ${r.err}`); continue; }
    const c = colours(r);
    say(c.ok, `${host} ${gpu}: left ${c.L} blue, right ${c.R} red, ${r.st['si.skipped']} skipped, ${r.st['cw.gpu.errors'] ?? 0} WebGPU errors`);
    pics[gpu] = r.img;
    hair(host, gpu);
    fabric(host, gpu);
    scatter(host, gpu);
    relief(host, gpu);
    const layers = [0, 1, 2, 3].map(i => run(host, gpu, 'layer' + i, { SI_LAYER: String(i) }));
    for (const [i, layer] of layers.entries()) {
      if (layer.err) { say(false, host + ' ' + gpu + ' layer ' + i + ': ' + layer.err); continue; }
      const { L, R } = colours(layer);
      const clean = layer.st['si.skipped'] === 0 && !(layer.st['cw.gpu.errors'] ?? 0);
      const left = L[2] > L[0] + 40;
      const right = i === 0 ? R[2] > R[0] + 40 : i !== 2 ? R[0] > R[2] + 40 :
        layers[1].img && R[0] > R[2] + 25 && R[0] < at(layers[1].img, 0.64, 0.62)[0] - 40;
      say(clean && left && right, `${host} ${gpu} layer ${i}: left ${L}, right ${R}, clean ${clean}`);
    }
    if (layers[1].img && layers[3].img)
      say(diffImages(layers[1].img, layers[3].img).gt16 === 0, `${host} ${gpu} missing detail leaves the coat unchanged`);
    for (const [tag, env, what] of [['camera', { SI_CAMERA_X: '-2' }, 'the camera on -x (green)'], ['attr', { SI_ATTR: 'warmth' }, "no 'heat' attribute (skipped)"]]) {
      const x = run(host, gpu, tag, env);
      if (x.err) { say(false, `${host} ${gpu} control ${tag}: run failed: ${x.err}`); continue; }
      const cx = colours(x);
      say(!cx.ok, `${host} ${gpu} control, ${what}, must fail: left ${cx.L}, right ${cx.R}, ${x.st['si.skipped']} skipped${cx.ok ? ' CONTROL PASSED' : ''}`);
    }
  }
  if (pics.gl && pics.webgpu) {
    const d = diffImages(pics.gl, pics.webgpu);
    say(d.comparable && d.gt16 <= 0.002, `${host}: GL and WebGPU draw the same ground (${(d.gt16 * 100).toFixed(3)}% of pixels off by more than 16)`);
  }
}
process.exit(fail ? 1 : 0);
