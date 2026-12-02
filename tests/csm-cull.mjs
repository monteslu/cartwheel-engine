// Registered in tests/gates.json once the engine pins a three.c release with t3_external_target.cull_projection
// (three.c main 1eaec9e); before that the casters are culled by the whole square and the box checks fail.
// The sun's cascades draw only the casters whose shadow can fall where the cascade is read: each cascade's casters
// are culled by the light-space box of the view between the nearest and farthest depths the csm part samples it at
// (r187's fade margin included), grown by the normal bias and the filter's reach, instead of by the cascade's whole
// square (t3_external_target.cull_projection). toon_shading (spheres, trees and a ground under a three-cascade
// sun, frames 60 and 120), GL and WebGPU: the picture must be the one the whole-square culling draws
// (CW_TEST_CSM_CULL_SQUARE=1), at most 0.01% of pixels off by more than 16 levels. Control: the box moved aside by
// its own width (CW_TEST_CSM_CULL_SHIFT=1) draws fewer casters, leaves out the ones the cascades are read for, and
// must FAIL the comparison.
//
//   node tests/csm-cull.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
await takeSuiteLock('csm-cull');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate');
mkdirSync(OUT, { recursive: true });
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} csm-cull: ${msg}`); if (!ok) fail++; };

function run(gpu, view, tag, env) {
  const shot = join(OUT, `csm-cull.${gpu}.${view}.${tag}.png`), state = join(OUT, `csm-cull.${gpu}.${view}.${tag}.json`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'toon_shading',
    '--frames', String(view), '--shot', shot, '--state', state], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 300000 });
  if (r.status !== 0) throw new Error(`${tag}: run-cart failed\n${(r.stdout + r.stderr).slice(-2000)}`);
  return { img: readImage(shot), st: JSON.parse(readFileSync(state, 'utf8')) };
}
const same = (d) => d.comparable && d.gt16 <= 0.0001;

for (const gpu of ['gl', 'webgpu'])
  for (const view of [60, 120]) {
    const now = run(gpu, view, 'box', {}), before = run(gpu, view, 'square', { CW_TEST_CSM_CULL_SQUARE: '1' });
    const ctl = run(gpu, view, 'shift', { CW_TEST_CSM_CULL_SHIFT: '1' });
    for (const [t, r] of [['box', now], ['square', before], ['shift', ctl]])
      say(r.st['cw.three.missing'] === 0 && r.st['cw.gpu.errors'] === 0,
        `${gpu} frame ${view} ${t}: missing program states ${r.st['cw.three.missing']}, GPU errors ${r.st['cw.gpu.errors']}`);
    say(now.st['cw.csm.box_culled'] > 0 && !before.st['cw.csm.box_culled'], `${gpu} ${view}: the last cascades drawn were culled to their read box (${now.st['cw.csm.box_culled']}), the square run's not (${before.st['cw.csm.box_culled']})`);
    const d = diffImages(now.img, before.img);
    say(same(d), `${gpu} ${view}: casters culled by the read box vs the whole square: ${(d.gt16 * 100).toFixed(4)}% of pixels off by more than 16 levels`);
    say(ctl.st['cw.csm.caster_draws'] < now.st['cw.csm.caster_draws'], `${gpu} frame ${view}: the moved box leaves casters out (${ctl.st['cw.csm.caster_draws']} caster draws against ${now.st['cw.csm.caster_draws']})`);
    const dc = diffImages(now.img, ctl.img);
    say(!same(dc), `${gpu} ${view}: control (the box moved aside) must differ: ${(dc.gt16 * 100).toFixed(3)}%${same(dc) ? ' CONTROL PASSED' : ''}`);
  }
process.exit(fail ? 1 : 0);
