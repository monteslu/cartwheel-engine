// Props stand on the terrain as it is drawn (cw_terrain_follow, cartwheel/terrain.h), measured on the picture:
// samples/terrain_demo's ground run (the terrain_ground build) puts 600 red rods on steep faces 10 to 200 m from a
// still camera over craggy hills, each where a prop set on cw_terrain_height_at's ground stands, sunk so that its top
// is 5 cm (plus how far the drawn face drops across the rod's width) under the face the GPU draws there, and follows
// the drawn ground; and a TerrainScatter3D layer of rods 0.12 m wide sunk 0.35 m (the engine's own props, out to
// 220 m on ground up to 50 degrees). A rod that shows is a prop standing off the drawn face: past the finest level's
// reach the coarser levels draw steep faces metres from the samples' triangles. At High and at Very Low (whose levels
// reach 0.6 as far), natively on GL and WebGPU (and the dual cart on romdev, on a real GPU):
//   at most 20 red pixels show (rasterization at the rods' edges);
//   CONTROL: TERRAIN_GROUND_RAW=1, the placed rods left where props stood before (not followed), must show 100 or
//   more; CONTROL: CW_TEST_SCATTER_NO_GROUND=1, the scatter's rods on the samples' ground as before, 50 or more.
//   node tests/terrain-ground.mjs [--hosts native,romdev] [--gpu gl,webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'terrain-ground');
mkdirSync(OUT, { recursive: true });
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const HOSTS = arg('--hosts', process.env.CW_TEST_GPU === 'software' ? 'native' : 'native,romdev').split(',');
const GPUS = arg('--gpu', 'gl,webgpu').split(',');
if (HOSTS.includes('native')) {
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { takeSuiteLock } = await import('../tools/lib/suite-lock.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  await takeSuiteLock('terrain-ground');
  testEnv(process.env);
}
const MAX_SHOWN = 20, MIN_CONTROL = 100, MIN_SCATTER = 50;
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} terrain-ground: ${msg}`); if (!ok) fail++; };

/** red pixels in the run's last frame, and its state */
function red(host, gpu, tag, env) {
  const png = join(OUT, `${tag}.${host}.${gpu}.png`), state = join(OUT, `${tag}.${host}.${gpu}.json`);
  const a = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--app', 'terrain_ground', '--frames', '12', '--gpu', gpu,
    '--shot', png, '--state', state, '--env', JSON.stringify(env)];
  const r = spawnSync(process.execPath, a, { encoding: 'utf8', env: process.env, maxBuffer: 1 << 26, timeout: 600000 });
  if (r.status !== 0) throw new Error(`${host} ${gpu} ${tag}: run-cart failed\n${((r.stdout || '') + (r.stderr || '')).slice(-2000)}`);
  const img = readImage(png);
  let n = 0;
  for (let i = 0; i < img.w * img.h; i++) {
    const R = img.rgba[4 * i], G = img.rgba[4 * i + 1], B = img.rgba[4 * i + 2];
    if (R > 140 && R - G > 70 && R - B > 70) n++; // the rods' emissive red (tone mapped); the hills have none
  }
  let st = {};
  try { st = JSON.parse(readFileSync(state, 'utf8')); } catch { /* (a host without state) */ }
  return { n, rods: st['ground.rods'], float: st['ground.float'] };
}

for (const host of HOSTS)
  for (const gpu of GPUS)
    for (const q of ['High', 'Very Low']) {
      const tag = q.replace(' ', '').toLowerCase();
      const f = red(host, gpu, `${tag}.follow`, { TERRAIN_GROUND_QUALITY: q });
      const c = red(host, gpu, `${tag}.raw`, { TERRAIN_GROUND_QUALITY: q, TERRAIN_GROUND_RAW: '1' });
      const info = f.rods !== undefined ? ` (${f.rods} rods; a prop on the samples' ground floats up to ${(+f.float).toFixed(2)} m)` : '';
      say(f.n <= MAX_SHOWN, `${host} ${gpu} ${q}: ${f.n} red pixels show with the rods followed (at most ${MAX_SHOWN})${info}`);
      say(c.n >= MIN_CONTROL, `${host} ${gpu} ${q}: CONTROL, not followed, ${c.n} red pixels show (${MIN_CONTROL} or more)`);
      const sc = red(host, gpu, `${tag}.scatter-raw`, { TERRAIN_GROUND_QUALITY: q, CW_TEST_SCATTER_NO_GROUND: '1' });
      say(sc.n >= MIN_SCATTER, `${host} ${gpu} ${q}: CONTROL, the scatter on the samples' ground, ${sc.n} red pixels show (${MIN_SCATTER} or more)`);
    }
console.log(fail ? `terrain-ground: ${fail} failures` : 'ok   terrain-ground');
process.exit(fail ? 1 : 0);
