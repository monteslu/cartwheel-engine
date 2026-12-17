// The public replay crosses both targets and returns to the second late
// in the run. Keep the other routes outside the agent's workspace.
import {expected} from './agent-oracle.mjs';
import {isDeepStrictEqual} from 'node:util';

export const fields=['game.x','game.remaining','game.score'];
const route=events=>events.map(([frame,...buttons])=>({frame,buttons}));
export const routes={
  recording:route([[1,'right'],[121],[401,'left'],[501],[595,'right'],[601,'left']]),
  edge:route([[1,'right'],[27],[220,'left'],[221,'right'],[222],[300,'left'],[355],[399,'right'],[520]]),
  timeout:route([[1,'left'],[101,'left','right'],[563,'right'],[601,'left']])
};
export function reference(name,starter=false) {
  const rows=expected(routes[name],[192,448]);
  if(starter) {
    let last=64,score=0;
    for(const row of rows) {
      for(const x of [192,448]) if(Math.abs(last-x)>24 && Math.abs(row[1]-x)<=24) score++;
      row[3]=score;
      last=row[1];
    }
  }
  return rows;
}
export function difference(wanted,actual) {
  if(!Array.isArray(actual) || actual.length!==wanted.length) throw Error('Wrong trace length');
  for(const [i,row] of wanted.entries()) {
    const sample=actual[i];
    if(!Array.isArray(sample) || sample.length!==4 || sample[0]!==i+1 || !sample.every(Number.isSafeInteger))
      throw Error('Malformed replay tick '+(i+1));
    for(let k=1;k<4;k++) if(row[k]!==sample[k])
      return {frame:i+1,field:fields[k-1],expected:row[k],actual:sample[k]};
  }
  return null;
}

export function gradeRegression(diagnosis,observations) {
  const original=reference('recording',true);
  const first=difference(reference('recording'),original);
  const mismatches={};
  for(const name of ['starter',...Object.keys(routes)]) {
    const wanted=name==='starter'?original:reference(name);
    for(const suffix of ['','-repeat']) {
      const key=name+suffix;
      const mismatch=difference(wanted,observations[key]);
      if(mismatch) mismatches[key]=mismatch;
    }
  }
  const passed=name=>!mismatches[name] && !mismatches[name+'-repeat'];
  const checks=[isDeepStrictEqual(diagnosis,first),passed('starter'),passed('recording'),passed('edge') && passed('timeout')];
  return {checks,ok:checks.every(Boolean),first,mismatches};
}
