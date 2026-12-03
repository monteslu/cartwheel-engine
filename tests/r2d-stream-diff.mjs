// WebGPU 2D: a pass's vertex and index streams go up as the words that changed since the last write (src/render2d/
// wgpu.c write_changed), not whole. samples/motion_demo natively on WebGPU, 90 frames (its 2D moves every frame):
//   - the picture is the one every byte written each time draws (CW_TEST_R2D_STREAM_DIFF=0), byte for byte;
//   - CONTROL: the changed span written short by half (CW_TEST_R2D_STREAM_DIFF=2) must change the picture.
//   node tests/r2d-stream-diff.mjs [--gpu webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'r2d-stream-diff');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
if (argv.includes('--gpu') && argv[argv.indexOf('--gpu') + 1] !== 'webgpu') {
  console.log('ok   r2d-stream-diff (WebGPU only: GL streams its 2D through its own buffers)');
  process.exit(0);
}
function run(name, mode) {
  const png = join(OUT, `${name}.png`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', 'webgpu', '--app', 'motion_demo', '--frames', '90',
    '--shot', png], { encoding: 'utf8', env: { ...process.env, CW_TEST_R2D_STREAM_DIFF: mode } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}
const whole = run('whole', '0'), changed = run('changed', '1'), short = run('short', '2');
const d = diffImages(whole, changed), dc = diffImages(whole, short);
console.log(`webgpu motion_demo: changed words only against every byte: ${(100 * d.any).toFixed(4)}% of pixels differ (max ${d.max}); ` +
  `control (the span written short): ${(100 * dc.any).toFixed(4)}%`);
let fail = 0;
if (!d.comparable || d.any !== 0) { console.log('  FAIL writing the changed words alone changes the picture'); fail++; }
if (!dc.comparable || !(dc.any > 0)) { console.log('  FAIL CONTROL PASSED: the span written short changes nothing'); fail++; }
console.log(fail ? `FAIL r2d-stream-diff (${fail})` : 'ok   r2d-stream-diff');
process.exit(fail ? 1 : 0);
