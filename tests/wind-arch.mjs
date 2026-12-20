// Trace a full orbit and sample the first detail replacement at fixed ticks.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {gpu} from './lib/render-capture.mjs';
import {readImage,diffImages} from '../tools/lib/png.mjs';

const base=resolve('out/gate/wind-orbit-'+gpu);
const fields='arch.tick arch.turn arch.peak arch.builds arch.resident arch.drops arch.max_detail arch.failures arch.transitions arch.waits cw.three.missing cw.gpu.errors';
const frames=Array.from({length:16},(_,i)=>28+i);
execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--app','wind_arch',
  '--gpu',gpu,'--frames','720','--shot',base+'.png','--state',base+'.json'],{
  env:{...process.env,CW_CAPTURE_AT:frames.join(','),CW_STATE_TRACE:base+'.jsonl',CW_TRACE_FIELDS:fields},
  timeout:180000});
const trace=readFileSync(base+'.jsonl','utf8').trim().split('\n').map(s=>JSON.parse(s).state);
assert.equal(trace.length,720);
let builds=0;
for(const [i,s] of trace.entries()) {
  assert.equal(s['arch.tick'],i+1);
  assert.equal(s['arch.turn'],(i+1)%720);
  for(const key of ['arch.failures','cw.gpu.errors','cw.three.missing']) assert.equal(s[key],0);
  assert.ok(s['arch.builds']===builds || s['arch.builds']===builds+1);
  builds=s['arch.builds'];
  assert.equal(builds-s['arch.drops'],s['arch.resident']);
  assert.ok(s['arch.resident']>=0 && s['arch.resident']<=8 && s['arch.max_detail']<=8*4096);
}
const last=trace.at(-1);
assert.equal(last['arch.peak'],8);
assert.ok(last['arch.drops']>=30 && last['arch.transitions']>500 && last['arch.waits']>0);
assert.ok(trace[frames.at(-1)-1]['arch.drops']>trace[frames[0]-1]['arch.drops']);
let previous;
const changes=[];
for (const tick of frames) {
  const image=readImage(base+'.png.'+tick+'.png');
  if(previous) changes.push(diffImages(previous,image).gt16);
  previous=image;
}
console.log(gpu,last,changes);
assert.ok(changes.every(v=>v>0 && v<.15),'Frozen or discontinuous frames during replacement');

// Keep the camera still while the first eight bricks refine. A single
// abrupt swap to the endpoint would change the whole measured area.
const still=base+'-still.png';
execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--app','wind_arch',
  '--gpu',gpu,'--frames','18','--input','tests/wind-arch-still.json','--shot',still,
  '--state',base+'-still.json'],{timeout:90000,env:{...process.env,
    CW_CAPTURE_AT:Array.from({length:16},(_,i)=>i+2).join(',')}});
const state=JSON.parse(readFileSync(base+'-still.json'));
assert.equal(state['arch.turn'],1);
assert.equal(state['arch.transitions'],64);
const start=readImage(still+'.2.png');
const total=diffImages(start,readImage(still)).gt16;
let prior=start,peak=0;
for(let tick=3;tick<=17;tick++){
  const next=readImage(still+'.'+tick+'.png');
  const delta=diffImages(prior,next);
  if(tick>=16) assert.equal(delta.any,0,'Detail kept changing after the last blend');
  peak=Math.max(peak,delta.gt16);
  prior=next;
}
console.log('Refinement',gpu,{peak,total});
assert.ok(total>.01 && peak>0 && peak<total*.6,'Detail missing or concentrated in one frame');
