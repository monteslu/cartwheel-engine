// Intervene on input records or individual controls. Removing a record continues the prior
// held state, which is different from sending an empty record to release it.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { controlEdits, records } from './control-edits.mjs';
import { hashRow, timeline } from './timeline.mjs';
import { snapshots } from '../state-trace.mjs';
import { check, confirmedTrace, openRun, read, record, trimPlan } from './playtest.mjs';

function changes(p,q) {
  const map = plan => new Map(plan.input.filter(e=>e.frame<=plan.frames).map(e=>[e.frame,e]));
  const a=map(p), b=map(q);
  return [...new Set([...a.keys(),...b.keys()])].sort((x,y)=>x-y)
    .filter(frame=>!equal(a.get(frame),b.get(frame)))
    .map(frame=>({frame,before:a.get(frame)??null,after:b.get(frame)??null}));
}
function apply(p,edits) {
  const entries=new Map(p.input.map(e=>[e.frame,e]));
  for(const {frame,after} of records(edits)) {
    if(after) entries.set(frame,after);
    else entries.delete(frame);
  }
  return {...p,input:[...entries.values()].sort((a,b)=>a.frame-b.frame)};
}

// Stream the two traces so a delayed effect can be distinguished from
// the first observed difference, even if the field later converges again.
async function differences(a,b,through) {
  const right=snapshots(b);
  const seen=new Set(), onsets=[];
  let firstDifference;
  try {
    for await(const left of snapshots(a)) {
      const {value:row}=await right.next();
      const tick=[left.tick,row.tick];
      const fields=Object.keys(left.state).filter(k=>!seen.has(k) && !equal(left.state[k],row.state[k]));
      const quit=!!left.quit!==!!row.quit ? [!!left.quit,!!row.quit] : undefined;
      if(!firstDifference && (fields.length || left.tick!==row.tick || quit))
        firstDifference={frame:left.frame,tick,quit,fields:Object.fromEntries(fields.map(k=>[k,[left.state[k],row.state[k]]]))};
      for(const field of fields) {
        seen.add(field);
        onsets.push({frame:left.frame,tick,field,before:left.state[field],after:row.state[field]});
      }
      if(left.frame===through) return {firstDifference,onsets,observation:row};
    }
  } finally { await right.return(); }
  throw Error('Incomplete failure trace');
}

// "why recent 64" can drop events before the 256-entry engine ring overflows.
// IDs start at zero. The oldest saved frame may itself be incomplete.
function missingStart({events},frame) {
  return events[0]?.id>0 && events[0].frame>=frame-1;
}

// Engine events count from zero, input records and snapshots from one.
// This path never loads game code or replaces evicted decisions by replay.
function savedHistory(run,frame) {
  const saved=read(join(run.dir,'events.json'));
  check(saved?.tracing && Array.isArray(saved.events),'Missing event history','ARTIFACT_CHANGED');
  const prefix=saved.prefix??[], events=[...prefix,...saved.events].filter(e=>e.frame<frame);
  const gap=(saved.events[0]?.id??0)-prefix.length;
  const missing=at=>gap>0 && (!prefix.length || prefix.at(-1).frame<at);
  const incomplete=missing(frame);
  return {
    contiguous:incomplete ? prefix : events,
    incomplete,
    summary(edit) {
      return {events:events.slice(-32),evicted:saved.evicted,omitted:Math.max(0,events.length-32),
        incomplete,missingEvents:gap,
        atEdit:edit && {frame:edit,events:events.filter(e=>e.frame===edit-1),
          possiblyTruncated:missing(edit) && saved.events[0].frame>=edit-1}};
    }
  };
}

// A gap can conceal an earlier difference. Stop at the last event we
// can compare in order, even when both recordings have a recent tail.
function compareDecisions(left,right) {
  const a=left.contiguous, b=right.contiguous;
  const complete=!left.incomplete && !right.incomplete;
  for (let i=0;i<Math.max(a.length,b.length);i++) {
    if ((!a[i] && left.incomplete) || (!b[i] && right.incomplete)) break;
    if (!equal(a[i],b[i])) return {complete,firstDifference:{
      frame:1+Math.min(a[i]?.frame??Infinity,b[i]?.frame??Infinity),before:a[i]??null,after:b[i]??null}};
  }
  return {complete,firstDifference:null};
}

