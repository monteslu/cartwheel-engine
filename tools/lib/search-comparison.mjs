import { temporalPrefix } from './temporal.mjs';
// Compare the selected route for each seed. Worker order and timing are irrelevant.
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { snapshots } from '../state-trace.mjs';
import { further } from './search-goal.mjs';
import { check, openEvidence, parsePlan, read, record } from './playtest.mjs';

export function seedOutcome(r) {
  const status=r.failure?'violation':r.recovery?.required && (r.recovery.exhausted || r.recovery.incomplete)
    ?'recoveryFailed':r.success?'reached':'missed';
  return {status,point:r.failure??r.success??r.partial??r.nearest};
}

// Reconstruct the best point from the recording. Comparing only the last
// frame misses an earlier tie or a milestone completed on another frame.
async function missedPoint(run,objective,saved,seed) {
  const result={};
  let last;
  for await (const row of snapshots(run.trace)) {
    check(!row.quit && objective.fields.every(k=>Number.isFinite(row.state[k])),
      'Invalid observation in missed route','ARTIFACT_CHANGED',{seed});
    last=row;
    objective.observe(result,row);
    check(!result.hit,'Missed route reaches the goal','ARTIFACT_CHANGED',{seed});
  }
  const point=result.partial??result.nearest;
  check(point && point.row===last && last.frame===saved.frame && !run.report.failure,
    'Missing closest observation','ARTIFACT_CHANGED',{seed});
  let detail;
  if(result.partial) {
    const {milestones,streak}=point;
    detail={milestones,streak,progress:objective.describe(point)};
  } else {
    const {value,target,distance}=point;
    detail={field:objective.fields[0],value,target,distance};
  }
  for(const [key,value] of Object.entries(detail))
    check(equal(saved[key],value),'Closest observation differs from its recording','ARTIFACT_CHANGED',{seed,key});
  // Ignore the earlier-frame tiebreaker when measuring progress. A change
  // in the frame alone already appears separately in the route comparison.
  const {row,...rank}=point;
  return {detail,rank};
}

function compareMisses(before,after) {
  if(equal(before?.detail,after?.detail)) return;
  const better=(a,b)=>a.milestones?further(a,b,false):a.distance<b.distance;
  const direction=!before?'observed':!after?'unobserved':
    better(after.rank,before.rank)?'closer':better(before.rank,after.rank)?'farther':'changed';
  return {direction,previous:before?.detail??null,current:after?.detail??null};
}

// The finish frame alone hides a late intermediate stop followed by a
// catch-up. Compare only stages witnessed in the two selected recordings.
function stageChanges(previous=[],current=[]) {
  const changes=[];
  for(let i=0;i<Math.max(previous.length,current.length);i++) {
    if(previous[i]!==current[i])
      changes.push({stage:i+1,previousFrame:previous[i]??null,frame:current[i]??null});
  }
  return changes.length?changes:undefined;
}

// Absolute deadlines can hide a faster segment after an earlier delay.
// Compare segment lengths on the same inputs, counting each retained win once.
function stageTiming(sequence,retained,maxStageDelay,maxSegmentDelay) {
  const stages=sequence.map((_,i)=>({stage:i+1,early:0,onTime:0,late:0,overBudget:0,
    ...(maxSegmentDelay===undefined?{}:{segmentOverBudget:0}),faster:0,unchanged:0,slower:0}));
  for(const {seed,stageChanges=[]} of retained) {
    let previous=0,index=0;
    for(const row of stages) {
      const change=stageChanges[index];
      const delta=change?.stage===row.stage?change.frame-change.previousFrame:0;
      if(delta) index++;
      row[delta<0?'early':delta>0?'late':'onTime']++;
      if(delta>maxStageDelay) row.overBudget++;
      const segment=delta-previous;
      row[segment<0?'faster':segment>0?'slower':'unchanged']++;
      if(segment>0 && segment>(row.worstSlowdown?.frames??0)) row.worstSlowdown={seed,frames:segment};
      if(segment>maxSegmentDelay) row.segmentOverBudget++;
      previous=delta;
    }
  }
  return stages;
}

