// Linux CPU checkpoints. A worker owns a stack of processes, one runnable at a time.
import { checkElapsed, failure, version } from './cli-protocol.mjs';
import { pendingTemporal } from './temporal.mjs';
import { branchWindows } from './progress.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readdirSync, statSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { branch, traceWriter, firstChange, traceSegment, verifiedSegment } from './simulation-traces.mjs';
import { snapshots } from '../state-trace.mjs';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { artifact, build, check, compiledDigest, executable, finishCheck, observeCheck, openRun, loadPlan, parsePlan, read, record, recordedChecks, replayFailure, sha, simulationAssets, validatePlanInput, workspace } from './playtest.mjs';
import { nativeInput, validateInput } from './input-script.mjs';

export async function timeline(plan,{stopAtQuit=false,files}={}) {
  const exe=files?.host??executable(plan);
  const executableBytes=process.platform==='linux' && readFileSync(exe);
  const canAdvance=executableBytes && executableBytes.includes('advance %llu');
  check(executableBytes && executableBytes.includes('CW_TIMELINE'),
    'Rebuild with Linux CPU timeline support','UNSUPPORTED');
  const dir=mkdtempSync(join(tmpdir(),'cw-timeline-')), input=join(dir,'input.txt');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('CW_')));
  Object.assign(env,plan.env,{CW_INPUT:input,CW_SAVE_FILE:join(dir,'save.bin'),CW_SEED:String(plan.seed),CW_TIMELINE:'1',
    CW_SIMULATE:'1',CW_WORKERS:'0',CW_FRAMES:'2147483647',CW_TRACE_FIELDS:plan.fields.join(' '),
    CW_TRACE_EVENTS:'1',CW_START_CMDS:plan.commands??'',SDL_VIDEODRIVER:'dummy',SDL_AUDIODRIVER:'dummy'});
  simulationAssets(env,plan,exe,files);
  writeFileSync(input,nativeInput(plan.input));
  const child=spawn(exe,files?[files.game]:[],{env,stdio:['pipe','ignore','pipe','pipe']});
  let log='',closed=false,busy=false;
  const exited=new Promise(resolve=>child.once('close',resolve));
  child.on('error',e=>{ log=e.message; });
  child.stdin.on('error',e=>{ log=e.message; });
  child.stderr.on('data',b=>{ log=(log+b).slice(-2048); });
  const lines=createInterface({input:child.stdio[3],crlfDelay:Infinity})[Symbol.asyncIterator]();
  const stack=[];
  async function close() {
    if (closed) return;
    closed=true;
    child.stdin.end();
    const timer=setTimeout(()=>child.kill('SIGKILL'),1500);
    try { await exited; } finally { clearTimeout(timer); rmSync(dir,{recursive:true,force:true}); }
  }
  async function receive(depth,end,start=end,failure,observe,windows,previous) {
    const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
    try {
      for (let frame=start;frame<=end;frame++) {
        const {value,done}=await lines.next();
        check(!done,'Timeline stopped. '+log,'TIMELINE_STOPPED');
        const row=JSON.parse(value);
        check(!Object.hasOwn(row,'runtimeError'),'Simulation error: '+row.runtimeError,'SIMULATION_ERROR',{frame:row.frame});
        check(row.depth===depth && row.frame===frame && Number.isSafeInteger(row.tick),
          'Timeline out of sync','TIMELINE_STOPPED');
        check(!frame || plan.fields.every(k=>Object.hasOwn(row.state,k)),
          'Missing timeline fields at '+frame,'MISSING_FIELD',{state:row.state});
        if (frame && windows) failure ??= replayFailure(row,plan,windows,previous);
        previous=row.state;
        if (observe) observe(row);
        if (frame===end || row.quit) {
          const pending=frame && windows && !failure && pendingTemporal(plan,windows,frame);
          return pending?{...row,failure,pendingTemporal:pending}:{...row,failure};
        }
      }
    } catch(e) {
      await close();
      throw e;
    } finally { clearTimeout(timer); }
  }
  const start=await receive(0,0);
  stack.push({row:start,input:plan.input,windows:[]});
  async function request({op,frame,input:tail}, observe) {
    check(!closed && !busy,'Worker is busy or closed','WORKER_UNAVAILABLE');
    const top=stack.at(-1);
    if (op==='inspect') return top.row;
    if (op==='seek') {
      check(Number.isSafeInteger(frame) && frame>=0 && frame<=plan.frames && tail===undefined,
        'Seek requires a frame within the recording and no input overrides');
      // An earlier checkpoint may have different future input. Retain the
      // current branch's script when seeking, unlike an explicit pop.
      while (stack.at(-1).row.frame>frame) await request({op:'pop'});
      const base=stack.at(-1);
      if (base.row.frame===frame) {
        base.input=top.input;
        return base.row;
      }
      return request({op:'push',frame,input:top.input.filter(e=>e.frame>base.row.frame && e.frame<=plan.frames)},observe);
    }
    if (op==='pop') {
      check(stack.length>1,'Already at the root');
      busy=true;
      try {
        child.stdin.write('pop\n');
        stack.pop();
        const parent=stack.at(-1).row;
        const restored=await receive(stack.length-1,parent.frame,undefined,parent.failure);
        // Pop echoes a previously processed frame. Restore the original
        // obligations without advancing any of the checkpoint's rules.
        if(parent.pendingTemporal) restored.pendingTemporal=parent.pendingTemporal;
        return restored;
      } finally { busy=false; }
    }
    check(!top.row.quit,'The game quit at frame '+top.row.frame+'. Pop or seek back first.','EARLY_EXIT');
    const advance=op==='advance' && stack.length>1;
    check(op!=='advance' || canAdvance,'Rebuild the Linux timeline host for advance','UNSUPPORTED');
    check((op==='push'||op==='advance') && Number.isSafeInteger(frame) && frame>top.row.frame &&
      frame<=plan.frames && frame<2147483647 && (advance || stack.length<=16),
      'Use push or advance with a later frame in the plan. Push requires depth below 16');
    let script=top.input;
    const last=script.findLastIndex(e=>e.frame<=top.row.frame);
    if (tail!==undefined) {
      validateInput(tail);
      check(tail.every((e,i)=>e.frame>top.row.frame && e.frame<=plan.frames && (!i || e.frame>tail[i-1].frame)),
        'Use increasing absolute input frames after the current checkpoint');
      script=script.slice(0,last+1).concat(tail);
    }
    // Each event describes the entire controller state. Only the last
    // held event and future changes are needed by the native reader.
    writeFileSync(input,nativeInput(script.slice(Math.max(0,last))));
    busy=true;
    try {
      child.stdin.write((advance?'advance ':'push ')+frame+'\n');
      const windows=branchWindows(top.windows);
      const row=await receive(stack.length-Number(advance),frame,top.row.frame+1,top.row.failure,observe,windows,top.row.frame?top.row.state:undefined);
      if (advance) stack.pop();
      stack.push({row,input:script,windows});
      check(stopAtQuit || row.frame===frame,'Game quit at frame '+row.frame+' before frame '+frame,'EARLY_EXIT',
        {frame:row.frame,expected:frame});
      return row;
    } finally { busy=false; }
  }
  return {request,close,pid:child.pid};
}

