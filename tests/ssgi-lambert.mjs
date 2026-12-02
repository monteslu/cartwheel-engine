// Screen-space bounce light and AO (cw_post_settings.ssgi) on Lambert materials with baked light, below Ultra when
// the game asks (cw_post_settings.ssgi_presets), natively on GL and WebGPU. samples/ssgi_lambert: a room of Lambert
// walls lit only by their light maps, a red wall glowing by its emissive and a green one by a surface of the game's own,
// a light-mapped block on the floor, a Standard ball; its PostProcess has ssgi = true and ssgi_presets = FROM_MEDIUM.
//
//   1. Lambert on Medium: against the same frame with ssgi off, the floor at the ball's foot and in the crease along
//      the back wall is darker (AO: the lit colour, baked light and all, times the AO) and the ceiling turns red by
//      the red wall and green by the green one (bounce light times the ceiling's diffuse colour). Control: CW_TEST_SSGI_NO_LAMBERT=1 (Lambert materials left
//      out of the G-buffer, as before) must fail both.
//   2. Below Ultra by the game's ask: on Medium with FROM_MEDIUM the ssgi pass runs (ssgi.ran) and changes the frame.
//      Control: CW_TEST_SSGI_IGNORE_PRESETS=1 (ssgi_presets read as Ultra only) must fail it.
//   3. The default: with ssgi_presets = ULTRA_ONLY, Medium draws no SSGI (the pass does not run, the frame is the
//      frame with ssgi off), and Ultra still draws it.
//   4. Standard materials unchanged: the same room built of MeshStandardMaterials (SSGI_STANDARD=1) on Ultra draws the
//      same pixels with and without Lambert materials in the G-buffer (nothing of it is Lambert). Control: the Lambert
//      room on Ultra does differ with and without them (the comparison can see the switch).
//
//   node tests/ssgi-lambert.mjs [--gpu gl|webgpu|both]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { readImage, diffImages } from '../tools/lib/png.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'ssgi-lambert');
mkdirSync(OUT, { recursive: true });
const ai = process.argv.indexOf('--gpu');
const gpuArg = ai > 0 ? process.argv[ai + 1] : 'both';
const GPUS = gpuArg === 'both' ? ['gl', 'webgpu'] : [gpuArg];
let failed = false;
const report = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed = true; };

