// The colour draws over a depth prepass write no depth for the meshes the prepass drew (three.c 0.187.42,
// t3_renderer_set_prepass_loaded and the prepass inside the colour render): the depth there is the prepass's to the bit,
// so the picture is the one with every colour draw writing depth (T3_TEST_PREPASS_DEPTH_WRITE=1, the way before), and
// an alpha-tested draw can be depth tested before its fragment program runs. samples/prepass_layers at frame 60, native
// GL and WebGPU, in two modes: the whole scene's prepass in a pass of its own (PL_MODE=full, CW_TEST_PREPASS_SEPARATE=1:
// the scene pass loads its depth) and layer 2's prepass inside the scene pass (PL_MODE=layers, the default), where the
// floor and the ball are off the prepass and write their own depth:
//   - the picture, and the depth buffer on screen (PL_VIEW=depth: PostProcess debug_view DEPTH), equal byte for byte to
//     the depth-writing run's;
//   - render.prepass_loaded (the scene render's draws with no depth written) above 0, and 0 in the depth-writing run;
//   - CONTROL: T3_TEST_PREPASS_LOADED_ALL=1 (no opaque colour draw writes depth, the floor's and the ball's too) must
//     change the layers mode's depth buffer.
//   node tests/prepass-loaded.mjs [--gpus gl,webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'prepass-loaded');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));

function run(gpu, name, env) {
  const png = join(OUT, `${gpu}-${name}.png`), st = join(OUT, `${gpu}-${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'prepass_layers', '--frames', '60',
    '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${gpu} ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { png: readFileSync(png), loaded: s['render.prepass_loaded'] };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
for (const gpu of GPUS)
  for (const [mode, env] of [['full', { PL_MODE: 'full', CW_TEST_PREPASS_SEPARATE: '1' }], ['layers', { PL_MODE: 'layers' }]]) {
    const now = run(gpu, mode, env);
    const before = run(gpu, `${mode}-write`, { ...env, T3_TEST_PREPASS_DEPTH_WRITE: '1' });
    console.log(`${gpu} ${mode}: ${now.loaded} draws with no depth written (${before.loaded} writing depth); the picture ${now.png.equals(before.png) ? 'equal to' : 'unlike'} the depth-writing run's`);
    if (!now.png.equals(before.png)) bad(`${gpu} ${mode}: the picture differs from every colour draw writing depth`);
    if (!(now.loaded > 0)) bad(`${gpu} ${mode}: render.prepass_loaded ${now.loaded}: no colour draw over the prepass left its depth unwritten`);
    if (before.loaded !== 0) bad(`${gpu} ${mode}: render.prepass_loaded ${before.loaded} with T3_TEST_PREPASS_DEPTH_WRITE=1, 0 expected`);
    const dv = { ...env, PL_VIEW: 'depth' };
    const depth = run(gpu, `${mode}-depth`, dv), depthBefore = run(gpu, `${mode}-depth-write`, { ...dv, T3_TEST_PREPASS_DEPTH_WRITE: '1' });
    if (!depth.png.equals(depthBefore.png)) bad(`${gpu} ${mode}: the depth buffer differs from every colour draw writing depth`);
    if (mode === 'layers') {
      const ctl = run(gpu, 'layers-depth-all', { ...dv, T3_TEST_PREPASS_LOADED_ALL: '1' });
      if (ctl.png.equals(depth.png)) bad(`CONTROL PASSED: ${gpu} layers with no opaque colour draw writing depth has the same depth buffer`);
    }
  }
console.log(fail ? `FAIL prepass-loaded (${fail})` : 'ok   prepass-loaded');
process.exit(fail ? 1 : 0);