// A dev recording identifies the host, gameplay library and packed assets
// together. Reopen that exact combination without invoking the compiler.
export async function recordingTimeline(original,plan=original.plan) {
  const {mode,compiler,binary}=original.report;
  check(!mode || mode==='module','Unknown recording mode','UNSUPPORTED');
  const files=mode==='module'?(await import('./dev.mjs')).moduleFiles(plan,compiler==='tcc'):undefined;
  const current=files?.binary??compiledDigest(executable(plan),true).toString('hex');
  check(current===binary,'Build changed. Use verify for a new build.','BINARY_CHANGED');
  return timeline(plan,{files});
}

// Every checkpoint precedes the edit, so it stays valid whether we keep
// the candidate or revert it. Reserve the last depth for a disposable trial.
export async function reductionTimeline(original,plan,failure,target) {
  const matches=r=>isDeepStrictEqual(r.failure,failure) && r.frame===target.frame &&
    r.tick===target.tick && !!r.quit===!!target.quit && isDeepStrictEqual(r.state,target.state);
  const saved=createHash('sha256'), replay=createHash('sha256');
  for await(const row of snapshots(original.trace)) {
    hashRow(saved,row);
    if(row.frame===plan.frames) break;
  }
  const worker=await recordingTimeline(original,plan);
  try {
    const baseline=await worker.request({op:'push',frame:plan.frames},row=>hashRow(replay,row));
    check(matches(baseline) && saved.digest().equals(replay.digest()),
      'Timeline diverged from the recorded failure','DIVERGED');
    await worker.request({op:'pop'});
  } catch(e) { await worker.close(); throw e; }

  const stack=[0], stats={verifiedFrames:plan.frames,trialFrames:0,reusedFrames:0,checkpoints:0,peakCheckpoints:0};
  let incumbent=plan.input;
  async function test(input) {
    // The reducer shares unchanged event objects and replaces edited ones.
    let i=0;
    while(i<input.length && input[i]===incumbent[i]) i++;
    const prefix=Math.min(input[i]?.frame??plan.frames,incumbent[i]?.frame??plan.frames)-1;
    while(stack.at(-1)>prefix) {
      await worker.request({op:'pop'});
      stack.pop();
    }
    const start=stack.at(-1);
    stats.reusedFrames+=start;
    stats.trialFrames+=plan.frames-start;
    const push=frame=>worker.request({op:'push',frame,input:input.filter(e=>e.frame>stack.at(-1))});
    if(prefix>start && stack.length<16) {
      await push(prefix);
      stack.push(prefix);
      stats.checkpoints++;
      stats.peakCheckpoints=Math.max(stats.peakCheckpoints,stack.length-1);
    }
    const result=await push(plan.frames);
    await worker.request({op:'pop'});
    if(!matches(result)) return false;
    incumbent=input;
    return true;
  }
  return {test,stats,close:worker.close};
}

