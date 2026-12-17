// The sun's cascades are redrawn when their matrix or a caster changed (src/render/lighting_csm.c): the casters are keyed
// by three.c's count of each world matrix's recomputations (and each bone's), and only walked when a cascade's matrix
// held still (a cascade that moved is redrawn whatever its casters did). samples/gi_room with three cascades
// (GI_SUN_CASCADES=3, and GI_NO_CEILING=1 so the sun reaches the floor: a still camera, the gold ball sliding (GI_MOVE_GOLD=1)), natively,
// 90 frames:
//   - the picture is the one the casters' matrices keyed float by float draw (CW_TEST_CSM_KEY_FLOATS=1, as before),
//     byte for byte;
//   - the casters were walked for their key (cw.csm.caster_walks > 0: the still cascades asked for it);
//   - CONTROL: a casters' key that never changes (CW_TEST_CSM_KEY_STALE=1) freezes the spinner's shadow: the picture
//     must differ.
//   node tests/csm-key.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'csm-key');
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
// Keep radeonsi from switching to an asynchronously optimized shader
// mid-capture. Different variants can round the same pixel differently.
if (gpu === 'gl') process.env.AMD_DEBUG = [process.env.AMD_DEBUG, 'nooptvariant'].filter(Boolean).join(',');

function run(name, env = {}) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames', '90',
    '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, GI_SUN_CASCADES: '3', GI_NO_CEILING: '1', GI_MOVE_GOLD: '1', ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return { img: readImage(png), walks: JSON.parse(readFileSync(st, 'utf8'))['cw.csm.caster_walks'] };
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
const now = run('versions'), floats = run('floats', { CW_TEST_CSM_KEY_FLOATS: '1' }), stale = run('stale', { CW_TEST_CSM_KEY_STALE: '1' });
const d = differing(now.img, floats.img), c = differing(now.img, stale.img);
console.log(`${gpu}: keyed by versions vs floats ${d} pixel(s) differ; casters walked in ${now.walks} frame(s); stale key ${c} pixel(s) differ`);
if (d) bad(`the picture differs from the float-keyed one in ${d} pixel(s)`);
if (!(now.walks > 0)) bad(`the casters were never walked for their key (${now.walks})`);
if (!c) bad('CONTROL PASSED: a casters\' key that never changes draws the same picture');
console.log(fail ? `FAIL csm-key (${fail})` : 'ok   csm-key');
process.exit(fail ? 1 : 0);