export async function diagnoseOffline(run,passing) {
  const {failure,observation}=await confirmedTrace(run);
  const p=run.plan, at=observation.frame;
  const result={offline:true,failure,observation,inputs:p.input.filter(e=>e.frame<=at).slice(-8)};
  const history=savedHistory(run,at);
  let edit;
  if (passing) {
    const q=passing.plan;
    // Only compare equivalent checks. Paths, builds, settings and inputs
    // may differ, so the first observed difference does not prove cause.
    const checks=({app,frames,fields,assertions,limits,progress,rewardLoops})=>
      ({app,frames,fields:[...fields].sort(),assertions,limits,progress,rewardLoops});
    check(equal(checks(p),checks(q)),'Use the same game, duration, fields and checks','INCOMPATIBLE_RUNS');
    check(!(await confirmedTrace(passing)).failure,'The comparison recording must pass','NO_PASS');
    const delta=changes(p,q).filter(change=>change.frame<=at);
    edit=delta[0]?.frame;
    const diff=await differences(run.trace,passing.trace,at);
    const other=savedHistory(passing,at);
    result.comparison={through:at,decisions:compareDecisions(history,other),sameBinary:run.report.binary===passing.report.binary,
      changedSettings:['seed','commands','env'].filter(k=>!equal(p[k],q[k])),
      inputChanges:delta.length,firstInput:delta[0]??null,firstDifference:diff.firstDifference??null,
      onsets:diff.onsets,observation:diff.observation,history:other.summary(edit)};
  }
  return {...result,...history.summary(edit)};
}

async function history(run,dir,first,last) {
  async function through(frame) {
    const tmp=mkdtempSync(join(dir,'history-'));
    try {
      const r=await record(trimPlan(run.plan,frame),tmp,{reference:run,prefix:frame});
      check(r.comparison.match,'History replay diverged','DIVERGED',{comparison:r.comparison});
      return read(join(tmp,'events.json'));
    } finally { rmSync(tmp,{recursive:true,force:true}); }
  }
  const saved=read(join(run.dir,'events.json'));
  if (saved.prefix && saved.prefix.length===saved.events[0]?.id)
    saved.events=[...saved.prefix,...saved.events];
  // Stopping at the failure only helps if later events displaced earlier ones.
  const tail=saved.events.at(-1)?.frame>=last;
  const recent=tail && missingStart(saved,first) ? await through(last) : saved;
  const nearby=recent.events.filter(e=>e.frame>=first-1 && e.frame<last);
  const start=first<last && missingStart(recent,first) ? await through(first) : recent;
  return {events:nearby.slice(-24),omitted:Math.max(0,nearby.length-24),evicted:recent.evicted,
    incomplete:missingStart(recent,first),
    atEdit:{frame:first,events:start.events.filter(e=>e.frame===first-1),
      recovered:start!==saved,possiblyTruncated:missingStart(start,first)}};
}

async function reduce(edits,budget,test) {
  // Coarse deletions, then restart the single-edit sweep after each
  // improvement. Only the final unchanged sweep proves local necessity.
  let trials=0, complete=false;
  const controls=[];
  for(let width=Math.ceil(edits.length/2);;width=Math.ceil(width/2)) {
    let i=0;
    while(i<edits.length && trials<budget) {
      const candidate=edits.slice(0,i).concat(edits.slice(i+width));
      const trial=await test(candidate);
      trials++;
      if(!trial.failure) {
        edits=candidate;
        controls.length=0;
        if(width===1) i=0;
      } else {
        if(width===1) {
          const {frame,control}=edits[i];
          controls.push({without:frame,...(control?{control}:{}),failure:trial.failure});
        }
        i+=width;
      }
    }
    if(width===1 || trials>=budget) {
      complete=controls.length===edits.length;
      break;
    }
  }
  return {edits,controls,trials,complete};
}

