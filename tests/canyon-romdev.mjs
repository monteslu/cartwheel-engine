import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { replayChecks } from './lib/romdev-replay.mjs';

const fields = ['nearby','reachable','clear_held','cleared','floating','touches','push','flow_bend','bend','fragment',
  'eye','underwater','terrain','tick','hash','depth','speed','laps'].map(key => 'canyon.' + key);

export async function checkReplays(root, out) {
  const { compare, verify } = replayChecks(root, out, 'river_canyon', { allowUnseeded: true });
  // A held dive from tick one distinguishes a deferred load from a neutral first update.
  await verify('first', 4, [{ frame: 1, keys: ['space'] }, { frame: 4, keys: [] }],
    ['canyon.depth'], [{ frame: 1, field: 'canyon.depth', atLeast: -1.15 },
      { frame: 3, field: 'canyon.depth', atLeast: -.70 }, { frame: 4, field: 'canyon.depth', atMost: -.73 }]);
  const cleared = (frame, equals) => ({ frame, field: 'canyon.cleared', equals });
  await verify('lap', 2100, 'replay.json', fields, [cleared(1, 0), cleared(85, 1), cleared(652, 3),
    cleared(1348, 7), { frame: 1348, field: 'canyon.reachable', equals: 4 },
    { frame: 1280, field: 'canyon.clear_held', equals: 1 }, { frame: 2100, field: 'canyon.laps', equals: 1 }], { selectors: ['canyon.*'] });
  compare('control', 85, JSON.parse(readFileSync(resolve(out, 'replay.json'), 'utf8')).filter(e => e.frame <= 85),
    ['canyon.cleared'], [cleared(85, 7)],
    { failure: { frame: 85, field: 'canyon.cleared', expected: 7, actual: 1 } });
  console.log('River Canyon matched native simulation on GL and WebGPU and caught the bad assertion.');
}
