// WebGPU 2D: the changed span of a big moving stream goes up in pieces (src/render2d/wgpu.c write_changed, WRITE_PIECE):
// samples/r2d_bench (sprite and particle streams of several MB, rewritten every frame) on romdev's WebGPU host, 60 frames:
//   - the run ends normally (one write of the whole changed span aborted inside Dawn on the first frames, killing the host);
//   - its picture is the one every byte written each time draws (CW_TEST_R2D_STREAM_DIFF=0), byte for byte;
//   - CONTROL: the changed span in one write (CW_TEST_R2D_STREAM_DIFF=3, the write of v0.99.3 to v0.102.1) must lose the run.
//   node tests/r2d-stream-pieces.mjs [--gpu webgpu]   (ROMDEV_URL: the romdev server)
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'r2d-stream-pieces');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
if (argv.includes('--gpu') && argv[argv.indexOf('--gpu') + 1] !== 'webgpu') {
  console.log('ok   r2d-stream-pieces (WebGPU only: GL streams its 2D through its own buffers)');
  process.exit(0);
}
function run(name, mode) {
  const png = join(OUT, `${name}.png`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'romdev', '--gpu', 'webgpu', '--app', 'r2d_bench', '--frames', '60',
    '--shot', png, '--env', JSON.stringify({ CW_TEST_R2D_STREAM_DIFF: mode })], { encoding: 'utf8' });
  const why = ((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-2).join(' | ').slice(0, 400);
  return { ok: r.status === 0, why, img: r.status === 0 ? readImage(png) : null };
}
let fail = 0;
const check = (ok, msg) => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
const whole = run('whole', '0'), pieces = run('pieces', '1'), one = run('one-write', '3');
check(whole.ok, `every byte written each time: the run ends normally ${whole.ok ? '' : whole.why}`);
check(pieces.ok, `the changed span in pieces: the run ends normally ${pieces.ok ? '' : pieces.why}`);
if (whole.img && pieces.img) {
  const d = diffImages(whole.img, pieces.img);
  check(d.comparable && d.any === 0, `the changed span in pieces draws the picture of every byte written (${(100 * d.any).toFixed(4)}% of pixels differ)`);
}
check(!one.ok, `CONTROL: the changed span in one write loses the run (${one.ok ? 'it ended normally' : one.why})`);
console.log(fail ? `FAIL r2d-stream-pieces (${fail})` : 'ok   r2d-stream-pieces');
process.exit(fail ? 1 : 0);
