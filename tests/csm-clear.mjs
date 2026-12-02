// The sun's cascades on WebGPU, every cascade redrawn in a frame: one pass clears the whole atlas (a clear load)
// instead of a depth-writing draw over each cascade's quarter. street_sun from above (NS_TOPCAM, four cascades),
// native WebGPU: the picture must be the one the per-quarter clears draw (CW_TEST_CSM_RECT_CLEAR=1), at most 0.01%
// of pixels off by more than 16 levels. Control: CW_TEST_CSM_CLEAR_NEAR=1 (the whole-atlas clear writes the near
// depth, so no caster passes the depth test and the sunlight is lost) must FAIL the same comparison, which also
// shows the whole-atlas clear is the one that ran.
//
//   node tests/csm-clear.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
await takeSuiteLock('csm-clear');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate');
mkdirSync(OUT, { recursive: true });
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} csm-clear: ${msg}`); if (!ok) fail++; };

function run(tag, env) {
  const shot = join(OUT, `csm-clear.${tag}.png`), state = join(OUT, `csm-clear.${tag}.json`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', 'webgpu', '--app', 'street_sun',
    '--frames', '30', '--shot', shot, '--state', state], { env: { ...process.env, NS_TOPCAM: '1', ...env }, encoding: 'utf8', timeout: 300000 });
  if (r.status !== 0) throw new Error(`${tag}: run-cart failed\n${(r.stdout + r.stderr).slice(-2000)}`);
  return { img: readImage(shot), st: JSON.parse(readFileSync(state, 'utf8')) };
}
const same = (d) => d.comparable && d.gt16 <= 0.0001;

const now = run('atlas', {}), before = run('quarters', { CW_TEST_CSM_RECT_CLEAR: '1' }), ctl = run('near', { CW_TEST_CSM_CLEAR_NEAR: '1' });
for (const [t, r] of [['atlas', now], ['quarters', before], ['near', ctl]]) {
  say(r.st['ns.cascades'] === 4, `${t}: the sun has ${r.st['ns.cascades']} cascades (4)`);
  say(r.st['cw.three.missing'] === 0 && r.st['cw.gpu.errors'] === 0, `${t}: no missing program state (${r.st['cw.three.missing']}) or GPU error (${r.st['cw.gpu.errors']})`);
}
const d = diffImages(now.img, before.img);
say(same(d), `one clear of the atlas vs a clear draw per quarter: ${(d.gt16 * 100).toFixed(4)}% of pixels off by more than 16 levels`);
const dc = diffImages(now.img, ctl.img);
say(!same(dc), `control (the atlas cleared to the near depth) must differ: ${(dc.gt16 * 100).toFixed(2)}%${same(dc) ? ' CONTROL PASSED' : ''}`);
process.exit(fail ? 1 : 0);
