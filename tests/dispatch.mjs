// A full cargo bay can conceal lost replacements. Verify all 200 arrivals
// through the two scene trees, and keep the test independent of rendering.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlan, record, openRun } from '../tools/lib/playtest.mjs';
import { drift } from '../tools/lib/drift.mjs';

const trips=200, frames=360*trips;
const input=Array.from({length:trips},(_,i)=>[
  {frame:i*360+40,keys:['space']},{frame:i*360+43,keys:[]}
]).flat();
const plan=parsePlan({version:1,app:'net_dispatch',frames,input,
  fields:['dispatch.dropped','dispatch.retries'],
  limits:[{field:'pilot.latest',min:0,maxGain:1},{field:'host.latest',min:0,maxGain:1}],
  assertions:[
    {frame:1,through:frames,field:'host.latest',equalsField:'dispatch.arrivals'},
    {frame:1,through:frames,field:'pilot.latest',equalsField:'host.latest',maxMismatchFrames:60},
    {frame:1,through:frames,field:'pilot.owner',equalsField:'host.owner',maxMismatchFrames:60},
    {frame:frames,field:'dispatch.arrivals',equals:trips},
    {frame:frames,field:'dispatch.ready',equals:1},
    {frame:frames,field:'pilot.latest',equals:trips},
    {frame:frames,field:'host.cargo',equals:5},
    {frame:frames,field:'pilot.cargo',equals:5}
  ]},process.cwd());
mkdirSync('out',{recursive:true});
const dir=mkdtempSync(join('out','dispatch-'));
try {
  const result=await record(plan,dir);
  assert.equal(result.failure,undefined,JSON.stringify(result.failure));
  assert(result.last.state['dispatch.dropped']>0 && result.last.state['dispatch.retries']>0);
  const run=openRun(dir);
  const parcels=await drift(run,'host.latest','pilot.latest',0);
  assert.equal(parcels.intervals,trips);
  assert.equal(parcels.peak.gap,1);
  assert.equal(parcels.withinToleranceAtEnd,true);
  const ownership=await drift(run,'host.owner','pilot.owner',0);
  assert.equal(ownership.intervals,2*trips);
  assert.equal(ownership.withinToleranceAtEnd,true);
  console.log('ok  ',frames,'frames,',parcels.intervals,'deliveries,',ownership.intervals,
    'handoffs, longest parcel and owner delays',parcels.longest.frames,ownership.longest.frames);
} finally { rmSync(dir,{recursive:true,force:true}); }
