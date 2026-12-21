// Cross every timing offset with the same world seeds. Each profile
// reweights those observations, so adding a profile costs no game runs.
import {resolve} from 'node:path';
import {check,read,validatePlanInput} from './playtest.mjs';

const integer=Number.isSafeInteger;
const rate=n=>Number.isFinite(n) && n>=0 && n<=1;
const object=o=>o && typeof o==='object' && !Array.isArray(o);
const allowed=(o,fields)=>object(o) && Object.keys(o).every(k=>fields.includes(k));

function offsetAt(index,early) {
  return index===0?0:index<=early?-index:index-early;
}

export function timingVariants({timing:t,variants,tournament,seeds},base) {
  check(variants===undefined && tournament===undefined &&
    allowed(t,['plan','win','finish','stages','from','through','early','late','minWinRate','minWindow','profiles']),
    'Use timing alone with a plan, win condition and timing range');
  const {plan,win,finish,stages,from,through,early,late,minWinRate=1,minWindow=0}=t;
  const count=early+late+1;
  check(integer(early) && early>=0 && integer(late) && late>=0 && count>=2 && count*seeds.length<=10000,
    'Use nonnegative early and late offsets with 2..10000 total timing trials');
  check(object(plan) && integer(plan.frames) && integer(from) && integer(through) &&
    from>0 && through>=from && through<=plan.frames,'Select an inclusive input frame range in the plan');
  check(rate(minWinRate) && minWinRate>0 && integer(minWindow) && minWindow>=0 && minWindow<=count,
    'Use a positive minWinRate up to 1 and a minWindow within the tested range');
  if(t.profiles!==undefined) {
    check(Array.isArray(t.profiles) && t.profiles.length,'Expected at least one timing profile');
    const names=new Set();
    for(const p of t.profiles) {
      check(allowed(p,['name','from','through','weights','minWinRate','minCompletion']) &&
        typeof p.name==='string' && p.name.trim() && !names.has(p.name),'Use unique timing profile names');
      names.add(p.name);
      check(integer(p.from) && integer(p.through) && p.from>=-early && p.through<=late && p.through>=p.from,
        'Timing profile offsets must be inside the sweep');
      if(p.weights!==undefined)
        check(Array.isArray(p.weights) && p.weights.length===p.through-p.from+1 &&
          p.weights.every(w=>integer(w) && w>=0 && w<=0xffffffff) && p.weights.some(Boolean),
          'Use one unsigned 32-bit weight per profile offset with positive total');
      for(const k of ['minWinRate','minCompletion']) if(k in p) check(rate(p[k]),'Expected profile rate in [0,1]');
    }
  }
  const input=typeof plan.input==='string'?read(resolve(base,plan.input)):plan.input;
  check(Array.isArray(input) && input.every((e,i)=>object(e) && integer(e.frame) && e.frame<=plan.frames &&
    (!i || e.frame>input[i-1].frame)),'Expected ordered input frames in the plan');
  validatePlanInput(input);
  const first=input.findIndex(e=>e.frame>=from),last=input.findLastIndex(e=>e.frame<=through);
  check(first>=0 && first<=last,'Select at least one input event');
  check(input[first].frame-early>(input[first-1]?.frame??0) &&
    input[last].frame+late<(input[last+1]?.frame??plan.frames+1),
    'Timing sweep would cross another input event or leave the plan');
  // Keep the unedited route first for the standard vsFirst comparisons.
  return Array.from({length:count},(_,i)=>{
    const offset=offsetAt(i,early);
    const shifted=input.map((e,j)=>j<first||j>last?e:{...e,frame:e.frame+offset});
    return {name:'offset '+offset,plan:{...plan,input:shifted},win,...(finish===undefined?{}:{finish}),stages};
  });
}

export function timingReport(t,groups,summaries,violations,witness) {
  const {early,late,minWinRate=1,minWindow=0}=t;
  const curve=summaries.map(({wins,winRate,unfinished,replay},i)=>({
    offset:offsetAt(i,early),variant:i,wins,winRate,unfinished,replay
  })).sort((a,b)=>a.offset-b.offset);
  const windows=[];
  for(const point of curve) {
    if(point.winRate<minWinRate) continue;
    const prev=windows.at(-1);
    if(prev && prev.through+1===point.offset) {
      prev.through=point.offset;
      prev.frames++;
    } else windows.push({from:point.offset,through:point.offset,frames:1});
  }
  const original=windows.find(w=>w.from<=0 && w.through>=0)??null;
  if((original?.frames??0)<minWindow) violations.push({window:original?.frames??0,minWindow,minWinRate});
  // Compare adjacent runs of the same seed, even if the representative
  // replay in the normal variant report picked a different seed.
  const boundaries=[];
  for(let i=1;i<curve.length;i++) {
    const a=curve[i-1],b=curve[i];
    if((a.winRate>=minWinRate)===(b.winRate>=minWinRate)) continue;
    const [pass,miss]=a.winRate>=minWinRate?[a,b]:[b,a];
    const seed=groups[pass.variant].results.find((r,j)=>r.won && !groups[miss.variant].results[j].won).seed;
    const example=point=>({offset:point.offset,variant:point.variant,replay:witness(point.variant,seed)});
    boundaries.push({seed,pass:example(pass),miss:example(miss)});
  }
  const seeds=groups[0].results.length;
  const profiles=(t.profiles??[{name:'uniform',from:-early,through:late}]).map(p=>{
    let total=0,wins=0,finished=0;
    for(let offset=p.from;offset<=p.through;offset++) {
      const point=curve[early+offset],weight=p.weights?.[offset-p.from]??1;
      total+=weight*seeds;
      wins+=weight*point.wins;
      finished+=weight*(seeds-point.unfinished);
    }
    const result={name:p.name,from:p.from,through:p.through,winRate:wins/total,completion:finished/total};
    if(result.winRate<p.minWinRate || result.completion<p.minCompletion)
      violations.push({...result,minWinRate:p.minWinRate,minCompletion:p.minCompletion});
    return result;
  });
  return {minWinRate,minWindow,original,windows,boundaries,profiles,curve};
}
