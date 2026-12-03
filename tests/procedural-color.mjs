// A game's material writes reach the picture when the engine draws its meshes with copies of their materials: a
// MeshInstance3D whose `opacity` is under 1 draws its meshes see-through with copies (and an impostor crossfade and a
// Surface node copy them too). samples/procedural_color writes its basic materials' colour every tick (red, green from
// tick 10, blue from tick 20) on two meshes of its own (cw_mesh3d_set_procedural): one opaque, one under opacity 0.6.
// Natively on GL and WebGPU, at frames 5, 15 and 25 each mesh's middle shows the colour written (its strongest
// channel). CONTROL: CW_TEST_MATERIAL_NO_FOLLOW=1 (the copy keeps the values it was made with, as before) must leave
// the faded mesh red at frame 25 while the opaque one turns blue.
//   node tests/procedural-color.mjs [--gpu gl,webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
await takeSuiteLock('procedural-color');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'procedural-color');
mkdirSync(OUT, { recursive: true });
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const GPUS = arg('--gpu', 'gl,webgpu').split(',');
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} procedural-color: ${msg}`); if (!ok) fail++; };
const NAMES = ['red', 'green', 'blue'];

/** the strongest channel (0 red, 1 green, 2 blue) at the middle of each mesh: [opaque, faded] */
function colours(gpu, frames, env = {}) {
  const png = join(OUT, `${gpu}.${frames}${Object.keys(env).length ? '.control' : ''}.png`);
  const a = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'procedural_color', '--frames', String(frames),
    '--shot', png, '--env', JSON.stringify(env)];
  const r = spawnSync(process.execPath, a, { encoding: 'utf8', env: process.env, maxBuffer: 1 << 26, timeout: 300000 });
  if (r.status !== 0) throw new Error(`${gpu} ${frames}: run-cart failed\n${((r.stdout || '') + (r.stderr || '')).slice(-2000)}`);
  const img = readImage(png);
  // the meshes' middles: x = -1.5 and 1.5 at z 0, the camera 5 m back with a 60 degree field (cartwheel's frame aspect)
  const half = 5 * Math.tan(Math.PI / 6) * (img.w / img.h);
  return [-1.5, 1.5].map((x) => {
    const px = Math.round((0.5 + x / (2 * half)) * img.w), py = Math.round(img.h / 2);
    const i = (py * img.w + px) * 4, c = [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]];
    return c.indexOf(Math.max(...c));
  });
}

for (const gpu of GPUS) {
  for (const [frames, want] of [[5, 0], [15, 1], [25, 2]]) {
    const [o, f] = colours(gpu, frames);
    say(o === want && f === want, `${gpu} frame ${frames}: opaque ${NAMES[o]}, under opacity 0.6 ${NAMES[f]} (both ${NAMES[want]})`);
  }
  const [o, f] = colours(gpu, 25, { CW_TEST_MATERIAL_NO_FOLLOW: '1' });
  say(o === 2 && f === 0, `${gpu}: CONTROL, the copy not following its material: opaque ${NAMES[o]}, under opacity ${NAMES[f]} (blue and still red)`);
}
console.log(fail ? `procedural-color: ${fail} failures` : 'ok   procedural-color');
process.exit(fail ? 1 : 0);
