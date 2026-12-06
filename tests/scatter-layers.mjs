// A terrain's scatter on render layers of its own and casting from a far LOD (TerrainScatter3D render_layers and
// cast_shadow_lods; samples/scatter_layers), native, GL and WebGPU, frame 10 (the scatter and its shadows are in place by
// then: the checks pass at 8, 16 and 60 frames, their controls failing; 8 runs a backend, about 40 s on llvmpipe; SL_GATE_FRAMES=n).
//   - render_layers: the grass and the trees on layer 1 with the camera drawing layers 0 and 1 draw the picture of the
//     scatter on layer 0 (byte for byte); with PostProcess depth_prepass_layers 1 (the terrain's prepass alone, inside
//     the scene pass) the picture of no prepass (at most 0.05% of pixels over 2/255, none over 16/255);
//   - the scatter is on layer 1 alone: a camera drawing layer 0 alone (cull_layers 1) leaves it out (over MIN_GONE of
//     the pixels change against the picture with it), so a prepass of layer 0 leaves it out too (depth_prepass_layers
//     picks the prepass's objects by layer as the camera does: gate prepass-layers);
//   - cast_shadow_lods: the trees' LOD 1 (from 10 m) casting puts the far trees' shadows on the field (over MIN_CAST of
//     the pixels change against LOD 0 alone); 0 and 1 draw the same picture byte for byte (the default).
// CONTROLS (each run, each must fail the check it controls): CW_TEST_SCATTER_RENDER_LAYERS=0 (the scatter back on
// layer 0: the layer-0 camera draws it) and CW_TEST_SCATTER_CAST_LODS=1 (LOD 0 alone casts:
// no far shadows).
//
//   node tests/scatter-layers.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, diffImages } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)
await takeSuiteLock('scatter-layers.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const OUT = join(PROJ, 'out', 'gate', 'scatter-layers');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));
const MAX_GT2 = 0.0005, MIN_GONE = 0.1, MIN_CAST = 0.002;
const FRAMES = process.env.SL_GATE_FRAMES || '10';

function run(gpu, tag, extra) {
  const app = 'scatter_layers';
  let exe = join(PROJ, 'build/native/samples', app);
  if (!existsSync(exe)) try { exe = JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${app}.json`), 'utf8')).binary; } catch {}
  if (!exe || !existsSync(exe)) throw new Error(`no native build of ${app} (scripts/build.sh)`);
  const shot = join(OUT, `${gpu}-${tag}.png`);
  const env = { ...process.env, CW_GPU: gpu, CW_FRAMES: FRAMES, CW_SCREENSHOT: shot, SDL_AUDIODRIVER: 'dummy', CW_DEBUG_CMDS: 'pipeline',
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
const pct = (x) => (x * 100).toFixed(3) + '%';

let fail = 0;
for (const gpu of GPUS) {
  const problems = [], notes = [];
  // render_layers
  const base = await run(gpu, 'base', { SL_PREPASS: 'off' });
  const off = await run(gpu, 'off', { SL_PREPASS: 'off', SL_LAYER: '1' });
  const inl = await run(gpu, 'layers-inline', { SL_PREPASS: 'layers', SL_LAYER: '1' });
  {
    const d = diffImages(base.img, off.img);
    if (!d.comparable || d.max !== 0) problems.push(`the scatter on layer 1 (camera layers 0 and 1) against layer 0: max ${d.max}, ${pct(d.gt2)} over 2/255 (want byte for byte)`);
    const e = diffImages(off.img, inl.img);
    if (!e.comparable || e.gt2 > MAX_GT2 || e.gt16 > 0) problems.push(`the layer-0 prepass against none: ${pct(e.gt2)} over 2/255, ${pct(e.gt16)} over 16/255 (max ${e.max})`);
    if (inl.prepass) problems.push('the layer-0 prepass drew the separate depth_prepass pass, not the one inside the scene pass');
    notes.push(`layer 1 = layer 0 byte for byte; layer-0 prepass within 2/255 of none (${pct(e.gt2)})`);
  }
  const gone = await run(gpu, 'cull0', { SL_PREPASS: 'off', SL_LAYER: '1', SL_CULL: '1' });
  const ctl = await run(gpu, 'cull0-control', { SL_PREPASS: 'off', SL_LAYER: '1', SL_CULL: '1', CW_TEST_SCATTER_RENDER_LAYERS: '0' });
  const g = diffImages(off.img, gone.img).gt16, gc = diffImages(off.img, ctl.img).gt16;
  if (!(g > MIN_GONE)) problems.push(`a layer-0 camera changes ${pct(g)} of the pixels: it still drew the scatter`);
  if (gc > MIN_GONE) problems.push(`CONTROL PASSED: with render_layers ignored a layer-0 camera still changes ${pct(gc)}`);
  notes.push(`a layer-0 camera leaves the scatter out (${pct(g)} of pixels; control ${pct(gc)})`);
  // cast_shadow_lods
  const c0 = base; /* (the default: no prepass, LOD 0 casting) */
  const c1 = await run(gpu, 'cast1', { SL_CAST: '1' });
  const c2 = await run(gpu, 'cast2', { SL_CAST: '2' });
  const cc = await run(gpu, 'cast2-control', { SL_CAST: '2', CW_TEST_SCATTER_CAST_LODS: '1' });
  {
    const d01 = diffImages(c0.img, c1.img);
    if (!d01.comparable || d01.max !== 0) problems.push(`cast_shadow_lods 0 against 1: max ${d01.max} (want byte for byte)`);
    const d12 = diffImages(c1.img, c2.img).gt16, dc = diffImages(c1.img, cc.img).gt16;
    if (!(d12 > MIN_CAST)) problems.push(`cast_shadow_lods 2 changes ${pct(d12)} of pixels by over 16/255 against 1: no far shadows`);
    if (dc > MIN_CAST) problems.push(`CONTROL PASSED: with cast_shadow_lods ignored the picture still changes ${pct(dc)}`);
    notes.push(`cast_shadow_lods 2 changes ${pct(d12)} (control ${pct(dc)}), 0 = 1 byte for byte`);
  }
  if (problems.length) {
    fail++;
    console.log(`FAIL scatter-layers ${gpu}\n  ${problems.join('\n  ')}`);
  } else console.log(`ok   scatter-layers ${gpu}: ${notes.join('; ')}`);
}
process.exit(fail ? 1 : 0);
