// The built-in loading screen never stands still, and a long init never shares a frame with the first warm-up step
// (src/platform/sdl_common.c), on GL and WebGPU with samples/loading_phase loaded as a player's host loads it (the
// warm-up spread over frames), on two hosts: native (tools/run-cart.mjs --warmup-spread, the fixed 1/60 s clock; what CI
// runs, on Mesa's software renderers) and romdev (the cart, loaded with no seed):
//   - init alone: the app's init and its first warm-up step run in different frames (lp.init_frame < lp.warm_frame),
//     and a scene app's main scene loads in a frame before the init (the sample is one: init in frame 2, after the
//     loading screen's first frame and the scene's);
//     a deterministic load (a test) still runs both in its first frame (equal);
//   - motion: in a loading phase whose bar stands still (LP_STEP_HOLD: a piece every 40 frames), two consecutive
//     frames differ on the bar's row (the light sweeping over it), and the stage's seconds appear once it has run
//     past 1.5 s (the pixels right of the label, under the bar's right end, change from the page's colour).
// Controls, each must fail its bound: CW_TEST_LOADING_INIT_SHARED=1 (init and the first step in one frame, as before);
// CW_TEST_LOADING_STILL=1 (the screen as it was: two consecutive frames the same, no seconds).
// Run: node tests/loading-screen.mjs [--gpu gl|webgpu] [--hosts native,romdev]   (romdev: 127.0.0.1:7331; ROMDEV_URL
// overrides). Hosts default to native and romdev, native alone under CW_TEST_GPU=software (CI has no romdev server).
import { request as httpRequest } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';
import { ROMDEV_URL } from '../tools/lib/romdev-url.mjs';
import { wgpuPin } from '../tools/lib/wgpu-pin.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), OUT = join(ROOT, 'out/gate/loading-screen');
const CART = process.env.LS_CART || join(ROOT, 'build/cart-wgpu/carts/loading_phase.wasc');
const BASE = new URL(ROMDEV_URL);
mkdirSync(OUT, { recursive: true });
const arg = (n) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const gpus = arg('--gpu') ? [arg('--gpu')] : ['gl', 'webgpu'];
const hosts = (arg('--hosts') || (process.env.CW_TEST_GPU === 'software' ? 'native' : 'native,romdev')).split(',');
const HOLD = 40, LOAD_AT = 20;

function post(tool, args, session) {
  const body = JSON.stringify(args);
  return new Promise((ok, fail) => {
    const req = httpRequest({ host: BASE.hostname, port: BASE.port || 80, path: `/tool/${tool}`, method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-romdev-session': session,
        'x-romdev-agent': process.env.CW_ROMDEV_AGENT || 'cartwheel-loading-screen' } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        clearTimeout(timer);
        let b;
        try { b = JSON.parse(text); } catch { b = text; }
        if (res.statusCode < 200 || res.statusCode >= 300 || (b && b.isError)) fail(new Error(`romdev ${tool}: ${typeof b === 'string' ? b : JSON.stringify(b).slice(0, 1500)}`));
        else ok(b);
      });
    });
    const timer = setTimeout(() => req.destroy(new Error(`romdev ${tool}: no reply in 600 s`)), 600000);
    req.on('error', (e) => { clearTimeout(timer); fail(new Error(`romdev at ${BASE.origin} ${tool}: ${e.message} (is the server running?)`)); });
    req.end(body);
  });
}

/** one load of the sample (seeded: deterministic; else a player's spread warm-up) with env through the first command;
 * fn(session) does the run's steps */
async function load(gpu, label, env, seeded, fn) {
  const session = `cw-loading-screen-${process.pid}-${label}-${gpu}`;
  const first = `env ${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ')}`;
  const loaded = await post('loadMedia', { platform: 'wasmcart', path: CART, firstCommand: first, gpuPower: wgpuPin().power, wgpu: gpu === 'webgpu',
    ...(seeded ? { deterministicSeed: 1, deterministicStepMs: 1000 / 60 } : {}) }, session);
  try {
    if (loaded.firstCommandReply === undefined) throw new Error('romdev: firstCommand was not delivered');
    if (loaded.gpu !== gpu) throw new Error(`romdev: the cart runs on ${loaded.gpu}, not ${gpu}`);
    return await fn(session);
  } finally {
    await post('host', { op: 'shutdown' }, session).catch(() => {});
  }
}
const fields = async (session, names) => {
  const out = {};
  for (const name of names) out[name] = (await post('wasm', { op: 'read', name }, session)).value;
  return out;
};
/** one native run of the sample for `frames` frames (tools/run-cart.mjs: the fixed 1/60 s clock; seeded: a test run,
 * the warm-up in frame 1; else spread as a player gets it); its debug fields, with extra run-cart arguments */
