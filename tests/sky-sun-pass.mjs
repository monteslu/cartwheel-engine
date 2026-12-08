// The sun disk (sky.c, WebGPU) draws in the pipeline's open render pass into the scene target, which the next pass
// drawing there (the height fog) continues, instead of beginning and ending a render pass of its own: the same
// pipeline, draw and order, so the same picture, without the pass boundary (about 0.2 ms on a Radeon 780M).
// Native WebGPU runs of samples with a procedural sky, height fog and the sun on screen, each frame byte for byte
// against CW_TEST_SKY_SUN_OWN_PASS=1 (its own render pass, as before). The default run must say (CW_TEST_SKY_SUN_LOG=1)
// that the disk was drawn in the open pass, in at least one sample, and that run's reference must not say it.
// CONTROL: CW_TEST_SKY_SUN_OWN_PASS=2 (no disk) must change the picture of at least one sample in which the disk was
// drawn in the open pass, so the comparison sees the disk.
//
//   node tests/sky-sun-pass.mjs [--apps sky_day:30+90,fog_valley:300]   (each app's frames after its colon)
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('sky-sun-pass.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'sky-sun-pass');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
// split_array with four views: a one-pass split screen whose last view looks toward the sun (the disk on screen, height fog after it);
// sky_day's 30, 60 and 90: noon, 16:30 and sunset; the others draw the disk under fog or off screen
// (an app's own env after @: split_array with the scene multisampled, so the open pass resolves, and with each view on its own)
const APPS = opt('apps', 'split_array@SA_VIEWS=4:120+240,split_array@SA_VIEWS=4;SA_MSAA=1:120,split_array@SA_VIEWS=4;SA_ONEPASS=0:120,sky_day:30+60+90,fog_valley:120+300,showcase:120+300,open_world:300').split(',')
  .map((a) => { const [head, fr] = a.split(':'); const [app, envs] = head.split('@');
    return [app, (fr || '120').split('+').map(Number), Object.fromEntries((envs ? envs.split(';') : []).map((e) => e.split('='))), head.replace(/[@;=]/g, '_')]; });
const LINE = 'sky_sun: drawn in the open render pass';

function run(app, frame, tag, extra, name = app) {
  let exe = join(PROJ, 'build/native/samples', app);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${app}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${app} (scripts/build.sh)`);
  const shot = join(OUT, `${name}-${frame}-${tag}.png`);
  const env = { ...process.env, CW_GPU: 'webgpu', CW_FRAMES: String(frame), CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy',
    CW_ASSETS: exe + '.assets', CW_TEST_SKY_SUN_LOG: '1', ...wgpuPin().env, ...extra };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stderr.on('data', (d) => (out += d));
    p.stdout.on('data', (d) => (out += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${app} ${tag} exited ${code}: ${out.slice(-800)}`));
      const bad = out.split('\n').filter((l) => /\[error\]/.test(l));
      if (bad.length) return rej(new Error(`${app} ${tag}: ${bad.slice(0, 4).join(' | ')}`));
      res({ img: readImage(shot), shared: out.includes(LINE) });
    });
  });
}

const fmt = (d) => `${(d.any * 100).toFixed(4)}% of the pixels, max ${d.max}/255`;
const problems = [], notes = [];
let sharedSeen = false, controlSeen = false;
for (const [app, frames, aenv, name] of APPS) {
  for (const frame of frames) {
    const ref = await run(app, frame, 'own', { ...aenv, CW_TEST_SKY_SUN_OWN_PASS: '1' }, name);
    const def = await run(app, frame, 'shared', aenv, name);
    if (ref.shared) problems.push(`${name} ${frame}: the reference (its own pass) says it drew in the open pass`);
    const d = diffImages(ref.img, def.img);
    if (!d.comparable || d.max !== 0) problems.push(`${name} frame ${frame}: open pass against its own pass: ${fmt(d)} (want byte for byte)`);
    else notes.push(`${name} ${frame} byte for byte${def.shared ? ' (open pass)' : ' (no disk drawn)'}`);
    if (!def.shared) continue;
    sharedSeen = true;
    const none = await run(app, frame, 'none', { ...aenv, CW_TEST_SKY_SUN_OWN_PASS: '2' }, name);
    const c = diffImages(ref.img, none.img);
    if (c.max > 0) controlSeen = true, notes.push(`${name} ${frame} control (no disk) differs: ${fmt(c)}`);
  }
}
if (!sharedSeen) problems.push('no sample drew the disk in the open pass (CW_TEST_SKY_SUN_LOG)');
if (!controlSeen) problems.push('CONTROL PASSED: leaving the disk out changed no frame the disk was drawn in: the comparison cannot see it');
if (problems.length) {
  console.log(`FAIL sky-sun-pass\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`ok   sky-sun-pass: ${notes.join('; ')}`);
