// Unit test: tools/lib/state-diff.mjs, the comparison every gate makes between hosts and between GL and WebGPU.
// - host.* fields (facts of the machine: host.terrain.bc7_device, host.terrain.bc7, host.gpu.*) never count:
//   a GL run whose device samples BC7 and a WebGPU run whose device does not reach the same state;
// - CONTROL: a game field that differs is still reported (the comparison can fail);
// - GL against WebGPU (vsGlFields) leaves the backend's own facts out too: cw.gpu.pass_builds (the passes and pipelines
//   each backend built: 25 against 18 in cartwheel-starter's gates on romdev); CONTROL: under its old name
//   (cw.pass_builds) it is compared and fails;
// - the engine registers every device fact under host. (a debug field naming a device or an adapter outside
//   host. would fail every dual-backend gate on a host whose two APIs differ, as terrain.bc7_device did);
//   CONTROL: the same scan over a source that registers terrain.bc7_device flags it.
//   node tests/state-diff.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDiff, vsGlFields, unitFailure } from '../tools/lib/state-diff.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) fail = 1; };

const detail = 'test_instances: pan';
const failed = { 'unit.failed': 1, 'unit.failure_line': 468, 'unit.first_failure': detail };
const dump = { ...failed, 'unit.first_failure': Buffer.from(detail).toString('hex').padEnd(512, '0') };
ok(unitFailure(failed) === 'line 468 in ' + detail && unitFailure(dump) === unitFailure(failed),
  'unit checks locate the same failing expression in native and cart dumps');
ok(!unitFailure({ ...failed, 'unit.failed': 0 }), 'no stale diagnostic on a passing suite');

const gl = { 'game.done': 1, 'game.pos': [1, 2, 3], 'host.terrain.bc7_device': 1, 'host.terrain.bc7': 1, 'host.gpu.backend': 4, 'dbg.mailbox': 'x' };
const webgpu = { 'game.done': 1, 'game.pos': [1, 2, 3], 'host.terrain.bc7_device': 0, 'host.terrain.bc7': 0, 'host.gpu.backend': 2, 'dbg.mailbox': 'y' };
const d = stateDiff(gl, webgpu, 0);
ok(d.length === 0, `host facts differ (BC7 on GL's device, none on WebGPU's): no difference reported (${d.join('; ') || 'none'})`);
const c = stateDiff(gl, { ...webgpu, 'game.done': 0 }, 0);
ok(c.length === 1 && c[0].startsWith('game.done'), `CONTROL: a game field that differs is reported (${c.join('; ')})`);
const old = stateDiff({ ...gl, 'terrain.bc7_device': 1 }, { ...webgpu, 'terrain.bc7_device': 0 }, 0);
ok(old.length === 1, `CONTROL: the field under its old name (terrain.bc7_device) fails the comparison (${old.join('; ')})`);

// the backend's facts between GL and WebGPU
const glSt = { 'game.done': 1, 'cw.gpu.api': 1, 'cw.gpu.pass_builds': 25, 'host.gpu.backend': 4, 'text.min_where': 'a' };
const wgSt = { 'game.done': 1, 'cw.gpu.api': 2, 'cw.gpu.pass_builds': 18, 'host.gpu.backend': 2, 'text.min_where': 'b' };
const vf = vsGlFields(glSt);
ok(stateDiff(glSt, wgSt, 0, vf).length === 0 && vf.includes('game.done'), `GL against WebGPU: the backend's facts left out, game fields kept (${vf.join(', ')})`);
ok(stateDiff({ ...glSt, 'game.done': 0 }, wgSt, 0, vsGlFields({ ...glSt, 'game.done': 0 })).length === 1, 'CONTROL: GL against WebGPU, a game field that differs is reported');
const oldSt = { ...glSt, 'cw.pass_builds': 25 };
ok(stateDiff(oldSt, { ...wgSt, 'cw.pass_builds': 18 }, 0, vsGlFields(oldSt)).length === 1, 'CONTROL: the pass count under its old name (cw.pass_builds) fails GL against WebGPU');
ok(vsGlFields(glSt, { fields: ['game.done'] }).join() === 'game.done', "a gate's own field list wins");
const pipe = readFileSync(join(ROOT, 'src/render/pipeline.c'), 'utf8');
ok(/cw_debug_i32\("cw\.gpu\.pass_builds", /.test(pipe) && !/"cw\.pass_builds"/.test(pipe), 'the engine registers cw.gpu.pass_builds');

// device and adapter facts registered as debug fields outside host.
const DEVICE = /cw_debug_\w+\(\s*"([^"]*(?:_device|adapter|bc7_device)[^"]*)"/g;
const deviceFields = (text) => [...text.matchAll(DEVICE)].map((m) => m[1]).filter((n) => !n.startsWith('host.'));
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : /\.(c|h)$/.test(n) ? [p] : [];
});
const found = walk(join(ROOT, 'src')).flatMap((f) => deviceFields(readFileSync(f, 'utf8')).map((n) => `${n} (${f.slice(ROOT.length + 1)})`));
ok(found.length === 0, `every device fact the engine publishes is under host. (${found.join(', ') || 'none outside'})`);
const ctl = deviceFields('cw_debug_i32("terrain.bc7", &bc_drawn), cw_debug_i32("terrain.bc7_device", &bc_device);');
ok(ctl.length === 1 && ctl[0] === 'terrain.bc7_device', `CONTROL: the scan flags terrain.bc7_device outside host. (${ctl.join(', ')})`);
const terrain = readFileSync(join(ROOT, 'src/terrain/terrain_render.c'), 'utf8');
ok(/cw_debug_i32\("host\.terrain\.bc7", /.test(terrain) && /cw_debug_i32\("host\.terrain\.bc7_device", /.test(terrain),
  'the terrain registers host.terrain.bc7 and host.terrain.bc7_device');
process.exit(fail);