function native(gpu, label, env, seeded, frames, extra = []) {
  const state = join(OUT, `${label}.${gpu}.native.json`);
  const a = [join(ROOT, 'tools/run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'loading_phase', '--frames', String(frames),
    '--state', state, '--env', JSON.stringify(Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)]))), ...extra];
  if (!seeded) a.push('--warmup-spread');
  const r = spawnSync('node', a, { encoding: 'utf8', cwd: ROOT, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`native ${label} ${gpu}: run-cart exited ${r.status}: ${(r.stderr || r.stdout || '').slice(-1500)}`);
  return JSON.parse(readFileSync(state, 'utf8'));
}
/** frames of a CW_FRAME_DUMP file at scale 1 (src/platform/native.c: "CWFD", width, height, 0, then RGB rows) */
function dumpFrames(path) {
  const b = readFileSync(path), w = b.readUInt32LE(4), h = b.readUInt32LE(8), n = w * h * 3, out = [];
  if (b.readUInt32LE(0) !== 0x44465743) throw new Error(`${path}: not a frame dump`);
  for (let o = 16; o + n <= b.length; o += n) {
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0, j = o; i < w * h; i++, j += 3) rgba[i * 4] = b[j], rgba[i * 4 + 1] = b[j + 1], rgba[i * 4 + 2] = b[j + 2], rgba[i * 4 + 3] = 255;
    out.push({ w, h, rgba });
  }
  return out;
}
/** the native motion run: the phase's first piece lands about frame 66 (its 40th step) and the next about 106, so frames
 * A and A+1 are two consecutive frames of a held bar (one run, every frame from A dumped); a second run to LATE puts
 * the stage (Building the scene, from the first piece) more than 1.5 s on */
const NATIVE_A = 80, NATIVE_LATE = 200;
function nativeShots(gpu, label, env) {
  const e = { LP_LOAD_AT: LOAD_AT, LP_LOAD_N: 8, LP_STEP_HOLD: HOLD, ...env }, dump = join(OUT, `${label}.${gpu}.cwfd`);
  rmSync(dump, { force: true });
  const s = native(gpu, `${label}-ab`, { ...e, CW_FRAME_DUMP: dump, CW_FRAME_DUMP_FROM: NATIVE_A, CW_FRAME_DUMP_SCALE: 1 }, false, NATIVE_A + 1);
  /* both frames in one held piece: a piece already built and the last step (frame A+1's) not one that built the next */
  if (!(s['lp.pieces'] >= 1 && s['lp.steps'] % HOLD !== 0)) throw new Error(`native ${label} ${gpu}: frames ${NATIVE_A}-${NATIVE_A + 1} are not in a held piece (steps ${s['lp.steps']}, pieces ${s['lp.pieces']}): move NATIVE_A`);
  const fr = dumpFrames(dump);
  rmSync(dump, { force: true });
  if (fr.length !== 2) throw new Error(`native ${label} ${gpu}: ${fr.length} frames dumped, 2 wanted`);
  const late = join(OUT, `${label}-late.${gpu}.native.png`);
  const l = native(gpu, `${label}-late`, e, false, NATIVE_LATE, ['--shot', late]);
  return { a: fr[0], b: fr[1], late, loading: s['lp.loading'] && l['lp.loading'], bar: l['cw.loading'] };
}

/** the frames the init and the first warm-up step ran in */
const romdevInitFrames = (gpu, label, env, seeded) => load(gpu, label, { LP_UNUSED: 1, ...env }, seeded, async (s) => {
  await post('frame', { op: 'step', frames: 12 }, s);
  return fields(s, ['lp.init_frame', 'lp.warm_frame']);
});
/** two consecutive frames early in a held piece, and a frame past 1.5 s into the phase: { a, b, late, loading } */
const romdevShots = (gpu, label, env) => load(gpu, label, { LP_LOAD_AT: LOAD_AT, LP_LOAD_N: 8, LP_STEP_HOLD: HOLD, ...env }, false, async (s) => {
  await post('frame', { op: 'step', frames: 8 }, s); /* (the sample's fields exist once its init has run) */
  const st = await post('frame', { op: 'step', frames: 600, stopWhen: { field: 'lp.steps', atLeast: 1 }, fields: ['lp.steps'] }, s); /* (the phase's first step: lp.loading is 1 in the start's warm-up too) */
  if (!st.stopped) throw new Error(`${label}: the loading phase never began`);
  await post('frame', { op: 'step', frames: 3 }, s);
  const a = join(OUT, `${label}-a.${gpu}.png`), b = join(OUT, `${label}-b.${gpu}.png`), late = join(OUT, `${label}-late.${gpu}.png`);
  await post('frame', { op: 'stepAndShot', frames: 1, path: a }, s);
  await post('frame', { op: 'stepAndShot', frames: 1, path: b }, s);
  await post('frame', { op: 'step', frames: 150 }, s); /* past 1.5 s into the phase's stage (the phase began about 5 frames ago, its stage with its first piece, HOLD frames in) */
  await post('frame', { op: 'stepAndShot', frames: 1, path: late }, s);
  const f = await fields(s, ['lp.loading', 'cw.loading']);
  return { a, b, late, loading: f['lp.loading'], bar: f['cw.loading'] };
});
/** pixels that differ between two shots, and between a shot and the page's colour right of the label (where the
 * seconds go: the right half of the bar's width, the label's rows) */
