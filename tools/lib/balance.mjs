// Matched-seed trials. Each game owns its own save, trace and input files.
import { isDeepStrictEqual } from 'node:util';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { tmpdir } from 'node:os';
import { scrubDisplay } from './wgpu-pin.mjs';
import { timingVariants, timingReport } from './input-timing.mjs';
import { tournamentVariants, tournamentReport, validWinner } from './tournament.mjs';
import { searchGoal } from './search-goal.mjs';
import { snapshots } from '../state-trace.mjs';
import { nativeInput } from './input-script.mjs';
import { artifact, build, check, record, compiledDigest, executable, failureAt, replayFailure, parsePlan, predicates, read, simulationAssets, simulationError } from './playtest.mjs';

const save=(path,data)=>writeFileSync(path,JSON.stringify(data,null,2)+'\n');
function keys(obj,allowed) {
  check(obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k=>allowed.includes(k)),'Expected keys from '+allowed.join(', '));
}
function condition(c) {
  keys(c,['field',...predicates]);
  check(typeof c.field==='string' && predicates.filter(k=>Object.hasOwn(c,k)).length===1,
    'Expected field and one predicate');
  for(const k of ['atLeast','atMost']) if(k in c) check(Number.isFinite(c[k]),'Expected numeric threshold');
  return {...c,frame:1,through:2147483647};
}

async function play(p,variant,{archive,baseline,old}) {
  const exe=executable(p);
  check(compiledDigest(exe,true).toString('hex')===variant.binary,'Executable changed during study','BINARY_CHANGED');
  const dir=mkdtempSync(join(tmpdir(),'cw-balance-'));
  try {
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('CW_')));
    Object.assign(env,p.env,{CW_SIMULATE:'1',CW_START_CMDS:p.commands??'',CW_FRAMES:String(p.frames),CW_WORKERS:'0',CW_SEED:String(p.seed),
      CW_STATE_TRACE:join(dir,'trace.jsonl'),CW_TRACE_FIELDS:p.fields.join(' '),CW_INPUT:join(dir,'input.txt'),
      CW_SAVE_FILE:join(dir,'save.bin'),SDL_VIDEODRIVER:'dummy',SDL_AUDIODRIVER:'dummy'});
    scrubDisplay(env);
    simulationAssets(env,p,exe);
    writeFileSync(env.CW_INPUT,nativeInput(p.input));
    const child=spawn(exe,[],{env,stdio:['ignore','ignore','pipe'],timeout:120000,killSignal:'SIGKILL'});
    let log='',error;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',d=>{
      const chunk=log+d;
      error??=simulationError(chunk);
      log=chunk.slice(-2000);
    });
    const status=await new Promise((res,rej)=>{child.once('error',rej);child.once('close',res);});
    check(!error,error,'SIMULATION_ERROR',{seed:p.seed});
    check(status===0,'Game failed for seed '+p.seed+': '+log,'RUN_FAILED');
    const file=env.CW_STATE_TRACE;
    const result=await evaluate(file,p,variant);
    if (baseline) {
      try {
        const original=await evaluate(baseline,p,variant);
        check(Object.keys(original).every(k=>isDeepStrictEqual(original[k],old[k])),
          'Result or trace changed');
        if (result.hash!==old.hash) result.difference=await difference(baseline,file,p.fields);
      } catch(error) {
        check(false,'Invalid baseline trace for '+variant.name+' seed '+p.seed+': '+error.message,
          'ARTIFACT_CHANGED',{baseline,seed:p.seed,variant:variant.name});
      }
    }
    if (archive) await pipeline(createReadStream(file),createGzip({level:1}),createWriteStream(archive,{flags:'wx'}));
    return result;
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

// Stage order and consecutive-frame holds use the same semantics as explore.
// Names and reporting thresholds are metadata, never gameplay inputs.
function stageGoal(stages) {
  return searchGoal({sequence:stages.map(({all,frames})=>({all,frames}))},1);
}

