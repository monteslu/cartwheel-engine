// The engine's extension hooks set their values by slot (src/render/ext_slots.h, three.c's t3_extension_slot) and draw
// the picture they drew by name, byte for byte. Natively, 60 frames each, samples whose programs carry the engine's
// parts: gi_room (gi, probe slots, csm, cluster), street_sun (csm), fog_transparents (hfog: fog over blended surfaces), foliage_field (foliage movers),
// terrain_demo (terrain), water_open_sea (water waves), custom_surface (a game's own surface: its parameters, arrays and
// object inverse), motion_vectors (velocity), rim_light (rim), character_skin (skin shading), waterline:
//   - by slot (the default) and by name (CW_TEST_EXT_BY_NAME=1, as before) give the same pixels;
//   - CONTROL: every uniform set by the slot after its own (CW_TEST_EXT_SLOT_SHIFT=1) must change the picture.
//   node tests/ext-slots.mjs [--gpu gl|webgpu] [--apps a,b]
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'ext-slots');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const gpu = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl';
const ALL = ['gi_room', 'street_sun', 'fog_transparents', 'foliage_field', 'terrain_demo', 'water_open_sea', 'custom_surface',
  'motion_vectors', 'rim_light', 'character_skin', 'waterline'];
const APPS = argv.includes('--apps') ? argv[argv.indexOf('--apps') + 1].split(',') : ALL;

function run(app, name, env = {}) {
  const png = join(OUT, `${gpu}.${app}.${name}.png`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', app, '--frames', '60',
    '--shot', png, '--allow-skipped'], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${app} ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}
function differing(a, b) {
  if (a.w !== b.w || a.h !== b.h) return Infinity;
  let n = 0;
  for (let i = 0; i < a.rgba.length; i += 4)
    if (a.rgba[i] !== b.rgba[i] || a.rgba[i + 1] !== b.rgba[i + 1] || a.rgba[i + 2] !== b.rgba[i + 2] || a.rgba[i + 3] !== b.rgba[i + 3]) n++;
  return n;
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
for (const app of APPS) {
  const slot = run(app, 'slot'), named = run(app, 'name', { CW_TEST_EXT_BY_NAME: '1' });
  const shifted = run(app, 'shift', { CW_TEST_EXT_SLOT_SHIFT: '1' });
  const d = differing(slot, named), c = differing(slot, shifted);
  console.log(`${gpu} ${app}: by slot vs by name ${d} pixel(s) differ; shifted slots ${c}`);
  if (d) bad(`${app}: by slot differs from by name in ${d} pixel(s)`);
  if (!c) bad(`CONTROL PASSED: ${app}: the shifted slots draw the same picture`);
}
console.log(fail ? `FAIL ext-slots (${fail})` : 'ok   ext-slots');
process.exit(fail ? 1 : 0);
