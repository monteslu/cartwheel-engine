// A game that ends while it still holds things of its resources shuts down cleanly. Games do not release what they
// loaded before they end: instances of a glTF scene stay in a three.c scene of the game's own, or under a node whose
// object the game kept a reference to, and a material or mesh taken from a scene (a `#material/0` sub-resource) is
// never given back. cw_res_shutdown frees every resource whatever holds it, and used to call both an error: a debug
// build of such a game stopped at shutdown with "a glTF scene freed with N live instances" or "sub-resource ... still
// referenced while its parent is freed". unit_res_shutdown_live (tests/unit/res_shutdown_live.c) holds three
// instances and two sub-resources when it ends (RES_HOLD picks instances, subs or both):
//   1. holding instances, sub-resources and both, it must end with status 0 after its shutdown line;
//   2. controls: CW_TEST_RES_SHUTDOWN=strict (what is still held at shutdown stops the program, in any build type)
//      must stop it with the instances' message when it holds instances and the sub-resources' when it holds those.
// A debug tree (asserts on) without the fix fails 1 by itself; scripts/sanitize.sh runs the app there under ASan.
//   node tests/res-shutdown-live.mjs [--build build/native]
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bi = process.argv.indexOf('--build');
const B = resolve(ROOT, bi > 0 ? process.argv[bi + 1] : 'build/native');
const b = spawnSync('ninja', ['-C', B, 'unit_res_shutdown_live'], { encoding: 'utf8' });
if (b.status !== 0) { console.log(b.stdout + b.stderr); process.exit(1); }

function run(hold, env = {}) {
  const e = { ...process.env, CW_FRAMES: '3', SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy', CW_GPU: 'gl', LIBGL_ALWAYS_SOFTWARE: '1',
    ASAN_OPTIONS: 'detect_leaks=0', RES_HOLD: hold, ...env };
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'CW_TEST_RES_SHUTDOWN']) if (!(k in env)) delete e[k];
  const r = spawnSync(join(B, 'tests/unit/unit_res_shutdown_live'), [], { encoding: 'utf8', env: e, timeout: 120000 });
  return { status: r.status, signal: r.signal, log: (r.stdout || '') + (r.stderr || '') };
}
const HELD = { both: [3, 2], instances: [3, 0], subs: [0, 2] };
const tail = (log) => log.trim().split('\n').filter((l) => !/\[debug\]/.test(l)).slice(-2).join(' | ');
let fail = 0;
const check = (ok, what, r) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: exit ${r.status ?? r.signal}, ${tail(r.log)}`}`); if (!ok) fail++; };

for (const hold of Object.keys(HELD)) {
  const r = run(hold);
  const m = /res_shutdown_live: holding (\d+) instances \((\d+) of box, (\d+) of man\), (\d+) sub-resources/.exec(r.log);
  const held = m && +m[1] === HELD[hold][0] && +m[2] + +m[3] === HELD[hold][0] && +m[4] === HELD[hold][1];
  check(r.status === 0 && held && /res_shutdown_live: shutting down/.test(r.log) && !/AddressSanitizer|runtime error/.test(r.log),
    `holding ${hold === 'both' ? 'instances and sub-resources' : hold} at the end (${HELD[hold][0]} instances, ${HELD[hold][1]} sub-resources): ends with status 0`, r);
}
for (const [hold, msg] of [['instances', /a glTF scene freed with \d+ live instances/], ['subs', /sub-resource \S+ still referenced while its parent is freed/]]) {
  const r = run(hold, { CW_TEST_RES_SHUTDOWN: 'strict' });
  check(r.status !== 0 && /res_shutdown_live: shutting down/.test(r.log) && msg.test(r.log),
    `control, CW_TEST_RES_SHUTDOWN=strict holding ${hold}: stops at shutdown naming them`, r);
}
console.log(fail ? `res-shutdown-live: ${fail} failures` : 'ok   res-shutdown-live (a game that ends holding glTF instances and sub-resources shuts down cleanly; the strict controls stop it)');
process.exit(fail ? 1 : 0);
