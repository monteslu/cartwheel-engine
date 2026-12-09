// Auto is the graphics default (cartwheel/quality.h): unit_quality_auto, a game that names no quality and never calls
// cw_quality_auto_measure, one native process per case, read from its "quality_auto:" lines
// (tests/unit/test_quality_auto.c):
//   default   outside a deterministic run (CW_PLAYER_TIMING) it starts on Auto at High (rung 0), and the engine's own
//             measure takes a 60 ms host (CW_TEST_FRAME_MS) to Very Low within 200 frames
//   fast      a 10 ms host stays on Auto at High
//   opt_out   a game that picks its own preset in init keeps it: High, Auto off, on the 60 ms host too
//   host      a host's preferred preset (CW_HOST_QUALITY=3) is fixed: Medium, Auto off, on the 60 ms host too
//   det       a deterministic run stays High, Auto off
//   menu      the graphics page a fixed tick opens on a South press, in a deterministic run at 30 frames a second (two
//             ticks a frame, a weak machine's): the press opens it and changes nothing, High stays High
// Controls, each must fail its case: CW_TEST_QUALITY_OLD_DEFAULT=1 (High, Auto off, no engine measure) fails default;
// CW_TEST_QUALITY_HOST=ignore fails host; CW_TEST_QUALITY_MENU_OPEN_PRESS=1 (the page reads the opening press, the
// jetski Ultra bug) fails menu.
//   node tests/quality-auto-default.mjs [--build build/native]
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bi = process.argv.indexOf('--build');
const B = resolve(ROOT, bi > 0 ? process.argv[bi + 1] : 'build/native');
const OUT = join(ROOT, 'out', 'quality-auto-default');
mkdirSync(OUT, { recursive: true });
const b = spawnSync('ninja', ['-C', B, 'unit_quality_auto'], { encoding: 'utf8' });
if (b.status !== 0) { console.log(b.stdout + b.stderr); process.exit(1); }
const SAVE = join(OUT, 'save.bin');
const INPUT = join(OUT, 'south.txt');
// South (bit 0) down at frame 20, up at 22: one press
writeFileSync(INPUT, '20 1 0 0 0 0 0 0\n22 0 0 0 0 0 0 0\n');

/** one run: its reports in order, each { when, frame, label, preset, auto, menu, rung } */
function run(env) {
  rmSync(SAVE, { force: true });
  const e = { ...process.env, CW_FRAMES: '220', SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy', CW_GPU: 'gl',
    LIBGL_ALWAYS_SOFTWARE: '1', CW_SAVE_FILE: SAVE, ...env };
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'CW_HOST_QUALITY', 'CW_QUALITY', 'CW_TEST_FRAME_MS', 'CW_PLAYER_TIMING',
    'CW_TEST_QUALITY_HOST', 'CW_TEST_QUALITY_OLD_DEFAULT', 'CW_TEST_QUALITY_MENU_OPEN_PRESS', 'CW_FRAME_HZ', 'CW_INPUT', 'QA_MENU', 'QA_OPT_OUT']) if (!(k in env)) delete e[k];
  const r = spawnSync(join(B, 'tests/unit/unit_quality_auto'), [], { encoding: 'utf8', env: e, timeout: 120000 });
  const log = (r.stdout || '') + (r.stderr || '');
  const reps = [];
  for (const m of log.matchAll(/quality_auto: (\w+) frame=(\d+) label=(\S+(?: Low)?) preset=(\d) auto=(\d) menu=(\d) reply=(\{.*\})/g)) {
    let rung = null;
    try { rung = JSON.parse(m[7]).rung; } catch { /* null */ }
    reps.push({ when: m[1], frame: +m[2], label: m[3], preset: +m[4], auto: m[5] === '1', menu: m[6] === '1', rung });
  }
  if (r.status !== 0) reps.crashed = log.slice(-2000);
  return reps;
}
const VERY_LOW = 0, MEDIUM = 2, HIGH = 3;
const slow = { CW_PLAYER_TIMING: '1', CW_TEST_FRAME_MS: '60' };
const first = (r) => r[0] || {};
const last = (r) => r[r.length - 1] || {};

const CASES = {
  default(ctl) {
    const r = run({ ...slow, ...ctl });
    const s = first(r), at = r.find((x) => x.frame === 199) || {};
    return [
      ['it starts on Auto at High (rung 0)', s.label === 'Auto' && s.auto && s.preset === HIGH && s.rung === 0],
      ['the engine measures: a 60 ms host is on Very Low by frame 200', at.auto && at.preset === VERY_LOW],
    ];
  },
  fast() {
    const r = run({ CW_PLAYER_TIMING: '1', CW_TEST_FRAME_MS: '10' });
    const e = last(r);
    return [['a 10 ms host stays on Auto at High', r.length > 3 && e.label === 'Auto' && e.preset === HIGH && e.rung === 0]];
  },
  opt_out() {
    const r = run({ ...slow, QA_OPT_OUT: '1' });
    return [['a game\'s own preset keeps it High with Auto off', r.length > 3 && r.every((x) => x.label === 'High' && !x.auto)]];
  },
  host(ctl) {
    const r = run({ ...slow, CW_HOST_QUALITY: '3', ...ctl });
    return [['a host\'s Medium is fixed: Medium with Auto off, on a 60 ms host too', r.length > 3 && r.every((x) => x.label === 'Medium' && x.preset === MEDIUM && !x.auto)]];
  },
  det() {
    const r = run({});
    return [['a deterministic run stays High with Auto off', r.length > 3 && r.every((x) => x.label === 'High' && !x.auto)]];
  },
  menu(ctl) {
    const r = run({ QA_MENU: '1', CW_FRAME_HZ: '30', CW_INPUT: INPUT, ...ctl });
    const o = r.find((x) => x.when === 'opened'), e = last(r);
    return [
      ['the South press opens the page', !!o],
      ['and changes nothing: High stays High (two ticks a frame)', e.menu && e.label === 'High' && e.preset === HIGH],
    ];
  },
};
const CONTROLS = [['default', { CW_TEST_QUALITY_OLD_DEFAULT: '1' }], ['host', { CW_TEST_QUALITY_HOST: 'ignore' }], ['menu', { CW_TEST_QUALITY_MENU_OPEN_PRESS: '1' }]];

let fail = 0;
for (const [name, fn] of Object.entries(CASES)) {
  for (const [what, ok] of fn({})) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}`);
    if (!ok) fail++;
  }
}
for (const [name, ctl] of CONTROLS) {
  const k = Object.entries(ctl).map(([a, v]) => `${a}=${v}`).join(' ');
  const bad = CASES[name](ctl).filter(([, ok]) => !ok).map(([what]) => what);
  if (bad.length) console.log(`ok   control ${k} fails ${name}: ${bad.join('; ')}`);
  else { fail++; console.log(`FAIL CONTROL PASSED: ${k} left ${name} passing`); }
}
rmSync(OUT, { recursive: true, force: true });
console.log(fail ? `quality-auto-default: ${fail} failures` : 'ok   quality-auto-default (Auto by default, measured by the engine; overrides; the page ignores its opening press; each control fails)');
process.exit(fail ? 1 : 0);
