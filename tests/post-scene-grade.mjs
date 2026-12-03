// The app's scene exposure (cw_pipeline_set_scene_exposure, read by bloom and the tonemap pass) and scene grade inside
// the tonemap pass (cw_pipeline_set_scene_grade) draw the picture the same scale and grade draw as POST passes of the
// app's own (the scale before bloom, the grade between bloom and the tone curve): native post_scene_grade, GL and WebGPU,
// frame 60.
//   - fused (SG_MODE=fused) against the pass (SG_MODE=pass): at most MAX_GT2 of the pixels over 2/255, none over 16/255;
//   - fused: two POST passes fewer than the passes (the app's exposure and grade), and bloom's composite inside the tonemap pass
//     (the pipeline command's fuse_bloom; the pass keeps it apart);
//   - the grade is visible (no grade, SG_MODE=none, against the pass: over MIN_VISIBLE of the pixels by over 16/255).
// CONTROLS: the tonemap pass with the grade left out (CW_TEST_SCENE_GRADE=skip), and with the exposure left out of its
// read (CW_TEST_SCENE_EXPOSURE=skip), must each break the first bound.
//
//   node tests/post-scene-grade.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('post-scene-grade.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'post-scene-grade');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));
const MAX_GT2 = 0.0005, MIN_VISIBLE = 0.05;

function run(gpu, tag, extra) {
  const app = 'post_scene_grade';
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
  const ref = await run(gpu, 'pass', { SG_MODE: 'pass' });
  const fused = await run(gpu, 'fused', { SG_MODE: 'fused' });
  const none = await run(gpu, 'none', { SG_MODE: 'none' });
  const ctl = await run(gpu, 'control', { SG_MODE: 'fused', CW_TEST_SCENE_GRADE: 'skip' });
  const ctl2 = await run(gpu, 'control-exposure', { SG_MODE: 'fused', CW_TEST_SCENE_EXPOSURE: 'skip' });
  const problems = [];
  const d = diffImages(ref.img, fused.img);
  if (!d.comparable) problems.push(`fused and pass pictures not comparable: ${d.reason}`);
  else if (d.gt2 > MAX_GT2 || d.gt16 > 0) problems.push(`fused against the pass: ${(d.gt2 * 100).toFixed(3)}% of pixels over 2/255, ${(d.gt16 * 100).toFixed(3)}% over 16/255 (max ${d.max})`);
  if (!ref.post.includes('sg_grade') || !ref.post.includes('sg_expose')) problems.push(`the reference lacks its sg_expose or sg_grade pass (${ref.post.join(' ')})`);
  if (fused.post.includes('sg_grade') || fused.post.includes('sg_expose')) problems.push('the fused run ran an sg_ pass');
  if (!(fused.post.length <= ref.post.length - 2)) problems.push(`fused ran ${fused.post.length} post passes, the pass ${ref.post.length}`);
  if (!(fused.rep.fuse_bloom && fused.rep.scene_grade)) problems.push(`fused run: fuse_bloom ${fused.rep.fuse_bloom}, scene_grade ${fused.rep.scene_grade} (bloom's composite not in the tonemap pass)`);
  if (ref.rep.fuse_bloom) problems.push('the reference fused bloom\'s composite past its grade pass');
  const v = diffImages(ref.img, none.img);
  if (!(v.gt16 > MIN_VISIBLE)) problems.push(`the grade is hardly visible: ${(v.gt16 * 100).toFixed(2)}% of pixels change by over 16/255 without it`);
  const c = diffImages(ref.img, ctl.img);
  if (!(c.gt2 > MAX_GT2 || c.gt16 > 0)) problems.push('CONTROL PASSED: the tonemap pass without the grade matches the pass, the check sees nothing');
  const c2 = diffImages(ref.img, ctl2.img);
  if (!(c2.gt2 > MAX_GT2 || c2.gt16 > 0)) problems.push('CONTROL PASSED: the tonemap pass without the exposure matches the passes, the check sees nothing');
  if (problems.length) {
    fail++;
    console.log(`FAIL post-scene-grade ${gpu}\n  ${problems.join('\n  ')}`);
  } else
    console.log(`ok   post-scene-grade ${gpu}: fused vs pass ${(d.gt2 * 100).toFixed(4)}% over 2/255 (max ${d.max}); post passes ${ref.post.length} -> ${fused.post.length}; grade changes ${(v.gt16 * 100).toFixed(1)}%; controls ${(c.gt16 * 100).toFixed(1)}% and ${(c2.gt16 * 100).toFixed(1)}% over 16/255`);
}
process.exit(fail ? 1 : 0);
