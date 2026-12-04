// The depth prepass of some layers only (PostProcess depth_prepass_layers): native prepass_layers, GL and WebGPU,
// frame 60. The crates are on layer 2 with the lights, the floor and the ball are not.
//   - the prepass of layer 2 draws the picture of no prepass and of the whole scene's (at most MAX_GT2 of the pixels
//     over 2/255, none over 16/255);
//   - it drew the crates: with its depth squeezed into half the range (CW_TEST_PREPASS_SHIFT=1) the picture changes
//     against no prepass (over MIN_SHOWN of the pixels by over 16/255);
//   - and only them: the whole scene's prepass squeezed the same way changes more pixels than layer 2's.
// CONTROL: the second and third checks are the controls of the first (each must show a difference the first must not).
// These runs keep the separate prepass pass (CW_TEST_PREPASS_SEPARATE=1), whose depth the shift squeezes. With three.c's
// prepass layers (T3_PREPASS_LAYERS on WebGPU, T3_PREPASS_LAYERS_GL on GL) the default draws layer 2's prepass inside
// the scene pass instead:
//   - that run draws the picture of no prepass (the same bounds);
//   - CONTROL: CW_TEST_PREPASS_SEPARATE=1 brings the separate pass back (the layers run above must report it).
// (three.c's test/test_prepass_depth.c and test/test_prepass_layers_gl.c check that the inline prepass draws, each with
// its own must-fail control.)
//
//   node tests/prepass-layers.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('prepass-layers.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'prepass-layers');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));
const MAX_GT2 = 0.0005, MIN_SHOWN = 0.002;

function run(gpu, tag, extra) {
  const app = 'prepass_layers';
  let exe = join(PROJ, 'build/native/samples', app);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${app}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${app} (scripts/build.sh)`);
  const shot = join(OUT, `${gpu}-${tag}.png`);
  const env = { ...process.env, CW_GPU: gpu, CW_FRAMES: '60', CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy', CW_DEBUG_CMDS: 'pipeline',
    CW_ASSETS: exe + '.assets', ...(gpu === 'webgpu' ? wgpuPin().env : {}), ...extra };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`${app} ${gpu} ${tag} exited ${code}: ${err.slice(-800)}`));
      const line = out.split('\n').find((l) => l.includes('"passes"'));
      const rep = line ? JSON.parse(line) : {};
      res({ img: readImage(shot), prepass: (rep.passes || []).some((q) => q.name === 'depth_prepass' && q.ran) });
    });
  });
}

let fail = 0;
for (const gpu of GPUS) {
  const sep = { CW_TEST_PREPASS_SEPARATE: '1' };
  const off = await run(gpu, 'off', { PL_MODE: 'off' });
  const full = await run(gpu, 'full', { PL_MODE: 'full', ...sep });
  const lay = await run(gpu, 'layers', { PL_MODE: 'layers', ...sep });
  const layS = await run(gpu, 'layers-shift', { PL_MODE: 'layers', CW_TEST_PREPASS_SHIFT: '1', ...sep });
  const fullS = await run(gpu, 'full-shift', { PL_MODE: 'full', CW_TEST_PREPASS_SHIFT: '1', ...sep });
  const problems = [];
  if (off.prepass || !full.prepass || !lay.prepass) problems.push(`depth_prepass ran: off ${off.prepass}, full ${full.prepass}, layers ${lay.prepass}`);
  for (const [n, img] of [['layers', lay.img], ['full', full.img]]) {
    const d = diffImages(off.img, img);
    if (!d.comparable || d.gt2 > MAX_GT2 || d.gt16 > 0) problems.push(`${n} against no prepass: ${(d.gt2 * 100).toFixed(3)}% over 2/255, ${(d.gt16 * 100).toFixed(3)}% over 16/255 (max ${d.max})`);
  }
  let inline = '';
  {
    // the default run: layer 2's prepass inside the scene pass (three.c prepass layers), no separate pass
    const inl = await run(gpu, 'layers-inline', { PL_MODE: 'layers' });
    const d = diffImages(off.img, inl.img);
    if (!d.comparable || d.gt2 > MAX_GT2 || d.gt16 > 0) problems.push(`inline layers against no prepass: ${(d.gt2 * 100).toFixed(3)}% over 2/255, ${(d.gt16 * 100).toFixed(3)}% over 16/255 (max ${d.max})`);
    if (inl.prepass) problems.push('the default layers run drew the separate depth_prepass pass, not the one inside the scene pass (three.c prepass layers)');
    inline = '; default (inside the scene pass) within 2/255 too';
  }
  const shown = diffImages(off.img, layS.img), shownFull = diffImages(off.img, fullS.img);
  if (!(shown.gt16 > MIN_SHOWN)) problems.push(`CONTROL PASSED: layer 2's prepass squeezed changes ${(shown.gt16 * 100).toFixed(3)}% of pixels, so it drew nothing the check could see`);
  if (!(shownFull.gt16 > shown.gt16 + MIN_SHOWN)) problems.push(`CONTROL PASSED: the whole prepass squeezed changes ${(shownFull.gt16 * 100).toFixed(2)}%, layer 2's ${(shown.gt16 * 100).toFixed(2)}%: the layer filter left nothing out`);
  if (problems.length) {
    fail++;
    console.log(`FAIL prepass-layers ${gpu}\n  ${problems.join('\n  ')}`);
  } else
    console.log(`ok   prepass-layers ${gpu}: layers and full against none within 2/255; squeezed, layer 2 shows ${(shown.gt16 * 100).toFixed(2)}% of pixels, everything ${(shownFull.gt16 * 100).toFixed(2)}%${inline}`);
}
process.exit(fail ? 1 : 0);
