// cw_gpu_read_rt reads a target as it is at the call (cartwheel/gpu.h), the draws recorded into it so far included:
// native gpu_read_now (GL and WebGPU, 20 frames) draws a colour of each frame's own into a 1 x 1 target in a POST pass
// and reads it back at once; every read holds that frame's colour (read.now 20, read.stale 0, read.failed 0). It also
// draws values under 0, fractions and values over 1 into an RGBA16F and an R16F target and reads them back: RGBA8 on
// both APIs, each channel clamped, times 255 and rounded to nearest even (an R16F read's green and blue 0, alpha 255):
// every read holds the expected bytes (read.half_ok and read.r16_ok 20), and the last RGBA16F read is the same on GL
// and WebGPU.
// CONTROLS: CW_TEST_READ_RT_NO_FLUSH=1 (WebGPU: the copy submitted ahead of the pipeline's pending commands, as before
// v0.117.4) must read stale colours; CW_TEST_READ_RT_RAW=1 (a float target read as before v0.117.4: WebGPU copied the
// first 4 bytes of a texel, GL asked a float target for RGBA8 bytes) must miss the expected bytes on each API.
//   node tests/gpu-read-now.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox();
await takeSuiteLock('gpu-read-now.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'gpu-read-now');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));
const FRAMES = 20;

function run(gpu, tag, extra = {}) {
  const exe = join(PROJ, 'build/native/samples/gpu_read_now');
  if (!existsSync(exe)) throw new Error('no native build of gpu_read_now (scripts/build.sh)');
  const dump = join(OUT, `${gpu}-${tag}.json`);
  const env = { ...process.env, CW_GPU: gpu, CW_FRAMES: String(FRAMES), CW_DEBUG_DUMP: dump, SDL_AUDIODRIVER: 'dummy', CW_ASSETS: exe + '.assets',
    ...(gpu === 'webgpu' ? wgpuPin().env : {}), ...extra };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`gpu_read_now ${gpu} ${tag} exited ${code}: ${err.slice(-800)}`));
      res(JSON.parse(readFileSync(dump, 'utf8')));
    });
  });
}

let fail = 0;
const lastHalf = {};
for (const gpu of GPUS) {
  const st = await run(gpu, 'now');
  lastHalf[gpu] = st['read.half_last'];
  const problems = [];
  if (!(st['read.now'] === FRAMES && st['read.stale'] === 0 && st['read.failed'] === 0))
    problems.push(`reads of this frame's colour ${st['read.now']} of ${FRAMES}, stale ${st['read.stale']}, failed ${st['read.failed']} (last ${st['read.last']})`);
  if (!(st['read.half_ok'] === FRAMES && st['read.r16_ok'] === FRAMES))
    problems.push(`float targets: RGBA16F reads with the expected bytes ${st['read.half_ok']} of ${FRAMES}, R16F ${st['read.r16_ok']} of ${FRAMES}`);
  const raw = await run(gpu, 'control-raw', { CW_TEST_READ_RT_RAW: '1' });
  if (!(raw['read.half_bad'] > 0 && raw['read.r16_bad'] > 0))
    problems.push(`CONTROL PASSED: read raw (CW_TEST_READ_RT_RAW=1) the float targets still held the expected bytes (RGBA16F wrong ${raw['read.half_bad']}, R16F wrong ${raw['read.r16_bad']}), the check sees nothing`);
  let control = ` (control raw: ${raw['read.half_bad']} RGBA16F and ${raw['read.r16_bad']} R16F reads wrong)`;
  if (gpu === 'webgpu') {
    const c = await run(gpu, 'control-no-flush', { CW_TEST_READ_RT_NO_FLUSH: '1' });
    if (!(c['read.stale'] > 0)) problems.push(`CONTROL PASSED: without the flush (CW_TEST_READ_RT_NO_FLUSH=1) ${c['read.stale']} reads were stale, the check sees nothing`);
    control += ` (control no flush: ${c['read.stale']} of ${FRAMES} stale)`;
  }
  if (problems.length) {
    fail++;
    console.log(`FAIL gpu-read-now ${gpu}\n  ${problems.join('\n  ')}`);
  } else console.log(`ok   gpu-read-now ${gpu}: ${st['read.now']} of ${FRAMES} reads held their frame's colour, every float target read the expected bytes${control}`);
}
if (lastHalf.gl !== undefined && lastHalf.webgpu !== undefined) {
  if (lastHalf.gl !== lastHalf.webgpu) {
    fail++;
    console.log(`FAIL gpu-read-now: the last RGBA16F read differs between GL (${lastHalf.gl}) and WebGPU (${lastHalf.webgpu})`);
  } else console.log(`ok   gpu-read-now: the last RGBA16F read is the same on GL and WebGPU (${(lastHalf.gl >>> 0).toString(16)})`);
}
process.exit(fail ? 1 : 0);