export async function drive(plan,elapsedLimit,configuration) {
  const worker=await timeline(plan);
  try {
    for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
      const start=performance.now();
      try {
        const r=await worker.request(JSON.parse(line));
        const data={...r,elapsedMs:performance.now()-start};
        const result=checkElapsed(r.failure
          ? failure({code:'ASSERTION_FAILED',message:'Gameplay assertion failed',details:data},{command:'timeline'})
          : {...data,version,command:'timeline',ok:true},elapsedLimit,start);
        if(!result.ok) process.exitCode=1;
        console.log(JSON.stringify({configuration,...result}));
      } catch(e) {
        const error={message:e.message,code:e.code??'INVALID_REQUEST',details:e.details};
        console.log(JSON.stringify(checkElapsed({configuration,...failure(error,{command:'timeline'})},elapsedLimit,start)));
        process.exitCode=1;
      }
    }
  } finally { await worker.close(); }
}

// Each lane materializes the common prefix once. Never mutate a shared prefix
// while evaluating alternatives. Emit results by case index, independent of scheduling.
export function simulationWork(plan,cases,jobs,maxFrames,available=0) {
  check(Number.isSafeInteger(jobs) && jobs>0 && jobs<=32,'Use 1..32 workers');
  const {prefix,tails}=cases??{};
  check(Number.isSafeInteger(prefix) && prefix>=0 && prefix<plan.frames &&
    Array.isArray(tails) && tails.length && tails.length<=10000,'Expected prefix frame and 1..10000 input tails');
  check(plan.frames<2147483647,'Simulation requires fewer than 2147483647 frames');
  for (const tail of tails) {
    validatePlanInput(tail);
    check(tail.every((e,i)=>e.frame>prefix && e.frame<=plan.frames && (!i || e.frame>tail[i-1].frame)),
      'Use increasing input frames after the common prefix');
  }
  const lanes=Math.min(jobs,tails.length);
  const tailFrames=(plan.frames-prefix)*tails.length;
  const reusedWorkers=Math.min(lanes,available);
  const prefixFrames=prefix*(lanes-reusedWorkers), plannedFrames=prefixFrames+tailFrames;
  const work={jobs:lanes,reusedWorkers,count:tails.length,prefix,prefixFrames,tailFrames,
    plannedFrames,savedFrames:prefix*tails.length-prefixFrames};
  if(maxFrames!==undefined && plannedFrames>maxFrames) {
    const maxWorkers=prefix && maxFrames>=tailFrames?reusedWorkers+Math.floor((maxFrames-tailFrames)/prefix):0;
    check(false,'Simulation exceeds frame budget','SIMULATION_BUDGET',{...work,maxWorkers,
      violations:[{key:'plannedFrames',value:plannedFrames,limit:maxFrames,overFrames:plannedFrames-maxFrames}]});
  }
  return work;
}

export function simulationVerdict(summary,strict) {
  check(!summary.failed,'One or more simulation cases failed','ASSERTION_FAILED',summary);
  check(!strict || !summary.pendingCases,'Simulation ends with unfinished checks','PENDING_TEMPORAL',summary);
  return summary;
}

// The native host reads both the adjacent pack and loose files. Walk
// directory identities only once per scan, including symlinked assets.
function assetStamp(plan,exe) {
  const env={}, seen=new Set(), hash=createHash('sha256');
  simulationAssets(env,plan,exe);
  function visit(path) {
    const s=statSync(path,{bigint:true,throwIfNoEntry:false});
    if(!s) return;
    const id=s.dev+':'+s.ino;
    hash.update(JSON.stringify([path,id,String(s.size),String(s.mtimeNs),String(s.ctimeNs)]));
    if(!s.isDirectory() || seen.has(id)) return;
    seen.add(id);
    for(const name of readdirSync(path).sort()) visit(join(path,name));
  }
  visit(exe+'.cwpak');
  visit(env.CW_ASSETS);
  return hash.digest('hex');
}

