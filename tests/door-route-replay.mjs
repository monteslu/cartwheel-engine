// Feed the same Start input to the native simulation and both cart renderers.
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {replayChecks} from './lib/romdev-replay.mjs';
import {snapshots} from '../tools/state-trace.mjs';
import {placementFields,placementFailure} from '../tools/lib/placements.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
mkdirSync(resolve(root,'out/gate'),{recursive:true});
const out=mkdtempSync(resolve(root,'out/gate/door-route-'));
// The room is fixed. Tiles2D has no seed ABI. Compare every recorded cell.
const {verify}=replayChecks(root,out,'tiles2d',{allowUnseeded:true,rendered:process.argv.includes('--romdev')});
const plan=JSON.parse(readFileSync(resolve(root,'tests/playtests/door-route.json')));
const fields=[...plan.fields,...placementFields(plan.placements,plan.frames)];
const trace=await verify('detour',plan.frames,[{frame:2,keys:['return']},{frame:3,keys:[]}],fields,[
  {frame:302,field:'nav.walkable',equals:372},{frame:303,field:'nav.walkable',equals:368}
]);
const short=structuredClone(plan.placements);
short[0].route.maxSteps=30;
let count=0;
for await(const row of snapshots(trace)) {
  assert.equal(row.frame,++count);
  assert(!placementFailure(row,plan.placements));
  const failure=placementFailure(row,short);
  if(row.frame<303) assert(!failure);
  else assert.deepEqual([failure.reason,failure.slot,failure.actual],['routeLength',1,38]);
}
assert.equal(count,plan.frames);
console.log('ok   upper door closes, east post reachable by a 38-step detour');
