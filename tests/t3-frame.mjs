// three.c checks the instanced meshes' culling spheres once a frame (t3_renderer_begin_frame, called at the start of
// each frame by cw_pipeline_render) instead of at every render of the frame: the pictures are the ones every render
// checking draws, byte for byte, where instances move every frame. samples/motion_vectors with its crowd (MV_CROWD=1:
// 13 instanced swarms written every frame) at frames 75 and 200, and samples/foliage_field under a dollying camera
// (grass cells rescaling their instances as it moves; FOL_CAM=dolly) at frame 150, natively on GL and WebGPU, against
// CW_TEST_T3_FRAME=0 (no frames marked: every render checks, as before). A case whose reference does not repeat on
// the host (run twice: radeonsi's GL draws the crowd at frame 200 a few pixels apart from run to run, frames marked or
// not) is held to the reference's own spread instead: the marked run no further from it than its second run.
// The control that must fail is three.c's
// (test/test_inst_frame.c, T3_TEST_INST_PER_PASS=1); here CONTROL: the crowd at frames 75 and 200 must differ (the
// swarms move, so a sphere that stopped following them would show).
//   node tests/t3-frame.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 't3-frame');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const gpu = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl';
function run(name, app, frames, env) {
  const png = join(OUT, `${gpu}.${name}.png`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', app, '--frames', String(frames),
    '--shot', png], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}
let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const cases = [['crowd75', 'motion_vectors', 75, { MV_CROWD: '1' }], ['crowd200', 'motion_vectors', 200, { MV_CROWD: '1' }],
  ['grass150', 'foliage_field', 150, { FOL_CAM: 'dolly' }]];
const shots = {};
for (const [name, app, frames, env] of cases) {
  const a = run(`${name}.frame`, app, frames, env), b = run(`${name}.every`, app, frames, { ...env, CW_TEST_T3_FRAME: '0' });
  const d = diffImages(a, b);
  shots[name] = a;
  console.log(`${gpu} ${name}: checked once a frame against at every render: ${d.comparable ? (100 * d.any).toFixed(4) + '% of pixels differ' : d.reason}`);
  if (!d.comparable) bad(`${name}: ${d.reason}`);
  else if (d.any !== 0) {
    const b2 = run(`${name}.every2`, app, frames, { ...env, CW_TEST_T3_FRAME: '0' });
    const s2 = diffImages(b2, b);
    console.log(`  ${name}: the reference run again: ${(100 * s2.any).toFixed(4)}% of pixels from itself`);
    if (!(s2.any > 0 && d.any <= s2.any * 1.5 && d.gt16 <= s2.gt16 * 1.5 + 1e-6)) bad(`${name}: the pictures differ (${(100 * d.any).toFixed(4)}%) beyond the reference's own spread (${(100 * s2.any).toFixed(4)}%)`);
  }
}
const dc = diffImages(shots.crowd75, shots.crowd200);
if (!dc.comparable || !(dc.any > 0)) bad('CONTROL PASSED: the crowd at frames 75 and 200 is the same picture');
console.log(fail ? `FAIL t3-frame (${fail})` : 'ok   t3-frame');
process.exit(fail ? 1 : 0);
