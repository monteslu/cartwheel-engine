// CPU controls for the Chromium startup benchmark.
import assert from 'node:assert/strict';
import {summarizeStartup} from '../tools/lib/startup.mjs';

function sample(loadFrames,played) {
  return {
    loadMs:10,downloads:[{ms:5,bytes:5000}],inputMs:played?11:undefined,
    samples:Array.from({length:6},(_,i)=>{
      const tick=Math.max(0,i+1-loadFrames);
      return {ms:15+i*5,stepMs:i===1?4:2,loading:[i,6,4],tick,value:tick?tick+(played && tick>=2?10:0):undefined};
    })
  };
}
const trial=(a,b)=>({neutral:sample(a,false),played:sample(b,true)});
const summary=(pairs,spread=false)=>summarizeStartup(pairs,6,1,5000,spread);
const steady=summary([trial(0,0),trial(0,0)]);
assert.equal(steady.median.responseMs,20);
assert.deepEqual(steady.timings[0].peakStep,{frame:2,ms:4,done:1,total:6,stage:'shaders'});
assert.equal(steady.median.afterInputMs,9);
assert.equal(steady.timings[0].responseTick,2);
const warm=summary([trial(1,3),trial(3,2)],true);
assert.deepEqual(warm.timings.map(t=>t.responseFrame),[5,4]);
assert.equal(warm.median.responseMs,32.5);
assert.equal(warm.median.firstFrameMs,15);
for(const [change,match] of [
  [r=>r.played.samples[2].value++,/Unstable/],
  [r=>r.neutral.samples[0].value=undefined,/numeric/],
  [r=>r.played.samples[0].ms=1,/timestamp/],
  [r=>r.played.samples[2].ms=1,/monotonic/],
  [r=>r.played.downloads[0].bytes--,/download/],
  [r=>r.neutral.samples[1].stepMs=20,/timing/],
  [r=>r.neutral.samples.pop(),/Incomplete/],
  [r=>r.played.inputMs=23,/timestamp/]
]) {
  const tampered=trial(0,0);
  change(tampered);
  assert.throws(()=>summary([trial(0,0),tampered]),match);
}
const idle=trial(0,0);
idle.played.samples=idle.neutral.samples;
assert.throws(()=>summary([idle,idle]),/No gameplay response/);
const early=trial(0,0);
early.played.inputMs=22;
assert.throws(()=>summarizeStartup([early,early],6,3,5000),/before the input/);
console.log('ok   startup frame and tick alignment, no response, unstable state, clock and byte controls');
