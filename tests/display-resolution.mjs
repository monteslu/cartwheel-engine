// Display resolution (cartwheel/quality.h): the player picks the output's size in the game's own Graphics page and
// the cart resizes its frame at run time (wasmcart SPEC.md "Resolution changes", GPU carts). Runs the shell_settings
// cart in headless Chromium on wasmcart's CartHostWeb (tools/run-cart.mjs --host chromium), driven by the pad:
// Settings, Graphics, down to Display resolution, right three times (Auto, 720p, 1080p, 1440p), then South to keep it
// (the page asks before it keeps a larger size). The harness gives no preferred size, so Auto is the engine's 1080
// lines (1920x1080).
//
//   webgpu     the frame the host reads is 2560x1440 (the cart reconfigured its surface), the logical size and the
//              page's layout unchanged, and the frame is the same picture as the 1080 line one (both compared at
//              640x360)
//   go back    the same picks answered with East: the frame is 1280x720, the last size kept (720p on the way has
//              fewer pixels than Auto and is kept at once; 1080p and 1440p after it are both under the question)
//   control    the same run with CW_TEST_DISPLAY=stuck (the engine before the setting: nothing resizes) stays at the
//              1920x1080 it started at, so the check above must fail there
//   gl         a GL host either follows (wasmcart with the GPU resize: the scene is 2560x1440) or does not (a host
//              from before it: the engine finds its frame was not resized before drawing into it, goes back to the
//              host's size and stops offering the setting). Either way the picture is whole: never a cropped corner
//   gl smaller a size under the frame the host made at load (720p under Auto's 1080 lines): a host that follows gives a
//              1280x720 frame; one that does not keeps its 1920x1080 frame, which the engine finds is larger than
//              asked and goes back to before a smaller picture is drawn into its corner. Control CW_TEST_DISPLAY=grow
//              (only a frame too small is looked for, as v0.129.0 did): the corner picture, which must fail
//   romdev     a deterministic run keeps its fixed size: the setting is not offered and `quality set display 1440`
//              changes nothing
//
//   node tests/display-resolution.mjs [--no-romdev]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'display-resolution');
mkdirSync(OUT, { recursive: true });
const APP = 'shell_settings';
const FRAMES = 160;
// title: down to Settings, South; Settings: South on Graphics opens the page; down to Display resolution; right x3
const press = (frame, b) => [{ frame, buttons: [b] }, { frame: frame + 4, buttons: [] }];
const STEP = [...press(30, 'down'), ...press(40, 'south'), ...press(50, 'south'), ...press(62, 'down'), ...press(72, 'right'), ...press(82, 'right'), ...press(92, 'right')];
const PICK = [...STEP, ...press(110, 'south')]; // keep
const BACK = [...STEP, ...press(110, 'east')];  // go back
const OPEN = STEP.filter((s) => s.frame < 72); // the page open on the Display resolution row, nothing picked
const run = (tag, host, gpu, script, extra = []) => {
  const input = join(OUT, `${tag}.input.json`), state = join(OUT, `${tag}.json`), shot = join(OUT, `${tag}.png`);
  writeFileSync(input, JSON.stringify(script));
  const r = spawnSync('node', [join(ROOT, 'tools/run-cart.mjs'), '--host', host, '--app', APP, '--frames', String(FRAMES), '--gpu', gpu, '--input', input,
    '--state', state, '--shot', shot, ...extra], { encoding: 'utf8', env: process.env });
  if (r.status !== 0) { console.log((r.stdout + r.stderr).split('\n').slice(-25).join('\n')); throw new Error(`${tag}: the run failed`); }
  return { state: JSON.parse(readFileSync(state, 'utf8')), img: readImage(shot), log: r.stdout + r.stderr };
};
// the share of pixels of a (downscaled by box filter to b's size when larger) within 24 levels of b
function alike(a, b) {
  if (a.w % b.w || a.h % b.h || a.w / b.w !== a.h / b.h) return 0;
  const k = a.w / b.w;
  let same = 0;
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
    let ok = true;
    for (let c = 0; c < 3 && ok; c++) {
      let s = 0;
      for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += a.rgba[4 * ((y * k + j) * a.w + x * k + i) + c];
      ok = Math.abs(s / (k * k) - b.rgba[4 * (y * b.w + x) + c]) <= 24;
    }
    if (ok) same++;
  }
  return same / (b.w * b.h);
}
const lit = (img) => { let n = 0; for (let i = 0; i < img.rgba.length; i += 4) if (img.rgba[i] + img.rgba[i + 1] + img.rgba[i + 2] > 300) n++; return n / (img.w * img.h); };
// Two frames of the same page at two sizes, both box-filtered to 640x360 (ka, kb: each one's factor): the overlap over
// the union of their lit pixels (the text), with the setting rows blanked (18% to 68% of the height: two of them say
// another size, and the page centres its two columns on the widest name and value, so every row moves sideways a
// little with them; the title above, and Back, the plate and the hint below, do not move). The page is mostly dark,
// so agreement over every pixel proves little: the text must be in the same places.
function textOverlap(imgA, ka, imgB, kb) {
  const half = (img, k) => { const w = img.w / k, h = img.h / k, o = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) { let t = 0; for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) t += img.rgba[4 * ((y * k + j) * img.w + x * k + i) + c]; o[4 * (y * w + x) + c] = t / (k * k); }
    return { w, h, rgba: o }; };
  const a = half(imgA, ka), b = half(imgB, kb);
  if (a.w !== b.w || a.h !== b.h) return 0;
  for (const im of [a, b]) for (let y = Math.floor(im.h * 0.18); y < Math.floor(im.h * 0.68); y++) for (let x = 0; x < im.w; x++) im.rgba.fill(0, 4 * (y * im.w + x), 4 * (y * im.w + x) + 3);
  let both = 0, either = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    const la = a.rgba[i] + a.rgba[i + 1] + a.rgba[i + 2] > 240, lb = b.rgba[i] + b.rgba[i + 1] + b.rgba[i + 2] > 240;
    if (la && lb) both++;
    if (la || lb) either++;
  }
  return either ? both / either : 0;
}
let fail = 0;
const bad = (m) => { fail++; console.log('FAIL ' + m); };
const view = (s) => s['cw.view'], disp = (s) => s['cw.display'];

