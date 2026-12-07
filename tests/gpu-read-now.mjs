// cw_gpu_read_rt reads a target as it is at the call (cartwheel/gpu.h), the draws recorded into it so far included:
// native gpu_read_now (GL and WebGPU, 20 frames) draws a colour of each frame's own into a 1 x 1 target in a POST pass
// and reads it back at once; every read holds that frame's colour (read.now 20, read.stale 0, read.failed 0).
// CONTROL: CW_TEST_READ_RT_NO_FLUSH=1 (WebGPU: the copy submitted ahead of the pipeline's pending commands, as before
// v0.117.4) must read stale colours.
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
for (const gpu of GPUS) {
  const st = await run(gpu, 'now');
  const problems = [];
  if (!(st['read.now'] === FRAMES && st['read.stale'] === 0 && st['read.failed'] === 0))
    problems.push(`reads of this frame's colour ${st['read.now']} of ${FRAMES}, stale ${st['read.stale']}, failed ${st['read.failed']} (last ${st['read.last']})`);
  let control = '';
  if (gpu === 'webgpu') {
    const c = await run(gpu, 'control-no-flush', { CW_TEST_READ_RT_NO_FLUSH: '1' });
    if (!(c['read.stale'] > 0)) problems.push(`CONTROL PASSED: without the flush (CW_TEST_READ_RT_NO_FLUSH=1) ${c['read.stale']} reads were stale, the check sees nothing`);
    control = ` (control: ${c['read.stale']} of ${FRAMES} stale)`;
  }
  if (problems.length) {
    fail++;
    console.log(`FAIL gpu-read-now ${gpu}\n  ${problems.join('\n  ')}`);
  } else console.log(`ok   gpu-read-now ${gpu}: ${st['read.now']} of ${FRAMES} reads held their frame's colour${control}`);
}
process.exit(fail ? 1 : 0);
