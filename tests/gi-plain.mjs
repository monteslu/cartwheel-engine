// The gi part composes with the Very Low lighting model (the "plain" shading part, src/render/extensions/plain.mjs):
// gi_room at Very Low (CW_QUALITY=verylow: no clustered lights or sun cascades on its materials, so their extension is
// xplain alone) with its two reflection probes, natively:
//   - its Standard materials carry gi (gi.materials > 0, a probe bound) and the log has no "gi: material ... does not
//     compose" error (the engine's lighting parts are one list, src/render/shading.c ENGINE_PARTS, that
//     src/gi/reflection_probe.c and src/fx/decals.c both read);
//   - CONTROL: plain left out of that list (CW_TEST_GI_PLAIN_ALONE=1, as before v0.99.1) must fail both: no material
//     carries gi and the log names the error;
//   - the probes' light shows: the control's picture differs from the fix's in at least 1% of pixels.
//   node tests/gi-plain.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gi-plain');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const gpu = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl';
const ERR = /gi: material.*does not compose/;

function run(name, env = {}) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`), log = join(OUT, `${gpu}.${name}.log`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames', '30',
    '--shot', png, '--state', st, '--log', log], { encoding: 'utf8', env: { ...process.env, CW_QUALITY: 'verylow', ...env } });
  if (r.status !== 0) throw new Error(`gi_room ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), materials: s['gi.materials'], bound: s['gi.bound'], errors: readFileSync(log, 'utf8').split('\n').filter((l) => ERR.test(l)).length };
}
function differing(a, b) {
  if (a.w !== b.w || a.h !== b.h) return Infinity;
  let n = 0;
  for (let i = 0; i < a.rgba.length; i += 4)
    if (Math.abs(a.rgba[i] - b.rgba[i]) > 2 || Math.abs(a.rgba[i + 1] - b.rgba[i + 1]) > 2 || Math.abs(a.rgba[i + 2] - b.rgba[i + 2]) > 2) n++;
  return n / (a.w * a.h);
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const fix = run('fix'), ctl = run('alone', { CW_TEST_GI_PLAIN_ALONE: '1' });
const d = differing(fix.img, ctl.img);
console.log(`${gpu} gi_room Very Low: ${fix.materials} material(s) carry gi, ${fix.bound} probe(s) bound, ${fix.errors} gi error line(s); ` +
  `control (plain alone): ${ctl.materials} material(s), ${ctl.errors} error line(s); pictures differ in ${(d * 100).toFixed(2)}% of pixels`);
if (!(fix.materials > 0)) bad(`no material carries gi at Very Low (gi.materials ${fix.materials})`);
if (!(fix.bound > 0)) bad(`no probe bound at Very Low (gi.bound ${fix.bound})`);
if (fix.errors) bad(`${fix.errors} "gi: material ... does not compose" error line(s) at Very Low`);
if (ctl.materials > 0 || !ctl.errors) bad(`CONTROL PASSED: plain left out of the lighting parts still gave ${ctl.materials} material(s) gi with ${ctl.errors} error line(s)`);
if (!(d >= 0.01)) bad(`the probes' light does not show: the control's picture differs in ${(d * 100).toFixed(2)}% of pixels (want 1% or more)`);
console.log(fail ? `FAIL gi-plain (${fail})` : 'ok   gi-plain');
process.exit(fail ? 1 : 0);
