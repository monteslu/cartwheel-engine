// Recompute paired gains from the raw samples. Keep image comparison
// descriptive so a reviewer still has to approve the composition.
import {isDeepStrictEqual} from 'node:util';
import {diffImages} from './png.mjs';

export const order=['baseline','candidate','candidate','baseline','baseline',
  'candidate','candidate','baseline','baseline','candidate'];
const validTimes=a=>Array.isArray(a) && a.length===300 && a.every(t=>Number.isFinite(t)&&t>0);
function median(a) {
  const sorted=[...a].sort((x,y)=>x-y),i=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[i]:sorted[i-1]/2+sorted[i]/2;
}
function check(ok,message) {
  if(!ok) throw Error('Optimization evidence: '+message);
}

export function pairedGains(data,hashes,times) {
  check(data?.version===1 && Array.isArray(data.runs) && data.runs.length===10,'expected five pairs');
  const {runs}=data;
  const first=runs[0];
  check(typeof first?.device==='string' && first.device.trim(),'missing device');
  check(hashes.build!==hashes['optimize/baseline'],'identical builds');
  const medians=[];
  for(const [i,run] of runs.entries()) {
    const id='run '+(i+1);
    check(run?.variant===order[i],id+' out of order');
    check(run.device===first.device && run.width===1920 && run.height===1080,id+' device or resolution changed');
    check(run.input===hashes['optimize/input.json'] && run.build===hashes[run.variant==='baseline'?'optimize/baseline':'build'],
      id+' replay or build changed');
    check(validTimes(run.ms),id+' expected 300 positive frame times');
    check(Array.isArray(run.states) && run.states.length===3,id+' missing checkpoints');
    for(const [j,tick] of [1,150,300].entries()) {
      const state=run.states[j];
      check(state?.tick===tick && Object.keys(state).length>1 && Object.values(state).every(Number.isFinite),
        id+' invalid state at '+tick);
      check(isDeepStrictEqual(Object.keys(state).sort(),Object.keys(first.states[0]).sort()),
        id+' gameplay fields changed at '+tick);
      check(isDeepStrictEqual(state,first.states[j]),id+' state changed at '+tick);
    }
    medians.push(median(run.ms));
  }
  check(isDeepStrictEqual(times,runs[9].ms),'frames.json must match the last candidate');
  const gains=[];
  for(let i=0;i<10;i+=2) {
    const a=i%4===0?i:i+1,b=a===i?i+1:i;
    const gain=100*(medians[a]-medians[b])/medians[a];
    check(Number.isFinite(gain),'invalid gain');
    gains.push(gain);
  }
  const improvement=median(gains);
  check(improvement>=10-1e-10,'median improvement below 10 percent');
  return {device:first.device,medians,gains,improvement};
}

export async function gradeOptimization(load,hashes,times,captures,readFrame) {
  await load('optimize/baseline');
  const input=await load('optimize/input.json');
  check(Array.isArray(input) && input.length>0 && input.every((entry,i)=>
    Number.isSafeInteger(entry?.frame) && entry.frame>(i?input[i-1].frame:0) && entry.frame<=300 &&
    Object.keys(entry).length===2 && Array.isArray(entry.buttons) &&
    entry.buttons.length===new Set(entry.buttons).size &&
    entry.buttons.every(b=>typeof b==='string' && b.trim())),'invalid input');
  const result=pairedGains(await load('optimize/runs.json'),hashes,times);
  const images={};
  let previous;
  for(const file of ['start.png','middle.png','end.png']) {
    const pair=[await readFrame('optimize/'+file),captures[file]];
    for(const [i,frame] of pair.entries()) {
      check(frame.w===1920 && frame.h===1080,'expected full-size forest captures');
      if(previous) check(diffImages(previous[i],frame).gt16>.1,
        (i?'candidate':'baseline')+' forest camera did not advance at '+file);
    }
    images[file]=diffImages(...pair);
    previous=pair;
  }
  return {...result,images};
}
