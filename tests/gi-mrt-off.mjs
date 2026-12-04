// The scene pass stops writing the screen-space G-buffer once SSR and SSGI are off (src/gi/reflection_probe.c
// gi_active). The "gi" pass sets how many MRT attachments the scene pass writes (gi_mrt.c, mrt_n) and runs only while
// SSR, SSGI, a reflection probe or a probe grid is on, so a game that turned SSR off with nothing else keeping the pass
// on (Beat Sync's styles) left the scene pass writing the G-buffer every frame for the rest of the run with nothing
// reading it: GPU time on every later frame. The pass now runs once more after SSR and SSGI go off and takes the
// attachments and the G-buffer parts off.
//   samples/gi_room natively, 60 frames, with its probes and grid gone and SSR and SSGI off from frame 2 (GI_NONE=1;
//   frame 1 drew them):
//   - the scene pass writes the G-buffer in at most 3 frames (gi.mrt_passes);
//   - the picture is the one the stale writes draw, byte for byte (the G-buffer never reached it);
//   - CONTROL: CW_TEST_GI_MRT_STALE=1 (the pass stops at once, as before) writes it in every frame from then on.
//   node tests/gi-mrt-off.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gi-mrt-off');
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
const FRAMES = 60;

function run(name, env = {}) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames',
    String(FRAMES), '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, GI_NONE: '1', ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), mrt: s['gi.mrt_passes'] };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const off = run('off'), stale = run('stale', { CW_TEST_GI_MRT_STALE: '1' });
const d = diffImages(off.img, stale.img);
console.log(`${gpu}: SSR and SSGI off from frame 2: the scene pass wrote the G-buffer in ${off.mrt} of ${FRAMES} frames ` +
  `(${stale.mrt} with the pass stopping at once, the control); picture ${d.comparable ? (100 * d.any).toFixed(4) + '% of pixels' : d.reason} apart`);
if (!(off.mrt >= 1)) bad(`the scene pass never wrote the G-buffer (${off.mrt}): frame 1 with SSR on did not run, the check proves nothing`);
if (!(off.mrt <= 3)) bad(`the scene pass wrote the G-buffer in ${off.mrt} frames after SSR and SSGI went off`);
if (!(stale.mrt >= FRAMES - 5)) bad(`CONTROL PASSED: with CW_TEST_GI_MRT_STALE=1 the scene pass wrote it in only ${stale.mrt} frames`);
if (!d.comparable || d.any !== 0) bad(`the picture changed: ${d.comparable ? (100 * d.any).toFixed(4) + '% of pixels, max ' + d.max : d.reason}`);
console.log(fail ? `FAIL gi-mrt-off (${fail})` : 'ok   gi-mrt-off');
process.exit(fail ? 1 : 0);
