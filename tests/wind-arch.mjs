// Trace a full orbit and sample the first detail replacement at fixed ticks.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {gpu} from './lib/render-capture.mjs';
import {readImage,diffImages} from '../tools/lib/png.mjs';

const base=resolve('out/gate/wind-orbit-'+gpu);
const fields='arch.instances arch.tick arch.turn arch.peak arch.builds arch.resident arch.drops arch.max_detail arch.failures arch.transitions arch.waits cw.three.missing cw.gpu.errors';
const frames=Array.from({length:16},(_,i)=>28+i);
const metrics='arch.shaded_ahead arch.shaded_sync arch.predictions arch.sync_planes arch.ahead_planes arch.staged arch.hits arch.canceled';
function orbit(path,env={},ticks=720,input=[]) {
  execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--app','wind_arch',
    '--gpu',gpu,'--frames',String(ticks),...input,'--shot',path+'.png','--state',path+'.json'],{
    env:{...process.env,...env,CW_CAPTURE_AT:frames.filter(t=>t<ticks).join(','),CW_STATE_TRACE:path+'.jsonl',CW_TRACE_FIELDS:fields+" "+metrics},
    timeout:180000});
  return readFileSync(path+'.jsonl','utf8').trim().split('\n').map(s=>JSON.parse(s).state);
}
const trace=orbit(base);
const control=orbit(base+'-reactive',{ARCH_REACTIVE:'1'});
assert.equal(control.length,720);
assert.equal(trace.length,720);
let builds=0;
for(const [i,s] of trace.entries()) {
  for(const key of fields.split(' ')) assert.equal(s[key],control[i][key],key+' at '+(i+1));
  assert.equal(control[i]['arch.sync_planes'],33*control[i]['arch.builds']);
  assert.equal(control[i]['arch.ahead_planes'],0);
  assert.equal(control[i]['arch.shaded_ahead'],0);
  if(s['arch.builds']!==builds) {
    assert.equal(s['arch.shaded_ahead']+s['arch.shaded_sync'],control[i]['arch.shaded_sync']);
    if(s['arch.hits']>(trace[i-1]?.['arch.hits']??0))
      assert.equal(s['arch.shaded_sync'],trace[i-1]['arch.shaded_sync']);
  }
  const delta=s['arch.ahead_planes']-(trace[i-1]?.['arch.ahead_planes']??0);
  assert.ok(delta>=0 && delta<=5 && s['arch.staged']<=33);
  if(s['arch.builds']!==builds) assert.equal(delta,0);
  assert.equal(s['arch.tick'],i+1);
  assert.equal(s['arch.turn'],(i+1)%720);
  for(const key of ['arch.failures','cw.gpu.errors','cw.three.missing']) assert.equal(s[key],0);
  assert.ok(s['arch.builds']===builds || s['arch.builds']===builds+1);
  builds=s['arch.builds'];
  assert.equal(builds-s['arch.drops'],s['arch.resident']);
  assert.ok(s['arch.resident']>=0 && s['arch.resident']<=8 && s['arch.max_detail']<=8*4096);
}
const last=trace.at(-1);
assert.ok(last['arch.hits']>=25);
assert.ok(last['arch.shaded_ahead']>0);
assert.ok(last['arch.shaded_sync']<control.at(-1)['arch.shaded_sync']*.5);
assert.equal(control.at(-1)['arch.predictions'],0);
assert.ok(last['arch.predictions']>0 && last['arch.predictions']<=720+16);
assert.ok(last['arch.sync_planes']<control.at(-1)['arch.sync_planes']*.3);
assert.equal(last['arch.canceled'],0);
assert.equal(last['arch.sync_planes']+last['arch.ahead_planes'],33*builds+last['arch.staged']);
assert.equal(last['arch.peak'],8);
assert.ok(last['arch.drops']>=30 && last['arch.transitions']>500 && last['arch.waits']>0);
assert.ok(trace[frames.at(-1)-1]['arch.drops']>trace[frames[0]-1]['arch.drops']);
let previous;
const changes=[];
for (const tick of frames) {
  const image=readImage(base+'.png.'+tick+'.png');
  assert.equal(diffImages(image,readImage(base+'-reactive.png.'+tick+'.png')).any,0);
  if(previous) changes.push(diffImages(previous,image).gt16);
  previous=image;
}
console.log(gpu,last,changes);
assert.ok(changes.every(v=>v>0 && v<.15),'Frozen or discontinuous frames during replacement');

// Stop partway through the first prediction, then resume the orbit. Compare
// the resumed result to the equivalent camera angle without a pause.
const interrupted=orbit(base+'-interrupt',{},43,['--input','tests/wind-arch-interrupt.json']);
assert.ok(interrupted[26]['arch.staged']>0 && interrupted[26]['arch.staged']<33);
assert.equal(interrupted[27]['arch.staged'],0);
assert.equal(interrupted.at(-1)['arch.canceled'],1);
assert.equal(interrupted.at(-1)['arch.hits'],1);
assert.equal(interrupted.at(-1)['arch.turn'],39);
assert.equal(diffImages(readImage(base+'-interrupt.png'),readImage(base+'.png.39.png')).any,0);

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
