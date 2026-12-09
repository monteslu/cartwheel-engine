// Where the graphics settings start when the host prefers a quality preset (wasmcart's wc_host_info_t
// preferred_quality; natively CW_HOST_QUALITY, the stand-in host): unit_quality_host outside a deterministic run
// (CW_PLAYER_TIMING), one process per case, read from its "quality_host:" lines (tests/unit/test_quality_host.c):
//   start      a host preferring Medium starts at Medium (a preset, nothing saved, the quality command reports the
//              host's 3); it is an override: a game asking for Auto keeps Medium with Auto off; the player's pick of
//              High in the Graphics menu replaces it and is saved
//   none       with no preference the start is Auto on High (rung 0), the engine's default, nothing saved
//   saved      a saved choice of Ultra stays Ultra under a host preferring Medium, Auto asked for or not
//   forget     a saved Ultra the game forgets (cw_quality_forget) goes back to the host's Medium, or with no
//              preference to Auto, and the save keeps nothing (its control: the saved case, Ultra without it)
//   det        a deterministic run with the host preferring Medium stays High
// Each has a control that must fail it: CW_TEST_QUALITY_HOST=ignore (the preference never applies) fails start;
// =over_save (it applies over the saved choice) fails saved; =det (it applies in a deterministic run) fails det.
// The cart leg: build/cart-wgpu/carts/unit_quality_host.wasc (or --cart) in wasmcart's Node host on GL
// (deps/wasmcart-wgpu), which writes preferred_quality for a cart that sets WC_FLAG_HOST_QUALITY: preferredQuality 3
// starts it at Medium with cw.quality_host 3, and a deterministic load with it stays High. Its control, the same
// cart loaded with no preference, must start on Auto at High (the Medium check fails). Without the cart tree the leg is
// skipped by name.
//   node tests/quality-host.mjs [--build build/native] [--cart <unit_quality_host.wasc>]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// a child: load the cart, run a few frames, print what it started at
if (process.argv[2] === '--one') {
  const [cart, mode] = process.argv.slice(3);
  const { CartHost } = await import(pathToFileURL(join(ROOT, 'deps', 'wasmcart-wgpu', 'index.js')).href);
  const host = new CartHost();
  const opts = { wgpu: false };
  if (mode !== 'none') opts.preferredQuality = 3;
  if (mode === 'det') opts.deterministic = { seed: 1 };
  await host.load(cart, opts);
  for (let i = 0; i < 4; i++) await host.runFrame();
  const v = (n) => host.readDebugValue(n)?.value;
  console.log('RESULT ' + JSON.stringify({ wantsHostQuality: host.info.wantsHostQuality, quality: v('cw.quality'), mode: v('cw.quality_mode'), host: v('cw.quality_host'), failed: v('unit.failed') }));
  host.destroy();
  process.exit(0);
}
const bi = process.argv.indexOf('--build');
const B = resolve(ROOT, bi > 0 ? process.argv[bi + 1] : 'build/native');
const OUT = join(ROOT, 'out', 'quality-host');
mkdirSync(OUT, { recursive: true });
const b = spawnSync('ninja', ['-C', B, 'unit_quality_host'], { encoding: 'utf8' });
if (b.status !== 0) { console.log(b.stdout + b.stderr); process.exit(1); }
const SAVE = join(OUT, 'save.bin');

/** one run: { start, auto, pick, saved, forget } each { label, preset, auto, saved, host } as the cart reported them */
function run(env) {
  const e = { ...process.env, CW_FRAMES: '2', SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy', CW_GPU: 'gl',
    LIBGL_ALWAYS_SOFTWARE: '1', CW_SAVE_FILE: SAVE, ...env };
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'CW_HOST_QUALITY', 'CW_TEST_QUALITY_HOST', 'CW_QUALITY']) if (!(k in env)) delete e[k];
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  const r = spawnSync(join(B, 'tests/unit/unit_quality_host'), [], { encoding: 'utf8', env: e });
  const log = (r.stdout || '') + (r.stderr || '');
  const out = { log };
  for (const m of log.matchAll(/quality_host: (\w+) label=(\S+(?: \S+)?) preset=(\d) auto=(\d) saved=(\d+) reply=(\{.*\})/g)) {
    let host = null;
    try { host = JSON.parse(m[6]).host; } catch { /* reported as null */ }
    out[m[1]] = { label: m[2], preset: +m[3], auto: m[4] === '1', saved: +m[5], host };
  }
  if (r.status !== 0 || !/quality_host: 1 passed, 0 failed/.test(log)) out.crashed = true;
  return out;
}
const timed = { CW_PLAYER_TIMING: '1' };
const MEDIUM = 2, HIGH = 3, ULTRA = 4;

