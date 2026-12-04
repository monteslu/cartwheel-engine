// A held shadow map and a ONCE reflection probe do not freeze before their casters exist (samples/shadow_hold_warm):
// the dual cart loaded through romdev as a player's host loads it (run-cart --warmup-spread: no seed, the warm-up's
// shader phase showing the scene a slice at a time over several frames, CW_TEST_WARM_SLICES=4 so a loaded machine
// still renders several), on GL and WebGPU, at frame 180:
//   - the picture is the one a deterministic load draws (no slices: every caster there from the first render), at
//     most MAX_DIFF of the pixels over 8/255 (measured: none), though the game held its map from its third render,
//     under the loading screen (sh.loading_runs at least 3);
//   - the six ONCE probes (two captures a frame at High) were all captured under the loading screen (sh.captures_at_play
//     at least 6: the warm-up's probe bake), the ball's through its capture hook (sh.hook_calls at least 1), and its reflection shows the hook's red marker (the scene does not);
// CONTROLS (each must fail its check):
//   CW_TEST_PARTIAL_HOLD=scene  the hold kept as set while the maps hold part of the scene: the ground keeps a few
//                               casters' shadows (the picture outside the ball differs)
//   CW_TEST_PARTIAL_HOLD=probe  the probe captured with the maps a slice drew: its reflection keeps them (the ball differs)
//   CW_TEST_NO_WARM_BAKE=1      no probe bake: fewer than 6 captures before play
//   SH_NO_HOOK=1                no capture hook: no red marker in the reflection
//
//   node tests/shadow-hold-warm.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), OUT = join(ROOT, 'out/gate/shadow-hold-warm');
mkdirSync(OUT, { recursive: true });
const gpus = process.argv.includes('--gpu') ? [process.argv[process.argv.indexOf('--gpu') + 1]] : ['gl', 'webgpu'];
const MAX_DIFF = 0.001, FRAMES = 180;
// the mirror ball's box, as shares of the picture (its reflection; everything else is "the scene")
const BALL = { x0: 0.469, y0: 0.451, x1: 0.531, y1: 0.562 };

function run(gpu, tag, { spread = true, env = {} } = {}) {
  const state = join(OUT, `${gpu}-${tag}.json`), shot = join(OUT, `${gpu}-${tag}.png`);
  const r = spawnSync('node', [join(ROOT, 'tools/run-cart.mjs'), '--host', 'romdev', '--gpu', gpu, '--app', 'shadow_hold_warm', '--frames', String(FRAMES),
    ...(spread ? ['--warmup-spread'] : []), '--env', JSON.stringify({ CW_TEST_WARM_SLICES: '4', ...env }), '--state', state, '--shot', shot],
  { encoding: 'utf8', cwd: ROOT, maxBuffer: 1 << 26 });
  if (r.status !== 0) { console.error(`${gpu} ${tag}:`, r.stdout.slice(-600), r.stderr.slice(-600)); process.exit(3); }
  return { st: JSON.parse(readFileSync(state, 'utf8')), img: readImage(shot) };
}
const box = (img) => ({ x0: Math.floor(BALL.x0 * img.w), y0: Math.floor(BALL.y0 * img.h), x1: Math.ceil(BALL.x1 * img.w), y1: Math.ceil(BALL.y1 * img.h) });
const inside = (b, x, y) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1;
// share of pixels (in the ball's box, outside it) where any channel differs by over 8/255
function diff(a, b) {
  if (a.w !== b.w || a.h !== b.h) return { ball: 1, scene: 1 };
  let nb = 0, ns = 0, db = 0, ds = 0;
  const bb = box(a);
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    const i = (y * a.w + x) * 4;
    const d = Math.max(Math.abs(a.rgba[i] - b.rgba[i]), Math.abs(a.rgba[i + 1] - b.rgba[i + 1]), Math.abs(a.rgba[i + 2] - b.rgba[i + 2])) > 8;
    if (inside(bb, x, y)) nb++, db += d; else ns++, ds += d;
  }
  return { ball: db / nb, scene: ds / ns };
}
// pixels in the ball's box that read as the marker's red
function red(img) {
  let n = 0;
  const b = box(img);
  for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) {
    const i = (y * img.w + x) * 4;
    if (img.rgba[i] > 160 && img.rgba[i] > img.rgba[i + 1] + 70 && img.rgba[i] > img.rgba[i + 2] + 70) n++;
  }
  return n;
}
const pct = (x) => (x * 100).toFixed(3) + '%';
let fail = 0;
for (const gpu of gpus) {
  const ref = run(gpu, 'deterministic', { spread: false });
  const a = run(gpu, 'spread');
  const cs = run(gpu, 'control-scene', { env: { CW_TEST_PARTIAL_HOLD: 'scene' } });
  const cp = run(gpu, 'control-probe', { env: { CW_TEST_PARTIAL_HOLD: 'probe' } });
  const cb = run(gpu, 'control-bake', { env: { CW_TEST_NO_WARM_BAKE: '1' } });
  const ch = run(gpu, 'control-hook', { env: { SH_NO_HOOK: '1' } });
  const problems = [], d = diff(ref.img, a.img);
  if (!(a.st['sh.loading_runs'] >= 3)) problems.push(`the hold pass ran in ${a.st['sh.loading_runs']} render(s) under the loading screen (3 wanted: the casters did not arrive over several)`);
  if (a.st['sh.held'] !== 1) problems.push('the game never held its map');
  if (d.scene > MAX_DIFF || d.ball > MAX_DIFF) problems.push(`spread against deterministic: scene ${pct(d.scene)}, ball ${pct(d.ball)} of pixels over 8/255`);
  if (!(a.st['sh.captures_at_play'] >= 6)) problems.push(`the probes had ${a.st['sh.captures_at_play']} capture(s) when play began, 6 wanted (not baked under the loading screen)`);
  if (!(a.st['sh.hook_calls'] >= 1)) problems.push('the capture hook was never called');
  const ra = red(a.img), rr = red(ref.img), rh = red(ch.img);
  if (!(ra > 20 && rr > 20)) problems.push(`the reflection lacks the hook's marker (${ra} red pixels spread, ${rr} deterministic)`);
  const dcs = diff(ref.img, cs.img), dcp = diff(ref.img, cp.img);
  if (!(dcs.scene > 3 * MAX_DIFF)) problems.push(`CONTROL PASSED: the hold kept under the slices draws the scene (${pct(dcs.scene)} differ)`);
  if (!(dcp.ball > 3 * MAX_DIFF)) problems.push(`CONTROL PASSED: the probe captured with a slice's maps draws the ball (${pct(dcp.ball)} differ)`);
  if (!(cb.st['sh.captures_at_play'] < 6)) problems.push(`CONTROL PASSED: without the bake the probes had ${cb.st['sh.captures_at_play']} capture(s) at play`);
  if (rh > 5) problems.push(`CONTROL PASSED: without the hook ${rh} red pixels in the reflection`);
  if (problems.length) { fail++; console.log(`FAIL shadow-hold-warm ${gpu}\n  ${problems.join('\n  ')}`); }
  else console.log(`ok   shadow-hold-warm ${gpu}: held from render 3 of ${a.st['sh.loading_runs']} under the loading screen; spread vs deterministic scene ${pct(d.scene)}, ball ${pct(d.ball)}; ` +
    `probe captured ${a.st['sh.captures_at_play']}x before play, marker ${ra} px; controls: scene ${pct(dcs.scene)}, probe ball ${pct(dcp.ball)}, no bake ${cb.st['sh.captures_at_play']} captures, no hook ${rh} px`);
}
process.exit(fail ? 1 : 0);
