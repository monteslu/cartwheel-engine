import assert from 'node:assert/strict';
import { capture, gpu, host } from './lib/gi-room.mjs';

function run(name, extra={}, frame=25) {
  return capture('motion', name, { GI_AA:'0', GI_HISTORY:'0.8', GI_HIZ:'1', GI_CAMERA_DRIFT:'0.004', GI_FILTER_EDIT:'idle', GI_SSGI:'0', ...extra }, frame);
}
// Measure the difference from an unfiltered reference on the polished floor, excluding wall edges.
function variation(a,b) {
  let sum = 0;
  for (let y=Math.floor(a.h*0.61); y<a.h*0.925; y++)
    for (let x=Math.floor(a.w*0.19); x<a.w*0.81; x++)
      for (let i=(y*a.w+x)*4, end=i+3; i<end; i++) sum += Math.abs(a.rgba[i]-b.rgba[i]);
  return sum;
}
const slide = { GI_SLIDE:'1' };
const motion = { GI_HISTORY_MOTION:'1' };
const raw = run('raw',{...slide,GI_HISTORY:'0'});
const camera = run('camera',slide);
const tracked = run('tracked',{...slide,...motion});
const still = run('still',motion);
const baseline = variation(raw,camera);
const residual = variation(raw,tracked);
assert.equal(tracked.state['cw.velocity.objects'],1);
assert.ok(baseline > 10000,'camera-only history had no measurable effect');
assert.ok(residual < baseline*0.2,'sliding floor kept stale history');
assert.ok(variation(raw,still) > baseline*0.8,'stationary floor lost camera stabilization');
const disabled = run('disabled',{...motion,...slide,GI_HISTORY:'0'});
assert.equal(Buffer.compare(disabled.rgba,raw.rgba),0,'motion changed unfiltered reflections');
assert.ok(!disabled.state['cw.velocity.objects'],'motion requested velocity with history off');
console.log(host,gpu,{baseline,residual});