function studyStages(stages) {
  if (stages===undefined) return;
  check(Array.isArray(stages) && stages.length && stages.length<=64,'Expected 1..64 ordered stages');
  const names=new Set();
  return stages.map(stage=>{
    keys(stage,['name','all','frames','minReach','minRetention']);
    const {name,all,frames}=stage;
    check(typeof name==='string' && name.trim() && !names.has(name),'Expected unique stage names');
    names.add(name);
    for (const key of ['minReach','minRetention']) if (key in stage)
      check(Number.isFinite(stage[key]) && stage[key]>=0 && stage[key]<=1,'Expected stage rate in [0,1]');
    return {name,all,frames:frames===undefined?1:frames};
  });
}

async function evaluate(file,p,variant) {
  const goal=variant.stages && stageGoal(variant.stages),progress={};
  const windows=[];
  let last,finish,failure,won=false;
  const trace=createHash('sha256'), selected=new Set(p.fields);
  for await (const row of snapshots(file)) {
    for(const k of p.fields) check(Object.hasOwn(row.state,k),'Missing '+k,'MISSING_FIELD',{frame:row.frame});
    // A replay of a tick-only divergence can add cw.tick to the fields.
    // Preserve registration order in the digest, including for old archives.
    const state=Object.keys(row.state).length===p.fields.length ? row.state :
      Object.fromEntries(Object.entries(row.state).filter(([k])=>selected.has(k)));
    trace.update(JSON.stringify([row.frame,row.tick,state])+'\n');
    failure??=replayFailure(row,p,windows,last?.state);
    if (goal && !finish && !progress.hit) {
      for (const field of goal.fields)
        check(Number.isFinite(row.state[field]),'Expected numeric stage field '+field,'INVALID_PLAN',{frame:row.frame});
      goal.observe(progress,row);
    }
    if (!finish && (variant.finish?!failureAt(row,[variant.finish]):row.frame===p.frames)) {
      finish=row;
      won=!failureAt(row,[variant.win]);
    }
    last=row;
  }
  check(last?.frame===p.frames,'Incomplete trial','INCOMPLETE_RUN');
  return {seed:p.seed,won,finished:!!finish,frame:finish?.frame,tick:finish?.tick,state:(finish??last).state,
    ...(goal?{stageFrames:progress.milestones??[]}:{}),failure,hash:trace.digest('hex')};
}

// Both traces have been checked through the final frame. Report the first
// observable change even when it resolves before the winner is decided.
async function difference(before,after,selected) {
  // Retain one interval per field, even if it flickers on every other frame.
  const changes=new Map();
  function mismatch(field,frame,expected,actual) {
    if(!changes.has(field)) changes.set(field,{field,changedFrames:0,episodes:0});
    const entry=changes.get(field);
    if(entry.current?.through!==frame-1) {
      entry.episodes++;
      entry.current={from:frame,expected,actual};
    }
    entry.changedFrames++;
    entry.current.through=frame;
    entry.current.frames=frame-entry.current.from+1;
    if(!entry.longest || entry.current.frames>entry.longest.frames) entry.longest=entry.current;
  }
  const right=snapshots(after);
  let first;
  try {
    for await(const a of snapshots(before)) {
      const {value:b}=await right.next();
      const fields=selected.filter(k=>!isDeepStrictEqual(a.state[k],b.state[k]));
      for(const k of fields) mismatch(k,a.frame,a.state[k],b.state[k]);
      if(a.tick!==b.tick && !fields.includes('cw.tick')) mismatch('cw.tick',a.frame,a.tick,b.tick);
      if (a.tick!==b.tick || fields.length) {
        first??={frame:a.frame,tick:[a.tick,b.tick],changedFrames:0,
          fields:Object.fromEntries(fields.map(k=>[k,[a.state[k],b.state[k]]]))};
        first.changedFrames++;
      } else if (first) first.recoveredAt??=a.frame;
    }
  } finally { await right.return(); }
  if(first) first.byField=Array.from(changes.values(),({current,...entry})=>entry);
  return first;
}

// Merge in study order so scheduling cannot decide which seed to replay.
function rankChanges(results) {
  const totals=new Map();
  for(const {seed,difference} of results) for(const change of difference?.byField??[]) {
    const {field,episodes,changedFrames,longest}=change;
    if(!totals.has(field)) totals.set(field,{field,affectedSeeds:0,changedFrames:0,episodes:0});
    const entry=totals.get(field);
    entry.affectedSeeds++;
    entry.changedFrames+=changedFrames;
    entry.episodes+=episodes;
    if(!entry.longest || longest.frames>entry.longest.frames) entry.longest={seed,...longest};
  }
  return [...totals.values()].sort((a,b)=>b.changedFrames-a.changedFrames);
}

