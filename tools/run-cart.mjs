// Run one cartwheel app on one host for N frames on the fixed 1/60 s clock,
// with an optional input script (pads 0-3, keys, pointer), and capture the last frame and the
// named debug state. The same request on every host is how cartwheel proves
// native and cart builds agree.
//
//   node tools/run-cart.mjs --host native|romdev|chromium|wcnative --app hello
//        --frames 120 [--input script.json] [--shot out.png] [--state out.json]
//
// Native and romdev accept --seed N (unsigned 32-bit host seed).
// Frame N means "after N engine frames": the app's frame counter reads N.
//   native    build/native/samples/<app>, CW_FRAMES / CW_SCREENSHOT / CW_DEBUG_DUMP / CW_INPUT
//   romdev    the MCP server's HTTP tool route (127.0.0.1:7331), deterministic load
//             (its load runs frame 1, so N-1 steps follow); one session per run. A call
//             waits CW_ROMDEV_TIMEOUT_MS (default 300000) plus CW_ROMDEV_FRAME_MS (default 500)
//             for each frame it steps
//             (ROMDEV_URL: another server). --flash-from K --flash-out FILE: frames K..N are one
//             frame({op:'flash'}) call, its result in FILE (tools/flash-check.mjs --host romdev)
//   chromium  wasmcart's CartHostWeb in headless Chromium (Playwright), served
//             cross-origin isolated (threads need SharedArrayBuffer); the host's
//             clock is pinned to frame*1000/60. CW_CHROMIUM_GPU=<PCI address>
//             runs it on that GPU alone (tools/lib/chromium.mjs),
//             CW_CHROMIUM_ARGS adds flags; it never falls back to SwiftShader.
//             --gl-audit [file] checks every draw for out-of-range GPU reads
//             and query misuse (tools/lib/gl-audit.js); --gl-audit-errors
//             also reads glGetError after every call (slow); --init-script
//             <file> runs a page script before the cart (window.__cwDump is
//             written to out/init-script-dump.json)
//   wcnative  wasmcart-native's wasmcart-run --fixed-step --shot (no input, no state); XAUTHORITY
//             is filled in from /run/user/<uid> when the shell has none (it would wait on the display).
//             CW_WORKERS gives its cart the job pool a native run gets (tools/lib/gpu-sandbox.mjs)
//
// --until-tick N: Chromium stops on exactly cw.tick N, with --frames as a hard limit.
// --startup-field NAME: Chromium wall times and debug values for tools/bench-startup.mjs
// --warmup-spread: the app's warm-up spread over frames under the loading screen, as a player
// gets it (native, chromium, wcnative, and romdev, loaded with no seed; test runs otherwise do it all in frame 1).
//
// --log FILE: the run's log (native: the app's stderr; wcnative: the player's), what a cart
// that reports no state (wcnative) can still say. CW_RUN_TIMEOUT_MS bounds wcnative runs too.
//
// --end-cmds "a;b" --end-out FILE (native): debug requests run after the last frame, one JSON reply per line
// into FILE (how tools/check-text.mjs reads the `text` request's list of every size the last frame drew).
//
// --allow-skipped: a run where three.c skipped draws (debug field render.skipped) does not fail
// (every run fails on one otherwise: a test that skips on purpose says so).
//
// --gpu gl|webgpu (default gl): the graphics backend (cartwheel/gpu.h). webgpu runs the native
// build with CW_GPU=webgpu and the dual carts (build/cart-wgpu) on WebGPU, and holds
// every host to the test GPU (tools/lib/wgpu-pin.mjs): a run that lands on another adapter fails
// before it draws (romdev, chromium) or as soon as the adapter is known (native, wcnative). It also
// fails on any WebGPU error the engine counted (debug field cw.gpu.errors), naming the first
// (cw.gpu.first_error); --allow-gpu-errors keeps such a run (a test that causes errors on purpose).
//
// Input script (JSON): [{ "frame": 30, "buttons": ["south"], "axes": { "lx": 1 } }, ...]
// Each entry sets the WHOLE input state from that frame on. Frame numbers are
// 1-based engine frames (>= 1; romdev's load already ran frame 0). Optional:
//   "keys":    ["space", "d", 79]       keys held (SDL scancodes / names below)
//   "mouse":   { "x": 320, "y": 180, "buttons": ["left", "right"] }   pointer slot 0
//   "touches": [{ "id": 1, "x": 100, "y": 280 }]   fingers, wasmcart pointer slots 1-9
//              (pointer positions are the app's LOGICAL pixels, cw_window_size; a cart's
//              host gets them scaled to its framebuffer, cw.view, cw_app_desc.render_scale)
//   "wheel":   1  or  { "x": 0, "y": -2 }   notches, +y up, THIS frame only
//   "pad2":    { "buttons": ["south"], "axes": { "lx": 1 } }   pad 1 (a second player; absent: not connected)
//   "pad3", "pad4": the same for pads 2 and 3 (the third and fourth players)
//   "text":    "hello"   text typed THIS frame (CW_EVENT_TEXT; the cart must have
//              text input started, as a focused text field does)
// Absent keys/mouse/touches mean none held. Per host: native writes them into
// the CW_INPUT file; chromium calls CartHostWeb keyDown/keyUp/setPointer/wheel;
// romdev holds keys on its pad sets and sequence steps (input keys, scancodes; romdev 0.155.0 or later,
// an older server drops them and the run fails saying so) and uses input({op:'pointer'}) and
// input({op:'wheel'}); text cannot be injected there (gates with text skip romdev).
import { spawn, spawnSync } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, existsSync, realpathSync, statSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage, writePng } from './lib/png.mjs';
import { launchChromium } from './lib/chromium.mjs';
import { wgpuPin, glPin, scrubDisplay } from './lib/wgpu-pin.mjs';
import { tempDir } from './lib/tmp.mjs';
import { enterGpuSandbox, showCartWorkers } from './lib/gpu-sandbox.mjs';
import { workersOverride } from './lib/workers.mjs';
import { killTree } from './lib/gpu-guard.mjs';
import { ROMDEV_URL } from './lib/romdev-url.mjs'; // also counts this run's romdev requests and passes romdev's floodWarning on (romdev-watch.mjs)
import { wcnativePlayer, wcnativeWgpuPlayer } from './lib/wcnative.mjs';

// a killed run-cart stops its player too (a wasmcart-run waiting on --shot ran on uncapped as an orphan)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.once(sig, () => { killTree(); process.exit(128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 })[sig]); });

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// CW_PROJECT_ROOT: run the apps of another tree built with this engine (a games
// repository: its build/ and out/ sit where this checkout's do); default this checkout
const PROJ = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : ROOT;
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
const host = args.host, app = args.app, frames = +args.frames || 60;
if (args.seed !== undefined && (host === 'native' || host === 'romdev')) {
  if (typeof args.seed !== 'string' || !/^\d+$/.test(args.seed) || Number(args.seed) > 0xffffffff)
    throw Error('--seed requires an unsigned 32-bit integer');
  args.seed = String(Number(args.seed)); // CW_SEED is parsed with base detection
}
const untilTick=args['until-tick']===undefined?undefined:Number(args['until-tick']);
if (untilTick!==undefined && (host!=='chromium' || typeof args['until-tick']!=='string' ||
    !Number.isSafeInteger(untilTick) || untilTick<1 || typeof args.frames!=='string' || !Number.isSafeInteger(+args.frames) || +args.frames<1))
  throw Error('--until-tick requires Chromium, a positive tick and an explicit positive --frames limit');
const startupField=args['startup-field'];
if (args['profile-calls']!==undefined && (!startupField || args['profile-calls']!==true))
  throw Error('--profile-calls requires --startup-field NAME');
if (startupField!==undefined && (host!=='chromium' || typeof startupField!=='string' ||
    !/^[\w.-]+$/.test(startupField) || !Number.isInteger(frames) || frames<1 || frames>600))
  throw Error('--startup-field NAME requires Chromium and 1..600 frames');
const simulate = !!args.simulate;
if (simulate && (host !== 'native' || args.shot || args.gpu || args['warmup-spread']))
  throw Error('--simulate requires --host native without --shot, --gpu or --warmup-spread');
