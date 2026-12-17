import assert from 'node:assert/strict';
import { capture, gpu, host } from './lib/gi-room.mjs';

function run(name, extra={}, frame=25) {
  return capture('history', name, { GI_AA:'0', GI_HISTORY:'0.8', GI_HIZ:'1', GI_CAMERA_DRIFT:'0.002', GI_FILTER_EDIT:'idle', GI_SSGI:'0', ...extra }, frame);
}
// Measure temporal variation on the polished floor, excluding wall edges.
function variation(a,b) {
  let sum = 0;
  for (let y=Math.floor(a.h*0.61); y<a.h*0.925; y++)
    for (let x=Math.floor(a.w*0.19); x<a.w*0.81; x++)
      for (let i=(y*a.w+x)*4, end=i+3; i<end; i++) sum += Math.abs(a.rgba[i]-b.rgba[i]);
  return sum;
}
const off = { GI_HISTORY:'0' };
const ref = run('raw',off);
const before = variation(run('raw24',off,24),ref);
const after = variation(run('filtered24',{},24),run('filtered'));
console.log(host,gpu,'floor variation',before,'->',after);
assert.ok(after>0 && after<before*0.9,'history should stabilize reflections during a slow pan');
assert.equal(Buffer.compare(ref.rgba,run('resume',{GI_HISTORY_GAP:'1'}).rgba),0,'stale frame after gap');
const cut = { GI_HISTORY_CUT:'1' };
assert.equal(Buffer.compare(run('cut',cut).rgba,run('cut-raw',{...cut,...off}).rgba),0,'trail after cut');
const a = run('pair',{GI_SPLIT:'1'});
const b = run('turned',{GI_SPLIT:'2'});
const c = run('pair-raw',{GI_SPLIT:'1',...off});
function left(image) {
  return Buffer.concat(Array.from({length:image.h},(_,y)=>image.rgba.subarray(y*image.w*4,(y+0.5)*image.w*4)));
}
assert.ok(!left(a).equals(left(c)),'left history disabled');
assert.ok(left(a).equals(left(b)),'right camera leaked into left view');
assert.notEqual(Buffer.compare(a.rgba,b.rgba),0,'right camera unchanged');
