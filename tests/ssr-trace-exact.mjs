// The SSR trace's two shortcuts draw the trace's picture byte for byte (src/gi/ssr.c), on WebGPU and GL:
//   - the nearest-depth grid (ssr.near): a march step whose ray is in front of the nearest depth of its 4 x 4 block
//     reads no depth (CW_TEST_SSR_NEAR=0 reads every step);
//   - the G-buffer read straight from the scene pass's attachments (gi_mrt.c cw__gi_mrt_direct), no half-size copy
//     drawn (CW_TEST_GI_MRT_DIRECT=0 draws the copy).
// samples/gi_room natively, 60 frames, its polished floor and chrome reflecting: SSGI off (the direct read's case) and
// on (the copy stays, the grid alone), each the default against both off, byte for byte.
// CONTROLS (each must differ from the reference): CW_TEST_SSR_NEAR=2 (the grid holds each block's farthest depth:
// steps that hit are left out) and CW_TEST_GI_MRT_DIRECT=2 (the two attachments read the wrong way round).
// gi_room on GL is not the same run to run in a few pixels by 1/255 (two runs of the reference, nothing changed: 2 pixels
// on an RX 7600 with radeonsi), so on GL the reference is drawn twice and a pixel where the two disagree is not counted.
// GL (since v0.121) has both too: its grid is an R32F target (EXT_color_buffer_float) of the window depth's view z, and
// its direct read takes the copy's texel of the one RGBA16F attachment.
//   node tests/ssr-trace-exact.mjs [--gpu webgpu|gl|both]   (default both)
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'ssr-trace-exact');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');
const FRAMES = 60;
const GA = process.argv.includes('--gpu') ? process.argv[process.argv.indexOf('--gpu') + 1] : 'both';
const GPUS = GA === 'both' ? ['webgpu', 'gl'] : [GA];
let GPU = GPUS[0];

function run(name, env = {}) {
  const png = join(OUT, `${GPU}-${name}.png`), st = join(OUT, `${GPU}-${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', GPU, '--app', 'gi_room', '--frames',
    String(FRAMES), '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const pc = (x) => `${(100 * x.any).toFixed(4)}%`;
const OFF = { CW_TEST_SSR_NEAR: '0', CW_TEST_GI_MRT_DIRECT: '0' };
for (GPU of GPUS) {
for (const ssgi of ['0', '1']) {
  const ref = run(`ref-ssgi${ssgi}`, { GI_SSGI: ssgi, ...OFF });
  const def = run(`default-ssgi${ssgi}`, { GI_SSGI: ssgi });
  const off = run(`nossr-ssgi${ssgi}`, { GI_SSGI: ssgi, GI_SSR: '0', ...OFF });
  const r = diffImages(ref, off);
  let d = diffImages(def, ref);
  if (GPU === 'gl' && d.comparable && d.any) {
    const ref2 = run(`ref2-ssgi${ssgi}`, { GI_SSGI: ssgi, ...OFF });
    let n = 0, unstable = 0;
    for (let i = 0; i < ref.rgba.length; i += 4) {
      let rr = false, dd = false;
      for (let c = 0; c < 3; c++) { if (ref.rgba[i + c] !== ref2.rgba[i + c]) rr = true; if (def.rgba[i + c] !== ref.rgba[i + c]) dd = true; }
      if (rr) unstable++; else if (dd) n++;
    }
    console.log(`gl SSGI ${ssgi}: ${unstable} pixels differ between two runs of the reference; the default differs at ${n} of the others`);
    d = { ...d, any: n / (ref.rgba.length / 4) };
  }
  console.log(`${GPU} SSGI ${ssgi}: the default ${pc(d)} of the pixels from the trace without the shortcuts (SSR itself moves ${pc(r)})`);
  if (!d.comparable || d.any !== 0) bad(`${GPU} SSGI ${ssgi}: the default draws ${pc(d)} of the pixels unlike the trace without the shortcuts`);
  if (!(r.any > 0.01)) bad(`${GPU} SSGI ${ssgi}: the room reflects nothing (${pc(r)} of the pixels from SSR off): nothing here could fail`);
}
const ref = readImage(join(OUT, `${GPU}-ref-ssgi0.png`));
const fallback=diffImages(run('no-grid',{GI_SSGI:'0',CW_TEST_SSR_NEAR:'4'}),ref);
console.log(`${GPU} without grid storage: ${pc(fallback)} from full-depth trace`);
if (!fallback.comparable || fallback.any>(GPU==='gl'?0.00001:0)) bad('missing depth grid must preserve the full-depth trace');
for (const [name, env] of [['near-control', { CW_TEST_SSR_NEAR: '2' }], ['direct-control', { CW_TEST_GI_MRT_DIRECT: '2' }]]) {
  const c = diffImages(run(name, { GI_SSGI: '0', ...env }), ref);
  console.log(`${GPU} ${name}: ${pc(c)} of the pixels from the reference`);
  if (!(c.any > 0)) bad(`CONTROL PASSED: ${GPU} ${name} draws the reference's picture`);
}
}
console.log(fail ? `FAIL ssr-trace-exact (${fail})` : 'ok   ssr-trace-exact');
process.exit(fail ? 1 : 0);
