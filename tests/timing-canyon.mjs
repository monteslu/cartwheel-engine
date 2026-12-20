import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { captureApp, gpu } from './lib/render-capture.mjs';

function run(cold) {
  const name=cold?'cold':'warm';
  const trace=resolve('out/gate/timing-'+gpu+'-'+name+'.json');
  const image=captureApp('river_canyon','timing',name,{
    CW_PROFILE_TRACE:trace,CW_PROFILE_TRACE_START:'20',CW_PROFILE_TRACE_FRAMES:'32',CW_PROFILE_GPU:'1',
    ...(cold?{CW_TEST_COLD_PROMPTS:'1'}:{})
  },52);
  const report=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','timing',trace,'38']));
  const glyph=report.main.find(r=>r.name==='text.glyph_bake');
  console.log(gpu,name,report.elapsedMs,report.main.slice(0,3).map(r=>[r.name,r.selfMs]),report.passes.length);
  assert.equal(report.window.complete,31);
  assert.equal(report.wallComplete,true);
  assert.equal(report.frame,38);
  if (cold) {
    assert.ok(glyph?.calls>5,'cold prompt did not exercise glyph baking');
    assert.ok(report.opportunities.some(r=>r.name==='text.glyph_bake'));
  } else assert.equal(glyph,undefined,'first display still bakes glyphs');
  assert.equal(image.state['canyon.nearby'],1);
  // Profiler frame IDs start at zero. The 39th rendered frame has ID 38.
  const first=captureApp('river_canyon','timing',name+'-first',cold?{CW_TEST_COLD_PROMPTS:'1'}:{},39);
  assert.equal(first.state['canyon.nearby'],1);
  return {...image,first,trace};
}
const cold=run(true), warm=run(false);
const {comparison}=JSON.parse(execFileSync(process.execPath,
  ['tools/cw.mjs','timing',cold.trace,'38','--against',warm.trace]));
assert.equal(comparison.main.find(r=>r.name==='text.glyph_bake').afterCalls,0);
for (const field of ['canyon.hash','canyon.cleared','canyon.eye','canyon.tick']) assert.deepEqual(warm.state[field],cold.state[field]);
for (const [a,b] of [[warm,cold],[warm.first,cold.first]]) {
  assert.equal(a.w,b.w);
  assert.equal(a.h,b.h);
  let changed=0;
  for(let i=0;i<a.rgba.length;i+=4) {
    if (Math.abs(a.rgba[i]-b.rgba[i])>16 || Math.abs(a.rgba[i+1]-b.rgba[i+1])>16 ||
        Math.abs(a.rgba[i+2]-b.rgba[i+2])>16) changed++;
  }
  console.log('changed pixels',changed);
  assert.ok(changed<a.w*a.h*0.0001);
}
// An aggressive 120 Hz budget makes short spikes visible. A cold run can
// move work to another frame, so check the paired run over the full window.
const stalls=JSON.parse(execFileSync(process.execPath,
  ['tools/cw.mjs','timing',cold.trace,'stalls','--budget-ms','8.33','--against',warm.trace]));
for (const result of [stalls,stalls.comparison]) {
  assert.equal(result.window.complete,31);
  assert(result.window.fps>0);
  for (const run of result.runs) {
    assert(run.first<=run.peakFrame && run.peakFrame<=run.last);
    assert(run.peakMs>8.33);
  }
}
assert.equal(stalls.window.overBudget-stalls.comparison.recovered+stalls.comparison.regressed,
  stalls.comparison.window.overBudget);
console.log(gpu,'budget crossings',stalls.comparison.recovered,stalls.comparison.regressed);
const {increased,decreased}=stalls.comparison.work;
assert.equal(Math.min(10,increased.frames+decreased.frames),stalls.comparison.changes.length);
assert(Math.abs(increased.excessDeltaMs+decreased.excessDeltaMs-stalls.comparison.excessDeltaMs)<0.0001);
for(const group of [increased,decreased]) {
  for(const zone of [...group.main,...group.passes]) {
    assert(zone.sampledFrames<=group.frames);
    assert(zone.peakFrame>=20 && zone.peakFrame<51);
    assert.equal(Math.sign(zone.deltaMs),Math.sign(group.excessDeltaMs));
  }
  console.log(gpu,'stall work',group.frames,group.main.map(r=>[r.name,r.deltaMs,r.peakFrame]));
}
