// Compare the selected route for each seed. Worker order and timing are irrelevant.
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { check, openEvidence, read } from './playtest.mjs';

export function seedOutcome(r) {
  const status=r.failure?'violation':r.recovery?.required && (r.recovery.exhausted || r.recovery.incomplete)
    ?'recoveryFailed':r.success?'reached':'missed';
  return {status,point:r.failure??r.success??r.partial??r.nearest};
}

export function searchComparison(plan,against,baseline) {
  if (against===undefined) return;
  // Existing layout comparisons permit a different search strategy.
  if (plan.generation && !equal(baseline?.plan,plan)) return;
  check(equal(baseline?.plan,plan) && baseline.app===plan.app && typeof baseline.binary==='string' &&
    Array.isArray(baseline.results) && baseline.results.length===plan.seeds.length &&
    baseline.results.every((r,i)=>r?.seed===plan.seeds[i] &&
      ['missed','violation','recoveryFailed','reached'].includes(r.status)),
    'Use a seeded report with the same search plan','INCOMPATIBLE_BASELINE');
  const previous=plan.seeds.map((seed,i)=>{
    const row=baseline.results[i], dir=resolve(dirname(against),'seed-'+seed);
    const saved=read(resolve(dir,'report.json'));
    const {status,point}=seedOutcome({...saved,recovery:saved.recovery?.summary});
    const {seeds,generation,...single}=plan;
    check(equal(saved.plan,{...single,seed}) && saved.binary===baseline.binary &&
      row.status===status && row.frame===point?.frame && row.recording===point?.recording,
      'Seed result differs from its report','ARTIFACT_CHANGED',{seed});
    if (status!=='reached') return;
    const run=openEvidence(resolve(dir,'replay'));
    check(run.report.binary===baseline.binary && run.plan.seed===seed && run.plan.app===plan.app &&
      run.plan.frames===row.frame && row.recording==='replay',
      'Winning route differs from its recording','ARTIFACT_CHANGED',{seed});
    return run.plan.input;
  });
  return (results,out)=>compareRoutes(baseline,results,(i,seed)=>
    equal(previous[i],openEvidence(resolve(out,'seed-'+seed,'replay')).plan.input));
}

export function compareRoutes(baseline,results,sameInput) {
  const lost=[],gained=[],changes=[];
  for (const [i,current] of results.entries()) {
    const {seed,status,frame}=current, old=baseline.results[i];
    const won=status==='reached', was=old.status==='reached';
    if (was && !won) lost.push(seed);
    if (!was && won) gained.push(seed);
    const inputChanged=won && was ? !sameInput(i,seed) : undefined;
    if (status!==old.status || frame!==old.frame || inputChanged)
      changes.push({seed,before:old.status,after:status,previousFrame:old.frame,frame,inputChanged});
  }
  return {baseline:baseline.binary,lost,gained,changes};
}
