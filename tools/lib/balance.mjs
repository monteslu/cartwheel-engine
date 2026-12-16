// Matched-seed trials. Each game owns its own save, trace and input files.
import { isDeepStrictEqual } from 'node:util';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { snapshots } from '../state-trace.mjs';
import { nativeInput } from './input-script.mjs';
import { progressFailure } from './progress.mjs';
import { build, check, executable, failureAt, parsePlan, predicates, read, root } from './playtest.mjs';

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

async function play(p,variant) {
  const exe=executable(p);
  const dir=mkdtempSync(join(tmpdir(),'cw-balance-'));
  try {
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('CW_')));
    Object.assign(env,p.env,{CW_SIMULATE:'1',CW_FRAMES:String(p.frames),CW_WORKERS:'0',CW_SEED:String(p.seed),
      CW_STATE_TRACE:join(dir,'trace.jsonl'),CW_TRACE_FIELDS:p.fields.join(' '),CW_INPUT:join(dir,'input.txt'),
      CW_SAVE_FILE:join(dir,'save.bin'),SDL_VIDEODRIVER:'dummy',SDL_AUDIODRIVER:'dummy',
      CW_ASSETS:existsSync(exe+'.assets')?exe+'.assets':join(root,'samples',p.app,'assets')});
    writeFileSync(env.CW_INPUT,nativeInput(p.input));
    const child=spawn(exe,[],{env,stdio:['ignore','ignore','pipe'],timeout:120000,killSignal:'SIGKILL'});
    let log='';
    child.stderr.on('data',d=>{log=(log+d).slice(-2000);});
    const status=await new Promise((res,rej)=>{child.once('error',rej);child.once('close',res);});
    check(status===0,'Game failed for seed '+p.seed+': '+log,'RUN_FAILED');
    const windows=[];
    let last,finish,failure,won=false;
    const trace=createHash('sha256');
    for await (const row of snapshots(env.CW_STATE_TRACE)) {
      for(const k of p.fields) check(Object.hasOwn(row.state,k),'Missing '+k,'MISSING_FIELD',{frame:row.frame});
      trace.update(JSON.stringify([row.frame,row.tick,row.state])+'\n');
      failure??=failureAt(row,p.assertions)??progressFailure(row,p.progress,windows);
      if (!finish && (variant.finish?!failureAt(row,[variant.finish]):row.frame===p.frames)) {
        finish=row;
        won=!failureAt(row,[variant.win]);
      }
      last=row;
    }
    check(last?.frame===p.frames,'Incomplete trial','INCOMPLETE_RUN');
    return {seed:p.seed,won,finished:!!finish,frame:finish?.frame,tick:finish?.tick,state:(finish??last).state,
      failure,hash:trace.digest('hex')};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

function comparisonKey(group) {
  const {build,exe,...plan}=group.plan;
  return {name:group.name,plan,finish:group.finish,win:group.win};
}

export async function study(file,jobs,dir,against) {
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
    check(previous?.version===1 && previous.spec?.seedKey===seedKey &&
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
  const builds=new Map();
  for (const group of groups) {
    const p=group.plan;
    if (p.project && !builds.has(p.exe)) {
      const logDir=join(dir,'build-'+builds.size);
      mkdirSync(logDir);
      builds.set(p.exe,{project:p.project,...build(p,logDir)});
    }
    group.binary=createHash('sha256').update(readFileSync(executable(p))).digest('hex');
  }
  const count=groups.length*seeds.length,lanes=Math.min(count,jobs);
  let next=0,abort=false;
  const trial=(g,seed)=>({...g.plan,seed,env:{...g.plan.env,...(seedKey?{[seedKey]:String(seed)}:{})}});
  async function lane() {
    while(!abort && next<count) {
      const id=next++,index=Math.floor(id/groups.length),g=groups[id%groups.length];
      const plan=trial(g,seeds[index]);
      try { g.results[index]=await play(plan,g); }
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
        if(r.hash!==before.hash) regression.changedTraces++;
        if(before.finished && !r.finished) regression.unfinished.push(r.seed);
        if(before.won!==r.won) regression[r.won?'gained':'lost'].push(r.seed);
      }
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
  const summary={count,builds:[...builds.values()],jobs:lanes,failed,violations,variants:summaries,report:join(dir,'balance.json')};
  save(summary.report,{version:1,...summary,spec,groups});
  return summary;
}
