// Observe generated state independently of the route the planner chooses.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { check, confirmedTrace, openEvidence, parsePlan, read, record } from './playtest.mjs';

function layout(state,fields) {
  const values=fields.map(field=>state[field]);
  for (const [i,value] of values.entries())
    check(Number.isFinite(value) || (Array.isArray(value) && value.length && value.every(Number.isFinite)),
      'Expected a numeric layout field or array: '+fields[i],'INVALID_TRACE');
  return {values,hash:createHash('sha256').update(JSON.stringify(values)).digest('hex')};
}

function comparable({app,fields,frames,seed,commands,env,input,placements}) {
  return {app,fields,frames,seed,commands,env,input,placements};
}

export function generationCheck(plan,target,against) {
  check(plan.placements===undefined,'Use generation.placements for seeded exploration');
  const spec=plan.generation;
  if (spec===undefined) {
    check(against===undefined,'Use --against with generation in a seeded search','USAGE');
    return;
  }
  const {seeds}=plan;
  check(seeds && spec && typeof spec==='object' &&
    Object.keys(spec).every(k=>['fields','frame','minDistinct','placements'].includes(k)) &&
    Array.isArray(spec.fields) && spec.fields.length && new Set(spec.fields).size===spec.fields.length &&
    Number.isInteger(spec.frame) && spec.frame>=1 && spec.frame<=(plan.start??1) &&
    Number.isInteger(spec.minDistinct) && spec.minDistinct>=1 && spec.minDistinct<=seeds.length,
    'Generation needs seeds, unique fields, frame 1..start and minDistinct 1..seed count');
  const {fields,frame,minDistinct}=spec;
  const {limits,progress,rewardLoops,...base}=target;
  const input=(plan.setup??[]).filter(event=>event.frame<=frame);
  if (spec.placements!==undefined)
    check(Array.isArray(spec.placements) && spec.placements.length && spec.placements.every(r=>
      r && typeof r==='object' && !Array.isArray(r) && !('frame' in r) && !('through' in r)),
      'Generation placement rules use the generation frame');
  const placements=spec.placements?.map(rule=>({...rule,frame}));
  const neutral=parsePlan({...base,fields,input,frames:frame,placements},process.cwd());
  check(neutral.fields.every(k=>fields.includes(k)),'Include all placement fields in generation.fields');
  let baseline;
  if (against!==undefined) {
    baseline=read(against);
    check(baseline?.generation?.passed && baseline.app===plan.app &&
      equal(baseline.plan?.generation,spec) && equal(baseline.plan?.seeds,seeds) &&
      Array.isArray(baseline.results) && baseline.results.length===seeds.length &&
      baseline.results.every((r,i)=>r?.seed===seeds[i] && r.layout?.hash && !r.layout.unstable),
      'Use a passing generation report for the same game, fields and ordered seeds','INCOMPATIBLE_BASELINE');
  }
  async function observe(dir,seed,index,{module,tcc,binary}) {
    const p={...neutral,seed};
    // Reconstruct the baseline from the hashed recording instead of trusting
    // the summary or following paths supplied by another machine.
    let previous;
    if (baseline) {
      for (const name of ['layout','layout-repeat']) {
        const old=openEvidence(resolve(dirname(against),'seed-'+seed,name));
        check(equal(comparable(old.plan),comparable(p)),
          'Layout observation settings changed','INCOMPATIBLE_BASELINE',{seed});
        const confirmed=await confirmedTrace(old);
        check(!confirmed.failure,'Baseline layout failed validation','ARTIFACT_CHANGED',{seed});
        previous=layout(confirmed.last.state,fields);
        check(previous.hash===baseline.results[index].layout.hash && old.report.binary===baseline.binary,
          'Layout baseline differs from its recording','ARTIFACT_CHANGED',{seed});
      }
    }
    async function sample(name) {
      const path=resolve(dir,name);
      mkdirSync(path);
      const r=await record(p,path,{module,tcc});
      check(r.binary===binary,'Build changed during layout observation','BINARY_CHANGED');
      return {...layout(r.last.state,fields),invalid:r.failure && {recording:name,failure:r.failure}};
    }
    const first=await sample('layout'), repeat=await sample('layout-repeat');
    const changed=other=>fields.filter((_,i)=>!equal(first.values[i],other.values[i]));
    return {hash:first.hash,invalid:first.invalid??repeat.invalid,unstable:first.hash===repeat.hash?undefined:changed(repeat),
      changed:previous && first.hash!==previous.hash?changed(previous):undefined};
  }
  function summarize(results) {
    const groups=new Map(), unstable=[], changed=[], invalid=[];
    let firstInvalid;
    for (const {seed,layout} of results) {
      if (layout.invalid) {
        invalid.push(seed);
        firstInvalid??={seed,...layout.invalid};
      }
      if (layout.unstable) unstable.push(seed);
      if (layout.changed) changed.push(seed);
      if (!groups.has(layout.hash)) groups.set(layout.hash,[]);
      groups.get(layout.hash).push(seed);
    }
    const duplicates=[...groups.values()].filter(group=>group.length>1);
    return {frame,fields,minDistinct,distinct:groups.size,duplicates,unstable,changed,
      ...(spec.placements?{invalid,firstInvalid}:{}),
      baseline:baseline?.binary,passed:!invalid.length && groups.size>=minDistinct && !unstable.length && !changed.length};
  }
  return {observe,summarize,frame};
}