// A session owns a bounded set of root or prefix checkpoints. Each branch
// executes in a fresh child, then pops to its worker's retained checkpoint.
export async function simulationSession(source,base,{elapsedLimit,configuration,jobs,maxFrames,traces,strict}) {
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
  const pool={slots:[],cache:traces?mkdtempSync(join(tmpdir(),'cw-prefix-')):undefined};
  async function reset() {
    const slots=pool.slots.splice(0);
    await Promise.all(slots.map(slot=>slot.worker.close()));
    pool.trace=undefined;
  }
  try {
    for await(const line of lines) {
      const start=performance.now();
      let id,dir;
      try {
        let req;
        try {req=JSON.parse(line);} catch {check(false,'Expected a JSON request','USAGE');}
        check(req && typeof req==='object' && !Array.isArray(req) &&
          (req.id===undefined || typeof req.id==='string' || Number.isSafeInteger(req.id)),
          'Use an object with optional integer or string id','USAGE');
        id=req.id;
        check(Object.keys(req).every(k=>['id','cases','reset','dryRun','maxFrames'].includes(k)) &&
          [req.reset,req.dryRun].every(v=>v===undefined || typeof v==='boolean') &&
          (req.maxFrames===undefined || (Number.isSafeInteger(req.maxFrames) && req.maxFrames>=0)),
          'Expected cases and optional reset, dryRun and maxFrames','USAGE');
        const plan=loadPlan(source),exe=executable(plan);
        const binary=compiledDigest(exe,true).toString('hex');
        const assets=assetStamp(plan,exe);
        const prefix=req.cases?.prefix;
        const reuse=!req.reset && prefix===pool.prefix && binary===pool.binary &&
          assets===pool.assets && isDeepStrictEqual(plan,pool.plan);
        const limit=Math.min(maxFrames??Infinity,req.maxFrames??Infinity);
        const work=simulationWork(plan,req.cases,jobs,limit,reuse?pool.slots.length:0);
        let data;
        if(req.dryRun) data={dryRun:true,...work};
        else {
          if(!reuse) await reset();
          Object.assign(pool,{plan,prefix,binary,assets});
          dir=mkdtempSync(join(base,'run-'));
          try {
            data=await runSimulation(plan,req.cases,work,dir,traces,pool);
          } catch(e) {
            await reset();
            throw e;
          }
          simulationVerdict(data,strict);
        }
        console.log(JSON.stringify(checkElapsed({configuration,version,command:'simulate',id,ok:true,dir,...data},elapsedLimit,start)));
      } catch(e) {
        console.log(JSON.stringify(checkElapsed({configuration,...failure(e,{command:'simulate',id,dir})},elapsedLimit,start)));
      }
    }
  } finally {
    await reset();
    if(pool.cache) rmSync(pool.cache,{recursive:true,force:true});
  }
}

export function simulate(plan,cases,jobs,dir,traces=false) {
  return runSimulation(plan,cases,simulationWork(plan,cases,jobs),dir,traces);
}