if (!simulate) await enterGpuSandbox();
if (args['end-cmds'] && host !== 'native') { console.error('--end-cmds is a native run'); process.exit(2); }
// --start-cmds "a;b": debug-channel requests posted at load, request i answered at the
// start of frame i + 2 on every host (a cart host runs frame 1 on load): how a test
// says what a real host would (touch_primary 1 for a phone). A request written
// "@N cmd" is answered at the start of frame N instead (N >= 2; native, chromium,
// wcnative, romdev): a mid-run change such as a graphics preset
const startCmds = typeof args['start-cmds'] === 'string' ? args['start-cmds'].split(';').filter(Boolean) : [];
// [k, text]: request posted before loop step k (0-based; answered at the start of frame k + 1)
const startPlan = startCmds.map((c, i) => {
  const m = /^@(\d+)\s*(.*)$/.exec(c);
  if (m && +m[1] < 2) throw new Error(`--start-cmds: "${c}": a request runs at frame 2 or later`);
  return m ? [+m[1] - 1, m[2]] : [i + 1, c];
});
const timedCmds = startCmds.some((c) => c.startsWith('@'));
// --flash-from K --flash-out FILE (romdev): the photosensitive flash check of frames K..N (romdev frame({op:'flash'}),
// tools/flash-check.mjs reads FILE); --flash-keep F keeps the checked frames there (CW_FRAME_DUMP), --flash-opts JSON
// its bounds ({maxRise, ...}), --scale its box filter (default about 240 wide: 8 at 1920)
const flashFrom = args['flash-from'] ? +args['flash-from'] : 0;
if (flashFrom && (host !== 'romdev' || !args['flash-out'] || !(flashFrom >= 2 && flashFrom <= frames))) {
  console.error('--flash-from K (2 <= K <= --frames) --flash-out FILE is a romdev run'); process.exit(2);
}
// --env '{"NAME":"value"}': a test's environment variables on every host. Native runs get them in their process
// environment; a cart gets the debug channel's env request (src/core/env.c), riding on a request it is sent anyway
// so no host's frames move: before frame 1 with the first request on Chromium and wasmcart-native, with the load on romdev
// (loadMedia firstCommand, answered in frame 1, which its load runs)
const cartEnv = typeof args.env === 'string' ? JSON.parse(args.env) : {};
const envQuote = (v) => (/^[^\s"\\()]+$/.test(v) ? v : `"${v.replace(/[\\"]/g, (c) => '\\' + c)}"`);
const envReq = Object.keys(cartEnv).length ? 'env ' + Object.entries(cartEnv).map(([k, v]) => `${k}=${envQuote(String(v))}`).join(' ') : null;
const withEnv = (cmd) => (envReq ? (cmd ? `${envReq} -- ${cmd}` : envReq) : cmd);
// --frame-hz: the virtual render rate (default 60); fixed ticks stay at the app's rate
const frameHz = +args['frame-hz'] || 60;
// --warmup-spread: the warm-up spread over frames under the loading screen, as a player gets it
// (test runs otherwise do it all in frame 1); the frames it takes vary with the machine's speed,
// so the state's ticks say where the game is
const spread = !!args['warmup-spread'];
// the request a cart host with a real clock posts before frame 1, for what a deterministic run gets from its flag: the whole
// warm-up in that frame (not with --warmup-spread) and quality locked, so Auto cannot step by how fast this machine ran.
// --keep-auto leaves quality alone (the control of tests/quality-lock.mjs)
const firstCmd = withEnv(args['keep-auto'] ? (spread ? null : 'warmup_spread 0') : spread ? 'quality lock' : 'test_run');
const gpu = args.gpu === 'webgpu' || args.gpu === 'wgpu' ? 'webgpu' : 'gl';
if (args.gpu && args.gpu !== true && !['gl', 'webgpu', 'wgpu'].includes(args.gpu)) { console.error('--gpu gl|webgpu'); process.exit(2); }
const pin = gpu === 'webgpu' ? wgpuPin() : null;
if (!host || !app) { console.error('usage: run-cart.mjs --host <native|romdev|chromium|wcnative> --app <name> --frames N'); process.exit(2); }
// (a project built in the tree, samples/<app>/ with its own CMakeLists.txt, has its executable inside that directory)
const isFile = (p) => existsSync(p) && statSync(p).isFile();
// (an app of a CW_PROJECT_DIR build sits under build/native/project/: its apps/<app>.json names it)
const appBinary = () => { try { return JSON.parse(readFileSync(join(PROJ, 'build/native/apps', `${app}.json`), 'utf8')).binary; } catch { return null; } };
const nativeExe = args.exe ? resolve(args.exe) : ['samples', 'tests/unit', 'games', 'editor', `samples/${app}`].map((d) => join(PROJ, 'build/native', d, app)).find(isFile) ||
  appBinary() || join(PROJ, 'build/native/samples', app);
// Every cart is the DUAL one (GL + WebGPU imports, build/cart-wgpu). A --gpu gl run on romdev or
// Chromium tells it to render with GL (wgpu: false; --dual-gl says so explicitly), wasmcart-native with WASMCART_NO_WGPU=1.
const dualGl = ['romdev', 'chromium'].includes(host) && gpu === 'gl';
if (args['dual-gl'] && !dualGl) { console.error('--dual-gl is a romdev or chromium --gpu gl run'); process.exit(2); }
const cart = args.cart ? resolve(args.cart) : join(PROJ, 'build/cart-wgpu/carts', `${app}.wasc`);
const script = args.input ? JSON.parse(readFileSync(args.input, 'utf8')) : [];
const installed = existsSync(join(ROOT, 'lib/cmake/cartwheel/cartwheel-sdk-info.cmake'));
const OUT = join(installed && !process.env.CW_PROJECT_ROOT ? process.cwd() : PROJ, 'out');

import { validateInput, nativeInput, mask, WC_BITS, scancodes, mouseMask, wheelOf } from './lib/input-script.mjs';
validateInput(script);

function result(obj) { console.log(JSON.stringify({ ...obj, gpu: simulate ? 'none' : gpu, ...(adapterSeen ? { adapter: adapterSeen } : {}) })); }
let adapterSeen = null;

// a run's own report: draws three.c could not make (render.skipped: a state the
// program table lacks, a program refused as incomplete, an extension with no
// hook) fail it on every host and backend, since every host skipping the same
// draws agrees with itself (--allow-skipped: a test that skips on purpose);
// for WebGPU, the backend it used and the errors it counted
function checkWgpuState(where, state) {
  if (state && state['render.skipped'] && !args['allow-skipped'])
    throw new Error(`${where}: three.c skipped ${state['render.skipped']} draw(s) (see the log: render3d names the reason)`);
  if (!pin || !state) return;
  if (state['cw.gpu.api'] !== undefined && state['cw.gpu.api'] !== 2) throw new Error(`${where}: ran on ${state['cw.gpu.api'] === 1 ? 'GL' : 'no GPU API'}, not WebGPU`);
  if (state['cw.gpu.errors'] && !args['allow-gpu-errors']) {
    const first = firstGpuError(state);
    throw new Error(`${where}: ${state['cw.gpu.errors']} WebGPU error(s)${first ? `; the first (frame ${state['cw.gpu.first_error_frame']}): ${first}` : ' (see the log)'}`);
  }
}
/** the run's first WebGPU error as text, or '' (debug field cw.gpu.first_error, 512 NUL-padded bytes: a native dump
 * and the debug channel give them as hex, romdev as the text) */
function firstGpuError(state) {
  const v = state && state['cw.gpu.first_error'];
  if (typeof v !== 'string') return '';
  const text = v.length === 1024 && /^[0-9a-f]*$/i.test(v) ? Buffer.from(v, 'hex').toString('utf8') : v;
  return text.replace(/\0[\s\S]*$/, '');
}

// spawnSync's result shape ({ status, signal, stdout, stderr, error }) from an async run bounded by a timeout:
// SIGTERM at the timeout, SIGKILL `grace` ms later if it is still running (error.code ETIMEDOUT either way;
// `killed` = the grace it ignored when it had to be killed)
function runTimed(exe, env, timeout, grace) {
  return new Promise((res) => {
    const child = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false, killed = 0, spawnError = null, killTimer = null;
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    const termTimer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => { killed = grace; child.kill('SIGKILL'); }, grace);
    }, timeout);
    child.on('error', (e) => {
      spawnError = e;
      // never started (ENOENT, EACCES): no close may follow
      if (child.pid === undefined) { clearTimeout(termTimer); res({ status: null, signal: null, stdout, stderr, error: e, killed }); }
    });
    child.on('close', (status, signal) => {
      clearTimeout(termTimer); clearTimeout(killTimer);
      const error = timedOut ? Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }) : spawnError;
      res({ status, signal, stdout, stderr, error, killed });
    });
  });
}

async function runNative() {
  // SDL's dummy audio driver: the same SDL device + callback path, without
  // depending on the desktop sound server (it intermittently refused to open,
  // flaking audio gates). CW_REAL_AUDIO=1 keeps the system device.
  const env = { ...process.env, CW_FRAMES: String(frames), CW_FRAME_HZ: String(frameHz), CW_WARMUP_SPREAD: spread ? '1' : '0',
    ...(process.env.CW_REAL_AUDIO ? {} : { SDL_AUDIODRIVER: process.env.SDL_AUDIODRIVER || 'dummy' }) };
  if (pin) Object.assign(env, pin.env, { CW_GPU: 'webgpu' });
  else env.CW_GPU = 'gl';
  // Test runs never open a window on the desktop (hundreds of short-lived X11
  // windows per suite went through the user's Xwayland, which aborted once
  // mid-suite, 2026-10-06): SDL's offscreen driver (GL: EGL surfaceless;
  // WebGPU: no surface at all), and no DISPLAY / WAYLAND_DISPLAY / XAUTHORITY
  // so an attempt to reach the desktop fails loudly. CW_TEST_WINDOW=1 keeps a
  // real window.
  const gl = pin || simulate ? null : glPin();
  if (gl) Object.assign(env, gl.env);
  if (!process.env.CW_TEST_WINDOW) scrubDisplay(env);
  else delete env.SDL_VIDEODRIVER;
  if (args.shot) env.CW_SCREENSHOT = resolve(args.shot);
  if (args.state) env.CW_DEBUG_DUMP = resolve(args.state);
  if (args.seed !== undefined) env.CW_SEED = String(args.seed);
  Object.assign(env, cartEnv); /* --env: the process environment, read from the start */
  if (simulate) {
    // Even a stale executable must fail before opening a graphics device.
    if (!readFileSync(nativeExe).includes('CW_SIMULATE')) throw Error('Rebuild the native executable with simulation support');
    Object.assign(env, { CW_SIMULATE: '1', SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' });
    delete env.CW_GPU;
  }
  if (startCmds.length) env.CW_START_CMDS = startCmds.join(';');
  if (typeof args['end-cmds'] === 'string') env.CW_DEBUG_CMDS = args['end-cmds'];
  if (script.length) {
    const f = join(tempDir(OUT, 'input-'), 'input.txt');
    writeFileSync(f, nativeInput(script));
    env.CW_INPUT = f;
  }
  // the build links each app's asset dir beside it (<exe>.assets); samples/<app>/assets otherwise
  env.CW_ASSETS = args.assets || (existsSync(nativeExe + '.assets') ? nativeExe + '.assets' : join(ROOT, 'samples', app, 'assets'));
  // CW_RUN_TIMEOUT_MS: how long one native run may take (default 2 minutes; software rendering in CI is slower)
  const timeout = +(process.env.CW_RUN_TIMEOUT_MS || 120000);
  // At the timeout the app gets SIGTERM, then SIGKILL after CW_RUN_KILL_GRACE_MS (default 5 s). The engine catches
  // SIGTERM and only sets the quit flag its frame loop reads, so an app stuck inside one frame never quit, and
  // spawnSync (SIGTERM alone) waited on it forever: the gate run and its pool job hung (v0.94.1). Async, so a
  // run-cart stopped from outside also reaches its signal handler (killTree) while the app runs.
  // CW_TEST_RUNCART_TERM_ONLY=1: SIGTERM alone through spawnSync, as before (tests/run-cart-timeout.mjs's control)
  const r = process.env.CW_TEST_RUNCART_TERM_ONLY === '1'
    ? spawnSync(nativeExe, [], { env, encoding: 'utf8', timeout })
    : await runTimed(nativeExe, env, timeout, +(process.env.CW_RUN_KILL_GRACE_MS || 5000));
  // a run stopped by the timeout may still exit 0 (the engine quits cleanly on SIGTERM): that is a failure
  if (r.error) throw new Error(`native: ${r.error.code === 'ETIMEDOUT' ? `timed out after ${timeout} ms (CW_RUN_TIMEOUT_MS)${r.killed ? `, killed (SIGKILL) when it ignored SIGTERM for ${r.killed} ms` : ''}` : r.error.message}: ${r.stderr || ''}`);
  if (r.status !== 0) throw new Error(`native exited ${r.status ?? r.signal}: ${r.stderr}`);
  if (args.log) writeFileSync(resolve(args.log), r.stderr || '');
  if (args['end-out']) writeFileSync(resolve(args['end-out']), (r.stdout || '').split('\n').filter((l) => l.startsWith('{')).join('\n') + '\n');
  if (gl) gl.check('native', r.stderr);
  if (pin) {
    const m = /WebGPU adapter: (.*)/.exec(r.stderr || '');
    adapterSeen = pin.check('native', m && m[1]);
  }
  if (args.state) checkWgpuState('native', JSON.parse(readFileSync(resolve(args.state), 'utf8')));
  result({ host, frames, shot: args.shot, state: args.state });
}

// One tool call over plain HTTP. Not fetch: Node's fetch gives up on a reply after 300 s (its headers timeout),
// and a long frame step on a busy GPU pool runs past that (2400 frames of a crowded game: 4-10 minutes).
// The wait scales with the frames a call steps: CW_ROMDEV_TIMEOUT_MS (default 300000) for the call plus
// CW_ROMDEV_FRAME_MS (default 500) per frame stepped; a call that runs past it fails, naming both.
// ROMDEV_URL (or ROMDEV_PORT): another romdev server than 127.0.0.1:7331 (a test server on a spare port)
const ROMDEV = new URL(ROMDEV_URL);
let romdevCalls = 0; // HTTP requests this run sent romdev (the result reports it)
function romdevPost(tool, a, session) {
  romdevCalls++;
  const body = JSON.stringify(a);
  const steps = tool === 'frame' && a && ['step', 'flash', 'record'].includes(a.op) ? Math.max(0, +a.frames || 0) + (+a.warmup || 0)
    : tool === 'input' && a && a.op === 'sequence' ? a.steps.reduce((t, x) => t + x.frames, 0) : 0;
  const base = +(process.env.CW_ROMDEV_TIMEOUT_MS || 300000), perFrame = +(process.env.CW_ROMDEV_FRAME_MS || 500);
  const limit = base + steps * perFrame;
  return new Promise((ok, fail) => {
    const req = httpRequest({ host: ROMDEV.hostname, port: ROMDEV.port || 80, path: `/tool/${tool}`, method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-romdev-session': session,
        // who is calling (romdev lists sessions by agent): CW_ROMDEV_AGENT, default cartwheel-run-cart
        'x-romdev-agent': process.env.CW_ROMDEV_AGENT || 'cartwheel-run-cart' } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => { clearTimeout(timer); ok({ ok: res.statusCode >= 200 && res.statusCode < 300, text }); });
      res.on('error', (e) => { clearTimeout(timer); fail(e); });
    });
    const timer = setTimeout(() => req.destroy(new Error(`romdev ${tool}: no reply in ${limit} ms (${steps} frames; CW_ROMDEV_TIMEOUT_MS + CW_ROMDEV_FRAME_MS per frame)`)), limit);
    req.on('error', (e) => { clearTimeout(timer); fail(e); });
    req.end(body);
  });
}

async function romdevCall(tool, a, session) {
  const res = await romdevPost(tool, a, session);
  const text = res.text;
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok || (body && body.isError)) throw new Error(`romdev ${tool}: ${typeof body === 'string' ? body : JSON.stringify(body).slice(0, 2000)}`);
  // tool route returns either the raw result or an MCP-style {content:[{text}]}
  if (body && Array.isArray(body.content)) {
    const t = body.content.find((c) => c.type === 'text');
    try { return JSON.parse(t.text); } catch { return t ? t.text : body; }
  }
  return body;
}

async function runRomdev() {
  const session = `cartwheel-run-${app}-${process.pid}`;
  // --warmup-spread: a load with no seed, as a player's host runs the cart (its warm-up spread under the loading screen,
  // its real clock), so its frames are not reproducible; quality locked to High (unless --keep-auto) as on other hosts
  const loaded = await romdevCall('loadMedia', { platform: 'wasmcart', isolatedSave: true, path: cart, ...(spread ? {} : { deterministicSeed: +(args.seed || 1), deterministicStepMs: 1000 / frameHz }),
    // the power preference of the test GPU on every load, GL included: without it romdev's host picks the
    // high-performance adapter, which on a two-GPU machine is the desktop's display GPU
    gpuPower: (pin || wgpuPin()).power, wgpu: gpu === 'webgpu', ...(envReq ? { firstCommand: envReq } : {}), ...(gpu === 'webgpu' && cartFeatureLevel() ? { wgpuFeatureLevel: cartFeatureLevel() } : {}) }, session);
  if (envReq) { /* the environment request rode on the load (romdev firstCommand, answered in frame 1) */
    const fr = loaded && loaded.firstCommandReply;
    const bad = fr === undefined ? 'romdev did not deliver it (firstCommand needs romdev 0.153.0 or later)' : fr && typeof fr === 'object' && fr.error ? fr.error : null;
    if (bad) { await romdevCall('host', { op: 'shutdown' }, session).catch(() => {}); throw new Error(`romdev: the --env request failed: ${bad}`); }
  }
  if (gpu === 'gl' && loaded && loaded.gpu !== 'gl') {
    await romdevCall('host', { op: 'shutdown' }, session).catch(() => {});
    throw new Error(`romdev: requested GL but the cart runs on ${loaded && loaded.gpu} (loadMedia wgpu:false needs romdev 65237621+)`);
  }
  if (pin) { /* before any frame beyond the load's: the adapter, then the API */
    const ga = loaded && loaded.gpuAdapter;
    try {
      adapterSeen = pin.check('romdev', ga && (ga.device || ga.description));
      if (loaded.gpu !== 'webgpu') throw new Error(`romdev: the cart runs on ${loaded.gpu}, not WebGPU`);
    } catch (e) {
      await romdevCall('host', { op: 'shutdown' }, session).catch(() => {});
      throw e;
    }
  }
  let at = 1; // engine frames already run
  // --flash-from K (romdev): run to frame K-1 as below, then frames K..N in ONE frame({op:'flash'}) call
  const end = flashFrom ? flashFrom - 1 : frames;
  // RANGES, never a loop over frames: romdev is shared, and a request per frame flooded it (2026-11-09). Frames run in
  // one frame step; an input script goes as ONE input sequence call (each entry held until the next, its pointer and
  // wheel changes as steps of no frames), in calls of at most STEP_MAX frames; only a script with "@N cmd" requests
  // takes calls per entry. The result's romdevCalls counts them.
  // input scripts are in the cart's LOGICAL pixels (as natively); the host's
  // pointer is in framebuffer pixels (cw_app_desc.render_scale): cw.view = [lw, lh, picture w, h, x, y]
  let sx = 1, sy = 1, ox = 0, oy = 0; // cw.view [4], [5]: the picture's origin (pixel_scale bars)
  if (script.some((s) => s.mouse || (s.touches || []).length)) {
    const st = await romdevCall('wasm', { op: 'debugState' }, session);
    const v = (st.fields || []).find((f) => f.name === 'cw.view');
    const vv = v && (v.values ?? v.value);
    if (Array.isArray(vv) && vv[0] > 0 && vv[1] > 0) { sx = vv[2] / vv[0]; sy = vv[3] / vv[1]; ox = vv[4] || 0; oy = vv[5] || 0; }
  }
  const fbx = (x) => Math.round(ox + x * sx), fby = (y) => Math.round(oy + y * sy);
  const cmdReplies = [];
  const plainCmds = [...(spread && !args['keep-auto'] ? ['quality lock'] : []), ...startCmds.filter((c) => !c.startsWith('@'))]; // "@N cmd" runs on its frame (stepTo below)
  // --env went with the load (firstCommand): answered in frame 1, before the game reads it, as natively
  const romdevCmds = plainCmds;
  for (const text of romdevCmds) { /* answered at the start of the frame the request runs */
    const reply = await romdevCall('wasm', { op: 'command', text }, session);
    cmdReplies.push({ text, reply });
    at++;
  }
  // "@N cmd": romdev answers a request with the frame it runs, so the frames before N are stepped first and the
  // request runs frame N (a mid-run change such as a graphics preset, as natively)
  const timed = startPlan.filter((_, i) => startCmds[i].startsWith('@')).map(([k, text]) => [k + 1, text]).sort((a, b) => a[0] - b[0]);
  // frames stepped in calls of at most STEP_MAX: on GL a cart's loading screen waits on the driver's parallel shader
  // compile, which finishes in real time, and one fast call over the whole run never lets those completions land (an
  // unseeded run, --warmup-spread, sat at "Compiling shaders" for good, where a player's host and 150-frame calls reach
  // the title). CW_TEST_RUNCART_ONE_STEP=1: the whole range in one call, as before (the check's control)
  const STEP_MAX = process.env.CW_TEST_RUNCART_ONE_STEP === '1' ? Infinity : 150;
  const step = async (n) => {
    for (let left = n; left > 0; left -= STEP_MAX) await romdevCall('frame', { op: 'step', frames: Math.min(left, STEP_MAX) }, session);
  };
  const stepTo = async (target) => { // run frames until `at` is target, posting each timed request on its frame
    while (timed.length && timed[0][0] - 1 < target) {
      const [n, text] = timed.shift();
      if (n - 1 < at) throw new Error(`romdev: --start-cmds "@${n} ${text}": frame ${n} already ran (the start requests run frames 2 to ${at})`);
      if (n - 1 > at) { await step(n - 1 - at); at = n - 1; }
      cmdReplies.push({ text, reply: await romdevCall('wasm', { op: 'command', text }, session) });
      at++;
    }
    if (target > at) { await step(target - at); at = target; }
  };
  if (args['cmd-out']) writeFileSync(resolve(args['cmd-out']), JSON.stringify(cmdReplies, null, 1));
  const romdevPad = (s) => {
    const p = {};
    for (const b of s.buttons || []) p[b === 'back' ? 'select' : b === 'l' ? 'l' : b] = true;
    if (s.axes) p.axes = s.axes;
    const ports = [p];
    for (const k of ['pad2', 'pad3', 'pad4']) {
      if (!s[k]) {
        // romdev's ports are all connected: a pad unplugged before a later one cannot be said
        if (['pad2', 'pad3', 'pad4'].slice(ports.length).some((j) => s[j]))
          throw new Error(`romdev: frame ${s.frame} unplugs ${k} while a later pad stays (its input ports are all connected); skip romdev for such gates`);
        break;
      }
      const q = {};
      for (const b of s[k].buttons || []) q[b === 'back' ? 'select' : b] = true;
      if (s[k].axes) q.axes = s[k].axes;
      ports.push(q);
    }
    return ports;
  };
  if (script.some((s) => s.text))
    throw new Error('romdev: text input cannot be injected (no wasmcart text op); skip romdev for text gates');
  // keys ride on the pad set or sequence step as scancodes; romdev answers `keyboard` for a step that held keys
  const romdevKeys = (s) => { const k = scancodes(s.keys); return k.length ? { keys: k } : {}; };
  const keysLanded = (r, what) => {
    if (r && r.keyboard === false) throw new Error(`romdev: ${what} held keys but the cart did not ask for a keyboard (WC_FLAG_KEYBOARD)`);
  };
  let mouse = null, touches = new Map();
  // An entry's pointer and wheel changes, in the order they reach the host before its pad: the mouse (slot 0) when it
  // moves, clicks or leaves, each finger that is down or lifts (slots 1-9), then the wheel's notches for its frame
  const pointerChanges = (s) => {
    const pointers = [];
    if (s.mouse || mouse) {
      const m = s.mouse || mouse, b = mouseMask(s.mouse);
      pointers.push({ id: 0, x: fbx(m.x), y: fby(m.y), left: !!(b & 1), right: !!(b & 2), active: !!s.mouse });
      mouse = s.mouse || null;
    }
    const now = new Map((s.touches || []).map((t) => [t.id, t]));
    for (const [id, t] of new Map([...touches, ...now])) pointers.push({ id, x: fbx(t.x), y: fby(t.y), left: now.has(id), active: now.has(id) });
    touches = now;
    const w = wheelOf(s.wheel);
    return { pointers, wheel: w && (w.x || w.y) ? { dx: Math.round(w.x * 120), dy: Math.round(w.y * 120) } : null };
  };
  const live = script.filter((s) => s.frame <= end); // entries after the last frame never apply (as natively)
  if (live.length && !timed.length) {
    // the whole schedule as one sequence: entry i is held from frame s.frame (frames 1..s.frame-1 run before it) until the
    // next entry, the last until the run's end; an entry a later one replaces in the same frame holds no frames.
    // Pointer and wheel changes ride in the same sequence as steps of no frames before the entry's pad: one pointer slot
    // or the wheel a step (romdev's sequence step takes one pointer). A sequence step that names no keys releases them,
    // so those steps hold the keys held until then, and the pad step changes them, as a pad set after the pointer op did.
    const steps = [];
    let keysNow = {};
    if (live[0].frame - 1 > at) steps.push({ input: { ports: [{}] }, frames: live[0].frame - 1 - at });
    live.forEach((s, i) => {
      const { pointers, wheel } = pointerChanges(s);
      for (const pointer of pointers) steps.push({ input: { pointer, ...keysNow }, frames: 0 });
      if (wheel) steps.push({ input: { wheel, ...keysNow }, frames: 0 });
      const from = Math.max(s.frame - 1, at), to = i + 1 < live.length ? Math.max(live[i + 1].frame - 1, at) : end;
      if (to > from) { steps.push({ input: { ports: romdevPad(s), ...romdevKeys(s) }, frames: to - from }); keysNow = romdevKeys(s); }
    });
    // (in calls of at most STEP_MAX frames, a step that crosses a call's end held on in the next)
    const calls = [];
    let cur = [], n = 0;
    for (const st of steps) {
      if (!st.frames) { cur.push(st); continue; }
      for (let left = st.frames; left > 0;) {
        const k = Math.min(left, STEP_MAX - n);
        cur.push({ ...st, frames: k });
        left -= k, n += k;
        if (n >= STEP_MAX) calls.push(cur), (cur = []), (n = 0);
      }
    }
    if (cur.length) calls.push(cur);
    for (const part of calls) {
      const r = await romdevCall('input', { op: 'sequence', steps: part }, session);
      if (part.some((st) => st.input.keys) && r.keyboard === undefined) throw new Error('romdev: the input sequence dropped its keys (keys on romdev need romdev 0.155.0 or later)');
      keysLanded(r, 'the input sequence');
    }
    at = Math.max(at, end);
  }
  for (const s of at >= end ? [] : script) {
    if (s.frame > end) break; // entries after the last frame never apply (as natively)
    // the entry applies from engine frame s.frame (1-based) on: frames 1..s.frame-1 run before it
    const before = s.frame - 1;
    await stepTo(before);
    // pointer and wheel ops reset the held pad in romdev's host: send them first, the pad last
    const { pointers, wheel } = pointerChanges(s);
    for (const p of pointers) await romdevCall('input', { op: 'pointer', ...p }, session);
    if (wheel) await romdevCall('input', { op: 'wheel', ...wheel }, session);
    const setR = await romdevCall('input', { op: 'set', ports: romdevPad(s), ...romdevKeys(s) }, session);
    if (romdevKeys(s).keys && setR.keyboard === undefined) throw new Error(`romdev: the pad set at frame ${s.frame} dropped its keys (keys on romdev need romdev 0.155.0 or later)`);
    keysLanded(setR, `the pad set at frame ${s.frame}`);
  }
  // The rest of the run in calls of at most STEP_MAX frames. romdev gives a WebGPU cart an event-loop
  // turn between every two stepped frames, so asynchronous results (buffer
  // maps, error scopes) arrive between frames as on every other host; stepping
  // one frame per call for that cost thousands of calls a run
  await stepTo(end);
  if (flashFrom) {
    // the checked range in one call: the pad entries inside it go as input sequence steps (each held until the next,
    // the pad held at frame K-1 until the first), an "@N cmd" request inside it is posted before frame N in the same
    // call (romdev commandsAt); pointer and wheel entries inside it cannot ride on one call
    const inside = script.filter((s) => s.frame > end && s.frame <= frames);
    if (inside.some((s) => s.mouse || (s.touches || []).length || s.wheel != null))
      throw new Error(`romdev --flash-from ${flashFrom}: the input script points or scrolls inside the checked frames; start the check after it`);
    const commandsAt = timed.splice(0).filter(([n]) => n <= frames).map(([n, text]) => ({ frame: n - flashFrom, command: text }));
    const before = script.filter((s) => s.frame <= end).at(-1);
    const steps = [];
    if (inside.length) {
      if (inside[0].frame - 1 > end) steps.push({ input: { ports: before ? romdevPad(before) : [{}], ...(before ? romdevKeys(before) : {}) }, frames: inside[0].frame - 1 - end });
      inside.forEach((s, i) => steps.push({ input: { ports: romdevPad(s), ...romdevKeys(s) }, frames: (i + 1 < inside.length ? inside[i + 1].frame - 1 : frames) - (s.frame - 1) }));
    }
    const fo = typeof args['flash-opts'] === 'string' ? JSON.parse(args['flash-opts']) : {};
    const r = await romdevCall('frame', { op: 'flash', frames: frames - end, ...(steps.length ? { steps } : {}), ...(commandsAt.length ? { commandsAt } : {}),
      ...(typeof args['flash-keep'] === 'string' ? { path: resolve(args['flash-keep']) } : {}),
      ...(Object.keys(fo).length ? { flash: fo } : {}), ...(args.scale ? { downscale: +args.scale } : {}) }, session);
    at = frames;
    writeFileSync(resolve(args['flash-out']), JSON.stringify({ ...r, romdevCalls }, null, 1));
  }
  if (args['cmd-out'] && timedCmds) writeFileSync(resolve(args['cmd-out']), JSON.stringify(cmdReplies, null, 1));
  // --cmd-end "cmd" (romdev): one debug-channel request after the last frame, its reply to --cmd-out (the survey of
  // tools/programs.mjs --carts asks "pipeline" there: the states the cart's last frames lacked a program for)
  if (typeof args['cmd-end'] === 'string') {
    cmdReplies.push({ text: args['cmd-end'], reply: await romdevCall('wasm', { op: 'command', text: args['cmd-end'] }, session) });
    if (args['cmd-out']) writeFileSync(resolve(args['cmd-out']), JSON.stringify(cmdReplies, null, 1));
  }
  if (args.shot) await romdevCall('frame', { op: 'screenshot', path: resolve(args.shot) }, session);
  if (args.state) {
    const st = await romdevCall('wasm', { op: 'debugState' }, session);
    const o = {};
    for (const f of st.fields || []) o[f.name] = f.values ?? f.value;
    writeFileSync(resolve(args.state), JSON.stringify(o) + '\n');
    checkWgpuState('romdev', o);
  }
  await romdevCall('host', { op: 'shutdown' }, session).catch(() => {});
  result({ host, frames, shot: args.shot, state: args.state, romdevCalls });
}

// CW_WGPU_FEATURE_LEVEL=compat|core (the native run reads it itself, cartwheel/gpu.h): the WebGPU feature level
// every cart host is told to use too, wasmcart's names (romdev wgpuFeatureLevel, wasmcart-native
// WASMCART_WGPU_FEATURE_LEVEL, CartHostWeb adapterOptions.featureLevel); unset, each host takes core WebGPU where the
// adapter offers it and compatibility mode where it does not
function cartFeatureLevel() {
  const v = process.env.CW_WGPU_FEATURE_LEVEL;
  if (!v) return undefined;
  if (v.startsWith('compat')) return 'compatibility';
  if (v === 'core') return 'core';
  throw new Error(`CW_WGPU_FEATURE_LEVEL=${v}: expected compat or core`);
}

const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasc': 'application/octet-stream', '.wasm': 'application/wasm' };

async function runChromium() {
  const WC = join(ROOT, 'deps/wasmcart-wgpu'); // the WebGPU tier's host: it runs the dual cart on either backend
  // a games repository's copy of this source has no deps/ of its own
  if (!existsSync(join(WC, 'node_modules', 'playwright', 'index.mjs'))) throw new Error(`chromium: no ${WC}: run ${join(ROOT, 'scripts/fetch-deps.sh')} --only wasmcart-wgpu`);
  const page_html = `<!doctype html><html><body><canvas id=c></canvas>
<script type=importmap>{"imports":{"fflate":"/wc/node_modules/fflate/esm/browser.js"}}</script>
<script type=module>
import { CartHostWeb } from '/wc/src/CartHostWeb.js';
window.run = async (cfg) => {
  // This clock starts after browser launch, page imports and GPU pinning.
  const probe = window.__cwStartupCalls;
  probe?.begin();
  const start = performance.now();
  const startup = cfg.startupField ? { samples: [] } : undefined;
  let host = new CartHostWeb();
  const canvas = document.getElementById('c');
  // WebGPU: a core adapter where the browser offers one, else compatibility mode (cfg.featureLevel forces one); a
  // dual cart given no adapter at the level asked would run on GL instead
  const load = (level) => host.load('/cart.wasc', { glBackend: () => canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true }),
    ...(cfg.gpu === 'webgpu' ? { adapterOptions: { powerPreference: cfg.power, featureLevel: level } } : { wgpu: false }) });
  await load(cfg.featureLevel || 'core');
  if (cfg.gpu === 'webgpu' && !host.usesWgpu && !cfg.featureLevel) {
    host = new CartHostWeb();
    await load('compatibility');
  }
  if (startup) startup.loadMs = performance.now() - start;
  if (probe) startup.loadCalls = probe.end();
  const adapter = host.getGpuAdapterInfo ? host.getGpuAdapterInfo() : null;
  if (cfg.gpu === 'webgpu' && !host.usesWgpu) throw new Error('the cart did not run on WebGPU (usesWgpu false)');
  // a browser may withhold the device name (privacy): then the bubblewrap pin and the DRM
  // devices the browser holds (verified by the runner after the run) say which GPU it was
  const named = adapter ? String(adapter.device || adapter.description || '').toLowerCase() : '';
  if (cfg.gpu === 'webgpu' && (!adapter || /swiftshader|cpu|llvmpipe|lavapipe/.test(JSON.stringify(adapter).toLowerCase()) || (named && !named.includes(cfg.match))))
    throw new Error('WebGPU adapter ' + JSON.stringify(adapter) + ' is not the test GPU (' + cfg.match + '): refusing');
  let gframe = null;
  const info = host.getInfo();
  canvas.width = info.width; canvas.height = info.height;
  // pin the clock: frame k (0-based) runs at time k*step
  const step = 1000 / cfg.frameHz;
  let k = 0;
  host._writeTime = ((orig) => function () { orig.call(this, k * step, step, k); })(host._writeTime);
  // pad 0 present and neutral from the start, as romdev and native test runs report it
  const pads = [{ connected: true, buttons: 0 }, { connected: false }, { connected: false }, { connected: false }];
  let si = 0;
  let keys = new Set(), mouse = null, touches = new Map();
  // --start-cmds: request i is due before frame i + 2. Untimed requests wait for a free mailbox.
  // input scripts are in the cart's LOGICAL pixels (as natively); the host's
  // pointer is in framebuffer pixels (cw_app_desc.render_scale): cw.view = [lw, lh, picture w, h, x, y]
  let sx = 1, sy = 1, ox = 0, oy = 0;
  {
    const ex = host.instance.exports;
    if (ex.wc_debug_state) {
      const dv = new DataView((host.memory || ex.memory).buffer);
      const str = (q) => { let s = ''; for (let b; (b = dv.getUint8(q)); q++) s += String.fromCharCode(b); return s; };
      for (let p = ex.wc_debug_state(); ; p += 16) {
        const name = dv.getUint32(p, true);
        if (!name) break;
        if (str(name) !== 'cw.view') continue;
        const n = dv.getUint32(p + 12, true), vp = dv.getUint32(p + 4, true);
        const v = [0, 1, 2, 3, 4, 5].map((i) => (i < n ? dv.getInt32(vp + 4 * i, true) : 0));
        if (v[0] > 0 && v[1] > 0) { sx = v[2] / v[0]; sy = v[3] / v[1]; ox = v[4]; oy = v[5]; }
      }
    }
  }
  const fbx = (x) => Math.round(ox + x * sx), fby = (y) => Math.round(oy + y * sy);
  const postCmd = (text) => {
    const ex = host.instance.exports;
    if (!ex.wc_debug_state) throw new Error('--start-cmds: the cart has no debug channel');
    const dv = new DataView((host.memory || ex.memory).buffer);
    const str = (q) => { let s = ''; for (let b; (b = dv.getUint8(q)); q++) s += String.fromCharCode(b); return s; };
    const f = {};
    for (let p = ex.wc_debug_state(); ; p += 16) {
      const name = dv.getUint32(p, true);
      if (!name) break;
      f[str(name)] = { ptr: dv.getUint32(p + 4, true), len: dv.getUint32(p + 12, true) };
    }
    // The mailbox holds one request. During a spread load the cart may
    // wait for the scene to register a command before it can answer.
    if (f['dbg.reply_seq'] && dv.getUint32(f['dbg.cmd_seq'].ptr,true)!==dv.getUint32(f['dbg.reply_seq'].ptr,true)) return false;
    const bytes = new TextEncoder().encode(text);
    if (bytes.length>=f['dbg.cmd'].len) throw Error('--start-cmds: request exceeds debug mailbox');
    for (let i = 0; i < bytes.length; i++) dv.setUint8(f['dbg.cmd'].ptr + i, bytes[i]);
    dv.setUint8(f['dbg.cmd'].ptr + bytes.length, 0);
    dv.setUint32(f['dbg.cmd_seq'].ptr, dv.getUint32(f['dbg.cmd_seq'].ptr, true) + 1, true);
    return true;
  };
  const queue=[];
  let framesRun=0;
  for (k = 0; k < cfg.frames; k++) {
    // a cart spreads its warm-up over frames (a loading screen) and can run Auto unless told otherwise (firstCmd above)
    if (k === 0 && cfg.firstCmd && host.instance.exports.wc_debug_state) postCmd(cfg.firstCmd);
    for (const [at,text,timed] of cfg.startPlan) {
      if (at!==k) continue;
      if (timed && queue.length) throw Error('--start-cmds: conflicting requests at frame '+(k+1));
      queue.push({text,timed});
    }
    if (queue.length) {
      if (postCmd(queue[0].text)) queue.shift();
      else if (queue[0].timed) throw Error('--start-cmds: mailbox busy at frame '+(k+1));
    }
    while (si < cfg.script.length && cfg.script[si].frame - 1 <= k) {
      if (startup && si===0) startup.inputMs = performance.now() - start;
      const s = cfg.script[si++];
      const nk = new Set(s.scancodes);
      for (const c of keys) if (!nk.has(c)) host.keyUp(c);
      for (const c of nk) if (!keys.has(c)) host.keyDown(c);
      keys = nk;
      if (s.mouse) host.setPointer(0, fbx(s.mouse.x), fby(s.mouse.y), s.mouseMask, true);
      else if (mouse) host.setPointer(0, fbx(mouse.x), fby(mouse.y), 0, false);
      mouse = s.mouse || null;
      const nt = new Map((s.touches || []).map((t) => [t.id, t]));
      for (const [id, t] of touches) if (!nt.has(id)) host.setPointer(id, fbx(t.x), fby(t.y), 0, false);
      for (const [id, t] of nt) host.setPointer(id, fbx(t.x), fby(t.y), 1, true);
      touches = nt;
      if (s.wheelXY) host.wheel(Math.round(s.wheelXY.x * 120), Math.round(s.wheelXY.y * 120));
      if (s.text) host.textInput(s.text);
      const ax = s.axes || {};
      const st = (v) => Math.round(Math.max(-1, Math.min(1, v || 0)) * 32767);
      ['pad2', 'pad3', 'pad4'].forEach((k, i) => {
        const a2 = (s[k] && s[k].axes) || {};
        pads[i + 1] = s[k] ? { connected: true, buttons: s.masks[i], leftX: st(a2.lx), leftY: st(a2.ly), rightX: 0, rightY: 0, leftTrigger: 0, rightTrigger: 0 }
                           : { connected: false };
      });
      pads[0] = { connected: true, buttons: s.mask, leftX: st(ax.lx), leftY: st(ax.ly), rightX: st(ax.rx), rightY: st(ax.ry),
        leftTrigger: Math.round((ax.lt || 0) * 32767), rightTrigger: Math.round((ax.rt || 0) * 32767) };
    }
    probe?.begin();
    const beforeFrame = startup ? performance.now() : 0;
    await host.runFrame(pads);
    if (startup) {
      const ms = performance.now() - start;
      const calls = probe?.end();
      const fields = readState(cfg.startupField);
      startup.samples.push({ms,calls,stepMs:ms-(beforeFrame-start),tick:fields?.['cw.tick'],
        loading:fields?.['cw.loading'],value:fields?.[cfg.startupField]});
    }
    framesRun=k+1;
    let done=framesRun===cfg.frames;
    if (cfg.untilTick!==undefined) {
      const tick=startup ? startup.samples[k].tick : readState('cw.tick')?.['cw.tick'];
      if (!Number.isSafeInteger(tick)) throw Error('--until-tick requires a numeric cw.tick field');
      if (tick>cfg.untilTick || (done && tick<cfg.untilTick))
        throw Error('Missed tick '+cfg.untilTick+' at frame '+framesRun+' (cw.tick '+tick+')');
      done=tick===cfg.untilTick;
    }
    /* a WebGPU frame is read in the task that drew it */
    if (cfg.gpu === 'webgpu' && done) gframe = await host.readGpuFrame();
    // WebGPU: wait until the GPU has finished the frame, then let the results of the
    // frame's readbacks (occlusion queries, pixel reads) land before the next one, as
    // native runs (which keep two frames in flight and wait) and romdev (one frame
    // per step) get them. Without it, a frame of heavy GPU work (an impostor bake)
    // delivered its results a frame late here only, and occlusion_wait's counts
    // differed on this host alone.
    if (cfg.gpu === 'webgpu' && host._wgpu && host._wgpu.device) await host._wgpu.device.queue.onSubmittedWorkDone();
    if (done && cfg.untilTick!==undefined) break;
    // yield to the event loop between frames, as a page driven by rAF does:
    // wasi-thread workers start, and receive messages, only when it runs
    await new Promise((r) => setTimeout(r, 0));
  }
  if (queue.length) throw Error('--start-cmds: mailbox still busy with '+queue.length+' unsent requests');
  let w, h, px;
  if (gframe) {
    w = gframe.width;
    h = gframe.height;
    px = new Uint8Array(gframe.data.buffer || gframe.data);
  } else {
    const gl = host.getGlContext();
    w = gl.drawingBufferWidth;
    h = gl.drawingBufferHeight;
    px = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }
  function readState(only) {
    let state = null;
    const ex = host.instance.exports;
    if (ex.wc_debug_state) {
      state = {};
      const mem = host.memory ? host.memory.buffer : ex.memory.buffer;
      const dv = new DataView(mem);
      let p = ex.wc_debug_state();
      const str = (q) => { let s = ''; for (let b; (b = dv.getUint8(q)); q++) s += String.fromCharCode(b); return s; };
      for (;; p += 16) {
        const name = dv.getUint32(p, true); if (!name) break;
        const key = str(name);
        if (only && key!==only && key!=='cw.tick' && key!=='cw.loading') continue;
        const vp = dv.getUint32(p + 4, true), type = dv.getUint8(p + 8), len = dv.getUint32(p + 12, true);
        const rd = [(q) => dv.getUint8(q), (q) => dv.getInt8(q), (q) => dv.getUint16(q, true), (q) => dv.getInt16(q, true),
          (q) => dv.getUint32(q, true), (q) => dv.getInt32(q, true), (q) => dv.getFloat32(q, true), (q) => dv.getFloat64(q, true)][type];
        const size = [1, 1, 2, 2, 4, 4, 4, 8][type];
        if (type === 8) { let hex = ''; for (let i = 0; i < len; i++) hex += dv.getUint8(vp + i).toString(16).padStart(2, '0'); state[key] = hex; }
        else state[key] = len === 1 ? rd(vp) : Array.from({ length: len }, (_, i) => rd(vp + i * size));
      }
    }
    return state;
  }
  const state = readState();
  if (startup) {
    const resources = performance.getEntriesByName(new URL('/cart.wasc',location.href).href,'resource');
    startup.downloads = resources.map(r=>({ms:r.duration,bytes:r.encodedBodySize}));
  }
  // the pixels as base64: a 1920x1080 frame as a JSON number array took seconds to cross
  let b = '';
  for (let i = 0; i < px.length; i += 0x8000) b += String.fromCharCode.apply(null, px.subarray(i, i + 0x8000));
  return { w, h, px64: btoa(b), state, startup, framesRun, crossOriginIsolated, topDown: !!gframe, adapter };
};
window.ready = true;
</script></body></html>`;
  const server = createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    let file = null, body = null;
    if (url === '/' ) body = page_html;
    else if (url === '/cart.wasc') file = cart;
    else if (url.startsWith('/wc/')) file = join(WC, url.slice(4));
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    if (body) { res.setHeader('Content-Type', 'text/html'); res.end(body); return; }
    if (!file || !existsSync(file)) { res.statusCode = 404; res.end(); return; }
    res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { chromium } = await import(join(WC, 'node_modules', 'playwright', 'index.mjs'));
  // CW_CHROMIUM_GPU pins the browser to one GPU (tools/lib/chromium.mjs)
  const { browser, verify } = await launchChromium(chromium, OUT, gpu === 'webgpu' ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan'] : []);
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const logs = [];
    page.on('console', (m) => logs.push(m.text()));
    page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
    if (args['profile-calls']) {
      const {installStartupProbe}=await import('./lib/startup.mjs');
      await page.addInitScript(installStartupProbe,gpu);
    }
    // --init-script <file>: a page script run before the cart (its window.__cwDump lands in out/init-script-dump.json)
    if (typeof args['init-script'] === 'string') await page.addInitScript({ path: resolve(args['init-script']) });
    await workersOverride(page);
    // --gl-audit [file]: check every draw for out-of-range GPU reads and query misuse (tools/lib/gl-audit.js)
    if (args['gl-audit-errors']) await page.addInitScript(() => { window.__glAuditErrors = true; });
    if (args['gl-audit'] || args['gl-audit-errors']) await page.addInitScript({ path: join(ROOT, 'tools/lib/gl-audit.js') });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction('window.ready === true');
    const pinned = await verify(page);
    if (pinned && args.verbose) console.error(`chromium pinned to ${process.env.CW_CHROMIUM_GPU || process.env.CW_CHROMIUM_RENDER_NODE}: ${pinned}`);
    const cfg = { startupField, untilTick, gpu, spread, firstCmd, startPlan:startPlan.map(([at,text],i)=>[at,text,startCmds[i].startsWith('@')]), match: pin ? pin.match : '', power: pin ? pin.power : '', featureLevel: cartFeatureLevel(), frames, frameHz, script: script.map((s) => ({ ...s, mask: mask(s.buttons, WC_BITS), masks: ['pad2', 'pad3', 'pad4'].map((k) => (s[k] ? mask(s[k].buttons, WC_BITS) : 0)), scancodes: scancodes(s.keys),
      mouseMask: mouseMask(s.mouse), wheelXY: wheelOf(s.wheel) })) };
    const r = await page.evaluate((c) => window.run(c), cfg).catch((e) => { throw new Error(`${e.message}\n${logs.join('\n')}`); });
    if (!r.crossOriginIsolated) throw new Error('page is not cross-origin isolated: threads cannot run');
    if (pin) {
      const named = r.adapter && (r.adapter.device || r.adapter.description);
      if (named) adapterSeen = pin.check('chromium', named);
      else {
        // name withheld: the browser must be pinned (bubblewrap) and, now that WebGPU has
        // opened its device, hold DRM fds of the test GPU only
        if (!pinned) throw new Error('chromium: WebGPU adapter name withheld and the browser is not GPU-pinned: refusing');
        await verify(page);
        adapterSeen = `${r.adapter.vendor} ${r.adapter.architecture} (name withheld; DRM pinned to ${pin.pci})`;
      }
    }
    if (args.shot) writePng(resolve(args.shot), r.w, r.h, new Uint8Array(Buffer.from(r.px64, 'base64')), { flipY: !r.topDown });
    if (args.state) writeFileSync(resolve(args.state), JSON.stringify(r.state) + '\n');
    checkWgpuState('chromium', r.state);
    if (args.verbose) console.error(logs.join('\n'));
    if (args['init-script']) {
      const dump = await page.evaluate(() => window.__cwDump || null);
      if (dump) writeFileSync(join(OUT, 'init-script-dump.json'), JSON.stringify(dump));
    }
    if (args['gl-audit'] || args['gl-audit-errors']) {
      const audit = await page.evaluate(() => window.__glAudit);
      if (typeof args['gl-audit'] === 'string') writeFileSync(resolve(args['gl-audit']), JSON.stringify(audit, null, 1) + '\n');
      console.error(`gl-audit: ${audit.draws} draws, ${audit.findings} findings ${JSON.stringify(audit.kinds)}`);
    }
    result({ host, frames:r.framesRun, ...(untilTick?{tick:r.state['cw.tick']}:{}), shot: args.shot, state: args.state, startup:r.startup });
  } finally {
    await browser.close();
    server.close();
  }
}

async function runWcnative() {
  // beside the checkout, or beside the main checkout when this is a git worktree under worktrees/
  // WebGPU: a wasmcart-run built with WebGPU (a wgpu/ directory beside it); CW_WCNATIVE_WGPU names one
  // the main wasmcart-native build, or --wcnative; throws when there is none (tools/lib/wcnative.mjs)
  const player = args.wcnative || (pin ? wcnativeWgpuPlayer() : wcnativePlayer());
  if (!existsSync(player)) throw new Error(`wcnative: ${player} does not exist`);
  if (script.length) throw new Error('wcnative: input scripts are not supported by wasmcart-run');
  const wdir = tempDir(OUT, 'wcn-');
  const ppm = join(wdir, 'shot.ppm');
  // wasmcart-run keeps a cart's save data in <cart>.sav beside the cart and
  // never sets the deterministic flag, so a run would start from the last
  // run's save: run a copy in the fresh directory instead (no save there)
  const runCart = join(wdir, 'cart' + extname(cart));
  copyFileSync(cart, runCart);
  // --shot does not exit on its own: wait for the file, then stop the player.
  // SDL_AUDIODRIVER=dummy and --uncapped keep a desktop audio daemon and a
  // throttled vsync from setting the pace.
  // no window, no desktop: SDL's offscreen driver (Mesa's surfaceless EGL) and no display variables
  const glp = pin ? null : glPin();
  const wenv = { ...process.env, SDL_AUDIODRIVER: 'dummy', ...(pin ? pin.env : { WASMCART_NO_WGPU: '1', ...(glp ? glp.env : {}) }),
    ...(pin && cartFeatureLevel() ? { WASMCART_WGPU_FEATURE_LEVEL: cartFeatureLevel() } : {}) };
  if (!process.env.CW_TEST_WINDOW) scrubDisplay(wenv);
  else delete wenv.SDL_VIDEODRIVER;
  const cmdArgs = [...(firstCmd ? ['--debug-cmd', '0', firstCmd] : []), ...startPlan.flatMap(([k, c]) => ['--debug-cmd', String(k), c])];
  showCartWorkers(); // CW_WORKERS: the cart's job pool as natively (tools/lib/gpu-sandbox.mjs)
  const child = spawn(player, [runCart, '--fixed-step', String(1000 / frameHz), '--shot', String(frames - 1), ppm, '--uncapped', ...cmdArgs],
    { env: wenv, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const deadline = Date.now() + +(process.env.CW_RUN_TIMEOUT_MS || 120000);
  while (!existsSync(ppm) && child.exitCode === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 300)); // let the writer finish the file
  child.kill('SIGTERM');
  if (!existsSync(ppm)) throw new Error(`wcnative: no shot: ${stderr.slice(-2000)}`);
  if (pin) {
    const m = /WebGPU on (.*)/.exec(stderr);
    adapterSeen = pin.check('wcnative', m && m[1]);
    if (!/via WebGPU/.test(stderr)) throw new Error('wcnative: the cart did not render via WebGPU');
    if (/\[error\] WebGPU/.test(stderr) && !args['allow-gpu-errors']) throw new Error(`wcnative: WebGPU errors: ${stderr.split('\n').filter((l) => /\[error\] WebGPU/.test(l)).slice(0, 3).join(' | ')}`);
  }
  else if (glp) glp.check('wcnative', stderr);
  if (args.log) writeFileSync(resolve(args.log), stderr);
  if (args.shot) { const img = readImage(ppm); writePng(resolve(args.shot), img.w, img.h, img.rgba); }
  rmSync(wdir, { recursive: true, force: true });
  result({ host, frames, shot: args.shot });
}

// The native build on ANGLE instead of the system GLES: the GL stack Windows,
// macOS and iOS builds ship. CW_ANGLE_DIR = a directory holding an ANGLE
// libEGL.so + libGLESv2.so that export the GL entry points (a standard ANGLE
// build; Chromium's own copy does not export them). ANGLE_DEFAULT_PLATFORM
// picks its backend (default gl).
async function runAngle() {
  const dir = process.env.CW_ANGLE_DIR;
  if (!dir) throw new Error('angle: set CW_ANGLE_DIR to a directory with ANGLE libEGL.so and libGLESv2.so');
  const links = tempDir(OUT, 'angle-');
  const { symlinkSync } = await import('node:fs');
  for (const [name, target] of [['libGLESv2.so.2', 'libGLESv2.so'], ['libGLESv2.so', 'libGLESv2.so'], ['libEGL.so.1', 'libEGL.so'], ['libEGL.so', 'libEGL.so']])
    symlinkSync(join(dir, target), join(links, name));
  process.env.LD_LIBRARY_PATH = [links, dir, dirname(dir), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  process.env.SDL_VIDEO_EGL_DRIVER = join(links, 'libEGL.so.1');
  process.env.SDL_VIDEO_GL_DRIVER = join(links, 'libGLESv2.so.2');
  process.env.SDL_VIDEO_X11_FORCE_EGL = '1';
  process.env.ANGLE_DEFAULT_PLATFORM ||= 'gl';
  return runNative();
}

const runners = { native: runNative, romdev: runRomdev, chromium: runChromium, wcnative: runWcnative, angle: runAngle };
if (!runners[host]) { console.error(`unknown host ${host}`); process.exit(2); }
runners[host]().catch((e) => { console.error(e.message); process.exit(1); });
