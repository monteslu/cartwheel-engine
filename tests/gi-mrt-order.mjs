// SSR's picture does not depend on the opaque draw order (src/gi/reflection_probe.c, gimrtn.mjs): with the G-buffer
// written by the scene pass as an MRT output, every opaque material writes it, those without the gi part (Basic,
// Lambert, Phong, Toon, Standard ones whose extension keeps gi out) as a surface that takes no reflection, as r187's
// mrt() on the whole scene pass has every material write it. samples/gi_room natively, 60 frames, with an unlit mat
// (MeshBasicMaterial) on the polished floor in front of the chrome ball (GI_SIGN), drawn before the floor
// (render_order -1) and after it (1), on the default preset with SSR alone (GI_SSGI=0: one output, gimrtn) and on Ultra
// with SSR and SSGI (two outputs, gimrtna):
//   - the two orders draw the same picture, byte for byte, and the scene pass wrote the G-buffer (gi.mrt_passes);
//   - CONTROL: with the materials without gi writing nothing there (CW_TEST_GI_MRT_NONE=0, as before) the two orders
//     differ: drawn after the floor, the mat leaves the floor's metalness under it and SSR reflects the ball on it.
//   node tests/gi-mrt-order.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gi-mrt-order');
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
// Keep Mesa from switching shader variants mid-capture in exact GL comparisons.
if (gpu === "gl") process.env.AMD_DEBUG = [process.env.AMD_DEBUG, "nooptvariant"].filter(Boolean).join(",");

function run(name, env = {}, extra = []) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames',
    String(FRAMES), '--shot', png, '--state', st, ...extra], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), mrt: s['gi.mrt_passes'] };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
for (const [label, env, extra] of [['ssr', { GI_SSGI: '0' }, []], ['ssr+ssgi', {}, ['--start-cmds', 'quality ultra']]]) {
  const tag = label.replace('+', '_');
  const before = run(`${tag}.before`, { ...env, GI_SIGN: '-1' }, extra), after = run(`${tag}.after`, { ...env, GI_SIGN: '1' }, extra);
  const cb = run(`${tag}.ctl_before`, { ...env, GI_SIGN: '-1', CW_TEST_GI_MRT_NONE: '0' }, extra);
  const ca = run(`${tag}.ctl_after`, { ...env, GI_SIGN: '1', CW_TEST_GI_MRT_NONE: '0' }, extra);
  const d = diffImages(before.img, after.img), dc = diffImages(cb.img, ca.img);
  console.log(`${gpu} ${label}: the mat before the floor against after it: ${(100 * d.any).toFixed(4)}% of pixels differ (max ${d.max}); ` +
    `control (no G-buffer part on it): ${(100 * dc.any).toFixed(4)}% (max ${dc.max}); MRT scene passes ${before.mrt}, ${after.mrt}`);
  if (!(before.mrt >= FRAMES - 5 && after.mrt >= FRAMES - 5)) bad(`${label}: the scene pass wrote the G-buffer in ${before.mrt} / ${after.mrt} of ${FRAMES} frames`);
  if (!d.comparable || d.any !== 0) bad(`${label}: the draw order changes the picture (${d.comparable ? (100 * d.any).toFixed(4) + '% of pixels' : d.reason})`);
  if (!dc.comparable || !(dc.any > 0)) bad(`CONTROL PASSED: ${label}: with no G-buffer part on the unlit mat the draw order changes nothing`);
}
console.log(fail ? `FAIL gi-mrt-order (${fail})` : 'ok   gi-mrt-order');
process.exit(fail ? 1 : 0);