export async function runSimulation(plan,cases,work,dir,traces=false,pool) {
  const {prefix,tails}=cases,lanes=work.jobs;
  const start=performance.now(), results=new Array(tails.length);
  let next=0,abort=false,baseline,executedFrames=0;
  const save=(name,value)=>writeFileSync(join(dir,name),JSON.stringify(value,null,2)+'\n');
  const digest=()=>compiledDigest(executable(plan),true).toString('hex');
  const binary=digest();
  check(!pool || pool.binary===binary,'Executable changed before simulation','BINARY_CHANGED');
  save('plan.json',plan);
  save('cases.json',cases);
  const hashes=Object.fromEntries(['plan.json','cases.json'].map(name=>[name,sha(join(dir,name))]));
  const writer=traces?traceWriter(dir,tails.length):undefined;
  if(writer && prefix && pool?.trace) writer.copyPrefix(pool.trace);
  async function lane(_,laneIndex) {
    let worker,terminal;
    try {
      const slot=pool?.slots[laneIndex];
      worker=slot?.worker??await timeline(plan,{stopAtQuit:true});
      const history=slot?.history??createHash('sha256');
      if(pool && !slot) pool.slots[laneIndex]={worker,history};
      if(prefix && !slot) {
        const shared=laneIndex===0?writer?.begin('prefix'):undefined;
        terminal=await worker.request({op:'push',frame:prefix},row=>{
          hashRow(history,row);
          shared?.add(row);
        });
        shared?.end();
        executedFrames+=terminal.frame;
      }
      const digest=history.copy().digest('hex');
      baseline ??= digest;
      check(baseline===digest,'Workers disagree before the branch','DIVERGED');
      // A quit exactly on the checkpoint also prevents every tail.
      if(terminal?.quit) {abort=true; return {phase:'prefix',terminal,trace:digest};}
      while (!abort && next<tails.length) {
        const index=next++;
        const input=tails[index], trace=history.copy();
        const tail=writer?.begin(index);
        terminal=await worker.request({op:'push',frame:plan.frames,input},row=>{
          hashRow(trace,row);
          tail?.add(row);
        });
        tail?.end();
        const {frame,tick,state,failure,quit,pendingTemporal}=terminal;
        executedFrames+=frame-prefix;
        if(frame<plan.frames) {abort=true; return {phase:'tail',index,terminal,trace:trace.digest('hex')};}
        results[index]={index,frame,tick,state,failure,quit,pendingTemporal,hash:trace.digest('hex')};
        await worker.request({op:'pop'});
      }
    } catch(e) {
      abort=true;
      throw e;
    } finally { if(!pool) await worker?.close(); }
  }
  const settled=await Promise.allSettled(Array.from({length:lanes},lane));
  const error=settled.find(r=>r.status==='rejected');
  if (error) throw error.reason;
  check(digest()===binary,'Executable changed during simulation','BINARY_CHANGED');
  check(!pool || assetStamp(plan,executable(plan))===pool.assets,'Assets changed during simulation','ASSETS_CHANGED');
  // Workers finish in arbitrary order. Retain the lowest affected case
  // after the in-flight pushes settle, even if a later case quit first.
  const stopped=settled.map(r=>r.value).filter(Boolean)
    .sort((a,b)=>(a.index??-1)-(b.index??-1))[0];
  if(stopped) {
    const {phase,index,terminal:{frame,tick,state}}=stopped;
    const input=plan.input.filter(e=>e.frame<=prefix).concat(tails[index]??[]);
    const reproduction=join(dir,'failure.json');
    save('failure.json',{...plan,input});
    const details={phase,index,frame,tick,state,expected:plan.frames,plannedFrames:work.plannedFrames,
      executedFrames,completedCases:results.filter(Boolean).length,count:tails.length,reproduction};
    const traces=writer && {prefix:writer.receipt.prefix,tail:writer.receipt.tails[index]};
    save('early-exit.json',{version:1,binary,hashes,prefix,traces,trace:stopped.trace,...details});
    check(false,'Game quit at frame '+frame+' before frame '+plan.frames,'EARLY_EXIT',details);
  }
  if(writer && prefix && pool && !pool.trace) pool.trace=writer.cachePrefix(join(pool.cache,'prefix.gz'));
  const failed=results.filter(r=>r.failure);
  const pending=results.filter(r=>r.pendingTemporal);
  function saveCase(file,{index}) {
    save(file,{...plan,input:plan.input.filter(e=>e.frame<=prefix).concat(tails[index])});
  }
  if (failed.length) saveCase('failure.json',failed[0]);
  if (pending.length) saveCase('pending.json',pending[0]);
  const summary={version:1,kind:'simulation',binary,hashes,jobs:lanes,count:results.length,failed:failed.length,first:failed[0],
    pendingCases:pending.length,firstPending:pending[0],elapsedMs:performance.now()-start,
    prefix,executedFrames,...(pool?{reusedWorkers:work.reusedWorkers,plannedFrames:work.plannedFrames}:{}),report:join(dir,'batch.json')};
  if(failed.length && failed.length+pending.length<results.length)
    summary.inputRepair={argv:['explain',dir,'--case',String(failed[0].index)]};
  save('batch.json',{...summary,traces:writer?.receipt,results});
  return summary;
}

export function hashRow(hash,{frame,tick,state,quit}) {
  if (quit) hash.update('quit\n');
  hash.update(JSON.stringify([frame,tick,state])+'\n');
}

function openSimulation(source,buildDir,batch=read(join(source,'batch.json'))) {
  const file=name=>join(source,name);
  check(batch?.version===1 && batch.kind==='simulation',
    'Expected a simulation batch with case replay evidence','UNSUPPORTED');
  check(Number.isSafeInteger(batch.count) && Array.isArray(batch.results) &&
    batch.results.length===batch.count && batch.count>0 && batch.count<=10000,
    'Invalid simulation case list','ARTIFACT_CHANGED');
  function input(name) {
    const data=readFileSync(file(name));
    check(createHash('sha256').update(data).digest('hex')===batch.hashes?.[name],
      'Simulation input changed','ARTIFACT_CHANGED',{file:name});
    return JSON.parse(data);
  }
  const plan=input('plan.json'), cases=input('cases.json'), {prefix,tails}=cases;
  check(Array.isArray(plan.input) && Array.isArray(tails) && tails.length===batch.count &&
    Number.isSafeInteger(prefix) && prefix===batch.prefix && prefix>=0 && prefix<plan.frames &&
    /^[0-9a-f]{64}$/.test(batch.binary) && batch.results.every((row,i)=>
      row?.index===i && row.frame===plan.frames && Number.isSafeInteger(row.tick) &&
      row.state && typeof row.state==='object' && /^[0-9a-f]{64}$/.test(row.hash)),
    'Invalid simulation evidence','ARTIFACT_CHANGED');
  if(buildDir) {
    delete plan.project;
    delete plan.exe;
    plan.build=resolve(buildDir);
  }
  return {batch,cases,plan:parsePlan(plan,source)};
}

