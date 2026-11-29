// Does the planar reflection strobe on a swell? samples/water_storm, on GL and WebGPU through romdev at High, each run
// checked against the photosensitive flash rules (tools/flash-check.mjs --host romdev: ONE frame({op:'flash'}) call a
// run, the analysis and its strobe control on the server):
//   storm: a chase camera 2.6 m over four steep Gerstner waves summing to 5.1 m, an overcast sky dome, the
//          ProceduralSky drawing no background (what the reflection does not draw is the dark clear colour); frames
//          60 to 660, the rules' bounds
//   calm:  WATER_STORM_SCENE=calm, a glassy 3.4 m swell, the camera 1.8 m over it, bright yellow boards standing on the
//          water; frames 60 to 1260, held to 2 flashes a second (under the rules' 3, so the control fails by a margin)
//   pass: both scenes pass on both backends, with the planar reflection drawn (storm.refl, the target's size, over 0)
//         and the camera over the water (storm.cam); and the water is lit (the picture's bottom third over 0.08): the
//         storm sea has no ripple grid (ripple_cells 0), which drew the water black before v0.93 (the grid's size 0 in
//         the program, divided by: NaN)
// CONTROLS, which must fail: the reflection as before v0.93 (CW_TEST_WATER_REFL_HORIZON=0: the read moved over the
// target's horizon into what lies under the mirror plane, and the mirror height jumping with the waves) fails the flash
// rules in both scenes on both backends (storm: dark patches on the far water; calm: the boards' reflections flickering
// as streaks); and the grid's size 0 as before (CW_TEST_WATER_RIPPLE_ZERO=1) draws the water black (under 0.02).
//
//   node tests/water-storm-flash.mjs [--gpus gl,webgpu] [--cart path]   (ROMDEV_URL: another romdev)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'water-storm-flash');
const argv = process.argv.slice(2);
const CART = argv.includes('--cart') ? resolve(argv[argv.indexOf('--cart') + 1]) : null;
const GPUS = (argv.includes('--gpus') ? argv[argv.indexOf('--gpus') + 1] : 'gl,webgpu').split(',');
mkdirSync(OUT, { recursive: true });
process.env.CW_ROMDEV_AGENT = process.env.CW_ROMDEV_AGENT || 'water-storm-flash-gate';
const FROM = 60, FRAMES = 660, CALM_FRAMES = 1260;

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const infra = (what, r) => { console.log(`FAIL water-storm-flash: ${what}: exit ${r.status}: ${(r.stderr || r.stdout || '').slice(-800)}`); process.exit(r.status === 3 ? 3 : 1); };

/** the flash check of frames FROM..FRAMES: { pass, problems, result } (romdev's numbers) */
function flash(gpu, tag, env = {}, frames = FRAMES, maxFlashes = 0) {
  const json = join(OUT, `${gpu}-${tag}.json`);
  rmSync(json, { force: true });
  const args = ['tools/flash-check.mjs', '--host', 'romdev', '--app', 'water_storm', '--gpu', gpu, '--frames', String(frames),
    '--from', String(FROM), ...(maxFlashes ? ['--max-flashes', String(maxFlashes)] : []), '--start-cmds', 'quality high', '--json', json, '--label', `water_storm ${tag} (${gpu})`,
    ...(Object.keys(env).length ? ['--env', JSON.stringify(env)] : []), ...(CART ? ['--cart', CART] : [])];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 900000 });
  console.log((r.stdout || '').trim().split('\n').map((l) => `     ${l}`).join('\n'));
  if (!existsSync(json)) infra(`${gpu} ${tag}: flash-check wrote no result`, r);
  return JSON.parse(readFileSync(json, 'utf8'));
}

