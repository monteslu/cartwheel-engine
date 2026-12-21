// The route is identical across seeds. Only seed 3 puts a pickup in its path.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { replayChecks } from './lib/romdev-replay.mjs';
import { placementFailure } from '../tools/lib/placements.mjs';
import { snapshots } from '../tools/state-trace.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const rendered = process.argv.includes('--romdev');
mkdirSync(resolve(root, 'out/gate'), { recursive: true });
const out = mkdtempSync(resolve(root, 'out/gate/arena-replay-'));
const { verify } = replayChecks(root, out, 'arena_game', { rendered });
const input = [
  { frame: 1, keys: ['w', 'd'] }, { frame: 41, keys: ['w'] },
  { frame: 91, keys: ['a'] }, { frame: 151, keys: [] }
];
const fields = ['ticks', 'score', 'coins.xz', 'coins_active', 'coins_spawned',
  'input.x', 'input.y', 'player.pos', 'crate0.pos', 'time_left', 'game_over'];

const layouts = [];
for (const seed of [2, 3]) {
  const score = seed === 3 ? 1 : 0;
  const trace = await verify('seed-' + seed, 160, input, fields, [
    { frame: 146, field: 'score', equals: 0 },
    { frame: 147, field: 'score', equals: score },
    { frame: 160, field: 'coins_spawned', equals: 2 }
  ], { seed });
  let count = 0;
  for await (const { frame, state } of snapshots(trace)) {
    assert.equal(state.ticks, ++count);
    assert.equal(state.score, frame < 147 ? 0 : score);
    if (frame === 1) layouts.push(state['coins.xz'].slice(0, 2));
    if (frame === 160) {
      assert.equal(state.coins_spawned, 2);
      assert.equal(state.coins_active, 2 - score);
      assert.equal(state['input.x'], 0);
      assert.equal(state['input.y'], 0);
    }
  }
  assert.equal(count, 160);
}
assert.notDeepEqual(layouts[0], layouts[1]);
// Seed 30 used to place two coins 0.27 units apart on the second spawn.
const {generation}=JSON.parse(readFileSync(resolve(root,'tests/explore/arena-routes.json')));
const trace=await verify('spacing',181,[],[...fields,'crates.xz'],[
  {frame:181,field:'coins_active',equals:3}
],{seed:30});
const rules=generation.placements.map(r=>({...r,frame:181}));
for await (const row of snapshots(trace)) assert.equal(placementFailure(row,rules),undefined);
console.log('Arena Game passed the seeded pickup and miss checks.');
