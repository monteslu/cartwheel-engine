// A static world (cw_render3d_set_world_static): the engine's once-a-view update of the scene's world matrices leaves
// the node's subtree to the game, as three.js code keeps its own with scene.matrixWorldAutoUpdate = false.
// samples/gi_room natively, 90 frames, its room static (GI_WORLD_STATIC=1) with the spinner and the gold ball moving
// (GI_MOVE_GOLD=1), nodes, which bring their own matrices up to date when they move:
//   - the picture is the one the engine's whole-scene update draws (CW_TEST_WORLD_STATIC_OFF=1), byte for byte;
//   - the engine left the room alone (render.world_static_skipped 1; gi.world_static 1: the node was taken);
//   - CONTROL: moved nodes not updating their own matrices (CW_TEST_WORLD_STATIC_NODES=0) must draw them where they were.
// Then eleven nodes inside the room static, each (GI_WORLD_STATIC=2: more than the eight top nodes allowed before
// v0.119; the gold ball among them, moving): the same picture, the engine left all eleven alone (render.world_static_skipped
// 11), and the same control must fail (the gold ball drawn where it was).
//   node tests/world-static.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'world-static');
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

function run(name, env = {}) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames', '90',
    '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, GI_WORLD_STATIC: '1', GI_MOVE_GOLD: '1', ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), skipped: s['render.world_static_skipped'], taken: s['gi.world_static'] };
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
const whole = run('whole', { CW_TEST_WORLD_STATIC_OFF: '1' });
for (const [mode, ws, want] of [['static', '1', 1], ['nested', '2', 11]]) {
  const st = run(mode, { GI_WORLD_STATIC: ws }), stale = run(mode + '-noupdate', { GI_WORLD_STATIC: ws, CW_TEST_WORLD_STATIC_NODES: '0' });
  const d = differing(st.img, whole.img), c = differing(stale.img, whole.img);
  console.log(`${gpu} ${mode}: static world vs whole-scene update ${d} pixel(s) differ; subtrees left alone ${st.skipped}; moved nodes not updated ${c} pixel(s) differ`);
  if (st.taken !== want) bad(`${mode}: ${st.taken} node(s) taken as static, not ${want}`);
  if (st.skipped !== want) bad(`${mode}: the engine's update left ${st.skipped} subtree(s) alone, not ${want}`);
  if (d) bad(`${mode}: the picture differs from the whole-scene update's in ${d} pixel(s)`);
  if (!c) bad(`${mode}: CONTROL PASSED: moved nodes that did not update their matrices draw where they moved`);
}
console.log(fail ? `FAIL world-static (${fail})` : 'ok   world-static');
process.exit(fail ? 1 : 0);
