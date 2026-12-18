// Compare the selected route for each seed. Worker order and timing are irrelevant.
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { snapshots } from '../state-trace.mjs';
import { further } from './search-goal.mjs';
import { check, openEvidence, read } from './playtest.mjs';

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

export async function searchComparison(plan,against,baseline,objective) {
  if (against===undefined) return;
  // Existing layout comparisons permit a different search strategy.
  if (plan.generation && !equal(baseline?.plan,plan)) return;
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
      equal(row.progress,saved.partial?.progress),
      'Seed result differs from its report','ARTIFACT_CHANGED',{seed});
    if(status!=='reached' && status!=='missed') return {};
    if(status==='missed' && !point) return {};
    const name=status==='reached'?'replay':plan.goal.sequence?'partial':'nearest';
    const run=openEvidence(resolve(dir,name));
    check(run.report.binary===summary.binary && run.plan.seed===seed && run.plan.app===plan.app &&
      run.plan.frames===row.frame && row.recording===name,
      'Selected route differs from its recording','ARTIFACT_CHANGED',{seed});
    const miss=status==='missed'?await missedPoint(run,objective,point,seed):undefined;
    return {input:run.plan.input,miss,dir:run.dir};
  }
  // Stream one trace at a time regardless of the number of seeds.
  const previous=[];
  for(const i of plan.seeds.keys()) previous.push(await evidence(dirname(against),baseline,i));
  return async (results,out,binary)=>{
    const current=[];
    for(const i of plan.seeds.keys()) current.push(await evidence(out,{results,binary},i));
    const report=compareRoutes(baseline,results,i=>equal(previous[i].input,current[i].input),
      i=>compareMisses(previous[i].miss,current[i].miss));
    for(const change of report.changes) {
      const dir=previous[plan.seeds.indexOf(change.seed)].dir;
      if(dir) change.verifyPrevious=['verify',dir];
    }
    return report;
  };
}

export function compareRoutes(baseline,results,sameInput,compareProgress) {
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
    if (status!==old.status || frame!==old.frame || inputChanged || progress)
      changes.push({seed,before:old.status,after:status,previousFrame:old.frame,frame,inputChanged,progress});
  }
  return {baseline:baseline.binary,lost,gained,changes};
}
