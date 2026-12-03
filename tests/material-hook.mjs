// The shading parts put on the materials as three.c draws them (three.c's material hook, src/render/material_hook.c)
// in place of the lighting pass's and the gi pass's walks of every mesh each frame. Natively:
//   - gi_room, custom_surface, street_sun and night_street over 60 frames draw by the hook the pixels the walks draw
//     (CW_TEST_MATERIAL_SCAN=1), byte for byte, with the hook called (render.material_hook_calls > 0);
//   - lighting_changes (a mesh's material swapped by writing mesh->materials[0], no change to the scene's structure)
//     gives the swapped-in material its parts (lc.remark 1) and clusters the lights it should (lc.mismatch 0);
//   - CONTROL: the hook marking nothing (CW_TEST_MATERIAL_HOOK_DROP=1) leaves the swapped-in material bare (lc.remark
//     must not be 1).
//   node tests/material-hook.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'material-hook');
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

function run(app, name, frames, env = {}, extra = []) {
  const png = join(OUT, `${gpu}.${app}.${name}.png`), st = join(OUT, `${gpu}.${app}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', app, '--frames', String(frames),
    '--shot', png, '--state', st, ...extra], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${app} ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return { img: readImage(png), s: JSON.parse(readFileSync(st, 'utf8')) };
}
function differing(a, b) {
  if (a.w !== b.w || a.h !== b.h) return Infinity;
  let n = 0;
  for (let i = 0; i < a.rgba.length; i += 4)
    if (a.rgba[i] !== b.rgba[i] || a.rgba[i + 1] !== b.rgba[i + 1] || a.rgba[i + 2] !== b.rgba[i + 2]) n++;
  return n;
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
for (const app of ['gi_room', 'custom_surface', 'street_sun', 'night_street']) {
  const hook = run(app, 'hook', 60), scan = run(app, 'scan', 60, { CW_TEST_MATERIAL_SCAN: '1' });
  const d = differing(hook.img, scan.img), calls = hook.s['render.material_hook_calls'];
  console.log(`${gpu} ${app}: hook vs walks ${d} pixel(s) differ; hook calls ${calls}`);
  if (d) bad(`${app}: the hook's picture differs from the walks' in ${d} pixel(s)`);
  if (!(calls > 0)) bad(`${app}: the hook was never called (${calls})`);
}
const lc = run('lighting_changes', 'hook', 120, {}, ['--allow-skipped']).s, lcScan = run('lighting_changes', 'scan', 120, { CW_TEST_MATERIAL_SCAN: '1' }, ['--allow-skipped']).s;
const lcDrop = run('lighting_changes', 'drop', 120, { CW_TEST_MATERIAL_HOOK_DROP: '1' }, ['--allow-skipped']).s;
console.log(`${gpu} lighting_changes: remark ${lc['lc.remark']} (walks ${lcScan['lc.remark']}, dropped ${lcDrop['lc.remark']}), mismatch ${lc['lc.mismatch']}`);
if (lc['lc.remark'] !== 1) bad(`lighting_changes: the swapped-in material's parts (lc.remark ${lc['lc.remark']})`);
if (lc['lc.mismatch'] !== 0) bad(`lighting_changes: ${lc['lc.mismatch']} frame(s) clustered the wrong lights`);
if (lcDrop['lc.remark'] === 1) bad('CONTROL PASSED: the hook marking nothing still gave the swapped-in material its parts');
console.log(fail ? `FAIL material-hook (${fail})` : 'ok   material-hook');
process.exit(fail ? 1 : 0);
