// Resource textures keep no texels in the heap on WebGPU (src/resource/texture.c): each goes up at the load through
// t3_renderer_init_texture and its texture.onUpdate frees the pixels, as GL's upload keeps none. Before, three.c
// uploaded at the first draw from the pixels and kept them for the run: a game with many large textures (Ember
// Throne) held every one's RGBA8 level 0 in the cart's heap, about 590 MB more than on GL. samples/texture_color
// (seven textures, PNG and KTX2), native, GL and WebGPU, 12 frames:
//   - tc.held (loaded textures still holding pixels) is 0 on both;
//   - every quad draws as the texture-color gate expects, quads 5 and 6 included: their colour space changes on the
//     loaded texture after the WebGPU upload, which three.c now follows on the GPU (the texels copied into the other
//     format), so the picture is the one an upload at the first draw gave.
// CONTROL: CW_TEST_TEX_KEEP_PIXELS=1 (upload at the first draw, pixels kept: the old path) on WebGPU must hold all
// seven, and draws the same picture.
//
//   node tests/tex-pixels-drop.mjs [--gpus gl,webgpu]
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv, wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
await enterGpuSandbox();
await takeSuiteLock('tex-pixels-drop.mjs');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'tex-pixels-drop');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const GPUS = opt('--gpus', 'gl,webgpu').split(',');
const exe = join(ROOT, 'build/native/samples/texture_color');
if (!existsSync(exe)) throw new Error('no native build of texture_color (scripts/build.sh texture_color)');

function run(gpu, tag, env) {
  const shot = join(OUT, `${gpu}-${tag}.png`), dump = join(OUT, `${gpu}-${tag}.json`);
  const e = { ...process.env, CW_GPU: gpu, CW_FRAMES: '12', CW_SCREENSHOT: shot, CW_DEBUG_DUMP: dump, SDL_AUDIODRIVER: 'dummy',
    ...(gpu === 'webgpu' ? wgpuPin().env : {}), ...env };
  return new Promise((res, rej) => {
    const p = spawn('timeout', ['-s', 'KILL', '300', exe], { env: e, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => {
      if (code !== 0) return rej(new Error(`texture_color ${gpu} ${tag} exited ${code}: ${err.slice(-800)}`));
      res({ img: readImage(shot), st: JSON.parse(readFileSync(dump, 'utf8')) });
    });
  });
}
const KINDS = [0, 1, 1, 0, 1, 1, 0];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`); if (!ok) failed++; };
const kinds = (st) => KINDS.map((_, i) => st[`tc.kind${i}`]);
const sameImg = (a, b) => a.w === b.w && a.h === b.h && a.rgba.every((v, i) => v === b.rgba[i]);

for (const gpu of GPUS) {
  const r = await run(gpu, 'drop', {});
  check(r.st['cw.gpu.api'] === (gpu === 'webgpu' ? 2 : 1), `${gpu}: ran on ${gpu}`);
  check(r.st['tc.read'] === 1, `${gpu}: every quad read back`);
  check(r.st['tc.held'] === 0, `${gpu}: no loaded texture holds its texels (tc.held ${r.st['tc.held']})`);
  check(JSON.stringify(kinds(r.st)) === JSON.stringify(KINDS), `${gpu}: each quad draws as colour or data as expected (${kinds(r.st).join(' ')}), the late colour changes (5, 6) included`);
  if (gpu !== 'webgpu') continue;
  const c = await run(gpu, 'keep', { CW_TEST_TEX_KEEP_PIXELS: '1' });
  check(c.st['tc.read'] === 1 && JSON.stringify(kinds(c.st)) === JSON.stringify(KINDS), `${gpu} control: the old path draws the same colours (${kinds(c.st).join(' ')})`);
  check(sameImg(r.img, c.img), `${gpu}: the frame is the old path's, byte for byte`);
  const held = c.st['tc.held'];
  console.log(`      control (CW_TEST_TEX_KEEP_PIXELS=1): tc.held ${held}`);
  check(held === 7, `${gpu} control: the old path holds all seven textures' texels (the check can tell)`);
}
console.log(failed ? `tex-pixels-drop: ${failed} failed` : 'tex-pixels-drop: ok');
process.exit(failed ? 1 : 0);
