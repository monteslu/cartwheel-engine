// SSAO's occlusion applied inside the SSR composite (pipeline.c plan_fusion, fuse_ao_ssr; no TAA): the SSAO pass draws
// its half-size occlusion and leaves the colour as it was; the SSR trace reads that colour and scales the reflection it
// takes at a hit by the occlusion of the texel under the hit (filtered as the composite filters it there); the
// composite takes the colour times the occlusion, filtered at its pixel as the SSAO composite did, plus the reflection.
// samples/gi_room natively (SSAO on, SSGI and FXAA off, 60 frames), GL and WebGPU, default against CW_TEST_AO_SSR=0 (the
// SSAO composite darkens the colour and SSR reads that, as before):
//   - with a reflection mask nothing passes (GI_SSR_MASK 0.05: SSR runs and adds nothing), the picture of the SSAO
//     composite with SSR off (GI_SSR=0), byte for byte on WebGPU: the occlusion is applied exactly as the composite
//     applies it (native GL: within its own run-to-run noise on this room, 0.001% of the pixels, 2/255). (Against the
//     two separate passes with nothing reflected: the same on a GPU; on lavapipe the separate SSR composite itself moves
//     2.3% of the pixels by 1/255 from SSR off, which the fused pass does not, so SSR off is the reference);
//   - as the room is (its polished floor reflects a third of the picture): at most 16/255 and 0.5% of the picture over
//     2/255 (a hit's reflection carries its texel's occlusion where before its four filtered texels each carried their
//     own).
// CONTROL: CW_TEST_AO_SSR=2 (fused, the occlusion never applied) must differ in the first check on each backend.
//   node tests/ssao-ssr-fusion.mjs [--gpus gl,webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'ssao-ssr-fusion');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const GPUS = (argv.includes('--gpus') ? argv[argv.indexOf('--gpus') + 1] : 'gl,webgpu').split(',');
const FRAMES = 60;
const NONE = { GI_SSR_MASK: '0.05,0.05,0,0' };

function run(gpu, name, env = {}) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames',
    String(FRAMES), '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, GI_SSGI: '0', GI_SSAO: '1', GI_AA: '0', ...env } });
  if (r.status !== 0) throw new Error(`${gpu} ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}
let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const pc = (x) => `${(100 * x).toFixed(4)}%`;
for (const gpu of GPUS) {
  const ref0 = run(gpu, 'nossr', { CW_TEST_AO_SSR: '0', GI_SSR: '0' });
  const sep0 = diffImages(run(gpu, 'ref-none', { CW_TEST_AO_SSR: '0', ...NONE }), ref0);
  const d0 = diffImages(run(gpu, 'fused-none', NONE), ref0);
  const k = diffImages(run(gpu, 'control-none', { CW_TEST_AO_SSR: '2', ...NONE }), ref0);
  const ref = run(gpu, 'ref', { CW_TEST_AO_SSR: '0' });
  const d = diffImages(run(gpu, 'fused'), ref);
  const r = diffImages(ref, ref0); /* (SSR on against off: what the room reflects) */
  console.log(`${gpu}: nothing reflecting, ${pc(d0.any)} of the pixels from the composite with SSR off (the separate passes: ${pc(sep0.any)}, at most ${sep0.max}/255; control: ${pc(k.any)}); as the room is ` +
    `(SSR moves ${pc(r.any)}), at most ${d.max}/255, ${pc(d.gt2)} over 2/255`);
  /* (native GL draws this room a few pixels apart from one run to the next by itself: gi-mrt-order flakes the same way; WebGPU is held to the bit) */
  const exact = gpu === 'gl' ? d0.any <= 1e-5 && d0.max <= 2 : d0.any === 0;
  if (!d0.comparable || !exact) bad(`${gpu}: with nothing reflecting the fused picture is ${pc(d0.any)} of the pixels from the composite's (at most ${d0.max}/255)`);
  if (!(k.any > 0.01)) bad(`CONTROL PASSED: ${gpu} with the occlusion never applied draws ${pc(k.any)} of the pixels unlike the composite`);
  if (!(r.any > 0.05)) bad(`${gpu}: the room reflects ${pc(r.any)} of the pixels: the reflections' check sees nothing`);
  if (!d.comparable || d.max > 16 || d.gt2 > 0.005) bad(`${gpu}: the reflections move at most ${d.max}/255, ${pc(d.gt2)} over 2/255 (want <= 16, <= 0.5%)`);
}
console.log(fail ? `FAIL ssao-ssr-fusion (${fail})` : 'ok   ssao-ssr-fusion');
process.exit(fail ? 1 : 0);