function median(times) {
  times.sort((a,b)=>a-b);
  return times.length?(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2:null;
}

// A seed drops out once, at its first missed stage. A later goal cannot
// receive credit unless the earlier stages were observed in order.
function stageSummary(group,variant,previous,first,violations,saveMiss) {
  const {name,results}=group;
  const paired=first && isDeepStrictEqual(first.stages,group.stages) ? first.results : null;
  let entered=results.length;
  return group.stages?.map(({name:stage},i)=>{
    const {minReach,minRetention}=variant.stages[i];
    const times=[],lost=[],gained=[],deltas=[];
    const vsFirst=paired ? {gained:0,lost:0,both:0} : undefined;
    let firstMiss,newMiss;
    for (const [j,{seed,stageFrames}] of results.entries()) {
      const hit=stageFrames.length>i;
      const wasReached=previous?.results[j].stageFrames.length>i;
      if (hit) times.push(stageFrames[i]-(stageFrames[i-1]??0));
      else if (stageFrames.length===i) {
        firstMiss??=results[j];
        if (wasReached) newMiss??=results[j];
      }
      if (paired) {
        const other=paired[j].stageFrames;
        if (hit && other.length>i) deltas.push(stageFrames[i]-other[i]);
        else if (hit || other.length>i) vsFirst[hit?'gained':'lost']++;
      }
      if (previous && hit!==wasReached)
        (hit?gained:lost).push(seed);
    }
    const reached=times.length,reach=reached/results.length,retention=entered?reached/entered:null;
    if (paired) {
      vsFirst.both=deltas.length;
      vsFirst.medianFrameDelta=median(deltas);
    }
    const summary={name:stage,vsFirst,entered,reached,dropped:entered-reached,reach,retention,
      medianFrames:median(times),...(previous?{lost,gained}:{})};
    const sample=newMiss??firstMiss;
    if (sample) {
      summary.miss={seed:sample.seed,plan:saveMiss(i,sample.seed),frame:sample.frame??group.plan.frames,
        observed:Object.fromEntries(group.stages[i].all.map(({field})=>[field,sample.state[field]]))};
    }
    if (reach<minReach || (retention!==null && retention<minRetention) || lost.length)
      violations.push({name,stage,reach,minReach,retention,minRetention,lost});
    entered=reached;
    return summary;
  });
}

function comparisonKey(group) {
  const {build,exe,...plan}=group.plan;
  return {name:group.name,plan,finish:group.finish,win:group.win,stages:group.stages};
}

export async function study(file,jobs,dir,against,{traces=false,strict=false}={}) {
  const spec=read(file),base=dirname(resolve(file));
  keys(spec,['version','seeds','seedKey','variants','tournament','timing']);
  const {version,seeds,seedKey}=spec;
  check(version===1 && Array.isArray(seeds) && seeds.length && new Set(seeds).size===seeds.length &&
    seeds.every(s=>Number.isInteger(s) && s>=0 && s<=0xffffffff),'Use distinct uint32 seeds');
  check(!('seedKey' in spec) || (typeof seedKey==='string' && /^[A-Za-z_]\w*$/.test(seedKey) &&
    !seedKey.startsWith('CW_')),'Expected game-specific seedKey');
  const variants=spec.timing===undefined?tournamentVariants(spec):timingVariants(spec,base);
  check(Number.isSafeInteger(jobs) && jobs>=1 && jobs<=32 && Array.isArray(variants) &&
    variants.length && variants.length*seeds.length<=10000,'Use 1..32 workers and 1..10000 trials');
  const names=new Set();
  const groups=variants.map(v=>{
    keys(v,['name','plan','finish','win','stages','minWinRate','maxWinRate','minCompletion']);
    check(typeof v.name==='string' && v.name.trim() && !names.has(v.name),'Expected unique variant names');
    names.add(v.name);
    for(const k of ['minWinRate','maxWinRate','minCompletion']) if(k in v)
      check(Number.isFinite(v[k]) && v[k]>=0 && v[k]<=1,'Expected rate in [0,1]');
    check(!(v.minWinRate>v.maxWinRate),'Inverted win-rate bounds');
    const win=condition(v.win),finish='finish' in v?condition(v.finish):undefined;
    const p=structuredClone(v.plan);
    check(p && typeof p==='object' && !('seed' in p) && (!seedKey || !Object.hasOwn(p.env??{},seedKey)),
      'Set seeds at study level');
    check(Array.isArray(p.fields??[]),'Expected fields array');
    const stages=studyStages(v.stages);
    p.fields=[...(p.fields??[]),win.field,...(finish?[finish.field]:[]),...(stages?stageGoal(stages).fields:[])];
    const plan=parsePlan(p,base);
    return {name:v.name,plan,win,finish,stages,
      results:new Array(seeds.length)};
  });
  const previous=against===undefined?null:read(against);
  if(against!==undefined) {
    check(previous?.version===1 && [undefined,'jsonl.gz'].includes(previous.traces) &&
      previous.spec?.seedKey===seedKey && !!previous.spec?.timing===!!spec.timing &&
      !!previous.spec?.tournament===!!spec.tournament &&
      previous.spec?.tournament?.draw===spec.tournament?.draw &&
      isDeepStrictEqual(previous.spec?.seeds,seeds) && previous.groups?.length===groups.length &&
      groups.every((g,i)=>{
        const old=previous.groups[i];
        return old?.plan && isDeepStrictEqual(comparisonKey(g),comparisonKey(old)) &&
          old.results?.length===seeds.length && seeds.every((seed,j)=>{
            const r=old.results[j];
            return r?.seed===seed && typeof r.won==='boolean' && typeof r.finished==='boolean' &&
              typeof r.hash==='string' && !r.failure &&
              (!spec.tournament || (r.finished ?
                (validWinner(spec.tournament,r.state?.[spec.tournament.winner]) &&
                  r.won===(r.state[spec.tournament.winner]===0)) : !r.won)) &&
              (!g.stages ||
                (Array.isArray(r.stageFrames) && r.stageFrames.length<=g.stages.length &&
                 r.stageFrames.every((f,k)=>Number.isSafeInteger(f) && f<=(r.frame??g.plan.frames) &&
                   f>=(r.stageFrames[k-1]??0)+g.stages[k].frames)));
          });
      }), 'Expected the same seeds, plans and objectives with valid baseline trials','INCOMPATIBLE_BASELINE');
  }
  const baseline=previous?.traces ? join(dirname(resolve(against)),'traces') : undefined;
  check(!strict || baseline,'Strict comparisons need a baseline made with --traces','INCOMPATIBLE_BASELINE');
  const archive=traces ? join(dir,'traces') : undefined;
  if (archive) mkdirSync(archive);
  // Hold one lock per real project until every lane drains. Consistent
  // acquisition order prevents two studies locking A/B and B/A from cycling.
  const projects=new Map(),builds=[];
  for (const {plan} of groups) if (plan.project) {
    const path=realpathSync(plan.project);
    check(!projects.has(path) || projects.get(path).app===plan.app,
      'Variants of one project must use the same app','PROJECT_MISMATCH');
    if (!projects.has(path)) projects.set(path,plan);
  }
  const paths=[...projects.keys()].sort();
  function acquire(i) {
    if(i===paths.length) return runTrials({spec,variants,groups,builds,jobs,dir,previous,baseline,archive,strict});
    const p=projects.get(paths[i]),logDir=join(dir,'build-'+i);
    mkdirSync(logDir);
    return build(p,logDir,compiled=>{
      builds.push({project:p.project,...compiled});
      return acquire(i+1);
    });
  }
  return acquire(0);
}

async function runTrials({spec,variants,groups,builds,jobs,dir,previous,baseline,archive,strict}) {
  const {seeds,seedKey}=spec;
  const digest=g=>compiledDigest(executable(g.plan),true).toString('hex');
  for(const g of groups) g.binary=digest(g);
  const count=groups.length*seeds.length,lanes=Math.min(count,jobs);
  let next=0,abort=false;
  const trial=(g,seed)=>({...g.plan,seed,env:{...g.plan.env,...(seedKey?{[seedKey]:String(seed)}:{})}});
  async function lane() {
    while(!abort && next<count) {
      const id=next++,index=Math.floor(id/groups.length),g=groups[id%groups.length];
      const plan=trial(g,seeds[index]);
      const name=(id%groups.length)+'-'+plan.seed+'.jsonl.gz';
      try {
        g.results[index]=await play(plan,g,{
          archive:archive && join(archive,name),baseline:baseline && join(baseline,name),
          old:previous?.groups[id%groups.length].results[index]
        });
      }
      catch(e) {
        if(!abort) save(join(dir,'interrupted.json'),plan);
        abort=true;
        throw e;
      }
    }
  }
  const done=await Promise.allSettled(Array.from({length:lanes},lane));
  const error=done.find(r=>r.status==='rejected');
  if(error) throw error.reason;
  for(const g of groups) check(g.binary===digest(g),'Executable changed during study','BINARY_CHANGED');
  const violations=[];
  let failed=0;
  const summaries=groups.map(({name,results},i)=>{
    const completed=results.filter(r=>r.finished);
    const wins=completed.filter(r=>r.won).length;
    const times=completed.map(r=>r.frame);
    const rate=wins/results.length,completion=completed.length/results.length;
    const v=variants[i];
    const stages=stageSummary(groups[i],v,previous?.groups[i],i?groups[0]:null,violations,(stage,seed)=>{
      const path=join(dir,'variant-'+i+'-stage-'+stage+'.json');
      save(path,trial(groups[i],seed));
      return path;
    });
    if(rate<v.minWinRate || rate>v.maxWinRate) violations.push({name,winRate:rate,min:v.minWinRate,max:v.maxWinRate});
    if(completion<v.minCompletion) violations.push({name,completion,min:v.minCompletion});
    for(const r of results) if(r.failure) {
      if(!failed) save(join(dir,'failure.json'),trial(groups[i],r.seed));
      failed++;
    }
    let regression;
    if(previous) {
      regression={lost:[],gained:[],unfinished:[],changedTraces:0};
      for(const [j,r] of results.entries()) {
        const before=previous.groups[i].results[j];
        if(baseline ? r.difference : r.hash!==before.hash) regression.changedTraces++;
        if(r.difference && (!regression.first || r.difference.frame<regression.first.frame)) {
          const {byField,...first}=r.difference;
          regression.first={seed:r.seed,...first};
        }
        if(before.finished && !r.finished) regression.unfinished.push(r.seed);
        if(before.won!==r.won) regression[r.won?'gained':'lost'].push(r.seed);
      }
      if(baseline) regression.byField=rankChanges(results);
      if(strict && regression.changedTraces)
        violations.push({name,changedTraces:regression.changedTraces});
      if(!spec.tournament && (regression.lost.length || regression.unfinished.length))
        violations.push({name,lost:regression.lost,unfinished:regression.unfinished});
    }
    const paired={gained:0,lost:0};
    if(i) for(const [j,r] of results.entries()) {
      if(r.won!==groups[0].results[j].won) paired[r.won?'gained':'lost']++;
    }
    // A normal cw run of this plan reproduces the observed decision frame.
    const seed=regression?.lost[0]??regression?.unfinished[0]??results.find(r=>!r.finished)?.seed??
      results.find(r=>!r.won)?.seed??results[0].seed;
    const example=trial(groups[i],seed);
    const replay=join(dir,'variant-'+i+'.json');
    save(replay,example);
    return {name,wins,winRate:rate,completion,distinctTraces:new Set(results.map(r=>r.hash)).size,unfinished:results.length-completed.length,replay,regression,
      medianFinish:median(times),stages,
      vsFirst:i && !spec.tournament?paired:undefined};
  });
  // With archived evidence, confirm one dropout per stage in a fresh
  // process. The replay includes observations after finish, but the stage
  // check must still stop at the original decision frame.
  if (archive) for (const [i,summary] of summaries.entries()) {
    const g=groups[i];
    for (const [k,{miss}] of (summary.stages??[]).entries()) {
      if (!miss) continue;
      const expected=g.results.find(r=>r.seed===miss.seed);
      const path=artifact(join(dir,'variant-'+i+'-stage-'+k));
      const plan=trial(g,miss.seed);
      const result=await record(plan,path);
      const repeated=await evaluate(join(path,'trace.jsonl'),plan,g);
      check(result.binary===g.binary && repeated.hash===expected.hash &&
        isDeepStrictEqual(repeated.stageFrames,expected.stageFrames) && repeated.stageFrames.length===k,
        'Stage miss did not reproduce','DIVERGED',{path,miss});
      miss.recording=path;
    }
  }
  // Save one precise, executable counterexample per variant. Use a
  // separate plan so winning/losing seed selection stays unchanged.
  for (const [i,{regression}] of summaries.entries()) {
    const first=regression?.first;
    if (!first) continue;
    const g=groups[i],plan=trial(g,first.seed);
    const assertions=Object.entries(first.fields).map(([field,[equals]])=>({frame:first.frame,field,equals}));
    if (!assertions.length) assertions.push({frame:first.frame,field:'cw.tick',equals:first.tick[0]});
    const replay=parsePlan({...plan,assertions:[...assertions,...plan.assertions]},dir);
    first.plan=join(dir,'change-'+i+'.json');
    save(first.plan,replay);
    for(const [index,{field,longest}] of regression.byField.entries()) {
      const witness=trial(g,longest.seed);
      const assertion={frame:longest.from,field,equals:longest.expected};
      longest.plan=join(dir,'change-'+i+'-field-'+index+'.json');
      save(longest.plan,parsePlan({...witness,assertions:[assertion,...witness.assertions]},dir));
    }
    if (strict) {
      const path=artifact(join(dir,'change-'+i));
      const result=await record(replay,path);
      const repeated=await evaluate(join(path,'trace.jsonl'),plan,g);
      const expected=g.results.find(r=>r.seed===first.seed);
      check(result.binary===g.binary && repeated.hash===expected.hash &&
        result.failure?.frame===first.frame && result.failure.field===assertions[0].field &&
        result.failure.op==='equals',
        'First difference did not reproduce','DIVERGED',{path,first,failure:result.failure});
      first.recording=path;
    }
  }
  const tournament=spec.tournament && tournamentReport(spec.tournament,groups,previous,violations,(index,kind,seed,legs)=>
    Array.from({length:legs},(_,leg)=>{
      const path=join(dir,(legs===2?'pair-':'table-')+index/legs+'-'+kind+'-'+leg+'.json');
      const group=groups[index+leg],result=group.results[seeds.indexOf(seed)];
      const plan=trial(group,seed);
      if (result.finished && !result.failure) {
        const frame=result.frame,field=spec.tournament.winner;
        plan.assertions=[...plan.assertions,{...spec.tournament.finish,frame},
          {field,frame,equals:result.state[field]}];
      }
      save(path,plan);
      return path;
    }));
  const timing=spec.timing && timingReport(spec.timing,groups,summaries,violations,(index,seed)=>{
    const path=join(dir,'timing-'+index+'-'+seed+'.json');
    save(path,trial(groups[index],seed));
    return path;
  });
  // A boundary can belong to two windows. Replay each side only once.
  if (archive && timing) {
    const verified=new Map();
    for(const {seed,pass,miss} of timing.boundaries) for(const point of [pass,miss]) {
      const {variant:index,replay}=point;
      if(!verified.has(replay)) {
        const g=groups[index],plan=trial(g,seed),path=artifact(replay.slice(0,-5));
        const expected=g.results[seeds.indexOf(seed)];
        const result=await record(plan,path);
        const repeated=await evaluate(join(path,'trace.jsonl'),plan,g);
        check(result.binary===g.binary && repeated.hash===expected.hash &&
          repeated.won===expected.won && repeated.finished===expected.finished,
          'Timing boundary did not reproduce','DIVERGED',{path,seed,offset:point.offset});
        verified.set(replay,path);
      }
      point.recording=verified.get(replay);
    }
  }
  const summary={count,tournament,timing,traces:archive?'jsonl.gz':undefined,builds,jobs:lanes,failed,violations,variants:summaries,report:join(dir,'balance.json')};
  save(summary.report,{version:1,...summary,spec,groups});
  return summary;
}