// Take inputs and a time horizon from verified evidence. Executable,
// commands, environment, tracked fields and guards come from today's plan.
async function replayRoute(prior,target,dir,objective,{binary,module,tcc,maxFrames},maxStageDelay,maxSegmentDelay) {
  if(!prior.dir) return;
  const reference=openEvidence(prior.dir);
  const {frames,input}=reference.plan;
  check(frames<=maxFrames && equal(reference.report.hashes,prior.hashes) &&
    reference.report.binary===prior.binary,'Baseline recording changed','ARTIFACT_CHANGED',{seed:target.seed});
  const plan=parsePlan({...target,frames,input,temporal:temporalPrefix(target,frames)},dir);
  const recording=resolve(dir,'baseline');
  mkdirSync(recording);
  const result=await record(plan,recording,{reference,allowChange:true,module,tcc});
  check(result.binary===binary,'Build changed during baseline replay','BINARY_CHANGED');
  const replay={},deadlines=new Map();
  // Record the first expired deadline before a later stage can catch up.
  const timed=maxStageDelay!==undefined && prior.status==='reached';
  let late,stageIndex=0;
  let index=0;
  for await(const row of snapshots(resolve(recording,'trace.jsonl'))) {
    if(replay.hit) break;
    objective.observe(replay,row);
    if(timed && !late && prior.milestones[stageIndex]+maxStageDelay===row.frame) {
      const milestones=replay.milestones??[],streak=replay.streak??0;
      if(milestones.length<=stageIndex) late={stage:stageIndex+1,previousFrame:prior.milestones[stageIndex],
        frame:row.frame,activeStage:milestones.length+1,streak,...objective.describe({row,milestones,streak})};
      stageIndex++;
    }
    if(maxSegmentDelay!==undefined && prior.status==='reached' && !late && !replay.hit) {
      const milestones=replay.milestones??[],i=milestones.length,start=milestones.at(-1)??0;
      const previousFrame=prior.milestones[i],previousDuration=previousFrame-(prior.milestones[i-1]??0);
      if(start+previousDuration+maxSegmentDelay===row.frame) {
        const streak=replay.streak??0;
        late={kind:'segment',stage:i+1,previousFrame,previousDuration,start,
          frame:row.frame,activeStage:i+1,streak,...objective.describe({row,milestones,streak})};
      }
    }
    if(prior.milestones?.[index]===row.frame) {
      const milestones=replay.milestones??[];
      if(milestones.length<=index) {
        const streak=replay.streak??0;
        deadlines.set(index,{stage:index+1,frame:row.frame,activeStage:milestones.length+1,
          streak,...objective.describe({row,milestones,streak})});
      }
      index++;
    }
  }
  const status=result.failure?'violation':replay.hit?'reached':'missed';
  const point=replay.partial??replay.nearest;
  const closest=!replay.hit && point ? {frame:point.row.frame,...(replay.partial?
    {milestones:point.milestones,streak:point.streak,progress:objective.describe(point)}:
    {value:point.value,target:point.target,distance:point.distance})}:undefined;
  return {seed:plan.seed,recording,frames,before:prior.status,status,hit:replay.hit?.frame,
    stageChanges:stageChanges(prior.milestones,replay.milestones),
    late:late && status==='reached'?{...late,completedFrame:replay.milestones[late.stage-1],
      delay:replay.milestones[late.stage-1]-(late.kind==='segment'?late.start+late.previousDuration:late.previousFrame)}:undefined,
    firstMissing:deadlines.get(replay.milestones?.length??0),
    milestones:replay.milestones,closest,failure:result.failure,comparison:result.comparison};
}

