// Intervene on input records or individual controls. Removing a record continues the prior
// held state, which is different from sending an empty record to release it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { controlEdits, heldControls, records } from './control-edits.mjs';
import { hashRow, recordingTimeline } from './timeline.mjs';
import { appendAction, maxStallProbes, searchTemporal, separatingWidth } from './recovery.mjs';
import { temporalPrefix } from './temporal.mjs';
import { snapshots } from '../state-trace.mjs';
import { check, confirmedTrace, loadPlan, middleDecisions, openEvidence, openRun, read, record, trimPlan } from './playtest.mjs';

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
async function differences(rows,right,through) {
  const seen=new Set(), onsets=[];
  let firstDifference;
  try {
    for await(const left of rows) {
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

export async function compareSimulationInputs(input,other,left,right,through) {
  const delta=changes({input,frames:through},{input:other,frames:through});
  const diff=await differences(left,right,through);
  return {inputChanges:delta.length,firstInput:delta[0]??null,...diff,firstDifference:diff.firstDifference??null};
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
  const prefix=saved.prefix??[];
  const gap=(saved.events[0]?.id??0)-prefix.length-(saved.stream??0);
  if (saved.stream) check(gap===0 && run.report.hashes['decisions.jsonl'],'Missing decision stream hash','ARTIFACT_CHANGED');
  const missing=at=>gap>0 && (!prefix.length || prefix.at(-1).frame<at);
  const incomplete=missing(frame);
  async function* events(contiguous=false) {
    for (const e of prefix) {
      if (e.frame>=frame) return;
      yield e;
    }
    if (contiguous && incomplete) return;
    if (saved.stream) for await (const e of middleDecisions(run.dir,saved)) {
      if (e.frame>=frame) return;
      yield e;
    }
    for (const e of saved.events) if (e.frame<frame) yield e;
  }
  return {
    events,incomplete,
    overlapsGap:from=>incomplete && saved.events[0].frame>=from-1,
    async summary(edit,limit=32,from=1) {
      const recent=[],atEdit=[];
      let count=0,editOverflow=false;
      for await (const e of events()) {
        if (e.frame<from-1) continue;
        if (e.frame===edit-1) {
          if (atEdit.length<256) atEdit.push(e);
          else editOverflow=true;
        }
        if (recent.length===limit) recent.shift();
        recent.push(e);
        count++;
      }
      return {events:recent,evicted:saved.evicted,omitted:count-recent.length,
        incomplete,missingEvents:gap,
        atEdit:edit && {frame:edit,events:atEdit,
          possiblyTruncated:editOverflow || (missing(edit) && saved.events[0].frame>=edit-1)}};
    }
  };
}

// A gap can conceal an earlier difference. Stop at the last event we
// can compare in order, even when both recordings have a recent tail.
async function compareDecisions(left,right) {
  const a=left.events(true), b=right.events(true);
  const complete=!left.incomplete && !right.incomplete;
  try {
    for (;;) {
      const {value:x}=await a.next(),{value:y}=await b.next();
      if ((!x && !y) || (!x && left.incomplete) || (!y && right.incomplete)) break;
      if (!equal(x,y)) return {complete,firstDifference:{
        frame:1+Math.min(x?.frame??Infinity,y?.frame??Infinity),before:x??null,after:y??null}};
    }
    return {complete,firstDifference:null};
  } finally { await a.return(); await b.return(); }
}

export function decisionParity(left,right,frames) {
  return compareDecisions(savedHistory(left,frames),savedHistory(right,frames));
}

// Group only by recorded seat and action name. The event order and IDs
// stay intact. Shared UI events cannot establish which player acted.
async function whyFrame(run,frame) {
  check(Number.isSafeInteger(frame) && frame>=1 && frame<=run.plan.frames,'Frame outside recording','FRAME_NOT_FOUND');
  let previous,row;
  for await (const item of snapshots(run.trace)) {
    if (item.frame===frame) { row=item; break; }
    previous=item;
  }
  check(row,'Missing recorded frame','ARTIFACT_CHANGED');
  const changed=Object.create(null);
  if (previous) for (const field of run.plan.fields) {
    const before=previous.state[field],after=row.state[field];
    if (!equal(before,after)) changed[field]=[before,after];
  }
  const {atEdit}=await savedHistory(run,frame).summary(frame,1,frame);
  const {events,possiblyTruncated}=atEdit;
  const actions=[],devices=events.filter(e=>e.kind==='device');
  for (const e of events) {
    if (!['binding','action','decision'].includes(e.kind)) continue;
    let group=actions.find(a=>a.seat===e.seat && a.name===e.subject);
    if (!group) {
      group={seat:e.seat,name:e.subject,bindings:[],edges:[],decisions:[]};
      actions.push(group);
    }
    if (e.kind==='binding') {
      const code=e.detail.split('@')[0];
      group.bindings.push({id:e.id,source:e.detail,devices:devices
        .filter(d=>d.seat===e.seat && d.detail===code).map(d=>d.id)});
    } else if (e.kind==='action') group.edges.push({id:e.id,edge:e.detail});
    else group.decisions.push({id:e.id,detail:e.detail});
  }
  const ui=events.filter(e=>e.kind==='ui').map(e=>({
    id:e.id,path:e.subject,result:['handled','passed','stopped by mouse filter','consumed by popup','missed all controls']
      .find(result=>e.detail.endsWith(' '+result))??'unknown'
  }));
  let input=null,held={};
  for(const entry of run.plan.input) {
    if(entry.frame>frame) break;
    input=entry;
    held=heldControls(entry,held);
  }
  return {frame,tick:row.tick,input,held,inputRecorded:input?.frame===frame,complete:!possiblyTruncated,
    actions,ui,events,previousTick:previous?.tick??null,changed:previous?changed:null,state:row.state};
}

// Retain a bounded tail of field changes or divergence intervals. Two
// recordings can agree at the requested frame after diverging earlier.
async function fieldHistory(run,other,through,field) {
  check(run.plan.fields.includes(field),'Field was not recorded: '+field,'MISSING_FIELD',{field});
  const right=other && snapshots(other.trace);
  let previous,active,total=0;
  const recent=[];
  try {
    for await(const row of snapshots(run.trace)) {
      const reference=right && (await right.next()).value;
      check(!right || reference?.frame===row.frame,'Missing reference frame','ARTIFACT_CHANGED');
      check(Object.hasOwn(row.state,field) && (!right || Object.hasOwn(reference.state,field)),
        'Missing recorded field','ARTIFACT_CHANGED',{frame:row.frame,field});
      const value=row.state[field];
      const differs=right ? !equal(value,reference.state[field]) : previous && !equal(previous.state[field],value);
      if(differs && (!right || !active)) {
        active={frame:row.frame,tick:row.tick,value,...(right ?
          {reference:reference.state[field],referenceTick:reference.tick,through:row.frame} :
          {previous:previous.state[field]})};
        if(recent.length===8) recent.shift();
        recent.push(active);
        total++;
      }
      if(right && active) {
        if(differs) active.through=row.frame;
        else active=undefined;
      }
      previous=row;
      if(row.frame===through) break;
    }
  } finally { if(right) await right.return(); }
  const history={field,mode:right?'differences':'changes',total,recent};
  const last=recent.at(-1);
  if(!last) return history;

  // Find the most recent uninterrupted sequence of script edits before
  // this observation. A release may commit a click begun on the prior tick.
  const left=run.plan.input, reference=other?.plan.input??[];
  let i=left.findLastIndex(e=>e.frame<=last.frame),j=reference.findLastIndex(e=>e.frame<=last.frame);
  const frames=new Set([last.frame]);
  while(i>=0 || j>=0) {
    const frame=Math.max(left[i]?.frame??0,reference[j]?.frame??0);
    const a=left[i]?.frame===frame?left[i--]:null;
    const b=reference[j]?.frame===frame?reference[j--]:null;
    if(history.inputRange && frame!==history.inputRange.first-1) break;
    if(equal(a,b)) {
      if(history.inputRange) break;
      continue;
    }
    history.inputRange??={first:frame,last:frame};
    history.inputRange.first=frame;
  }
  if(history.inputRange) {
    frames.add(history.inputRange.first);
    frames.add(history.inputRange.last);
  }
  history.routes=[];
  for(const frame of [...frames].sort((a,b)=>a-b)) {
    const route=await why(run,frame,other);
    const select=r=>({tick:r.tick,input:r.input,held:r.held,inputRecorded:r.inputRecorded,complete:r.complete,
      actions:r.actions,ui:r.ui,events:r.events});
    history.routes.push({frame,...select(route),...(other?{comparison:select(route.comparison),
      sameTick:route.comparison.sameTick,firstEvent:route.comparison.firstEvent}:{})});
  }
  return history;
}

// Compare the same frame and kind before looking at later events. A
// missing press must not turn every subsequent physics event into a
// mismatch because all its IDs shifted. Retain at most one frame per side.
async function compareEventFrames(left,right) {
  async function* frames(events) {
    let frame,items=[];
    for await(const event of events) {
      if(items.length && frame!==event.frame) {
        yield {frame,items};
        items=[];
      }
      frame=event.frame;
      items.push(event);
    }
    if(items.length) yield {frame,items};
  }
  function first(frame,a,b) {
    for(let i=0;i<Math.max(a.length,b.length);i++) {
      const x=a[i],y=b[i];
      if(!x || !y || !equal({...x,id:0},{...y,id:0}))
        return {frame:frame+1,before:x??null,after:y??null};
    }
    return null;
  }
  const a=frames(left),b=frames(right),firstByKind=Object.create(null);
  let firstEvent=null;
  try {
    let x=(await a.next()).value,y=(await b.next()).value;
    while(x || y) {
      const at=Math.min(x?.frame??Infinity,y?.frame??Infinity);
      const before=x?.frame===at?x.items:[],after=y?.frame===at?y.items:[];
      const difference=first(at,before,after);
      if(difference) {
        firstEvent??=difference;
        const kinds=new Set([...before,...after].map(e=>e.kind));
        for(const kind of kinds) {
          if(firstByKind[kind]) continue;
          const match=e=>e.kind===kind;
          const change=first(at,before.filter(match),after.filter(match));
          if(change) firstByKind[kind]=change;
        }
      }
      if(x?.frame===at) x=(await a.next()).value;
      if(y?.frame===at) y=(await b.next()).value;
    }
  } finally { await a.return(); await b.return(); }
  return {firstEvent,firstByKind};
}

// Compare only events inside the requested interval. A prior extra event
// shifts all subsequent IDs. Keep IDs for probes but ignore them for equality.
async function windowEvents(run,other,from,through) {
  function side(source) {
    const history=savedHistory(source,through);
    const result={complete:!history.overlapsGap(from),count:0,omitted:0,kinds:Object.create(null),events:[]};
    const tail=[];
    async function* selected() {
      for await(const e of history.events()) {
        if(e.frame<from-1) continue;
        result.count++;
        result.kinds[e.kind]=(result.kinds[e.kind]??0)+1;
        if(result.events.length<32) result.events.push(e);
        else {
          if(tail.length===32) tail.shift();
          tail.push(e);
        }
        yield e;
      }
    }
    return {stream:selected(),result,finish() {
      result.events.push(...tail);
      result.omitted=result.count-result.events.length;
      return result;
    }};
  }
  const left=side(run),right=other && side(other);
  let differences;
  if(right && left.result.complete && right.result.complete)
    differences=await compareEventFrames(left.stream,right.stream);
  else {
    // Count all surviving events without drawing conclusions across a gap.
    for await(const _ of left.stream) {}
    if(right) {
      for await(const _ of right.stream) {}
      differences={firstEvent:null,firstByKind:null};
    }
  }
  return {recording:left.finish(),...(right?{comparison:right.finish(),...differences}:{})};
}

// Keep one summary per field even when a value changes every tick. A
// comparison counts differing frames, including differences that resolve
// before the end of the interval. A single run counts transitions.
async function whyWindow(run,other,from,through,field) {
  const fields=field===undefined?run.plan.fields:[field];
  const right=other && snapshots(other.trace);
  const observations=Object.create(null);
  // An input record can be absent even when the game is holding a button.
  // Report edits separately from the device and binding events they produced.
  const input={count:0};
  let held={},against={},different=[],previous,firstTickMismatch,i=0,j=0;
  if(other) input.heldDifferences={count:0};
  try {
    for await(const row of snapshots(run.trace)) {
      const reference=right && (await right.next()).value;
      check(!right || reference?.frame===row.frame,'Missing reference frame','ARTIFACT_CHANGED');
      const a=run.plan.input[i]?.frame===row.frame ? run.plan.input[i++] : null;
      const b=other?.plan.input[j]?.frame===row.frame ? other.plan.input[j++] : null;
      if(a) held=heldControls(a,held);
      if(b) against=heldControls(b,against);
      if(row.frame===from) {
        input.heldAtStart=held;
        if(right) input.referenceHeldAtStart=against;
      }
      if(row.frame>=from) {
        if(right && (row.frame===from || a || b)) {
          const keys=new Set([...Object.keys(held),...Object.keys(against)]);
          different=[...keys].filter(k=>!equal(held[k]?.value,against[k]?.value));
        }
        if(different.length) {
          const diff=input.heldDifferences;
          diff.count++;
          diff.first??={frame:row.frame,controls:different.map(key=>({
            key,entry:held[key]??null,reference:against[key]??null
          }))};
          diff.lastFrame=row.frame;
        }
        if(!equal(a,b)) {
          const point={frame:row.frame,entry:a,...(right?{reference:b}:{})};
          input.count++;
          input.first??=point;
          input.last=point;
        }
        if(right && reference.tick!==row.tick)
          firstTickMismatch??={frame:row.frame,ticks:[row.tick,reference.tick]};
        const before=reference??previous;
        if(before) for(const key of fields) {
          check(Object.hasOwn(before.state,key) && Object.hasOwn(row.state,key),
            'Missing recorded field','ARTIFACT_CHANGED',{frame:row.frame,field:key});
          const value=row.state[key],prior=before.state[key];
          if(equal(value,prior)) continue;
          const point={frame:row.frame,tick:row.tick,value,...(right ?
            {reference:prior,referenceTick:before.tick}:{previous:prior})};
          const item=observations[key]??={count:0,first:point};
          item.count++;
          item.last=point;
        }
      }
      if(row.frame===through) break;
      previous=row;
    }
  } finally { if(right) await right.return(); }
  return {from,through,mode:right?'differences':'changes',input,observations,firstTickMismatch,
    ...await windowEvents(run,other,from,through)};
}

export async function why(run,frame,other,field,from) {
  if(from!==undefined) check(Number.isSafeInteger(from) && from>=1 && from<=frame,
    'Expected --from between 1 and the requested frame','FRAME_NOT_FOUND');
  const result=await whyFrame(run,frame);
  if (other) {
    check(run.plan.app===other.plan.app && equal([...run.plan.fields].sort(),[...other.plan.fields].sort()),
      'Compare recordings of the same app and fields','INCOMPATIBLE_RUNS');
    const comparison=await whyFrame(other,frame);
    // A missing section of history could hide an earlier route change.
    const differences=Object.create(null);
    for (const field of run.plan.fields) if (!equal(result.state[field],comparison.state[field]))
      differences[field]=[result.state[field],comparison.state[field]];
    let firstEvent=null;
    if (result.complete && comparison.complete) {
      for (let i=0;i<Math.max(result.events.length,comparison.events.length);i++) {
        const left=result.events[i],right=comparison.events[i];
        if (!equal(left && {...left,id:0},right && {...right,id:0})) {
          firstEvent={index:i,before:left??null,after:right??null};
          break;
        }
      }
    }
    result.comparison={...comparison,differences,firstEvent,sameTick:result.tick===comparison.tick};
  }
  if(field!==undefined) result.history=await fieldHistory(run,other,frame,field);
  if(from!==undefined) result.window=await whyWindow(run,other,from,frame,field);
  return result;
}

function sameExceptInput(p,q) {
  return equal({...p,input:[]},{...q,input:[]});
}

export function inputControl(p,q) {
  return sameExceptInput(p,q) && changes(p,q).length>0;
}

export function sameChecks(p,q) {
  const checks=({app,frames,fields,assertions,limits,progress,rewardLoops,temporal,placements})=>
    ({app,frames,fields:[...fields].sort(),assertions,limits,progress,rewardLoops,temporal,placements});
  return equal(checks(p),checks(q));
}

// Replay one action at a time from the same stall. A coverage bucket can
// hide movement, and an action may return to its starting value mid-route.
async function reviewActions(report,item,actions,plan,reference) {
  const first=plan.frames+1, probes=[];
  const children=new Map(report.attempts.filter(a=>a.route.length===item.prefix.length+1 &&
    item.prefix.every((v,i)=>a.route[i]===v)).map(a=>[a.route.at(-1),a]));
  const temporal=searchTemporal(report.plan);
  const refinements=new Map();
  let baseline,baselineCrossed;
  for (const [index,action] of actions.slice(0,maxStallProbes).entries()) {
    const expected=children.get(index);
    const input=plan.input.slice();
    const frames=appendAction(input,first,action)-1;
    check(expected?.frames===frames,'Missing action at stalled prefix','DIVERGED');
    const dir=join(reference.dir,'action-'+index);
    mkdirSync(dir);
    const branch={...plan,input,frames,temporal:temporalPrefix({temporal},frames)};
    const result=await record(branch,dir,{reference,prefix:plan.frames});
    check(result.comparison.match && !result.failure && !result.last.quit &&
      result.last.frame===frames && equal(result.last.state,expected.state),
      'Stalled action did not reproduce','DIVERGED',{index,dir});
    const run=openEvidence(dir);
    const before=reference.report.last.state;
    const changes=[], crossed=new Set();
    const widths=Object.entries(report.plan.coverage);
    const pending=new Set([...widths.map(([field])=>field),...Object.keys(before)]);
    for await(const row of snapshots(run.trace)) {
      if(row.frame<first) continue;
      for(const field of pending) if(!equal(row.state[field],before[field])) {
        changes.push({field,frame:row.frame,before:before[field],after:row.state[field],end:result.last.state[field]});
        pending.delete(field);
      }
      for(const [field,width] of widths)
        if(Math.floor(row.state[field]/width)!==Math.floor(before[field]/width)) crossed.add(field);
    }
    check(!!crossed.size===expected.changed,'Coverage changed during stall replay','DIVERGED',{index,dir});
    for(const change of changes) if(Object.hasOwn(report.plan.coverage,change.field))
      change.withinBucket=!crossed.has(change.field);
    const history=savedHistory(run,frames),events=[];
    let omitted=0;
    for await(const event of history.events()) {
      if(event.frame<first-1) continue;
      if(events.length<16) events.push({...event,frame:event.frame+1});
      else omitted++;
    }
    // Shared clocks can advance under every control. Locate the first
    // actual state difference over the common interval, even if transient.
    let comparison;
    if(!index) { baseline=run; baselineCrossed=crossed; }
    else {
      const through=Math.min(frames,baseline.plan.frames);
      const {firstDifference,onsets}=await differences(snapshots(baseline.trace),snapshots(run.trace),through);
      comparison={against:0,through,firstDifference:firstDifference?.frame??null,
        why:['why',dir,String(firstDifference?.frame??first),'--against',baseline.dir]};
      for(const {field,frame,before,after} of onsets) {
        if(!Object.hasOwn(report.plan.coverage,field) || crossed.has(field) || baselineCrossed.has(field)) continue;
        const width=report.plan.coverage[field];
        const proposed=separatingWidth(width,before,after);
        // Keep the coarsest demonstrated split for each field.
        if(proposed>(refinements.get(field)?.proposed??0))
          refinements.set(field,{field,width,proposed,frame,actions:[0,index],values:[before,after]});
      }
    }
    probes.push({index,action,first,last:frames,comparison,coverageChanged:expected.changed,
      changes:changes.slice(0,16),omittedFields:Math.max(0,changes.length-16),
      events,omitted,incomplete:history.incomplete,replay:['replay',dir]});
  }
  return {probes,omittedActions:actions.length-probes.length,refinements:[...refinements.values()]};
}

// Reproduce the prefix separately. Exhausting a bounded action set
// does not prove the game cannot progress from this state.
async function reviewRecovery(file,report) {
  const {routes,summary}=report.recovery;
  const status=summary.exhausted?'exhausted':'incomplete';
  const index=routes.findIndex(item=>item.status===status);
  const item=routes[index],base=dirname(file);
  const attempt=report.attempts.find(a=>equal(a.route,item.prefix));
  const plan=loadPlan(join(base,item.plan));
  const source=join(base,'stall-review');
  mkdirSync(source);
  const confirmed=await record(plan,source,{module:report.mode==='module',tcc:report.compiler==='tcc'});
  check(confirmed.binary===report.binary,'Build changed after recovery search','BINARY_CHANGED');
  check(!confirmed.failure && confirmed.last.frame===attempt.frames && equal(confirmed.last.state,attempt.state),
    'Stalled prefix did not reproduce','DIVERGED');
  const recording=openEvidence(source);
  const frame=attempt.frames;
  const actions=report.resolvedActions??report.plan.actions;
  const continuation=item.nextPlan && [report.mode==='module'?'dev':'run',join(base,item.nextPlan),
    ...(report.compiler==='tcc'?['--tcc']:[])];
  return {kind:'recovery',seed:plan.seed,evidence:summary,source,
    stall:{index,status,frame,prefix:item.prefix,cycle:item.cycle,actions:item.prefix.map(i=>actions[i]),
      trials:item.trials.length,quitTrials:item.trials.filter(t=>t.quit).length,
      remaining:item.remaining,nextSuffix:item.nextSuffix,continuation,
      ...await reviewActions(report,item,actions,plan,recording)},
    diagnosis:await diagnoseOffline(recording),route:await why(recording,frame),replay:['replay',source]};
}

// A near miss passes its replay checks. Explain the original objective
// separately so a verified observation never becomes a gameplay failure.
export async function reviewSearch(summary,dir) {
  let kind,source,frame,seed,goal;
  if (summary.generation?.passed===false) {
    const issue=summary.generation.firstInvalid;
    if (!issue) return {kind:'generation',evidence:summary.generation};
    kind='generation';
    seed=issue.seed;
    source=join(dir,'seed-'+seed,issue.recording);
  } else if (summary.comparison?.replays?.firstLoss) {
    const loss=summary.comparison.replays.firstLoss;
    kind='baseline';
    seed=loss.seed;
    source=loss.recording;
    if (!loss.failure) goal=loss.firstMissing;
    frame=loss.failure?.frame??loss.firstMissing?.frame??loss.comparison.frame??loss.frames;
  } else if (summary.comparison?.replays?.timing?.firstDelay) {
    const late=summary.comparison.replays.timing.firstDelay;
    kind='baseline';
    seed=late.seed;
    source=late.recording;
    frame=late.frame;
    goal=late;
  } else {
    if (summary.count!==undefined && !summary.firstFailure) return;
    seed=summary.firstFailure?.seed;
    const run=seed===undefined?summary:read(summary.firstFailure.report);
    const recovery=run.recovery?.summary??run.recovery;
    if (!run.failure && recovery?.required && (recovery.exhausted || recovery.incomplete))
      return seed===undefined?reviewRecovery(run.report,read(run.report)):reviewRecovery(summary.firstFailure.report,run);
    if (run.success && !run.failure) return;
    const point=run.failure??run.partial??run.nearest;
    if (!point) return {kind:'unobserved',seed,report:run.report??summary.firstFailure?.report};
    kind=point.recording;
    source=seed===undefined?join(dir,kind):join(dir,'seed-'+seed,kind);
    frame=point.frame;
    if (run.nearest) {
      const condition=(run.plan??read(run.report).plan).goal;
      goal={condition,observed:point.value,required:point.target,gap:point.distance};
    }
    if (run.partial) goal={stage:point.milestones.length+1,streak:point.streak,...point.progress};
  }
  const recording=openEvidence(source);
  const diagnosis=await diagnoseOffline(recording);
  const route=await why(recording,frame??diagnosis.observation.frame);
  return {kind,seed:recording.plan.seed,source,goal,diagnosis,route,replay:['replay',source]};
}

export async function diagnoseOffline(run,passing) {
  const {failure,observation}=await confirmedTrace(run);
  const p=run.plan, at=observation.frame;
  const result={offline:true,failure,observation,inputs:p.input.filter(e=>e.frame<=at).slice(-8)};
  if(failure && p.fields.includes(failure.field)) {
    result.next={action:'run',argv:['why',run.dir,String(at),'--field',failure.field,
      ...(passing?['--against',passing.dir]:[])]};
  }
  const history=savedHistory(run,at);
  let edit;
  if (passing) {
    const q=passing.plan;
    // Only compare equivalent checks. Paths, builds, settings and inputs
    // may differ, so the first observed difference does not prove cause.
    check(sameChecks(p,q),'Use the same game, duration, fields and checks','INCOMPATIBLE_RUNS');
    check(!(await confirmedTrace(passing)).failure,'The comparison recording must pass','NO_PASS');
    const delta=changes(p,q).filter(change=>change.frame<=at);
    edit=delta[0]?.frame;
    const diff=await differences(snapshots(run.trace),snapshots(passing.trace),at);
    const other=savedHistory(passing,at);
    let decisions;
    if(history.incomplete || other.incomplete) decisions=await compareDecisions(history,other);
    else {
      const {firstEvent,firstByKind}=await compareEventFrames(history.events(),other.events());
      decisions={complete:true,firstDifference:firstEvent,firstByKind};
    }
    const from=Math.min(edit??at,decisions.firstDifference?.frame??at,diff.firstDifference?.frame??at);
    if(result.next) result.next.argv.push('--from',String(from));
    result.comparison={through:at,decisions,sameBinary:run.report.binary===passing.report.binary,
      changedSettings:['seed','commands','env'].filter(k=>!equal(p[k],q[k])),
      inputChanges:delta.length,firstInput:delta[0]??null,firstDifference:diff.firstDifference??null,
      onsets:diff.onsets,observation:diff.observation,history:await other.summary(edit)};
  }
  return {...result,...await history.summary(edit)};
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
  if (saved.stream) {
    const result=await savedHistory(run,last).summary(first,24,first);
    result.atEdit.recovered=false;
    return result;
  }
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

async function reduce(edits,budget,test,settled) {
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
      if(!trial.failure && !(settled && trial.pendingTemporal)) {
        edits=candidate;
        controls.length=0;
        if(width===1) i=0;
      } else {
        if(width===1) {
          const {frame,control}=edits[i];
          const reason=trial.failure?{failure:trial.failure}:{pendingTemporal:trial.pendingTemporal};
          controls.push({without:frame,...(control?{control}:{}),...reason});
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

async function checkpointSearch(failed,passing,changes,budget,settled) {
  const p=failed.plan, prefix=changes[0].frame-1;
  const worker=await recordingTimeline(failed);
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
    const result=await reduce(changes,budget,edits=>trial(apply(p,edits)),settled);
    return {...result,prefix};
  } finally { await worker.close(); }
}

export async function explain(failed,passing,dir,{budget=64,fast=false,byControl=false,saveRemovals=false,decisions=false,simulation}={}) {
  const settled=!!simulation;
  const {failure}=failed.report;
  check(failure,'Specify a failed recording first','NO_FAILURE');
  check(!passing.report.failure && !(settled && passing.report.pendingTemporal),'The comparison recording must pass','NO_PASS');
  const p=failed.plan, q=passing.plan;
  check(failed.report.binary===passing.report.binary && failed.report.mode===passing.report.mode &&
    sameExceptInput(p,q),
    'Use the same binary, mode and plan with only input changes','INCOMPATIBLE_RUNS');
  const delta=changes(p,q);
  const all=byControl?controlEdits(p.input,delta):delta;
  const initial=all.length;
  check(initial,'No input changes in the recorded frames','NO_CHANGES');
  async function temporary(plan,reference,prefix) {
    const tmp=mkdtempSync(join(dir,'trial-'));
    // Search trials intentionally change the input. Only compare decision
    // histories when repeating the same plan from the beginning.
    try { return await record(plan,tmp,{reference,prefix,decisions:decisions && prefix===undefined}); }
    finally { rmSync(tmp,{recursive:true,force:true}); }
  }
  for(const run of [failed,passing]) {
    const replay=await temporary(run.plan,run,undefined);
    check(replay.comparison.match && equal(replay.failure,run.report.failure),
      'Could not reproduce the original trace and verdict','DIVERGED',{run:run.dir,comparison:replay.comparison});
  }

  const {edits,controls,trials,complete,prefix}=fast
    ? await checkpointSearch(failed,passing,all,budget,settled)
    : await reduce(all,budget,edits=>temporary(apply(p,edits),failed,0),settled);
  check(edits.length,'The original failure disappeared without edits','DIVERGED');
  const plan=apply(p,edits);
  const repaired=await record(plan,dir,{reference:failed,prefix:0});
  check(!repaired.failure && !(settled && repaired.pendingTemporal),'The edited run failed on confirmation','DIVERGED',{failure:repaired.failure});
  const verified=await temporary(plan,openRun(dir),undefined);
  check(verified.comparison.match && !verified.failure && !(settled && verified.pendingTemporal),'Edited trace is unstable','DIVERGED',{comparison:verified.comparison});
  const edited=openRun(dir);
  const {firstDifference,onsets,observation}=await differences(snapshots(failed.trace),snapshots(edited.trace),failure.frame);
  check(firstDifference && firstDifference.frame>=edits[0].frame,
    'State changes do not follow the edited inputs','DIVERGED',{firstDifference});
  if (saveRemovals) {
    // reduce clears controls on every improvement. Its last single-edit sweep
    // therefore covers a prefix of the final edits, even at the trial limit.
    for (const [i,control] of controls.entries()) {
      const run='without-'+(i+1), path=join(dir,run);
      mkdirSync(path);
      const without=apply(p,edits.filter((_,j)=>j!==i));
      const removal=await record(without,path,{reference:failed,prefix:0});
      check(equal(removal.failure,control.failure) && equal(removal.pendingTemporal,control.pendingTemporal),
        'Removal verdict changed on confirmation',
        'DIVERGED',{run,expected:control.failure,actual:removal.failure});
      const saved=openRun(path);
      if(decisions) {
        const repeat=await temporary(without,saved,undefined);
        check(repeat.comparison.match && equal(repeat.failure,control.failure) &&
          equal(repeat.pendingTemporal,control.pendingTemporal),
          'Removal trace is unstable','DIVERGED',{run,comparison:repeat.comparison});
      }
      const {comparison}=await diagnoseOffline(saved,edited);
      check(comparison.firstDifference && comparison.firstDifference.frame>=control.without,
        'State changes do not follow the removed edit','DIVERGED',{run,firstDifference:comparison.firstDifference});
      control.removal={run,decisions:comparison.decisions,firstDifference:comparison.firstDifference,
        why:['why',path,String(comparison.through),'--from',String(control.without),'--against',edited.dir]};
    }
  }
  const decisionReplay=decisions?{originals:2,repair:1,removals:saveRemovals?controls.length:0}:undefined;
  const result={version:1,decisionReplay,...(simulation?{simulation}:{}),failed:failed.dir,passing:passing.dir,plan:join(dir,'plan.json'),failure,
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