// Replay from a single batch snapshot, with or without saved traces.
export async function replaySimulation(source,index,buildDir,out,{allowFailure=false}={}) {
  return replayCase(openSimulation(source,buildDir),source,index,out,allowFailure);
}

async function replayCase(evidence,source,index,out,allowFailure=false) {
  const {batch,cases:{prefix,tails},plan}=evidence;
  check(Number.isSafeInteger(index) && index>=0 && index<batch.count,
    'Case index outside the simulation batch','USAGE',{count:batch.count});
  const expected=batch.results[index];
  const input=plan.input.filter(e=>e.frame<=prefix).concat(tails[index]);
  const p=parsePlan({...plan,input},source);
  const binary=()=>compiledDigest(executable(p),true).toString('hex');
  check(binary()===batch.binary,'Simulation executable changed','BINARY_CHANGED');
  const dir=artifact(out);
  const result=await record(p,dir);
  check(result.binary===batch.binary && binary()===batch.binary,
    'Simulation executable changed during replay','BINARY_CHANGED',{dir});
  const hash=createHash('sha256');
  for await(const row of snapshots(join(dir,'trace.jsonl'))) hashRow(hash,row);
  const actual=hash.digest('hex');
  const endpoint=expected.tick===result.last.tick && !!expected.quit===!!result.last.quit &&
    isDeepStrictEqual(expected.state,result.last.state);
  const verdict=isDeepStrictEqual(expected.failure,result.failure) &&
    isDeepStrictEqual(expected.pendingTemporal,result.pendingTemporal);
  const comparison={index,prefix,frames:p.frames,expected:expected.hash,actual,
    match:actual===expected.hash && endpoint && verdict,endpoint,verdict};
  const report={...result,simulation:{source,index},comparison};
  writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2)+'\n');
  check(comparison.match,'Simulation branch diverged','DIVERGED',report);
  check(allowFailure || !result.failure,'Gameplay assertion failed','ASSERTION_FAILED',report);
  return report;
}

// Reuse the batch's original plan and case order. The only option that
// changes the build target is the same relocation supported by replay.
export async function verifySimulation(source,dir,jobs,{buildDir,retest,strict},batch) {
  const {plan,cases}=openSimulation(source,buildDir,batch);
  if(batch.traces!==undefined) check(batch.traces?.version===1 && Array.isArray(batch.traces.tails) &&
    batch.traces.tails.length===batch.count,'Invalid simulation trace list','ARTIFACT_CHANGED');
  const previous=batch.results;
  const failed=previous.filter(r=>r.failure);
  check(failed.length===batch.failed && isDeepStrictEqual(batch.first,failed[0]) &&
    previous.filter(r=>r.pendingTemporal).length===batch.pendingCases &&
    isDeepStrictEqual(batch.firstPending,previous.find(r=>r.pendingTemporal)),
    'Inconsistent simulation verdicts','ARTIFACT_CHANGED');
  check(!retest || failed.length,'Expected a failed simulation case','NO_FAILURE');
  return build(plan,dir,async compilation=>{
    const current=await simulate(plan,cases,jobs,dir,!!batch.traces);
    const report=read(current.report);
    const comparison={source,previousBinary:batch.binary,mode:retest?'retest':'verify',
      changed:[],diverged:[],repaired:[],unresolved:[]};
    const candidates=[];
    for(const row of report.results) {
      const i=row.index, before=previous[i];
      const changed=!isDeepStrictEqual(row,before);
      if(changed) comparison.changed.push(i);
      if(retest && before.failure) {
        if(row.failure || row.pendingTemporal) comparison.unresolved.push(i);
        else candidates.push(i);
      } else if(changed) comparison.diverged.push(i);
    }
    if(candidates.length) {
      // Repeat only candidate repairs on newly launched workers. Keep the
      // original case numbers in the outer receipt, even for sparse repairs.
      const subset={prefix:cases.prefix,tails:candidates.map(i=>cases.tails[i])};
      const repeat=await simulate(plan,subset,jobs,artifact(join(dir,'repeat')));
      check(repeat.binary===current.binary,'Build changed before confirmation','BINARY_CHANGED');
      comparison.repeat={indices:candidates,report:repeat.report,executedFrames:repeat.executedFrames};
      for(const row of read(repeat.report).results) {
        const index=candidates[row.index];
        if(isDeepStrictEqual({...row,index},report.results[index])) comparison.repaired.push(index);
        else comparison.diverged.push(index);
      }
      comparison.diverged.sort((a,b)=>a-b);
    }
    if(batch.traces && comparison.changed.length) {
      const index=comparison.diverged.find(i=>comparison.changed.includes(i))??comparison.changed[0];
      comparison.firstDifference=await firstChange(source,batch,dir,report,index);
    }
    comparison.match=comparison.changed.length===0;
    const summary={...current,compilation,comparison};
    writeFileSync(current.report,JSON.stringify({...summary,traces:report.traces,results:report.results},null,2)+'\n');
    check(!comparison.diverged.length,'Simulation cases diverged','DIVERGED',summary);
    check(!current.failed,'One or more simulation cases failed','ASSERTION_FAILED',summary);
    check(!comparison.unresolved.length && (!strict || !current.pendingCases),
      'Simulation ends with unfinished checks','PENDING_TEMPORAL',summary);
    return summary;
  });
}