export async function searchComparison(plan,against,baseline,objective,replayBaseline,maxStageDelay,maxSegmentDelay) {
  if (against===undefined) return;
  // Existing layout comparisons permit a different search strategy.
  if (!replayBaseline && plan.generation && !equal(baseline?.plan,plan)) return;
  check(equal(baseline?.plan,plan) && baseline.app===plan.app && typeof baseline.binary==='string' &&
    Array.isArray(baseline.results) && baseline.results.length===plan.seeds.length &&
    baseline.results.every((r,i)=>r?.seed===plan.seeds[i] &&
      ['missed','violation','recoveryFailed','reached'].includes(r.status)),
    'Use a seeded report with the same search plan','INCOMPATIBLE_BASELINE');
  async function evidence(root,summary,i) {
    const seed=plan.seeds[i];
    const row=summary.results[i], dir=resolve(root,'seed-'+seed);
    const saved=read(resolve(dir,'report.json'));
    const {status,point}=seedOutcome({...saved,recovery:saved.recovery?.summary});
    const {seeds,generation,...single}=plan;
    check(equal(saved.plan,{...single,seed}) && saved.binary===summary.binary &&
      row.status===status && row.frame===point?.frame && row.recording===point?.recording &&
      equal(row.progress,saved.partial?.progress) &&
      (row.milestones===undefined || equal(row.milestones,point?.milestones??[])),
      'Seed result differs from its report','ARTIFACT_CHANGED',{seed});
    if(status!=='reached' && status!=='missed') return {};
    if(status==='missed' && !point) return {};
    const name=status==='reached'?'replay':plan.goal.sequence?'partial':'nearest';
    const run=openEvidence(resolve(dir,name));
    check(run.report.binary===summary.binary && run.plan.seed===seed && run.plan.app===plan.app &&
      run.plan.frames===row.frame && row.recording===name,
      'Selected route differs from its recording','ARTIFACT_CHANGED',{seed});
    const miss=status==='missed'?await missedPoint(run,objective,point,seed):undefined;
    if((replayBaseline || plan.goal.sequence) && status==='reached') {
      const proof={};
      for await(const sample of snapshots(run.trace)) if(!proof.hit) objective.observe(proof,sample);
      check(!run.report.failure && proof.hit?.frame===row.frame && equal(proof.hit.state,point.state) &&
        equal(proof.milestones,point.milestones),'Winning route does not reproduce its goal','ARTIFACT_CHANGED',{seed});
    }
    return {input:run.plan.input,milestones:point.milestones,miss,dir:run.dir,hashes:run.report.hashes,binary:summary.binary,status};
  }
  // Stream one trace at a time regardless of the number of seeds.
  const previous=[];
  for(const i of plan.seeds.keys()) previous.push(await evidence(dirname(against),baseline,i));
  if(maxStageDelay!==undefined || maxSegmentDelay!==undefined) check(previous.some(r=>r.status==='reached'),
    'Stage delay needs a previous winning recording','INCOMPATIBLE_BASELINE');
  function replay(i,target,dir,context) {
    return replayRoute(previous[i],target,dir,objective,context,maxStageDelay,maxSegmentDelay);
  }
  async function compare(results,out,binary) {
    const current=[];
    for(const i of plan.seeds.keys()) current.push(await evidence(out,{results,binary},i));
    const report=compareRoutes(baseline,results,i=>equal(previous[i].input,current[i].input),
      i=>compareMisses(previous[i].miss,current[i].miss),
      i=>previous[i].status && current[i].status ?
        stageChanges(previous[i].milestones,current[i].milestones) : undefined);
    for(const change of report.changes) {
      const dir=previous[plan.seeds.indexOf(change.seed)].dir;
      if(dir) change.verifyPrevious=['verify',dir];
    }
    if(replayBaseline) {
      const replays=results.flatMap(r=>r.baselineReplay?[r.baselineReplay]:[]);
      const lost=replays.filter(r=>r.before==='reached' && r.status!=='reached');
      report.replays={checked:replays.length,skipped:results.filter(r=>!r.baselineReplay).map(r=>r.seed),
        lost:lost.map(r=>r.seed),diverged:replays.filter(r=>!r.comparison.match).map(r=>r.seed),firstLoss:lost[0]};
      if(maxStageDelay!==undefined || maxSegmentDelay!==undefined) {
        const retained=replays.filter(r=>r.before==='reached' && r.status==='reached');
        const delayed=retained.filter(r=>r.late);
        const first=delayed[0];
        report.replays.timing={maxStageDelay,maxSegmentDelay,checked:retained.length,delayed:delayed.map(r=>r.seed),
          stages:stageTiming(plan.goal.sequence,retained,maxStageDelay,maxSegmentDelay),
          firstDelay:first && {seed:first.seed,recording:first.recording,...first.late}};
      }
    }
    return report;
  }
  return {compare,replay:replayBaseline?replay:undefined};
}

export function compareRoutes(baseline,results,sameInput,compareProgress,compareStages) {
  const lost=[],gained=[],changes=[];
  for (const [i,current] of results.entries()) {
    const {seed,status,frame}=current, old=baseline.results[i];
    const won=status==='reached', was=old.status==='reached';
    if (was && !won) lost.push(seed);
    if (!was && won) gained.push(seed);
    const missed=status==='missed' && old.status==='missed';
    const progress=missed?compareProgress?.(i):undefined;
    const comparable=won && was || missed && old.recording && current.recording;
    const inputChanged=comparable ? !sameInput(i,seed) : undefined;
    const stages=compareStages?.(i);
    if (status!==old.status || frame!==old.frame || inputChanged || progress || stages)
      changes.push({seed,before:old.status,after:status,previousFrame:old.frame,frame,inputChanged,progress,...(stages?{stageChanges:stages}:{})});
  }
  return {baseline:baseline.binary,lost,gained,changes};
}
