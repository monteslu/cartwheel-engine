// A loading phase's step that keeps the scene's objects across its renders and frees nodes inside it
// (samples/loading_phase LP_RUNGS=1 LP_FREE_IN_STEP=1), as a game's warm-up that draws every graphics preset a few renders
// a frame does: on GL and WebGPU, as a player gets it (the warm-up spread), with the profiler on, natively (what CI runs,
// on Mesa's software renderers) and through romdev (the cart).
//   - every object listed after the step's first render is still in the scene after each later render (lp.stale 0): a
//     Water3D rebuilds its surface at each preset, and made a new mesh object for it, so the game's list held a freed
//     object it then wrote through (Tinsel Tracks, cartwheel-christmas: a memory trap in a cart, under the profiler);
//   - a node freed inside the step's last call, the shader phase following in that frame: the phase ends, the cart runs
//     on to the frame asked for (no trap), the level whole.
// Control: CW_TEST_WATER_NEW_MESH=1 (the water's rebuild makes a new mesh, as before) must leave a listed object stale.
// Run: node tests/loading-free.mjs [--gpu gl|webgpu] [--hosts native,romdev]   (hosts default to both, native alone under
// CW_TEST_GPU=software: CI has no romdev server)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), OUT = join(ROOT, 'out/loading-free');
mkdirSync(OUT, { recursive: true });
const arg = (n) => process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : null;
const gpus = arg('--gpu') ? [arg('--gpu')] : ['gl', 'webgpu'];
const hosts = (arg('--hosts') || (process.env.CW_TEST_GPU === 'software' ? 'native' : 'native,romdev')).split(',');
const N = 12, FRAMES = 300;
function run(host, gpu, tag, extra = {}) {
  const state = join(OUT, `${host}-${gpu}-${tag}.json`);
  const env = { LP_LOAD_AT: '60', LP_LOAD_N: String(N), LP_RUNGS: '1', LP_FREE_IN_STEP: '1', ...extra };
  const r = spawnSync('node', [join(ROOT, 'tools/run-cart.mjs'), '--host', host, '--gpu', gpu, '--app', 'loading_phase', '--frames', String(FRAMES),
    '--warmup-spread', '--start-cmds', '@10 profile on gpu', '--env', JSON.stringify(env), '--state', state, '--shot', state.replace(/json$/, 'png')],
  { encoding: 'utf8', cwd: ROOT, maxBuffer: 1 << 26 });
  if (r.status !== 0) {
    console.error(r.stdout.slice(-600), r.stderr.slice(-600));
    return null;
  }
  return JSON.parse(readFileSync(state, 'utf8'));
}
const desc = s => s ? `${s['lp.rung_renders']} renders in the step, ${s['lp.listed']} objects listed, ${s['lp.stale']} stale, ` +
  `${s['lp.kept_freed']} freed in the step, ${s['lp.done']} phase(s) done, ${s['lp.pieces']}/${N} pieces, frame ${s['cw.frame']}` : 'the run failed (a trap?)';
let fail = 0;
for (const host of hosts) for (const gpu of gpus) {
  if (host !== 'native' && host !== 'romdev') throw new Error(`--hosts: ${host} (native or romdev)`);
  const a = run(host, gpu, 'player'), c = run(host, gpu, 'control', { CW_TEST_WATER_NEW_MESH: '1' });
  const okA = !!a && a['lp.rung_renders'] >= 6 && a['lp.listed'] > 0 && a['lp.stale'] === 0 && a['lp.kept_freed'] === 1 && a['lp.done'] === 1 &&
    a['lp.pieces'] === N && a['cw.frame'] >= FRAMES;
  const okC = !!c && c['lp.stale'] > 0;
  console.log(`${okA ? 'ok  ' : 'FAIL'} loading-free ${host} ${gpu}: ${desc(a)}`);
  console.log(`${okC ? 'ok  ' : 'FAIL'} loading-free ${host} ${gpu} control (CW_TEST_WATER_NEW_MESH=1): ${desc(c)}, a stale object wanted`);
  if (!okA || !okC) fail++;
}
process.exit(fail ? 1 : 0);
