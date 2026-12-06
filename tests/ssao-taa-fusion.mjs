// SSAO's occlusion applied inside the TAA pass (pipeline.c plan_fusion, fuse_ao_taa): the SSAO pass draws its
// half-size occlusion and leaves the colour as it was; TAA filters the occlusion at its pixel as the composite did and
// scales every colour it reads by that factor. The pixel itself is darkened exactly as the composite darkens it; the
// neighbours that bound the history take the pixel's factor, not their own, which moves the bound a little where the
// occlusion changes from one pixel to the next (a thin object's edge). The picture must look the one the separate
// composite draws: post_stack's full segment (MSAA, TAA, SSAO, bloom, grade, lens; frame 318), native GL and WebGPU,
// default against CW_TEST_AO_TAA=0 (the composite as before): at most 0.5% of pixels over 2/255, none over 24/255, and
// no solid area that differs (diffAreas: a 7 x 7 block every pixel of which differs in brightness by more than 35).
// CONTROL: CW_TEST_AO_TAA=2 (fused, the factor never applied: no occlusion) must break that bound on each backend, so
// the fusion really ran and the comparison can see the occlusion.
//
//   node tests/ssao-taa-fusion.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages, diffAreas } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('ssao-taa-fusion.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'ssao-taa-fusion');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const GPUS = (argv.includes('--gpus') ? argv[argv.indexOf('--gpus') + 1] : 'gl,webgpu').split(',');
const APP = 'post_stack', FRAME = 318;

function run(gpu, tag, extra) {
  let exe = join(PROJ, 'build/native/samples', APP);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${APP}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${APP} (scripts/build.sh)`);
  const shot = join(OUT, `${gpu}-${tag}.png`);
  const env = { ...process.env, CW_GPU: gpu, CW_FRAMES: String(FRAME), CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy',
    CW_ASSETS: exe + '.assets', ...(gpu === 'webgpu' ? wgpuPin().env : {}), ...extra };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.stdout.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${APP} ${gpu} ${tag} exited ${code}: ${err.slice(-800)}`));
      // a pass whose program failed to build draws nothing of its own: every run would match
      const bad = err.split('\n').filter((l) => /\[error\]/.test(l));
      if (bad.length) return rej(new Error(`${APP} ${gpu} ${tag}: ${bad.slice(0, 4).join(' | ')}`));
      res(readImage(shot));
    });
  });
}

const within = (d) => d.comparable && d.max <= 24 && d.gt2 <= 0.005 && d.areas === 0;
const fmt = (d) => `max ${d.max}, ${(d.gt2 * 100).toFixed(3)}% over 2/255, ${(d.areas * 100).toFixed(3)}% in solid areas`;
const diff = (a, b) => ({ ...diffImages(a, b), areas: diffAreas(a, b).share });
const problems = [], notes = [];
for (const gpu of GPUS) {
  const ref = await run(gpu, 'composite', { CW_TEST_AO_TAA: '0' });
  const fused = await run(gpu, 'fused', {});
  const d = diff(ref, fused);
  if (!within(d)) problems.push(`${gpu}: fused against the composite: ${fmt(d)} (want max <= 24, <= 0.5% over 2, no solid area)`);
  else notes.push(`${gpu} ${fmt(d)}`);
  const bad = await run(gpu, 'control', { CW_TEST_AO_TAA: '2' });
  const c = diff(ref, bad);
  if (within(c)) problems.push(`CONTROL PASSED: ${gpu} with the factor never applied is within the bound (${fmt(c)})`);
  else notes.push(`${gpu} control (no occlusion) differs: ${fmt(c)}`);
}
if (problems.length) {
  console.log(`FAIL ssao-taa-fusion\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`ok   ssao-taa-fusion: ${notes.join('; ')}`);
