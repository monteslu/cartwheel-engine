// Linux CPU checkpoints. A worker owns a stack of processes, one runnable at a time.
import { pendingTemporal } from './temporal.mjs';
import { branchWindows } from './progress.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { snapshots } from '../state-trace.mjs';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { artifact, check, compiledDigest, executable, parsePlan, read, record, replayFailure, sha, simulationAssets } from './playtest.mjs';
import { nativeInput, validateInput } from './input-script.mjs';

export async function timeline(plan,{stopAtQuit=false,files}={}) {
  const exe=files?.host??executable(plan);
  check(process.platform==='linux' && readFileSync(exe).includes('CW_TIMELINE'),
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
    check(op==='push' && Number.isSafeInteger(frame) && frame>top.row.frame && frame<=plan.frames &&
      frame<2147483647 && stack.length<=16,'Push requires a later frame in the plan and depth below 16');
    let script=top.input;
    if (tail!==undefined) {
      validateInput(tail);
      check(tail.every((e,i)=>e.frame>top.row.frame && e.frame<=plan.frames && (!i || e.frame>tail[i-1].frame)),
        'Use increasing absolute input frames after the current checkpoint');
      script=script.filter(e=>e.frame<=top.row.frame).concat(tail);
    }
    writeFileSync(input,nativeInput(script));
    busy=true;
    try {
      child.stdin.write('push '+frame+'\n');
      const windows=branchWindows(top.windows);
      const row=await receive(stack.length,frame,top.row.frame+1,top.row.failure,observe,windows,top.row.frame?top.row.state:undefined);
      stack.push({row,input:script,windows});
      check(stopAtQuit || row.frame===frame,'Game quit at frame '+row.frame+' before frame '+frame,'EARLY_EXIT',
        {frame:row.frame,expected:frame});
      return row;
    } finally { busy=false; }
  }
  return {request,close,pid:child.pid};
}

export async function drive(plan) {
  const worker=await timeline(plan);
  try {
    for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
      const start=performance.now();
      try {
        const r=await worker.request(JSON.parse(line));
        if (r.failure) process.exitCode=1;
        console.log(JSON.stringify({version:1,ok:!r.failure,code:r.failure?'ASSERTION_FAILED':undefined,...r,elapsedMs:performance.now()-start}));
      } catch(e) {
        console.log(JSON.stringify({version:1,ok:false,code:e.code??'INVALID_REQUEST',message:e.message}));
        process.exitCode=1;
      }
    }
  } finally { await worker.close(); }
}