// WebGPU: the pick resizes the frame
const base = run('webgpu-open', 'chromium', 'webgpu', OPEN);
const pick = run('webgpu-1440', 'chromium', 'webgpu', PICK);
const bv = view(base.state), pv = view(pick.state);
if (base.img.w !== 1920 || base.img.h !== 1080 || bv[2] !== 1920 || bv[3] !== 1080) bad(`webgpu: the run does not start at 1920x1080 (frame ${base.img.w}x${base.img.h}, view ${bv})`);
const resized = pick.img.w === 2560 && pick.img.h === 1440 && pv[2] === 2560 && pv[3] === 1440 && disp(pick.state)[0] === 1440 && disp(pick.state)[1] === 0;
if (!resized) bad(`webgpu: picking 1440p did not give a 2560x1440 frame (frame ${pick.img.w}x${pick.img.h}, view ${pv}, display ${disp(pick.state)})`);
if (pv[0] !== bv[0] || pv[1] !== bv[1]) bad(`webgpu: the logical size moved (${bv[0]}x${bv[1]} to ${pv[0]}x${pv[1]})`);
// the same page, sharper: what does not depend on the rows' text must be where it was
if (resized) {
  const textShare = lit(pick.img);
  if (!(textShare > 0.01)) bad(`webgpu: the 1440 line frame is nearly empty (${(textShare * 100).toFixed(2)}% lit)`);
  // 2560x1440 against 1920x1080 is 4:3: compare both at 640x360
  const iou = textOverlap(pick.img, 4, base.img, 3);
  if (iou < 0.8) bad(`webgpu: the 1440 line frame is not the 1080 line picture (the text overlaps ${(iou * 100).toFixed(1)}% at 640x360; a cropped or stretched frame)`);
  else console.log(`ok   webgpu: Display resolution 1440p in the Graphics page gives a 2560x1440 frame, ${bv[0]}x${bv[1]} logical as before, the same picture (text overlap ${(iou * 100).toFixed(1)}% at 640x360)`);
}
// the question answered with East: the last size kept (720p, on the way: fewer pixels than Auto, so no question)
{
  const back = run('webgpu-back', 'chromium', 'webgpu', BACK);
  const kv = view(back.state), kd = disp(back.state);
  if (back.img.w !== 1280 || back.img.h !== 720 || kv[2] !== 1280 || kd[0] !== 720) bad(`webgpu: East under the question did not go back to 1280x720 (frame ${back.img.w}x${back.img.h}, view ${kv}, display ${kd})`);
  else console.log('ok   webgpu: East under "Keep 2560x1440?" goes back to the 1280x720 kept before it');
}
// the control: nothing resizes, so the checks above must fail
const stuck = run('webgpu-stuck', 'chromium', 'webgpu', PICK, ['--env', JSON.stringify({ CW_TEST_DISPLAY: 'stuck' })]);
if (stuck.img.w === 2560 || view(stuck.state)[2] === 2560) bad('CONTROL PASSED: CW_TEST_DISPLAY=stuck still resized the frame');
else console.log(`ok   control CW_TEST_DISPLAY=stuck: the frame stays ${stuck.img.w}x${stuck.img.h}`);