const FRAMES = 30;
function run(gpu, tag, env = {}, startCmds = null) {
  const shot = join(OUT, `${tag}.${gpu}.png`), state = join(OUT, `${tag}.${gpu}.json`);
  const args = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'ssgi_lambert', '--frames', String(FRAMES),
    '--shot', shot, '--state', state];
  if (startCmds) args.push('--start-cmds', startCmds);
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) return { err: (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ') };
  return { img: readImage(shot), state: JSON.parse(readFileSync(state, 'utf8')) };
}
// the mean colour of a box of the frame (fractions of its width and height, top left origin)
function mean(img, x0, y0, x1, y1) {
  const s = [0, 0, 0];
  let n = 0;
  for (let y = Math.round(y0 * (img.h - 1)); y <= Math.round(y1 * (img.h - 1)); y++)
    for (let x = Math.round(x0 * (img.w - 1)); x <= Math.round(x1 * (img.w - 1)); x++) {
      const i = (y * img.w + x) * 4;
      for (let k = 0; k < 3; k++) s[k] += img.rgba[i + k];
      n++;
    }
  return s.map((v) => v / n);
}
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
// AO: the Lambert floor at the ball's foot and in the crease along the back wall, each as a share of the open floor in
// front of the block (the bounce brightens the whole room, so the darkening is read against it); bounce: the ceiling
// near each coloured wall
const FOOT = [0.61, 0.745, 0.66, 0.76], CREASE = [0.33, 0.61, 0.38, 0.65], OPEN = [0.44, 0.8, 0.49, 0.83];
const CEIL_L = [0.02, 0.02, 0.12, 0.1], CEIL_R = [0.88, 0.02, 0.98, 0.1];
// the mean of the two shares, in percent of the open floor's brightness
const foot = (img) => {
  const open = luma(mean(img, ...OPEN));
  return 50 * (luma(mean(img, ...FOOT)) + luma(mean(img, ...CREASE))) / open;
};
// the ceiling near the red wall is redder (red - green) than near the green wall
const tint = (img) => {
  const l = mean(img, ...CEIL_L), r = mean(img, ...CEIL_R);
  return (l[0] - l[1]) - (r[0] - r[1]);
};
const MED = { CW_QUALITY: 'medium' }, ULTRA = { CW_QUALITY: 'ultra' };
const SSGI_OFF = 'set Room/Post ssgi false', ULTRA_ONLY = 'set Room/Post ssgi_presets ULTRA_ONLY';
// AO must darken the foot and the crease by this many percent of the open floor, the bounce tint the ceiling by this
// many levels (of 255) more
const AO_MIN = 5, TINT_MIN = 10;

function lambertChecks(on, off) {
  const ao = foot(off.img) - foot(on.img), t = tint(on.img) - tint(off.img);
  return { ao, t, ok: ao >= AO_MIN && t >= TINT_MIN };
}

for (const gpu of GPUS) {
  const med = run(gpu, 'medium', MED);
  const medOff = run(gpu, 'medium.off', MED, SSGI_OFF);
  const noLam = run(gpu, 'medium.nolambert', { ...MED, CW_TEST_SSGI_NO_LAMBERT: '1' });
  const ignored = run(gpu, 'medium.ignored', { ...MED, CW_TEST_SSGI_IGNORE_PRESETS: '1' });
  const medDefault = run(gpu, 'medium.ultraonly', MED, ULTRA_ONLY);
  const ultraDefault = run(gpu, 'ultra.ultraonly', ULTRA, ULTRA_ONLY);
  const ultraNoLam = run(gpu, 'ultra.nolambert', { ...ULTRA, CW_TEST_SSGI_NO_LAMBERT: '1' }, ULTRA_ONLY);
  const std = run(gpu, 'standard.ultra', { ...ULTRA, SSGI_STANDARD: '1' });
  const stdNoLam = run(gpu, 'standard.ultra.nolambert', { ...ULTRA, SSGI_STANDARD: '1', CW_TEST_SSGI_NO_LAMBERT: '1' });
  const runs = { med, medOff, noLam, ignored, medDefault, ultraDefault, ultraNoLam, std, stdNoLam };
  const bad = Object.entries(runs).filter(([, r]) => r.err);
  if (bad.length) {
    for (const [k, r] of bad) report(false, `${gpu}: run ${k}: ${r.err}`);
    continue;
  }
  // 1. Lambert AO and bounce on Medium, and the control
  const c = lambertChecks(med, medOff);
  report(c.ok, `${gpu}: Medium, Lambert with baked light: AO darkens the floor at the ball's foot and the back crease by ${c.ao.toFixed(1)}% (>= ${AO_MIN}%), the bounce tints the ceiling by ${c.t.toFixed(1)} (>= ${TINT_MIN})`);
  const cc = lambertChecks(noLam, medOff);
  report(!cc.ok && noLam.state['ssgi.ran'] === 1,
    `${gpu}: control (Lambert out of the G-buffer, SSGI still running: ran ${noLam.state['ssgi.ran']}) fails it: AO ${cc.ao.toFixed(1)}, tint ${cc.t.toFixed(1)}`);
  // 2. below Ultra by the game's ask, and the control
  const dMed = diffImages(med.img, medOff.img), dIgn = diffImages(ignored.img, medOff.img);
  const below = (r, d) => r.state['ssgi.ran'] === 1 && d.gt16 > 0.01;
  report(below(med, dMed), `${gpu}: Medium with ssgi_presets FROM_MEDIUM runs SSGI (ran ${med.state['ssgi.ran']}, ${(dMed.gt16 * 100).toFixed(2)}% of pixels over 16 levels from ssgi off)`);
  report(!below(ignored, dIgn), `${gpu}: control (ssgi_presets ignored) fails it: ran ${ignored.state['ssgi.ran']}, ${(dIgn.gt16 * 100).toFixed(2)}% changed`);
  // 3. the Ultra-only default
  const dDef = diffImages(medDefault.img, medOff.img);
  report(medDefault.state['ssgi.ran'] === 0 && dDef.any === 0,
    `${gpu}: ULTRA_ONLY on Medium draws no SSGI (ran ${medDefault.state['ssgi.ran']}, ${(dDef.any * 100).toFixed(3)}% of pixels differ from ssgi off)`);
  report(ultraDefault.state['ssgi.ran'] === 1 && lambertChecks(ultraDefault, medOff).ao >= AO_MIN,
    `${gpu}: ULTRA_ONLY on Ultra still draws it (ran ${ultraDefault.state['ssgi.ran']}, AO ${lambertChecks(ultraDefault, medOff).ao.toFixed(1)})`);
  // 4. Standard materials unchanged, and the control
  const dStd = diffImages(std.img, stdNoLam.img), dLam = diffImages(ultraDefault.img, ultraNoLam.img);
  report(std.state['ssgi.ran'] === 1 && dStd.any === 0,
    `${gpu}: the Standard room on Ultra draws the same pixels with and without Lambert in the G-buffer (${(dStd.any * 100).toFixed(3)}% differ)`);
  report(dLam.gt2 > 0.01, `${gpu}: control: the Lambert room does differ (${(dLam.gt2 * 100).toFixed(2)}% of pixels over 2 levels)`);
  // the cost (reported, never compared: natively with CW_GPU_TIMERS=1)
  if (med.state['ssgi.ms'] > 0) console.log(`     ${gpu}: ssgi pass ${med.state['ssgi.ms'].toFixed(3)} ms on Medium, ${ultraDefault.state['ssgi.ms'].toFixed(3)} ms on Ultra, frame ${med.state['ssgi.frame_ms'].toFixed(3)} / ${ultraDefault.state['ssgi.frame_ms'].toFixed(3)} ms`);
}
process.exit(failed ? 1 : 0);
