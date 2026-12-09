// Unit test: tools/lib/state-diff.mjs, the comparison every gate makes between hosts and between GL and WebGPU.
// - host.* fields (facts of the machine: host.terrain.bc7_device, host.terrain.bc7, host.gpu.*) never count:
//   a GL run whose device samples BC7 and a WebGPU run whose device does not reach the same state;
// - CONTROL: a game field that differs is still reported (the comparison can fail);
// - the engine registers every device fact under host. (a debug field naming a device or an adapter outside
//   host. would fail every dual-backend gate on a host whose two APIs differ, as terrain.bc7_device did);
//   CONTROL: the same scan over a source that registers terrain.bc7_device flags it.
//   node tests/state-diff.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDiff } from '../tools/lib/state-diff.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) fail = 1; };

const gl = { 'game.done': 1, 'game.pos': [1, 2, 3], 'host.terrain.bc7_device': 1, 'host.terrain.bc7': 1, 'host.gpu.backend': 4, 'dbg.mailbox': 'x' };
const webgpu = { 'game.done': 1, 'game.pos': [1, 2, 3], 'host.terrain.bc7_device': 0, 'host.terrain.bc7': 0, 'host.gpu.backend': 2, 'dbg.mailbox': 'y' };
const d = stateDiff(gl, webgpu, 0);
ok(d.length === 0, `host facts differ (BC7 on GL's device, none on WebGPU's): no difference reported (${d.join('; ') || 'none'})`);
const c = stateDiff(gl, { ...webgpu, 'game.done': 0 }, 0);
ok(c.length === 1 && c[0].startsWith('game.done'), `CONTROL: a game field that differs is reported (${c.join('; ')})`);
const old = stateDiff({ ...gl, 'terrain.bc7_device': 1 }, { ...webgpu, 'terrain.bc7_device': 0 }, 0);
ok(old.length === 1, `CONTROL: the field under its old name (terrain.bc7_device) fails the comparison (${old.join('; ')})`);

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