/** each case: the checks it makes, as [what, ok] pairs */
const CASES = {
  start(ctl) {
    rmSync(SAVE, { force: true });
    const r = run({ ...timed, CW_HOST_QUALITY: '3', HOSTQ_AUTO: '1', HOSTQ_PICK: '1', ...ctl });
    const s = r.start || {}, a = r.auto || {}, p = r.pick || {};
    return [
      ['a host preferring Medium starts at Medium', s.label === 'Medium' && s.preset === MEDIUM && !s.auto],
      ['nothing is saved for it (it is no choice)', s.saved === 0],
      ['the quality command reports the host\'s 3', s.host === 3],
      ['a game asking for Auto keeps the host\'s Medium, Auto off', a.label === 'Medium' && a.preset === MEDIUM && !a.auto && a.saved === 0],
      ['the player\'s High replaces it, and is saved', p.label === 'High' && p.preset === HIGH && p.saved !== 0],
    ];
  },
  none() {
    rmSync(SAVE, { force: true });
    const r = run({ ...timed, HOSTQ_AUTO: '1' });
    return [
      ['with no preference the start is Auto on High, nothing saved', r.start?.label === 'Auto' && r.start?.auto && r.start?.preset === HIGH && r.start?.saved === 0 && r.start?.host === 0],
      ['and a game asking for Auto keeps it', r.auto?.label === 'Auto' && r.auto?.preset === HIGH],
    ];
  },
  saved(ctl) {
    rmSync(SAVE, { force: true });
    const s = run({ ...timed, HOSTQ_SAVE: 'ultra' });
    const r = run({ ...timed, CW_HOST_QUALITY: 'medium', ...ctl });
    const ra = run({ ...timed, CW_HOST_QUALITY: 'medium', HOSTQ_AUTO: '1', ...ctl });
    return [
      ['the player saved Ultra', s.saved?.label === 'Ultra'],
      ['a saved Ultra stays Ultra under a host preferring Medium', r.start?.label === 'Ultra' && r.start?.preset === ULTRA && r.start?.host === 3],
      ['and with an Auto default', ra.auto?.label === 'Ultra' && ra.auto?.preset === ULTRA],
    ];
  },
  forget() {
    rmSync(SAVE, { force: true });
    run({ ...timed, HOSTQ_SAVE: 'ultra' });
    const h = run({ ...timed, CW_HOST_QUALITY: 'medium', HOSTQ_FORGET: '1' }).forget || {};
    const after = run({ ...timed, CW_HOST_QUALITY: 'medium' }).start || {};
    rmSync(SAVE, { force: true });
    run({ ...timed, HOSTQ_SAVE: 'ultra' });
    const n = run({ ...timed, HOSTQ_FORGET: '1' }).forget || {};
    return [
      ['a forgotten Ultra goes back to the host\'s Medium, nothing saved', h.label === 'Medium' && !h.auto && h.saved === 0],
      ['and the next run starts there', after.label === 'Medium'],
      ['with no preference it goes back to Auto on High', n.label === 'Auto' && n.auto && n.preset === HIGH && n.saved === 0],
    ];
  },
  det(ctl) {
    rmSync(SAVE, { force: true });
    const r = run({ CW_HOST_QUALITY: '3', HOSTQ_AUTO: '1', ...ctl });
    return [
      ['a deterministic run with the host preferring Medium stays High', r.start?.label === 'High' && r.start?.preset === HIGH && r.start?.host === 3],
      ['and its Auto default stays High', r.auto?.preset === HIGH],
    ];
  },
};
const CONTROLS = [['start', 'ignore'], ['saved', 'over_save'], ['det', 'det']];

let fail = 0;
for (const [name, fn] of Object.entries(CASES)) {
  const checks = fn({});
  for (const [what, ok] of checks) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}`);
    if (!ok) fail++;
  }
}
for (const [name, ctl] of CONTROLS) {
  const bad = CASES[name]({ CW_TEST_QUALITY_HOST: ctl }).filter(([, ok]) => !ok).map(([what]) => what);
  if (bad.length) console.log(`ok   control CW_TEST_QUALITY_HOST=${ctl} fails ${name}: ${bad.join('; ')}`);
  else { fail++; console.log(`FAIL CONTROL PASSED: CW_TEST_QUALITY_HOST=${ctl} left ${name} passing`); }
}
// the cart leg
const ci = process.argv.indexOf('--cart');
const CART = ci > 0 ? resolve(process.argv[ci + 1]) : join(ROOT, 'build', 'cart-wgpu', 'carts', 'unit_quality_host.wasc');
if (!existsSync(CART)) console.log(`skip cart leg: ${CART} not built (TARGETS=cart-wgpu scripts/build.sh unit_quality_host)`);
else {
  const { glPin } = await import('../tools/lib/wgpu-pin.mjs');
  const pin = glPin();
  const one = (mode) => {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--one', CART, mode], { encoding: 'utf8', env: { ...process.env, ...(pin ? pin.env : {}) }, timeout: 120000 });
    const m = /RESULT (\{.*\})/.exec(r.stdout || '');
    if (!m) console.log((r.stdout || '') + (r.stderr || ''));
    return m ? JSON.parse(m[1]) : {};
  };
  const medium = one('medium'), det = one('det'), none = one('none');
  const cartChecks = [
    ['the cart sets WC_FLAG_HOST_QUALITY', medium.wantsHostQuality === true],
    ['preferredQuality 3 starts the cart at Medium, cw.quality_host 3', medium.quality === MEDIUM && medium.mode === 0 && medium.host === 3 && medium.failed === 0],
    ['a deterministic load with it stays High', det.quality === HIGH && det.host === 3],
  ];
  for (const [what, ok] of cartChecks) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} cart: ${what}`);
    if (!ok) fail++;
  }
  if (none.quality === HIGH && none.mode === 2 && none.host === 0) console.log('ok   control: the cart with no preference starts on Auto at High (the Medium check fails it)');
  else { fail++; console.log(`FAIL control: the cart with no preference started at ${JSON.stringify(none)}, not Auto at High`); }
}
rmSync(SAVE, { force: true });
console.log(fail ? `quality-host: ${fail} failures` : 'ok   quality-host (a host\'s Medium is a fixed start that Auto never replaces, no preference starts Auto, the player\'s choice and a saved Ultra win, a forgotten choice goes back, a deterministic run stays High; each control fails)');
process.exit(fail ? 1 : 0);
