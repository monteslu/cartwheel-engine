// The SSR trace's two shortcuts on WebGPU draw the trace's picture byte for byte (src/gi/ssr.c):
//   - the nearest-depth grid (ssr.near): a march step whose ray is in front of the nearest depth of its 4 x 4 block
//     reads no depth (CW_TEST_SSR_NEAR=0 reads every step);
//   - the G-buffer read straight from the scene pass's attachments (gi_mrt.c cw__gi_mrt_direct), no half-size copy
//     drawn (CW_TEST_GI_MRT_DIRECT=0 draws the copy).
// samples/gi_room natively, 60 frames, its polished floor and chrome reflecting: SSGI off (the direct read's case) and
// on (the copy stays, the grid alone), each the default against both off, byte for byte.
// CONTROLS (each must differ from the reference): CW_TEST_SSR_NEAR=2 (the grid holds each block's farthest depth:
// steps that hit are left out) and CW_TEST_GI_MRT_DIRECT=2 (the two attachments read the wrong way round).
//   node tests/ssr-trace-exact.mjs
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

function run(name, env = {}) {
  const png = join(OUT, `${name}.png`), st = join(OUT, `${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', 'webgpu', '--app', 'gi_room', '--frames',
    String(FRAMES), '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const pc = (x) => `${(100 * x.any).toFixed(4)}%`;
const OFF = { CW_TEST_SSR_NEAR: '0', CW_TEST_GI_MRT_DIRECT: '0' };
for (const ssgi of ['0', '1']) {
  const ref = run(`ref-ssgi${ssgi}`, { GI_SSGI: ssgi, ...OFF });
  const def = run(`default-ssgi${ssgi}`, { GI_SSGI: ssgi });
  const off = run(`nossr-ssgi${ssgi}`, { GI_SSGI: ssgi, GI_SSR: '0', ...OFF });
  const d = diffImages(def, ref), r = diffImages(ref, off);
  console.log(`SSGI ${ssgi}: the default ${pc(d)} of the pixels from the trace without the shortcuts (SSR itself moves ${pc(r)})`);
  if (!d.comparable || d.any !== 0) bad(`SSGI ${ssgi}: the default draws ${pc(d)} of the pixels unlike the trace without the shortcuts`);
  if (!(r.any > 0.01)) bad(`SSGI ${ssgi}: the room reflects nothing (${pc(r)} of the pixels from SSR off): nothing here could fail`);
}
const ref = readImage(join(OUT, 'ref-ssgi0.png'));
for (const [name, env] of [['near-control', { CW_TEST_SSR_NEAR: '2' }], ['direct-control', { CW_TEST_GI_MRT_DIRECT: '2' }]]) {
  const c = diffImages(run(name, { GI_SSGI: '0', ...env }), ref);
  console.log(`${name}: ${pc(c)} of the pixels from the reference`);
  if (!(c.any > 0)) bad(`CONTROL PASSED: ${name} draws the reference's picture`);
}
console.log(fail ? `FAIL ssr-trace-exact (${fail})` : 'ok   ssr-trace-exact');
process.exit(fail ? 1 : 0);