/** the run's state at a frame (the reflection target's size, the camera's height over the water) and its picture */
function state(gpu, frames, env = {}, tag = '') {
  const file = join(OUT, `${gpu}-state-${frames}${tag}.json`);
  const shot = join(OUT, `${gpu}-${frames}${tag}.png`);
  const args = ['tools/run-cart.mjs', '--host', 'romdev', '--gpu', gpu, '--app', 'water_storm', '--frames', String(frames),
    '--start-cmds', 'quality high', '--state', file, '--shot', shot, ...(Object.keys(env).length ? ['--env', JSON.stringify(env)] : []),
    ...(CART ? ['--cart', CART] : [])];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 600000 });
  if (r.status !== 0 || !existsSync(file)) infra(`${gpu} state at frame ${frames}`, r);
  return { ...JSON.parse(readFileSync(file, 'utf8')), img: readImage(shot) };
}
/** the mean of the picture's bottom third (the water), 0..1 */
function waterMean(im) {
  let sum = 0, n = 0;
  for (let y = Math.floor(im.h * 2 / 3); y < im.h; y++)
    for (let x = 0; x < im.w; x += 2) { const o = (y * im.w + x) * 4; sum += im.rgba[o] + im.rgba[o + 1] + im.rgba[o + 2]; n += 3; }
  return sum / n / 255;
}

for (const gpu of GPUS) {
  for (const f of [FROM, (FROM + FRAMES) >> 1, FRAMES]) {
    const s = state(gpu, f);
    // the water is lit: this sea has no ripple grid (ripple_cells 0), whose size of 0 once drew it black (NaN)
    const m = waterMean(s.img);
    check(m > 0.08, `${gpu} frame ${f}: the water with no ripple grid is lit (mean ${m.toFixed(3)} of the bottom third)`);
    if (f === FROM) {
      const z = waterMean(state(gpu, f, { CW_TEST_WATER_RIPPLE_ZERO: '1' }, '-ripzero').img);
      check(z < 0.02, `CONTROL ${gpu}: the grid's size 0 as before (CW_TEST_WATER_RIPPLE_ZERO=1) draws the water black (mean ${z.toFixed(3)})`);
    }
    const refl = s['storm.refl'] || [0, 0], cam = s['storm.cam'];
    check(refl[0] > 0 && refl[1] > 0, `${gpu} frame ${f}: the planar reflection is drawn (${refl.join(' x ')})`);
    check(cam > 1, `${gpu} frame ${f}: the camera is over the water (${cam?.toFixed?.(2)} m)`);
  }
  for (const [scene, what] of [['storm', 'the storm sea'], ['calm', 'the calm sea with its yellow boards']]) {
    const env = scene === 'calm' ? { WATER_STORM_SCENE: 'calm' } : {};
    if (scene === 'calm') {
      const s = state(gpu, FROM, env, '-calm');
      check((s['storm.refl'] || [0])[0] > 0 && s['storm.cam'] > 1, `${gpu} calm: the planar reflection is drawn, the camera over the water`);
    }
    // (the calm run: twenty seconds, held to 2 flashes a second, under the rules' 3: the old reflection there reaches 4,
    // the fixed one 1, so the control fails by a margin)
    const [fr, mf] = scene === 'calm' ? [CALM_FRAMES, 2] : [FRAMES, 0];
    const fixed = flash(gpu, `${scene}-fixed`, env, fr, mf);
    check(fixed.ok === true, `${gpu}: ${what}: the reflection passes the flash rules${fixed.problems?.length ? ` (${fixed.problems.join('; ')})` : ''}`);
    const old = flash(gpu, `${scene}-control`, { ...env, CW_TEST_WATER_REFL_HORIZON: '0' }, fr, mf);
    check(old.ok === false && (old.problems || []).length > 0, `CONTROL ${gpu}: ${what}: the reflection as before (CW_TEST_WATER_REFL_HORIZON=0) fails the flash rules (${(old.problems || []).join('; ') || 'it passed'})`);
  }
}
console.log(bad ? `FAIL water-storm-flash: ${bad} check(s)` : 'ok   water-storm-flash');
process.exit(bad ? 1 : 0);
