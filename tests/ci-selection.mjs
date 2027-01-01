// Exercise the actual CLI inventory without starting a renderer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quickGates } from './ci-quick.mjs';

import { captureTimeout } from './lib/native-run-timeout.mjs';

const env = { CW_RUN_TIMEOUT_MS: '1800000' };
assert.equal(captureTimeout('native', 90000, env), 1815000);
assert.equal(captureTimeout('native', 240000, {...env, CW_RUN_KILL_GRACE_MS:'0'}), 1810000);
assert.equal(captureTimeout('native', 90000, {CW_RUN_TIMEOUT_MS:'bad'}), 90000);
assert.equal(captureTimeout('native', 90000, {}), 90000);
assert.equal(captureTimeout('romdev', 90000, env), 90000);

const dir = mkdtempSync(join(tmpdir(), 'cw-selection-'));
const file = join(dir, 'paths');
function inventory(mode, paths = []) {
  writeFileSync(file, paths.join('\0') + '\0');
  const output = execFileSync(process.execPath, ['tests/ci.mjs', mode, '--list'], {
    encoding: 'utf8', env: { ...process.env, CW_TEST_GPU: 'software', CW_CI_CHANGED: file }
  });
  const entries = [...output.matchAll(/^ +\d+ s  (.+)$/gm)].map(m => m[1]);
  const counts = [...output.matchAll(/^(?:GL|WebGPU): (\d+) gates,/gm)];
  assert.equal(counts.length, mode === 'quick' ? 2 : 1, mode+' inventory headers');
  assert.equal(entries.length, counts.reduce((n,m) => n+Number(m[1]), 0), mode+' inventory truncated');
  return new Set(entries);
}
try {
  const full = inventory('gl');
  for (const name of ['navigation-watch','warm-water']) assert(!full.has(name), name);
  for (const name of ['forest','forest-branches','stream-predict','shading-names-list','water-ocean-surface']) assert(full.has(name), name);
  assert(inventory('quick', ['src/motion/extensions/velmorph.mjs']).has('shading-names-list'));
  const base = inventory('quick', ['docs/guides/networking.md']);
  assert(full.has('physics-scaling') && !base.has('physics-scaling'));
  assert(!base.has('net-arena'));
  assert(base.has('unit-core') && base.has('physics-determinism'));
  for (const name of full) if (name.startsWith('unit-')) assert(base.has(name), name);
  const targeted = inventory('quick', ['src/net/peer.c', 'samples/arena_game/main.c',
    'samples/physics_determinism/main.c', 'samples/open_world/main.c']);
  assert(targeted.has('net-arena') && targeted.has('arena-game'));
  assert(!targeted.has('open-world-fly') && !targeted.has('physics-scaling'));
  const fixed = ['hello-still', 'r2d-sprites', 'ui-hud', 'physics-determinism'];
  const extra = ['first', 'second', 'unknown'].map(name => ({ name, app: 'demo' }));
  const pick = quickGates(['samples/demo/main.c'], extra, [...fixed, 'first', 'second', 'unknown'],
    ['first'], { gl: { first: 30, second: 20 }, webgpu: { first: 20 } });
  assert.deepEqual([...pick], [...fixed, 'first']);
  console.log('ok   quick and full CI inventories, changes and combined backend budget');
} finally {
  unlinkSync(file);
  rmdirSync(dir);
}