// An interrupted batch has no complete results array. Verify the selected
// failure's entire path, including its endpoint, before returning any row.
export async function inspectEarlyExit(dir,frame,index) {
  const receipt=read(join(dir,'early-exit.json'));
  const {phase,prefix,traces}=receipt;
  const shared=phase==='prefix';
  check(receipt.version===1 && Number.isSafeInteger(receipt.frame) && receipt.frame>0 &&
    Number.isSafeInteger(prefix) && prefix>=0 && receipt.frame<receipt.expected &&
    (shared ? receipt.frame<=prefix && receipt.index===undefined :
      phase==='tail' && receipt.frame>prefix && Number.isSafeInteger(receipt.index) &&
      receipt.index>=0 && receipt.index<receipt.count),'Invalid early exit evidence','ARTIFACT_CHANGED');
  check(index===undefined || index===receipt.index,'Expected the interrupted simulation case','USAGE');
  check(Number.isSafeInteger(frame) && frame>0 && frame<=receipt.frame,'Frame outside interrupted simulation','USAGE');
  check(traces,'Record the simulation with --traces for offline review','NO_TRACES');
  const hash=createHash('sha256');
  let selected,last;
  async function consume(id,digest,start,end) {
    for await(const row of verifiedSegment(dir,id,digest,start,end)) {
      hashRow(hash,row);
      if(row.frame===frame) selected=row;
      last=row;
    }
  }
  if(prefix) await consume('prefix',traces.prefix,0,Math.min(prefix,receipt.frame));
  if(!shared) await consume(receipt.index,traces.tail,prefix,receipt.frame);
  check(hash.digest('hex')===receipt.trace && last.quit===true && last.tick===receipt.tick &&
    isDeepStrictEqual(last.state,receipt.state),'Early exit trace disagrees with terminal state','ARTIFACT_CHANGED');
  return {offline:true,run:dir,index:receipt.index,phase,trace:receipt.trace,...selected};
}

// Read the shared history once, then fork the rule windows and digest for
// each tail. Always verify the entire selected trace, even for an early frame.
export async function reviewSimulation(dir,{index,frame,rules,strict,diagnose=false},evidence=openSimulation(dir,workspace)) {
  const {batch,plan}=evidence;
  check(batch.traces,'Record the simulation with --traces for offline review','NO_TRACES');
  check(batch.traces.version===1 && Array.isArray(batch.traces.tails) &&
    batch.traces.tails.length===batch.count,'Invalid simulation trace list','ARTIFACT_CHANGED');
  check(index===undefined || (Number.isSafeInteger(index) && index>=0 && index<batch.count),
    'Case index outside the simulation batch','USAGE',{count:batch.count});
  const inspect=frame!==undefined;
  if(inspect) check(index!==undefined && Number.isSafeInteger(frame) && frame>0 && frame<=plan.frames,
    'Frame outside simulation case','USAGE');
  const test=inspect?undefined:diagnose?plan:recordedChecks({dir,plan},rules);
  const common={windows:[],hash:createHash('sha256')};
  async function consume(part,state) {
    for await(const row of traceSegment(dir,batch,part)) {
      hashRow(state.hash,row);
      if(row.frame===frame) state.selected=row;
      if(test) observeCheck(test,state,row);
      else state.last=row;
    }
  }
  if(batch.prefix) await consume('prefix',common);
  const failed=[],pending=[];
  let first,firstPending,single;
  const cases=index===undefined?batch.results:[batch.results[index]];
  for(const expected of cases) {
    const state={...common,windows:branchWindows(common.windows),hash:common.hash.copy()};
    await consume(expected.index,state);
    const {last}=state;
    check(state.hash.digest('hex')===expected.hash && last.frame===plan.frames &&
      last.tick===expected.tick && !!last.quit===!!expected.quit && isDeepStrictEqual(last.state,expected.state),
      'Simulation trace disagrees with case result','ARTIFACT_CHANGED',{index:expected.index});
    if(inspect) return {offline:true,run:dir,index,trace:expected.hash,...state.selected};
    const {failure,observation,pendingTemporal:pendingChecks}=finishCheck(test,state);
    if(diagnose) {
      check(isDeepStrictEqual(failure,expected.failure) && isDeepStrictEqual(pendingChecks,expected.pendingTemporal),
        'Simulation verdict disagrees with recorded state','ARTIFACT_CHANGED',{index});
      const input=plan.input.filter(e=>e.frame<=batch.prefix).concat(evidence.cases.tails[index]);
      return {index,trace:expected.hash,failure,observation,pendingTemporal:pendingChecks,input};
    }
    const result={index:expected.index,trace:expected.hash,failure,observation,pendingTemporal:pendingChecks};
    if(index!==undefined) single=result;
    if(failure) {
      first??=result;
      failed.push(expected.index);
    }
    if(pendingChecks) {
      firstPending??=result;
      pending.push(expected.index);
    }
  }
  const summary={offline:true,run:dir,frames:plan.frames,fields:test.fields,count:cases.length,
    checkedFrames:batch.prefix+(plan.frames-batch.prefix)*cases.length,
    failed:failed.length,failedCases:failed,pendingCases:pending.length,pendingIndices:pending,
    first,firstPending,...single};
  check(!failed.length,'Simulation failed the supplied checks','ASSERTION_FAILED',summary);
  check(!strict || !pending.length,'Simulation ends with unfinished checks','PENDING_TEMPORAL',summary);
  return summary;
}

