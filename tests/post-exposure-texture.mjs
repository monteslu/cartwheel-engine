// A game's metered exposure read on the GPU by the engine's post passes (cw_pipeline_set_scene_exposure_texture, with a
// white balance from cw_pipeline_set_scene_exposure and cw_pipeline_set_scene_highlight_rolloff) draws the picture the
// same exposure and roll-off draw as a POST pass of the game's own before bloom (native exposure_texture, GL and
// WebGPU, frame 60: the meter has eased and the state ping-pongs between its two 1 x 1 targets):
//   - fused (EX_MODE=fused) against the pass (EX_MODE=pass): at most MAX_GT2 of the pixels over 2/255, none over MAX_D;
//   - fused: one POST pass fewer (the game's expose pass), bloom's composite still fused into the tonemap pass;
//   - the exposure is visible (EX_MODE=none against the pass: over MIN_VISIBLE of the pixels by over 16/255), and so is
//     the roll-off (EX_MODE=fused-noroll against fused: over MIN_ROLL of the pixels by over 2/255, the glowing ball and its glow).
// CONTROLS: the engine not reading the texture (CW_TEST_SCENE_EXPOSURE_TEX=skip: the white balance and the roll-off
// alone) and the tonemap pass without the exposure (CW_TEST_SCENE_EXPOSURE=skip) must each break the first bound.
//
//   node tests/post-exposure-texture.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('post-exposure-texture.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'post-exposure-texture');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));
const MAX_GT2 = 0.0005, MAX_D = 8, MIN_VISIBLE = 0.05, MIN_ROLL = 0.002;

function run(gpu, tag, extra) {
  const app = 'exposure_texture';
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
      const passes = rep.passes || [];
      res({ img: readImage(shot), rep, post: passes.filter((q) => q.phase === 'post' && q.ran && !q.fused).map((q) => q.name) });
    });
  });
}

let fail = 0;
for (const gpu of GPUS) {
  const ref = await run(gpu, 'pass', { EX_MODE: 'pass' });
  const fused = await run(gpu, 'fused', { EX_MODE: 'fused' });
  const none = await run(gpu, 'none', { EX_MODE: 'none' });
  const noroll = await run(gpu, 'noroll', { EX_MODE: 'fused-noroll' });
  const ctl = await run(gpu, 'control-texture', { EX_MODE: 'fused', CW_TEST_SCENE_EXPOSURE_TEX: 'skip' });
  const ctl2 = await run(gpu, 'control-tonemap', { EX_MODE: 'fused', CW_TEST_SCENE_EXPOSURE: 'skip' });
  const problems = [];
  const d = diffImages(ref.img, fused.img);
  if (!d.comparable) problems.push(`fused and pass pictures not comparable: ${d.reason}`);
  else if (d.gt2 > MAX_GT2 || d.max > MAX_D) problems.push(`fused against the pass: ${(d.gt2 * 100).toFixed(3)}% of pixels over 2/255, max ${d.max}`);
  if (!ref.post.includes('ex_expose')) problems.push(`the reference lacks its ex_expose pass (${ref.post.join(' ')})`);
  if (fused.post.includes('ex_expose')) problems.push('the fused run ran ex_expose');
  if (!(fused.post.length <= ref.post.length - 1)) problems.push(`fused ran ${fused.post.length} post passes, the pass ${ref.post.length}`);
  if (!fused.rep.fuse_bloom) problems.push('fused run: bloom\'s composite not in the tonemap pass');
  const v = diffImages(ref.img, none.img);
  if (!(v.gt16 > MIN_VISIBLE)) problems.push(`the exposure is hardly visible: ${(v.gt16 * 100).toFixed(2)}% of pixels change by over 16/255 without it`);
  const r = diffImages(fused.img, noroll.img);
  if (!(r.gt2 > MIN_ROLL)) problems.push(`the roll-off is hardly visible: ${(r.gt2 * 100).toFixed(3)}% of pixels change by over 2/255 without it`);
  const c = diffImages(ref.img, ctl.img);
  if (!(c.gt2 > MAX_GT2 || c.max > MAX_D)) problems.push('CONTROL PASSED: the passes without the texture match the pass, the check sees nothing');
  const c2 = diffImages(ref.img, ctl2.img);
  if (!(c2.gt2 > MAX_GT2 || c2.max > MAX_D)) problems.push('CONTROL PASSED: the tonemap pass without the exposure matches the pass, the check sees nothing');
  if (problems.length) {
    fail++;
    console.log(`FAIL post-exposure-texture ${gpu}\n  ${problems.join('\n  ')}`);
  } else
    console.log(`ok   post-exposure-texture ${gpu}: fused vs pass ${(d.gt2 * 100).toFixed(4)}% over 2/255 (max ${d.max}); post passes ${ref.post.length} -> ${fused.post.length}; exposure changes ${(v.gt16 * 100).toFixed(1)}%, the roll-off ${(r.gt2 * 100).toFixed(2)}%; controls ${(c.gt16 * 100).toFixed(1)}% and ${(c2.gt16 * 100).toFixed(1)}% over 16/255`);
}
process.exit(fail ? 1 : 0);
