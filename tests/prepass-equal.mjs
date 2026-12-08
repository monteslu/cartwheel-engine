// The colour draws over a depth prepass whose programs discard are tested depth EQUAL (three.c 0.187.60, T3_PREPASS_EQUAL):
// an alpha-tested card the prepass drew with its own colour program keeps exactly the fragments the prepass kept, and
// its cut-out parts fail the depth test before the fragment program runs. samples/foliage_field's crossed alpha-tested
// leaf cards (FOL_SCENE=cards) with the depth prepass on (pipeline_test prepass 1, a pass of its own), single sampled and
// with 4x MSAA (FOL_MSAA=4: the cards' alpha to coverage), native GL and WebGPU, frame 30:
//   - the picture byte for byte that of the draws as before (T3_TEST_PREPASS_EQUAL=0);
//   - render.prepass_equal (the scene render's draws tested EQUAL) above 0, and 0 as before;
//   - CONTROL: T3_TEST_PREPASS_EQUAL=2 (the discards and alpha to coverage dropped, the depth test kept: the cut-out parts
//     drawn) must change the picture.
//   node tests/prepass-equal.mjs [--gpus gl,webgpu]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'prepass-equal');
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
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'foliage_field', '--frames', '30',
    '--start-cmds', '@2 pipeline_test prepass 1', '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, FOL_SCENE: 'cards', ...env } });
  if (r.status !== 0) throw new Error(`${gpu} ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  if (!existsSync(st)) throw new Error(`${gpu} ${name}: no state written`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { png: readFileSync(png), equal: s['render.prepass_equal'] };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
for (const gpu of GPUS)
  for (const [mode, env] of [['1x', {}], ['msaa4', { FOL_MSAA: '4' }]]) {
    const now = run(gpu, mode, env);
    const before = run(gpu, `${mode}-off`, { ...env, T3_TEST_PREPASS_EQUAL: '0' });
    console.log(`${gpu} ${mode}: ${now.equal} draws tested EQUAL (${before.equal} as before); the picture ${now.png.equals(before.png) ? 'equal to' : 'unlike'} the draws' as before`);
    if (!now.png.equals(before.png)) bad(`${gpu} ${mode}: the picture differs from the draws as before`);
    if (!(now.equal > 0)) bad(`${gpu} ${mode}: render.prepass_equal ${now.equal}: no draw tested EQUAL`);
    if (before.equal !== 0) bad(`${gpu} ${mode}: render.prepass_equal ${before.equal} with T3_TEST_PREPASS_EQUAL=0, 0 expected`);
    const ctl = run(gpu, `${mode}-ctl`, { ...env, T3_TEST_PREPASS_EQUAL: '2' });
    if (ctl.png.equals(before.png)) bad(`CONTROL PASSED: ${gpu} ${mode} with the discards dropped draws the same picture`);
  }
console.log(fail ? `FAIL prepass-equal (${fail})` : 'ok   prepass-equal');
process.exit(fail ? 1 : 0);
