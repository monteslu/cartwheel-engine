// A cart's manifest `players` (wasmcart SPEC: the most pads the game reads at the same time, 1 to 4; a game that
// passes one pad between players is 1), from cw_add_app's PLAYERS or a project's `players` key (cmake/app.cmake):
//   1. the rule (cw__check_players): 1 to 4 pass, anything else is named as wrong;
//   2. the project key: `players = 3` in project.cwproj reads as cw_add_app reads it, and a project without the
//      key reads as empty (the field is left out);
//   3. the configure: cw_add_app with PLAYERS 5, 0 or a word, and a project whose key is 9, stops the configure
//      with a message that names players; PLAYERS 2 gets past that check;
//   4. the pack tool: --players 3 writes `players: 3`, --players 1 leaves the field out (a host reads none as 1);
//   5. built carts: shell_join.wasc (PLAYERS 4) and shell_join_slow.wasc (PLAYERS 2) carry their counts.
// CONTROLS that must fail: the fixture packed without --players has no `players` (so the 3 above came from the
// flag); the pack tool refuses --players 5; hello.wasc, built without PLAYERS, carries no `players` (so the built
// counts came from the option, not from every cart).
//
//   node tests/cart-players.mjs [--pack <wasmcart-pack.js>] [--carts <dir>]
//
// --pack checks another pack tool (an SDK's); --carts another cart tree (default build/cart-wgpu/carts, skipped
// when it is not built).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? resolve(argv[i + 1]) : d; };
const PACK = opt('--pack', join(ROOT, 'deps', 'wasmcart-wgpu', 'bin', 'wasmcart-pack.js'));
const CARTS = opt('--carts', join(ROOT, 'build', 'cart-wgpu', 'carts'));
const OUT = join(ROOT, 'out', 'cart-players');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} cart-players ${what}`); if (!ok) failed++; };
const APP = join(ROOT, 'cmake', 'app.cmake');

/** a .wasc's manifest (unzip: an SDK ships no zip reader) */
function manifestOf(file) {
  const r = spawnSync('unzip', ['-p', file, 'manifest.json'], { maxBuffer: 1 << 24 });
  return r.status === 0 && r.stdout.length ? JSON.parse(r.stdout.toString('utf8')) : null;
}

// 1. the rule
{
  const script = join(OUT, 'rule.cmake');
  const values = ['1', '2', '3', '4', '0', '5', '10', '-1', '2.5', 'two', '04', ' 2'];
  writeFileSync(script, `include(${APP})\nforeach(v ${values.map((v) => `"${v}"`).join(' ')})\n  cw__check_players(why "\${v}")\n  message(STATUS "v=[\${v}] why=[\${why}]")\nendforeach()\n`);
  const r = spawnSync('cmake', ['-P', script], { encoding: 'utf8' });
  const got = new Map([...(r.stdout + r.stderr).matchAll(/-- v=\[(.*)\] why=\[(.*)\]/g)].map((m) => [m[1], m[2]]));
  const good = values.slice(0, 4), bad = values.slice(4);
  check(r.status === 0 && good.every((v) => got.get(v) === ''), `rule: ${good.join(', ')} pass`);
  const passed = bad.filter((v) => !got.get(v));
  check(r.status === 0 && !passed.length, `rule: ${bad.map((v) => JSON.stringify(v)).join(', ')} are each named as wrong${passed.length ? ` (passed: ${passed.map((v) => JSON.stringify(v)).join(', ')})` : ''}`);
}

// 2. the project key
const project = (name, text) => {
  const dir = join(OUT, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'project.cwproj'), text);
  return dir;
};
{
  const script = join(OUT, 'key.cmake');
  writeFileSync(script, `include(${APP})\ncw__project_value(v players)\nmessage(STATUS "players=[\${v}]")\n`);
  const read = (dir) => {
    const r = spawnSync('cmake', ['-P', script], { cwd: dir, encoding: 'utf8' });
    const m = /-- players=\[(.*)\]/.exec(r.stdout + r.stderr);
    return r.status === 0 && m ? m[1] : `error: ${r.stderr.trim()}`;
  };
  const three = read(project('key-three', 'name = "Three Seats"\napp = "seats"\nplayers = 3\nplayers_note = not the players key\n'));
  check(three === '3', `project.cwproj players = 3 reads as ${JSON.stringify(three)}`);
  const none = read(project('key-none', 'name = "One Seat"\napp = "seats"\nplayers_note = not the players key\n'));
  check(none === '', `a project without the key reads as ${JSON.stringify(none)} (the field is left out)`);
}

// 3. the configure: a scratch project that calls cw_add_app (the engine's other cmake files are not loaded, so a
// call that gets past the players check stops later, on something that is not players)
{
  const configure = (name, call, cwproj) => {
    const dir = cwproj ? project(name, cwproj) : join(OUT, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'main.c'), 'int main(void) { return 0; }\n');
    writeFileSync(join(dir, 'CMakeLists.txt'), `cmake_minimum_required(VERSION 3.20)\nproject(seats C)\nset(CW_ROOT ${ROOT})\ninclude(${APP})\n${call}\n`);
    const r = spawnSync('cmake', ['-S', dir, '-B', join(dir, 'build'), '-G', 'Ninja'], { encoding: 'utf8' });
    return { status: r.status, text: r.stdout + r.stderr };
  };
  const stops = (r) => r.status !== 0 && /cw_add_app\(seats\): players .* whole number from 1 to 4/.test(r.text);
  for (const v of ['5', '0', 'two']) {
    check(stops(configure(`configure-${v}`, `cw_add_app(seats SOURCES main.c PLAYERS ${v})`)), `configure: PLAYERS ${v} stops with a message that names players`);
  }
  check(stops(configure('configure-key', 'cw_add_app(seats SOURCES main.c)', 'app = "seats"\nplayers = 9\n')), 'configure: a project with players = 9 stops with a message that names players');
  const two = configure('configure-2', 'cw_add_app(seats SOURCES main.c PLAYERS 2)');
  check(!/whole number from 1 to 4/.test(two.text) && /Unknown CMake command|Configuring done/.test(two.text), 'configure: PLAYERS 2 gets past the players check');
  const key = configure('configure-key-ok', 'cw_add_app(seats SOURCES main.c)', 'app = "seats"\nplayers = 4\n');
  check(!/whole number from 1 to 4/.test(key.text) && /Unknown CMake command|Configuring done/.test(key.text), 'configure: a project with players = 4 gets past the players check');
}

// 4. the pack tool
{
  const wasm = join(OUT, 'cart.wasm');
  writeFileSync(wasm, Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  const pack = (tag, ...flags) => {
    const cart = join(OUT, `${tag}.wasc`);
    const r = spawnSync('node', [PACK, '--wasm', wasm, '--name', 'seats', ...flags, '--output', cart], { encoding: 'utf8' });
    return { status: r.status, manifest: r.status === 0 ? manifestOf(cart) : null, err: (r.stderr || r.stdout).trim() };
  };
  const three = pack('three', '--players', '3');
  check(three.manifest?.players === 3, `pack --players 3: the manifest's players is ${JSON.stringify(three.manifest?.players)}${three.err && !three.manifest ? ` (${three.err})` : ''}`);
  const one = pack('one', '--players', '1');
  check(one.manifest && one.manifest.players === undefined, `pack --players 1: the manifest has no players (${JSON.stringify(one.manifest?.players)})`);
  const bare = pack('bare');
  check(bare.manifest && bare.manifest.players === undefined, `control: packed without --players, the manifest has no players (${JSON.stringify(bare.manifest?.players)})`);
  const five = pack('five', '--players', '5');
  check(five.status !== 0, 'control: the pack tool refuses --players 5');
}

// 5. built carts
if (existsSync(join(CARTS, 'shell_join.wasc'))) {
  for (const [name, want] of [['shell_join', 4], ['shell_join_slow', 2]]) {
    const m = manifestOf(join(CARTS, `${name}.wasc`));
    check(m?.players === want, `${name}.wasc (PLAYERS ${want}): the manifest's players is ${JSON.stringify(m?.players)}`);
  }
  const hello = manifestOf(join(CARTS, 'hello.wasc'));
  check(hello && hello.players === undefined, `control: hello.wasc (no PLAYERS) has no players (${hello ? JSON.stringify(hello.players) : 'no cart'})`);
} else {
  console.log(`skip built carts: no ${join(CARTS, 'shell_join.wasc')}`);
}
process.exit(failed ? 1 : 0);
