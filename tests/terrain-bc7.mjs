// A terrain's layer arrays drawn block-compressed where the device samples BC7 (src/terrain/layer_bc.h): cwpack writes
// each layer image's BC7 mip chain beside it, made with the GPU mip pass's own rounding, and the terrain draws from
// those. samples/terrain_bc7 (one cobble layer, near and far), native GL and WebGPU, frame 20:
//   - debug field host.terrain.bc7 1 (the BC7 arrays drawn), and 0 with CW_TEST_TERRAIN_BC=0 (the RGBA8 arrays, the reference);
//   - the picture against the reference: not the same (the compressed texels are drawn), and close: PSNR at least
//     MIN_PSNR dB and no channel over MAX_DIFF/255 apart (BC7 is near lossless; on WebGPU the mip levels are the same
//     as the reference's but for the compression);
//   - CONTROL: CW_TEST_TERRAIN_BC_SWAP=1 (the albedo and normal arrays swapped) must fall under MIN_PSNR;
//   - a software device (CW_TEST_GPU=software: llvmpipe, lavapipe) samples BC7 by decoding blocks per fetch, no gain:
//     there host.terrain.bc7_device 2, host.terrain.bc7 0 and the picture the RGBA8 one byte for byte; on a GPU host.terrain.bc7_device 1,
//     and CW_TEST_TERRAIN_BC_SOFTWARE=1 (the device taken as a software one) must give that software picture.
//   node tests/terrain-bc7.mjs [--gpus gl,webgpu]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'terrain-bc7');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const argv = process.argv.slice(2);
const gi = argv.findIndex((a) => a === '--gpus' || a === '--gpu');
const GPUS = (gi >= 0 ? argv[gi + 1] : 'gl,webgpu').split(',').flatMap((g) => (g === 'both' ? ['gl', 'webgpu'] : [g]));
const MIN_PSNR = 40, MAX_DIFF = 48;

function run(gpu, name, env) {
  const png = join(OUT, `${gpu}-${name}.png`), st = join(OUT, `${gpu}-${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'terrain_bc7', '--frames', '20',
    '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${gpu} ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  if (!existsSync(st)) throw new Error(`${gpu} ${name}: no state written`);
  const j = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), bc7: j['host.terrain.bc7'], dev: j['host.terrain.bc7_device'] };
}
function compare(a, b) {
  let se = 0, mx = 0, n = 0;
  const px = a.w * a.h;
  for (let p = 0; p < px; p++)
    for (let c = 0; c < 3; c++) {
      const e = Math.abs(a.rgba[p * 4 + c] - b.rgba[p * 4 + c]);
      se += e * e;
      if (e > mx) mx = e;
      if (e) n++;
    }
  return { psnr: se ? 10 * Math.log10((255 * 255) / (se / (px * 3))) : Infinity, max: mx, differ: n };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const SOFTWARE = process.env.CW_TEST_GPU === 'software';
for (const gpu of GPUS) {
  const ref = run(gpu, 'rgba8', { CW_TEST_TERRAIN_BC: '0' }), bc = run(gpu, 'bc7', {});
  if (SOFTWARE) {
    const c = compare(ref.img, bc.img);
    console.log(`${gpu} (software): host.terrain.bc7_device ${bc.dev}, host.terrain.bc7 ${bc.bc7}; against RGBA8: ${c.differ} values apart`);
    if (bc.dev !== 2) bad(`${gpu}: host.terrain.bc7_device ${bc.dev} on a software device, 2 expected`);
    if (bc.bc7 !== 0) bad(`${gpu}: host.terrain.bc7 ${bc.bc7} on a software device: the BC7 arrays were drawn`);
    if (c.differ) bad(`${gpu}: the software device's picture is not the RGBA8 one (${c.differ} values apart)`);
    continue;
  }
  const sw = run(gpu, 'swap', { CW_TEST_TERRAIN_BC_SWAP: '1' }), so = run(gpu, 'soft', { CW_TEST_TERRAIN_BC_SOFTWARE: '1' });
  const c = compare(ref.img, bc.img), s = compare(ref.img, sw.img), o = compare(ref.img, so.img);
  console.log(`${gpu}: host.terrain.bc7_device ${bc.dev}, host.terrain.bc7 ${bc.bc7} (${ref.bc7} with CW_TEST_TERRAIN_BC=0); BC7 against RGBA8: PSNR ${c.psnr.toFixed(2)} dB, worst ${c.max}/255, ${c.differ} values apart; swapped: PSNR ${s.psnr.toFixed(2)} dB; taken as software: device ${so.dev}, host.terrain.bc7 ${so.bc7}, ${o.differ} values apart`);
  if (bc.dev !== 1) bad(`${gpu}: host.terrain.bc7_device ${bc.dev} on a GPU, 1 expected`);
  if (bc.bc7 !== 1) bad(`${gpu}: host.terrain.bc7 ${bc.bc7}: the BC7 arrays were not drawn`);
  if (ref.bc7 !== 0) bad(`${gpu}: host.terrain.bc7 ${ref.bc7} with CW_TEST_TERRAIN_BC=0, 0 expected`);
  if (!c.differ) bad(`${gpu}: the BC7 picture is the RGBA8 one byte for byte (the compressed texels were not drawn)`);
  if (!(c.psnr >= MIN_PSNR) || c.max > MAX_DIFF) bad(`${gpu}: BC7 against RGBA8 PSNR ${c.psnr.toFixed(2)} dB (at least ${MIN_PSNR}), worst ${c.max} (at most ${MAX_DIFF})`);
  if (s.psnr >= MIN_PSNR) bad(`CONTROL PASSED: ${gpu} with the BC7 arrays swapped reads PSNR ${s.psnr.toFixed(2)} dB`);
  if (so.dev !== 2 || so.bc7 !== 0 || o.differ) bad(`${gpu}: taken as software: host.terrain.bc7_device ${so.dev} (2 expected), host.terrain.bc7 ${so.bc7} (0 expected), ${o.differ} values apart from RGBA8 (0 expected)`);
}
console.log(fail ? `FAIL terrain-bc7 (${fail})` : 'ok   terrain-bc7');
process.exit(fail ? 1 : 0);
