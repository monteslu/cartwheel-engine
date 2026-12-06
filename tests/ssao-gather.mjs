// The SSAO composite's 4x4 depth-aware filter read with gathers on WebGPU (8 textureGather for its 16 texels, where the
// view has the whole AO target) draws the picture of the 16 samples byte for byte: post_stack's SSAO segment (frame
// 60) and split_array's one-pass split screen (each view a part of the target: the samples keep the clamp), native
// WebGPU, default against CW_TEST_AO_GATHER=0. GL draws the samples always (no gathers in GLSL ES 3.0). Both read exact
// texels (the samples with textureLoad since v0.104.1: a linear sample at a texel's centre put up to 1/255 of a
// neighbour in on lavapipe, CI's WebGPU), so this holds on software rendering as on a GPU.
// CONTROL: CW_TEST_AO_GATHER=2 (each block's rows read the wrong way round) must change post_stack's picture, so the
// default really reads the gathers.
//
//   node tests/ssao-gather.mjs
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('ssao-gather.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'ssao-gather');
mkdirSync(OUT, { recursive: true });

function run(app, frames, tag, extra) {
  let exe = join(PROJ, 'build/native/samples', app);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${app}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${app} (scripts/build.sh)`);
  const shot = join(OUT, `${app}-${tag}.png`);
  const env = { ...process.env, CW_GPU: 'webgpu', CW_FRAMES: String(frames), CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy',
    CW_ASSETS: exe + '.assets', ...wgpuPin().env, ...extra };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.stdout.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${app} ${tag} exited ${code}: ${err.slice(-800)}`));
      // a pass whose program failed to build draws nothing of its own: every run would match
      const bad = err.split('\n').filter((l) => /\[error\]/.test(l));
      if (bad.length) return rej(new Error(`${app} ${tag}: ${bad.slice(0, 4).join(' | ')}`));
      res(readImage(shot));
    });
  });
}

const problems = [], notes = [];
for (const [app, frames, control, env] of [['post_stack', 60, true, {}], ['split_array', 60, false, { CW_TEST_VIEWS_ARRAY: '1' }]]) {
  const def = await run(app, frames, 'gather', env);
  const ref = await run(app, frames, 'samples', { ...env, CW_TEST_AO_GATHER: '0' });
  const d = diffImages(ref, def);
  if (!d.comparable || d.max !== 0) problems.push(`${app}: gathers against samples: max ${d.max}, ${(d.gt2 * 100).toFixed(3)}% over 2/255 (want byte for byte)`);
  else notes.push(`${app} byte for byte`);
  if (control) {
    const bad = await run(app, frames, 'control', { ...env, CW_TEST_AO_GATHER: '2' });
    const c = diffImages(ref, bad);
    if (!(c.max > 0)) problems.push(`CONTROL PASSED: ${app} with the gathers' rows swapped draws the samples' picture (max ${c.max})`);
    else notes.push(`control (rows swapped) differs (max ${c.max}, ${(c.gt2 * 100).toFixed(2)}% over 2/255)`);
  }
}
if (problems.length) {
  console.log(`FAIL ssao-gather\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`ok   ssao-gather: ${notes.join('; ')}`);