async function checkpointSearch(failed,passing,changes,budget) {
  check(!failed.report.mode,'Timeline requires executable recordings','UNSUPPORTED');
  const p=failed.plan, prefix=changes[0].frame-1;
  const worker=await timeline(p);
  try {
    const history=createHash('sha256');
    if(prefix) await worker.request({op:'push',frame:prefix},row=>hashRow(history,row));
    async function trial(plan,reference) {
      const input=plan.input.filter(e=>e.frame>prefix && e.frame<=p.frames);
      const trace=reference && history.copy();
      const r=await worker.request({op:'push',frame:p.frames,input},trace && (row=>hashRow(trace,row)));
      await worker.request({op:'pop'});
      if(reference) {
        const expected=createHash('sha256');
        for await(const row of snapshots(reference.trace)) hashRow(expected,row);
        check(trace.digest('hex')===expected.digest('hex') && equal(r.failure,reference.report.failure),
          'Checkpoint disagrees with recording','DIVERGED',{run:reference.dir});
      }
      return r;
    }
    await trial(p,failed);
    await trial(passing.plan,passing);
    const result=await reduce(changes,budget,edits=>trial(apply(p,edits)));
    return {...result,prefix};
  } finally { await worker.close(); }
}

export async function explain(failed,passing,dir,{budget=64,fast=false,byControl=false}={}) {
  const {failure}=failed.report;
  check(failure,'Specify a failed recording first','NO_FAILURE');
  check(!passing.report.failure,'The comparison recording must pass','NO_PASS');
  const p=failed.plan, q=passing.plan;
  check(failed.report.binary===passing.report.binary && failed.report.mode===passing.report.mode &&
    equal({...p,input:[]},{...q,input:[]}),
    'Use the same binary, mode and plan with only input changes','INCOMPATIBLE_RUNS');
  const delta=changes(p,q);
  const all=byControl?controlEdits(p.input,delta):delta;
  const initial=all.length;
  check(initial,'No input changes in the recorded frames','NO_CHANGES');
  async function temporary(plan,reference,prefix) {
    const tmp=mkdtempSync(join(dir,'trial-'));
    try { return await record(plan,tmp,{reference,prefix}); }
    finally { rmSync(tmp,{recursive:true,force:true}); }
  }
  for(const run of [failed,passing]) {
    const replay=await temporary(run.plan,run,undefined);
    check(replay.comparison.match && equal(replay.failure,run.report.failure),
      'Could not reproduce the original trace and verdict','DIVERGED',{run:run.dir,comparison:replay.comparison});
  }

  const {edits,controls,trials,complete,prefix}=fast
    ? await checkpointSearch(failed,passing,all,budget)
    : await reduce(all,budget,edits=>temporary(apply(p,edits),failed,0));
  check(edits.length,'The original failure disappeared without edits','DIVERGED');
  const plan=apply(p,edits);
  const repaired=await record(plan,dir,{reference:failed,prefix:0});
  check(!repaired.failure,'The edited run failed on confirmation','DIVERGED',{failure:repaired.failure});
  const verified=await temporary(plan,openRun(dir),undefined);
  check(verified.comparison.match && !verified.failure,'Edited trace is unstable','DIVERGED',{comparison:verified.comparison});
  const edited=openRun(dir);
  const {firstDifference,onsets,observation}=await differences(failed.trace,edited.trace,failure.frame);
  check(firstDifference && firstDifference.frame>=edits[0].frame,
    'State changes do not follow the edited inputs','DIVERGED',{firstDifference});
  const result={version:1,failed:failed.dir,passing:passing.dir,plan:join(dir,'plan.json'),failure,
    initial,retained:edits.length,trials,budget,complete,prefix,edits:records(edits),controls,firstDifference,
    interventions:byControl?edits.map(({frame,control,from,to})=>({frame,control,from,to})):undefined,
    onsets,observation,history:{
      failed:await history(failed,dir,edits[0].frame,failure.frame),
      edited:await history(edited,dir,edits[0].frame,failure.frame)
    }};
  const report=join(dir,'explanation.json');
  writeFileSync(report,JSON.stringify(result,null,2)+'\n');
  return {...result,report,onsets:onsets.slice(0,16),edits:result.edits.slice(0,16),interventions:result.interventions?.slice(0,16),controls:controls.slice(0,16)};
}