// GL: followed, or refused before a frame was drawn into the wrong size
const glBase = run('gl-open', 'chromium', 'gl', OPEN);
const gl = run('gl-1440', 'chromium', 'gl', PICK);
const gv = view(gl.state), gd = disp(gl.state);
if (gd[1] === 1) { // a host from before the GPU resize
  if (gv[2] !== 1920 || gv[3] !== 1080 || gd[0] !== 0) bad(`gl: refused, but the output is not back at the host's size (view ${gv}, display ${gd})`);
  const share = alike(gl.img, glBase.img);
  if (share < 0.995) bad(`gl: after the refusal the frame is not the page as it was (${(share * 100).toFixed(2)}% agree)`);
  else console.log(`ok   gl: this host does not resize a GL cart's frame; the engine went back to 1920x1080 before drawing and the page is whole (${(share * 100).toFixed(2)}% agree)`);
} else if (gv[2] === 2560 && gv[3] === 1440 && gd[0] === 1440) {
  console.log('ok   gl: the host followed, the scene is 2560x1440');
} else bad(`gl: neither resized nor refused (view ${gv}, display ${gd})`);

// GL, a smaller size than the frame the host made at load: followed (a 1280x720 frame), or refused before a smaller
// picture is drawn into the corner of the frame the host kept
{
  const SMALL = STEP.filter((s) => s.frame < 82); // right once: 720p, under Auto's 1080 lines, kept at once
  const whole = (r) => {
    const v = view(r.state), d = disp(r.state);
    if (d[1] === 1) { // the host kept its frame: back at the size before, the page as it was
      if (v[2] !== 1920 || v[3] !== 1080 || d[0] !== 0) return `refused, but the output is not back at the host's size (view ${v}, display ${d})`;
      const share = alike(r.img, glBase.img);
      return share < 0.995 ? `after the refusal the frame is not the page as it was (${(share * 100).toFixed(2)}% agree)` : '';
    }
    if (v[2] !== 1280 || v[3] !== 720 || d[0] !== 720) return `neither resized nor refused (view ${v}, display ${d})`;
    if (r.img.w !== 1280 || r.img.h !== 720) return `the game draws 1280x720 into a ${r.img.w}x${r.img.h} frame (a picture in the corner of the frame the host kept)`;
    const iou = textOverlap(r.img, 2, glBase.img, 3);
    return iou < 0.8 ? `the 720 line frame is not the 1080 line picture (the text overlaps ${(iou * 100).toFixed(1)}% at 640x360)` : '';
  };
  const small = run('gl-720', 'chromium', 'gl', SMALL);
  const why = whole(small);
  if (why) bad('gl smaller: ' + why);
  else console.log(disp(small.state)[1] === 1 ? 'ok   gl smaller: this host keeps its 1920x1080 frame; the engine went back to it before drawing a 1280x720 picture into its corner'
    : 'ok   gl smaller: the host followed, the frame is 1280x720 and the same picture');
  if (disp(small.state)[1] === 1) { // the control only means something on a host that does not follow
    const ctl = run('gl-720-grow', 'chromium', 'gl', SMALL, ['--env', JSON.stringify({ CW_TEST_DISPLAY: 'grow' })]);
    const cw = whole(ctl);
    if (!cw) bad('CONTROL PASSED: CW_TEST_DISPLAY=grow (only a frame too small is looked for) still gave a whole picture');
    else console.log('ok   control CW_TEST_DISPLAY=grow: ' + cw);
  }
}

// a deterministic run (romdev's load): a fixed size, nothing offered
if (!process.argv.includes('--no-romdev')) {
  const det = run('romdev-det', 'romdev', 'gl', OPEN, ['--start-cmds', '@90 quality set display 1440']);
  const dv = view(det.state);
  if (disp(det.state)[0] !== 0 || dv[2] !== 1920 || dv[3] !== 1080) bad(`romdev: a deterministic run changed size (view ${dv}, display ${disp(det.state)})`);
  else console.log(`ok   romdev: a deterministic run keeps its ${dv[2]}x${dv[3]} frame, the setting is not offered`);
}
console.log(fail ? `display-resolution: ${fail} failures` : 'ok   display-resolution (WebGPU resizes and goes back, the control does not resize, GL is whole larger and smaller, a deterministic run is fixed)');
process.exit(fail ? 1 : 0);