// Rank sparse input records, not observed outcomes. Count a replacement as
// one edit. Start with every failed record deleted, then account for each
// candidate record once, even when the failed script is very long.
function selectPassingCase({batch,cases},index,against) {
  const failed=batch.results[index];
  check(failed,'Case index outside the simulation batch','USAGE',{count:batch.count});
  check(failed.failure,'Choose a failed case','NO_FAILURE',{index});
  const through=failed.failure.frame;
  const target=new Map(cases.tails[index].map(e=>[e.frame,e]));
  const initial=cases.tails[index].filter(e=>e.frame<=through).length;
  const automatic=against==='auto';
  check(automatic || batch.results[against],'Comparison index outside the simulation batch','USAGE',{count:batch.count});
  let best,eligible=0;
  for(const row of automatic?batch.results:[batch.results[against]]) {
    if(row.failure || row.pendingTemporal) continue;
    let before=initial,total=target.size;
    for(const event of cases.tails[row.index]) {
      const other=target.get(event.frame);
      const delta=!other?1:isDeepStrictEqual(event,other)?-1:0;
      total+=delta;
      if(event.frame<=through) before+=delta;
    }
    if(!before) continue;
    eligible++;
    if(!best || before<best.changesThroughFailure ||
      (before===best.changesThroughFailure && total<best.totalChanges))
      best={index:row.index,changesThroughFailure:before,totalChanges:total};
  }
  check(best,'No completed passing case with different inputs through the failure','NO_PASS',{index,through});
  return {automatic,eligible,through,...best};
}

export async function explainSimulation(source,index,against,buildDir,dir,options) {
  const evidence=openSimulation(source,buildDir);
  const selection=selectPassingCase(evidence,index,against);
  const failed=join(dir,'failed'), passing=join(dir,'passing');
  await replayCase(evidence,source,index,failed,true);
  await replayCase(evidence,source,selection.index,passing);
  const {explain}=await import('./explain.mjs');
  return explain(openRun(failed),openRun(passing),dir,{...options,simulation:{source,index,selection}});
}

// Both full paths must agree with the batch before comparing even an early
// failure. Reading a second time keeps the comparison bounded in memory.
export async function diagnoseSimulation(dir,index,against) {
  const evidence=openSimulation(dir,workspace);
  const {batch}=evidence;
  const review=index=>reviewSimulation(dir,{index,diagnose:true},evidence);
  const {input,...result}=await review(index);
  const at=result.observation.frame;
  const summary={...result,offline:true,run:dir,inputs:input.filter(e=>e.frame<=at).slice(-8),
    decisionsRecorded:false,next:{action:'run',argv:['replay',dir,'--case',String(index)]}};
  if(against!==undefined) {
    if(against==='auto') {
      summary.selection=selectPassingCase(evidence,index,against);
      against=summary.selection.index;
    }
    const other=await review(against);
    check(!other.failure && !other.pendingTemporal,'Choose a passing case with no unfinished checks','NO_PASS');
    if(result.failure) summary.repair={argv:['explain',dir,'--case',String(index),'--against-case',String(against)]};
    const {compareSimulationInputs}=await import('./explain.mjs');
    summary.comparison={index:against,trace:other.trace,through:at,...await compareSimulationInputs(
      input,other.input,branch(dir,batch,index),branch(dir,batch,against),at)};
  }
  return summary;
}
