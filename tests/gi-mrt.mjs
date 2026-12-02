// The screen-space passes' G-buffer written by the scene pass as an MRT output (src/gi/gi_mrt.c) instead of a draw of
// the scene of its own. samples/gi_room (SSR on, two probes, a probe grid) natively, 60 frames:
//   - the scene pass writes it every frame (gi.mrt_passes) and the scene is never drawn again for it (gi.gbuf_draws 0);
//   - CONTROL: with the draw of its own (CW_TEST_GI_MRT=0, as before) gi.gbuf_draws counts a draw a frame;
//   - the picture within the bound of the one drawn the old way (the copy's half-size texels are read from the full-size
//     attachment instead of drawn at half size, and a mesh without the gi part now hides the surface behind it in the
//     G-buffer as it does in the picture);
//   - CONTROL: the room without SSR, SSGI, probes or grid (GI_NONE=1) must be further from it than the bound.
//   node tests/gi-mrt.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gi-mrt');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const gpu = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl';
const FRAMES = 60, BOUND = 0.01; // share of pixels more than 16 levels apart

function run(name, env = {}) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames',
    String(FRAMES), '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), mrt: s['gi.mrt_passes'], draws: s['gi.gbuf_draws'] };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const mrt = run('mrt'), old = run('drawn', { CW_TEST_GI_MRT: '0' }), none = run('none', { GI_NONE: '1' });
const d = diffImages(mrt.img, old.img), dn = diffImages(mrt.img, none.img);
console.log(`${gpu}: MRT ${mrt.mrt} scene passes wrote it, ${mrt.draws} G-buffer draws; drawn the old way ${old.draws} draws; ` +
  `picture ${(100 * d.gt16).toFixed(3)}% of pixels over 16 levels from the old way (bound ${100 * BOUND}%), ` +
  `${(100 * dn.gt16).toFixed(3)}% from the room without SSR`);
if (!(mrt.mrt >= FRAMES - 5)) bad(`the scene pass wrote the G-buffer in ${mrt.mrt} of ${FRAMES} frames`);
if (mrt.draws !== 0) bad(`${mrt.draws} draws of the scene of its own for the G-buffer with MRT`);
if (!(old.draws > 0)) bad(`CONTROL PASSED: drawn the old way (CW_TEST_GI_MRT=0) counts ${old.draws} G-buffer draws`);
if (!d.comparable || !(d.gt16 < BOUND)) bad(`the picture is ${(100 * d.gt16).toFixed(3)}% from the old way's`);
if (!(dn.gt16 >= BOUND)) bad(`CONTROL PASSED: the room without SSR is within the bound (${(100 * dn.gt16).toFixed(3)}%)`);
console.log(fail ? `FAIL gi-mrt (${fail})` : 'ok   gi-mrt');
process.exit(fail ? 1 : 0);
