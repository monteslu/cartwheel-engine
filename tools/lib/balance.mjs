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
import { snapshots } from '../state-trace.mjs';
import { nativeInput } from './input-script.mjs';
import { artifact, build, check, record, compiledDigest, executable, failureAt, replayFailure, parsePlan, predicates, read, simulationAssets } from './playtest.mjs';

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
    let log='';
    child.stderr.on('data',d=>{log=(log+d).slice(-2000);});
    const status=await new Promise((res,rej)=>{child.once('error',rej);child.once('close',res);});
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

async function evaluate(file,p,variant) {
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
    if (!finish && (variant.finish?!failureAt(row,[variant.finish]):row.frame===p.frames)) {
      finish=row;
      won=!failureAt(row,[variant.win]);
    }
    last=row;
  }
  check(last?.frame===p.frames,'Incomplete trial','INCOMPLETE_RUN');
  return {seed:p.seed,won,finished:!!finish,frame:finish?.frame,tick:finish?.tick,state:(finish??last).state,
    failure,hash:trace.digest('hex')};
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

function comparisonKey(group) {
  const {build,exe,...plan}=group.plan;
  return {name:group.name,plan,finish:group.finish,win:group.win};
}

export async function study(file,jobs,dir,against,{traces=false,strict=false}={}) {
  const spec=read(file),base=dirname(resolve(file));
  keys(spec,['version','seeds','seedKey','variants']);
  const {version,seeds,seedKey,variants}=spec;
  check(version===1 && Array.isArray(seeds) && seeds.length && new Set(seeds).size===seeds.length &&
    seeds.every(s=>Number.isInteger(s) && s>=0 && s<=0xffffffff),'Use distinct uint32 seeds');
  check(!('seedKey' in spec) || (typeof seedKey==='string' && /^[A-Za-z_]\w*$/.test(seedKey) &&
    !seedKey.startsWith('CW_')),'Expected game-specific seedKey');
  check(Number.isSafeInteger(jobs) && jobs>=1 && jobs<=32 && Array.isArray(variants) &&
    variants.length && variants.length*seeds.length<=10000,'Use 1..32 workers and 1..10000 trials');
  const names=new Set();
  const groups=variants.map(v=>{
    keys(v,['name','plan','finish','win','minWinRate','maxWinRate','minCompletion']);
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
    p.fields=[...(p.fields??[]),win.field,...(finish?[finish.field]:[])];
    const plan=parsePlan(p,base);
    return {name:v.name,plan,win,finish,
      results:new Array(seeds.length)};
  });
  const previous=against===undefined?null:read(against);
  if(against!==undefined) {
    check(previous?.version===1 && [undefined,'jsonl.gz'].includes(previous.traces) &&
      previous.spec?.seedKey===seedKey &&
      isDeepStrictEqual(previous.spec?.seeds,seeds) && previous.groups?.length===groups.length &&
      groups.every((g,i)=>{
        const old=previous.groups[i];
        return old?.plan && isDeepStrictEqual(comparisonKey(g),comparisonKey(old)) &&
          old.results?.length===seeds.length && seeds.every((seed,j)=>{
            const r=old.results[j];
            return r?.seed===seed && typeof r.won==='boolean' && typeof r.finished==='boolean' &&
              typeof r.hash==='string' && !r.failure;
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
    if(i===paths.length) return runTrials({spec,groups,builds,jobs,dir,previous,baseline,archive,strict});
    const p=projects.get(paths[i]),logDir=join(dir,'build-'+i);
    mkdirSync(logDir);
    return build(p,logDir,compiled=>{
      builds.push({project:p.project,...compiled});
      return acquire(i+1);
    });
  }
  return acquire(0);
}

async function runTrials({spec,groups,builds,jobs,dir,previous,baseline,archive,strict}) {
  const {variants,seeds,seedKey}=spec;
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
    const times=completed.map(r=>r.frame).sort((a,b)=>a-b);
    const rate=wins/results.length,completion=completed.length/results.length;
    const v=variants[i];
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
      if(regression.lost.length || regression.unfinished.length)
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
      medianFinish:times.length?(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2:null,
      vsFirst:i?paired:undefined};
  });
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
  const summary={count,traces:archive?'jsonl.gz':undefined,builds,jobs:lanes,failed,violations,variants:summaries,report:join(dir,'balance.json')};
  save(summary.report,{version:1,...summary,spec,groups});
  return summary;
}
