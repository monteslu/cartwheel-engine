// TAA reads the taps that sit at texel centres (the pixel's own colour, its 3x3 neighbourhood, the nearest depth of the
// 3x3 and the velocity there) as texel loads instead of linear samples: the same texels, so the same picture, at a lower
// cost (a linear sample of a 64-bit colour texel is a filtered read). post_stack's full segment (MSAA, TAA with SSAO fused
// in, bloom, grade, lens; frames 318 and 330, the camera moving) natively on GL and WebGPU, default against
// CW_TEST_TAA_TAPS=filtered (the linear samples at v_uv + offset, as before): byte for byte on a GPU. On the software
// rasterizers (CW_TEST_GPU=software: llvmpipe, lavapipe) a linear sample at a texel's centre is not exact (their filter
// weights put a little of a neighbour in, as the SSAO composite's samples did: v0.104.1), so there the reference itself is
// off by a little: at most 4/255 and 0.01% of the pixels over 2/255.
// CONTROL: CW_TEST_TAA_TAPS=shift (the loads a pixel to the right) must change the picture on each backend, so the
// default really reads the loads and the comparison can see a tap that moved.
//
//   node tests/taa-taps.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin, softwareGpu } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('taa-taps.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'taa-taps');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const GPUS = (argv.includes('--gpus') ? argv[argv.indexOf('--gpus') + 1] : 'gl,webgpu').split(',');
const APP = 'post_stack', FRAMES = [318, 330];

function run(gpu, frame, tag, extra) {
  let exe = join(PROJ, 'build/native/samples', APP);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${APP}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${APP} (scripts/build.sh)`);
  const shot = join(OUT, `${gpu}-${frame}-${tag}.png`);
  const env = { ...process.env, CW_GPU: gpu, CW_FRAMES: String(frame), CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy',
    CW_ASSETS: exe + '.assets', ...(gpu === 'webgpu' ? wgpuPin().env : {}), ...extra };
  // Keep radeonsi on one shader variant throughout this exact pixel comparison.
  if (gpu === 'gl') env.AMD_DEBUG = [env.AMD_DEBUG, 'nooptvariant'].filter(Boolean).join(',');
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.stdout.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${APP} ${gpu} ${tag} exited ${code}: ${err.slice(-800)}`));
      // a pass whose program failed to build draws nothing of its own (and a test program whose text was not found
      // logs an error): every run would match
      const bad = err.split('\n').filter((l) => /\[error\]/.test(l));
      if (bad.length) return rej(new Error(`${APP} ${gpu} ${tag}: ${bad.slice(0, 4).join(' | ')}`));
      res(readImage(shot));
    });
  });
}

const fmt = (d) => `max ${d.max}, ${(d.gt2 * 100).toFixed(3)}% over 2/255`;
const problems = [], notes = [];
for (const gpu of GPUS) {
  for (const frame of FRAMES) {
    const ref = await run(gpu, frame, 'filtered', { CW_TEST_TAA_TAPS: 'filtered' });
    const def = await run(gpu, frame, 'loads', {});
    const d = diffImages(ref, def);
    const sw = softwareGpu();
    if (!d.comparable || (sw ? d.max > 4 || d.gt2 > 0.0001 : d.max !== 0))
      problems.push(`${gpu} frame ${frame}: loads against linear samples: ${fmt(d)} (want ${sw ? 'at most 4/255, 0.01% over 2/255 on a software rasterizer' : 'byte for byte'})`);
    else notes.push(`${gpu} ${frame} ${d.max ? fmt(d) + ' (software rasterizer)' : 'byte for byte'}`);
    if (frame !== FRAMES[0]) continue;
    const bad = await run(gpu, frame, 'shift', { CW_TEST_TAA_TAPS: 'shift' });
    const c = diffImages(ref, bad);
    if (!(c.max > 0)) problems.push(`CONTROL PASSED: ${gpu} with the loads a pixel off draws the samples' picture`);
    else notes.push(`${gpu} control (a pixel off) differs: ${fmt(c)}`);
  }
}
if (problems.length) {
  console.log(`FAIL taa-taps\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`ok   taa-taps: ${notes.join('; ')}`);
