// The velocity pass's camera motion written by the linear depth copy (pipeline_post.c cw__velocity_fused_copy, WebGPU): the
// copy's second attachment, the full-screen program's arithmetic on the same linear depth at the same pixel and uv, so
// the velocity target holds the same bits and the velocity pass draws only the meshes that moved. The pictures must be
// the separate pass's to the bit: post_stack, physical_materials, showcase and motion_vectors (movers drawn over it),
// native WebGPU, default against CW_TEST_VEL_COPY=0 (the reference, run twice: two runs must agree).
// CONTROL: CW_TEST_VEL_COPY=2 (written as if the last frame's view sat a hundredth of the frame aside) must differ from the reference in every app.
//
//   node tests/velocity-copy.mjs [--gpus webgpu] [--apps post_stack:318,physical_materials:90,showcase:240,motion_vectors:75]
// (WebGPU only: GL draws the camera motion in the velocity pass, so --gpus gl has nothing to compare and says so)
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox();
await takeSuiteLock('velocity-copy.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'velocity-copy');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const GPUS = (argv.includes('--gpus') ? argv[argv.indexOf('--gpus') + 1] : 'webgpu').split(',');
if (!GPUS.includes('webgpu')) {
  console.log('ok   velocity-copy: nothing on GL (the fusion is WebGPU only)');
  process.exit(0);
}
const APPS = (argv.includes('--apps') ? argv[argv.indexOf('--apps') + 1] : 'post_stack:318,physical_materials:90,showcase:240,motion_vectors:75')
  .split(',').map((s) => s.split(':')).map(([a, f]) => [a, +f]);

function run(app, frame, tag, extra) {
  let exe = join(PROJ, 'build/native/samples', app);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${app}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${app} (scripts/build.sh)`);
  const shot = join(OUT, `${app}-${tag}.png`);
  const env = { ...process.env, CW_GPU: 'webgpu', CW_FRAMES: String(frame), CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy',
    CW_ASSETS: exe + '.assets', ...wgpuPin().env, ...extra };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.stdout.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${app} ${tag} exited ${code}: ${err.slice(-800)}`));
      const bad = err.split('\n').filter((l) => /\[error\]/.test(l));
      if (bad.length) return rej(new Error(`${app} ${tag}: ${bad.slice(0, 4).join(' | ')}`));
      res(readImage(shot));
    });
  });
}

const fmt = (d) => `${(d.any * 100).toFixed(4)}% of pixels differ, max ${d.max}`;
const problems = [], notes = [];
for (const [app, frame] of APPS) {
  const ref = await run(app, frame, 'reference', { CW_TEST_VEL_COPY: '0' });
  const ref2 = await run(app, frame, 'reference2', { CW_TEST_VEL_COPY: '0' });
  const d0 = diffImages(ref, ref2);
  if (!d0.comparable || d0.max) { problems.push(`${app}: two reference runs differ (${fmt(d0)}): nothing can be judged`); continue; }
  const cs = await run(app, frame, 'fused', {});
  const d = diffImages(ref, cs);
  if (!d.comparable || d.max) problems.push(`${app}: the camera motion from the depth copy against the velocity pass's: ${fmt(d)} (want none)`);
  else notes.push(`${app} identical`);
  const c = diffImages(ref, await run(app, frame, 'control', { CW_TEST_VEL_COPY: '2' }));
  if (c.comparable && !c.max) problems.push(`CONTROL PASSED: ${app} with the camera motion off by a hundredth of the frame is the same picture`);
  else notes.push(`${app} control differs (${fmt(c)})`);
}
if (problems.length) {
  console.log(`FAIL velocity-copy\n  ${problems.join('\n  ')}\n  (${notes.join('; ')})`);
  process.exit(1);
}
console.log(`ok   velocity-copy: ${notes.join('; ')}`);