// Each lane materializes the common prefix once. Never mutate a shared prefix
// while evaluating alternatives. Emit results by case index, independent of scheduling.
export async function simulate(plan,cases,jobs,dir) {
  check(Number.isSafeInteger(jobs) && jobs>0 && jobs<=32,'Use 1..32 workers');
  const {prefix,tails}=cases;
  check(Number.isSafeInteger(prefix) && prefix>=0 && prefix<plan.frames &&
    Array.isArray(tails) && tails.length && tails.length<=10000,'Expected prefix frame and 1..10000 input tails');
  for (const tail of tails) {
    nativeInput(validateInput(tail));
    check(tail.every((e,i)=>e.frame>prefix && e.frame<=plan.frames && (!i || e.frame>tail[i-1].frame)),
      'Use increasing input frames after the common prefix');
  }
  const start=performance.now(), results=new Array(tails.length);
  let next=0,abort=false,baseline;
  const lanes=Math.min(jobs,tails.length);
  const save=(name,value)=>writeFileSync(join(dir,name),JSON.stringify(value,null,2)+'\n');
  const digest=()=>compiledDigest(executable(plan),true).toString('hex');
  const binary=digest();
  save('plan.json',plan);
  save('cases.json',cases);
  const hashes=Object.fromEntries(['plan.json','cases.json'].map(name=>[name,sha(join(dir,name))]));
  async function lane() {
    let worker;
    try {
      worker=await timeline(plan);
      const history=createHash('sha256');
      if (prefix) await worker.request({op:'push',frame:prefix},row=>hashRow(history,row));
      const digest=history.copy().digest('hex');
      baseline ??= digest;
      check(baseline===digest,'Workers disagree before the branch','DIVERGED');
      while (!abort && next<tails.length) {
        const index=next++, input=tails[index], trace=history.copy();
        const {frame,tick,state,failure,quit,pendingTemporal}=await worker.request({op:'push',frame:plan.frames,input},row=>hashRow(trace,row));
        results[index]={index,frame,tick,state,failure,quit,pendingTemporal,hash:trace.digest('hex')};
        await worker.request({op:'pop'});
      }
    } catch(e) {
      abort=true;
      throw e;
    } finally { await worker?.close(); }
  }
  const settled=await Promise.allSettled(Array.from({length:lanes},lane));
  const error=settled.find(r=>r.status==='rejected');
  if (error) throw error.reason;
  check(digest()===binary,'Executable changed during simulation','BINARY_CHANGED');
  const failed=results.filter(r=>r.failure);
  const pending=results.filter(r=>r.pendingTemporal);
  function saveCase(file,{index}) {
    save(file,{...plan,input:plan.input.filter(e=>e.frame<=prefix).concat(tails[index])});
  }
  if (failed.length) saveCase('failure.json',failed[0]);
  if (pending.length) saveCase('pending.json',pending[0]);
  const summary={version:1,kind:'simulation',binary,hashes,jobs:lanes,count:results.length,failed:failed.length,first:failed[0],
    pendingCases:pending.length,firstPending:pending[0],elapsedMs:performance.now()-start,
    prefix,executedFrames:prefix*lanes+(plan.frames-prefix)*results.length,report:join(dir,'batch.json')};
  save('batch.json',{...summary,results});
  return summary;
}

export function hashRow(hash,{frame,tick,state,quit}) {
  if (quit) hash.update('quit\n');
  hash.update(JSON.stringify([frame,tick,state])+'\n');
}

// A branch has a digest but no full trace. Reproduce it in a fresh process
// and preserve the usual recording so inspect, diagnose and minimize work.
export async function replaySimulation(source,index,buildDir,out) {
  const file=name=>join(source,name);
  const batch=read(file('batch.json'));
  check(batch?.version===1 && batch.kind==='simulation',
    'Expected a simulation batch with case replay evidence','UNSUPPORTED');
  check(Number.isSafeInteger(batch.count) && Array.isArray(batch.results) &&
    batch.results.length===batch.count && batch.count>0 && batch.count<=10000,
    'Invalid simulation case list','ARTIFACT_CHANGED');
  check(Number.isSafeInteger(index) && index>=0 && index<batch.count,
    'Case index outside the simulation batch','USAGE',{count:batch.count});
  function input(name) {
    const data=readFileSync(file(name));
    check(createHash('sha256').update(data).digest('hex')===batch.hashes?.[name],
      'Simulation input changed','ARTIFACT_CHANGED',{file:name});
    return JSON.parse(data);
  }
  const plan=input('plan.json'), {prefix,tails}=input('cases.json');
  const expected=batch.results[index];
  check(Array.isArray(plan.input) && Array.isArray(tails) && tails.length===batch.count &&
    Number.isSafeInteger(prefix) && prefix===batch.prefix && prefix>=0 && prefix<plan.frames &&
    expected?.index===index && expected.frame===plan.frames && /^[0-9a-f]{64}$/.test(expected.hash),
    'Invalid simulation evidence','ARTIFACT_CHANGED',{index});
  if(buildDir) {
    delete plan.project;
    delete plan.exe;
    plan.build=resolve(buildDir);
  }
  plan.input=plan.input.filter(e=>e.frame<=prefix).concat(tails[index]);
  const p=parsePlan(plan,source);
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
  check(!result.failure,'Gameplay assertion failed','ASSERTION_FAILED',report);
  return report;
}