const image = (p) => (typeof p === 'string' ? readImage(p) : p);
function differ(pa, pb) {
  const A = image(pa), B = image(pb);
  if (A.w !== B.w || A.h !== B.h) return Infinity;
  let n = 0;
  for (let i = 0; i < A.w * A.h * 4; i += 4) if (A.rgba[i] !== B.rgba[i] || A.rgba[i + 1] !== B.rgba[i + 1] || A.rgba[i + 2] !== B.rgba[i + 2]) n++;
  return n;
}
function secondsInk(p) {
  const im = image(p);
  /* the screen's layout (loading_screen): bar 60% of the width (at most 420 px of a 540-high canvas) centred, at half the
   * height; the label 14 px of 540 below it, 16 px of 540 tall */
  const s = im.h / 540, bw = Math.min(im.w * 0.6, 420 * s), x0 = Math.round((im.w + bw) / 2 - bw * 0.25), x1 = Math.round((im.w + bw) / 2);
  const y0 = Math.round(im.h / 2 + 14 * s), y1 = Math.round(im.h / 2 + 34 * s);
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * im.w + x) * 4;
    if (Math.abs(im.rgba[i] - 16) > 8 || Math.abs(im.rgba[i + 1] - 19) > 8 || Math.abs(im.rgba[i + 2] - 26) > 8) n++;
  }
  return n;
}

let fail = 0;
const check = (ok, msg) => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
for (const host of hosts) for (const gpu of gpus) {
  if (host !== 'native' && host !== 'romdev') throw new Error(`--hosts: ${host} (native or romdev)`);
  const initFrames = host === 'native' ? async (g, label, env, seeded) => native(g, label, { LP_UNUSED: 1, ...env }, seeded, 12) : romdevInitFrames;
  const shots = host === 'native' ? async (g, label, env) => nativeShots(g, label, env) : romdevShots;
  const p = await initFrames(gpu, 'init', {}, false), c = await initFrames(gpu, 'init-control', { CW_TEST_LOADING_INIT_SHARED: 1 }, false);
  const d = await initFrames(gpu, 'init-test', {}, true);
  const alone = (f) => f['lp.init_frame'] >= 2 && f['lp.warm_frame'] > f['lp.init_frame'];
  check(alone(p), `loading-screen ${host} ${gpu}: a player's load runs init in frame ${p['lp.init_frame']}, the first warm-up step in frame ${p['lp.warm_frame']} (a later one wanted)`);
  check(!alone(c), `loading-screen ${host} ${gpu} control (CW_TEST_LOADING_INIT_SHARED=1): init frame ${c['lp.init_frame']}, first step frame ${c['lp.warm_frame']}, must fail the bound`);
  check(d['lp.init_frame'] === d['lp.warm_frame'] && d['lp.init_frame'] >= 0, `loading-screen ${host} ${gpu}: a test run (seeded) runs both in frame ${d['lp.init_frame']}/${d['lp.warm_frame']} (one frame wanted)`);
  const m = await shots(gpu, 'motion', {}), mc = await shots(gpu, 'motion-control', { CW_TEST_LOADING_STILL: 1 });
  const moved = differ(m.a, m.b), movedC = differ(mc.a, mc.b), ink = secondsInk(m.late), inkC = secondsInk(mc.late);
  check(m.loading === 1 && moved > 0, `loading-screen ${host} ${gpu}: two consecutive frames of a held bar differ in ${moved} px (loading ${m.loading}, bar ${JSON.stringify(m.bar)})`);
  check(ink > 0, `loading-screen ${host} ${gpu}: past 1.5 s the stage's seconds show (${ink} px of ink right of the label)`);
  check(mc.loading === 1 && movedC === 0 && inkC === 0, `loading-screen ${host} ${gpu} control (CW_TEST_LOADING_STILL=1): ${movedC} px differ, ${inkC} px of seconds, must fail both bounds`);
}
process.exit(fail ? 1 : 0);
