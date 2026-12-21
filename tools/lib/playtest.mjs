import { pendingTemporal, temporalFailure, temporalFields, temporalPrefix } from './temporal.mjs';
// CPU replay plans are trusted local projects. Paths in a plan belong to the plan directory.
import { execFile, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createReadStream, openSync, readSync, closeSync, statSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { snapshots, compare } from '../state-trace.mjs';
import { validateInput, nativeInput } from './input-script.mjs';
import { actionInputs } from './action-inputs.mjs';
import { readProject } from '../cwexport/util.mjs';
import { placementFields, placementFailure } from './placements.mjs';
import { debugField, limitFields, limitViolation } from './limits.mjs';
import { progressFields, progressFailure, rewardFields, rewardFailure } from './progress.mjs';
import { scrubDisplay } from './wgpu-pin.mjs';
import { compilerDiagnostics } from './compiler.mjs';

export const root = resolve(import.meta.dirname, '../..');
export const sdk = !!statSync(join(root,'lib/cmake/cartwheel/cartwheel-sdk-info.cmake'),{throwIfNoEntry:false});
export const workspace = sdk ? process.cwd() : root;
export const read = path => JSON.parse(readFileSync(path, 'utf8'));
export const sdkTarget=sdk?read(join(root,'manifest.json')).target:null;
export const projectBuild=sdk?'.cwbuild/sdk-'+sdkTarget:'.cwbuild/native';
export const projectBinary=app=>projectBuild+'/project/'+app+(process.platform==='win32'?'.exe':'');
const write = (path, obj) => writeFileSync(path, JSON.stringify(obj, null, 2) + '\n');
// Verify large traces without first materializing the entire recording.
export function sha(path) {
  const hash=createHash('sha256');
  const buffer=Buffer.allocUnsafe(65536);
  const file=openSync(path,'r');
  try {
    for (;;) {
      const size=readSync(file,buffer,0,buffer.length,null);
      if (!size) return hash.digest('hex');
      hash.update(buffer.subarray(0,size));
    }
  } finally { closeSync(file); }
}
export function check(condition, message, code = 'INVALID_PLAN', details = {}) {
  if (!condition) throw Object.assign(Error(message), { code, details });
}
const positive = n => Number.isSafeInteger(n) && n > 0;
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
export const operators = {
  equals: isDeepStrictEqual, differs: (a,b) => !isDeepStrictEqual(a,b),
  atLeast: (a,b) => Number.isFinite(a) && a >= b,
  atMost: (a,b) => Number.isFinite(a) && a <= b
};
export const predicates = Object.keys(operators);
// Balance win/finish predicates only accept literal targets.
export const assertionOps = [...predicates,'equalsField'];
export function loadPlan(file) {
  return parsePlan(read(file),dirname(resolve(file)));
}
export function validatePlanInput(input) {
  nativeInput(validateInput(input));
  for (const event of input) {
    const keys = ['frame','buttons','axes','keys','pad2','pad3','pad4','touches','mouse','wheel','text'];
    check(Object.keys(event).every(k=>keys.includes(k)), 'Unknown input event key at '+event.frame);
  }
}
export function parsePlan(p,base) {
  check(object(p) && p.version === 1 && typeof p.app === 'string' && /^[a-zA-Z0-9_][\w.-]*$/.test(p.app),
    'Expected version 1 and a CMake app target');
  const allowed = ['version','app','project','build','exe','frames','seed','input','fields','assertions','progress','rewardLoops','temporal','placements','limits','commands','env'];
  for (const k of Object.keys(p)) check(allowed.includes(k), 'Unknown plan key '+k);
  if (p.project!==undefined) {
    check(typeof p.project==='string' && p.project.length && /^[A-Za-z_][A-Za-z0-9_]*$/.test(p.app),'Invalid project plan');
    p.project=resolve(base,p.project);
    const build=join(p.project,projectBuild), exe=join(p.project,projectBinary(p.app));
    check((p.build===undefined || resolve(base,p.build)===build) && (p.exe===undefined || resolve(base,p.exe)===exe),
      'Project plans use the native project build and executable');
    p.build=build;
    p.exe=exe;
  }
  p.build = p.build ? resolve(base,p.build) : join(workspace,'build/native');
  if (p.exe) p.exe = resolve(base,p.exe);
  p.seed ??= 1;
  check(positive(p.frames) && p.frames <= 2147483647 && Number.isInteger(p.seed) && p.seed >= 0 && p.seed <= 0xffffffff,
    'Expected positive frames and a uint32 seed');
  p.input = typeof p.input === 'string' ? read(resolve(base,p.input)) : p.input ?? [];
  validatePlanInput(p.input);
  check(p.input.every((e,i) => !i || e.frame > p.input[i-1].frame), 'Input frames must increase');
  if (p.commands!==undefined) {
    check(typeof p.commands==='string' && !p.commands.includes('\0'),'Expected commands string');
    const cmds=p.commands.split(';').filter(Boolean);
    check(cmds.length<=32 && cmds.every(c=>{
      if (!c.startsWith('@')) return true;
      const frame=Number(/^@(\d+) +\S/.exec(c)?.[1]);
      return frame>=2 && frame<=2147483647;
    }),'Use up to 32 commands starting at frame 2');
  }
  p.env ??= {};
  check(object(p.env) && Object.entries(p.env).every(([k,v]) =>
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && (!k.startsWith('CW_') || k === 'CW_SIM_AUDIO') && typeof v === 'string'),
    'Use string game settings and CW_SIM_AUDIO only for engine settings');
  p.assertions ??= [];
  p.fields ??= [];
  check(Array.isArray(p.fields) && Array.isArray(p.assertions),'Expected arrays of fields and assertions');
  for (const a of p.assertions) {
    check(object(a) && typeof a.field === 'string', 'Expected assertion field');
    const ops = assertionOps.filter(k => Object.hasOwn(a,k));
    check(ops.length === 1 && Object.keys(a).every(k => ['field','frame','through',ops[0]].includes(k) ||
      (ops[0]==='equalsField' && ['tolerance','maxMismatchFrames'].includes(k))),
      'Use one of '+assertionOps.join(', ')+' per assertion');
    if (ops[0]==='equalsField') {
      check(typeof a.equalsField==='string' && a.equalsField!==a.field,'Expected a different field to compare');
      if (Object.hasOwn(a,'maxMismatchFrames')) check(Number.isSafeInteger(a.maxMismatchFrames) &&
        a.maxMismatchFrames>=0,'Expected a nonnegative integer maxMismatchFrames');
      if (Object.hasOwn(a,'tolerance')) check(Number.isFinite(a.tolerance) && a.tolerance>=0,'Expected a nonnegative tolerance');
    }
    if (ops[0].startsWith('at')) check(Number.isFinite(a[ops[0]]), 'Numeric threshold required');
    check(positive(a.frame) && (a.through === undefined || positive(a.through)) &&
      a.frame <= (a.through ?? a.frame) && (a.through ?? a.frame) <= p.frames, 'Invalid assertion frame range');
  }
  const assertionFields = p.assertions.flatMap(a => Object.hasOwn(a,'equalsField') ? [a.field,a.equalsField] : [a.field]);
  p.fields = [...new Set([...p.fields, ...assertionFields, ...limitFields(p.limits), ...progressFields(p.progress), ...rewardFields(p.rewardLoops), ...temporalFields(p.temporal,p.frames), ...placementFields(p.placements,p.frames)])];
  check(p.fields.length && p.fields.every(debugField) &&
    p.fields.join(' ').length < 2040, 'Expected named debug fields');
  return p;
}
export function artifact(out) {
  if (out) {
    const dir = resolve(out);
    mkdirSync(dirname(dir), {recursive:true});
    mkdirSync(dir);
    return dir;
  }
  const parent = join(workspace,'out/playtests');
  mkdirSync(parent,{recursive:true});
  return mkdtempSync(join(parent,'run-'));
}
// A standalone project's lock covers the replay as well as the build.
// Otherwise another driver can replace the executable or pack between them.
export async function build(p,dir,after=compilation=>compilation) {
  const start=performance.now();
  const log=join(dir,'build.log');
  let output='';
  function run(command,args) {
    const r=spawnSync(command,args,{
      env:{...process.env,LC_ALL:'C',GCC_COLORS:''},encoding:'utf8',maxBuffer:32*1024*1024
    });
    output+=[r.stdout,r.stderr,r.error?.message].filter(Boolean).join('\n');
    return r.status??1;
  }
  function finish(ok) {
    writeFileSync(log,output);
    if(!ok) check(false,'Could not build '+p.app,'BUILD_FAILED',{log,diagnostics:compilerDiagnostics(output,p.project??root,p.build),tail:output.slice(-600)});
    return after({log,ms:performance.now()-start});
  }
  if (!p.project) return finish(run('cmake',['--build',p.build,'--target',p.app])===0);
  const {withBuildLock}=await import('./build-lock.mjs');
  const {configureProject}=await import('./project-config.mjs');
  return withBuildLock(p.build,async()=>{
    check(readProject(p.project).keys.app===p.app,'Plan app differs from project.cwproj','PROJECT_MISMATCH');
    const configured=await configureProject(root,p.project,p.build,'native',true,run,line=>{output+=line+'\n';});
    if (!configured || run('ninja',['-C',p.build,p.app])) return finish(false);
    const exists=statSync(p.exe,{throwIfNoEntry:false})?.isFile();
    if (!exists) output+='Missing project executable '+p.exe+'\n';
    return finish(exists);
  },console.error);
}
export function executable(p) {
  const isFile = f=>statSync(f,{throwIfNoEntry:false})?.isFile();
  const name=p.app+(process.platform==='win32'?'.exe':'');
  const info=join(p.build,'apps',p.app+'.json');
  const binary=!p.exe && isFile(info)?read(info).binary:undefined;
  const exe = p.exe ?? (binary && isFile(binary)?binary:undefined) ?? ['games','samples','tests/unit','editor','samples/'+p.app,''].map(d=>join(p.build,d,name)).find(isFile);
  check(exe && isFile(exe),'Build the app or supply exe in the plan','NO_EXECUTABLE');
  return exe;
}
export function failureAt(row,assertions,windows,offset=0) {
  for (const [index,a] of assertions.entries()) {
    if (row.frame < a.frame || row.frame > (a.through ?? a.frame)) continue;
    const actual = row.state[a.field];
    if (Object.hasOwn(a,'equalsField')) {
      const expected = row.state[a.equalsField];
      if (a.tolerance!==undefined) check(Number.isFinite(actual) && Number.isFinite(expected),
        'Field tolerance requires numeric values','INVALID_TRACE',
        {frame:row.frame,field:a.field,expectedField:a.equalsField});
      const matches = a.tolerance === undefined ? isDeepStrictEqual(actual,expected) :
        Math.abs(actual-expected)<=a.tolerance;
      let duration;
      if (a.maxMismatchFrames!==undefined) {
        // Store immutable frame numbers after the progress slots. Timeline
        // checkpoints copy this array and restore the original start on pop.
        const slot=offset+index;
        if (matches) windows[slot]=undefined;
        else {
          const from=windows[slot]??=row.frame;
          const mismatchFrames=row.frame-from+1;
          if (mismatchFrames<=a.maxMismatchFrames) continue;
          duration={from,mismatchFrames,maxMismatchFrames:a.maxMismatchFrames};
        }
      }
      if (!matches) return {frame:row.frame,tick:row.tick,field:a.field,op:'equalsField',...duration,
        expectedField:a.equalsField,expected,actual,...(a.tolerance===undefined?{}:{tolerance:a.tolerance})};
      continue;
    }
    const op = predicates.find(k=>Object.hasOwn(a,k));
    if (!operators[op](actual,a[op])) return {frame:row.frame,tick:row.tick,field:a.field,op,expected:a[op],actual};
  }
}
export function replayFailure(row,p,windows,previous) {
  const assertion=failureAt(row,p.assertions,windows,p.progress?.length??0);
  if (assertion) return assertion;
  const limit=limitViolation(p.limits,row,previous);
  if (limit) {
    const {reason:op,limit:expected,...detail}=limit;
    return {frame:row.frame,tick:row.tick,op,expected,...detail};
  }
  return placementFailure(row,p.placements) ?? progressFailure(row,p.progress,windows) ??
    rewardFailure(row,p.rewardLoops,windows,(p.progress?.length??0)+p.assertions.length) ??
    temporalFailure(row,p.temporal,windows,(p.progress?.length??0)+p.assertions.length+(p.rewardLoops?.length??0));
}
export function openRun(dir,buildDir) {
  const r = read(join(dir,'report.json'));
  check(r.version===1 && r.hashes && ['plan.json','trace.jsonl','events.json','state.json',...(r.controls?['actions.json']:[])].every(
    name=>sha(join(dir,name))===r.hashes[name]), 'Recorded run changed','ARTIFACT_CHANGED');
  if (Object.hasOwn(r.hashes,'decisions.jsonl')) {
    const stream=join(dir,'decisions.jsonl');
    check(statSync(stream,{throwIfNoEntry:false})?.isFile() && sha(stream)===r.hashes['decisions.jsonl'],
      'Recorded decision stream changed','ARTIFACT_CHANGED');
  }
  const plan=read(join(dir,'plan.json'));
  check(Array.isArray(plan.input),'Expected embedded recording inputs','ARTIFACT_CHANGED');
  if (buildDir) {
    // Paths recorded on the producer's machine must not select its executable.
    delete plan.project;
    delete plan.exe;
    plan.build=resolve(buildDir);
  }
  return {dir,report:r,plan:parsePlan(plan,dir),trace:join(dir,'trace.jsonl')};
}
// Read-only tools must also work in an SDK when the producer used
// a standalone project. Ignore all recorded build and executable paths.
export function openEvidence(dir) {
  return openRun(resolve(dir),workspace);
}
export async function inspect(dir,frame) {
  const run = openEvidence(dir);
  check(positive(frame) && frame<=run.plan.frames,'Frame outside recording');
  for await (const row of snapshots(run.trace)) if (row.frame===frame) return row;
  throw Error('Missing recorded frame');
}
export function trimPlan(p,frame) {
  return {...p,frames:frame,input:p.input.filter(e=>e.frame<=frame),
    temporal:temporalPrefix(p,frame),
    placements:p.placements?.filter(a=>a.frame<=frame).map(a=>({...a,through:Math.min(a.through??a.frame,frame)})),
    assertions:p.assertions.filter(a=>a.frame<=frame).map(a=>({...a,through:Math.min(a.through??a.frame,frame)}))};
}

// Reuse a build digest within one CLI invocation. Never cache recordings.
// The simulation marker is required even on cache hits for a host binary.
const digests=new Map();
export function compiledDigest(path,host=false) {
  const {dev,ino,size,mtimeNs,ctimeNs}=statSync(path,{bigint:true});
  const key=[dev,ino,size,mtimeNs,ctimeNs].join(':');
  let entry=digests.get(path);
  if (entry?.key!==key) {
    const bytes=readFileSync(path);
    entry={key,simulation:bytes.includes('CW_SIMULATE'),hash:createHash('sha256').update(bytes).digest()};
    if (digests.size>=12) digests.clear();
    digests.set(path,entry);
  }
  check(!host || entry.simulation,'Rebuild the native executable with simulation support','UNSUPPORTED');
  return entry.hash;
}

// An asynchronous child lets independent batch cases share a bounded pool.
function simulationProcess(command,args,env,timeout) {
  return new Promise(done=>{
    const child=execFile(command,args,{env,encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer:8<<20},
      (error,stdout,stderr)=>done({status:error ? 1 : 0,error,stdout,stderr}));
    child.stdin?.end();
  });
}

// An older host can log a load failure and still exit successfully.
export function simulationError(stderr) {
  const error=stderr?.match(/^\[error\] (.*)$/m);
  return error && 'Simulation error: '+error[1];
}

export function simulationAssets(env,p,exe,files) {
  env.CW_SIM_STRICT='1';
  if (files) {
    env.CW_HOT_MANUAL='1';
    if (files.pak) env.CW_PAK=files.pak;
    if (files.assets) env.CW_ASSETS=files.assets;
  } else {
    env.CW_FRAME_HZ='60';
    env.CW_WARMUP_SPREAD='0';
    env.CW_ASSETS=statSync(exe+'.assets',{throwIfNoEntry:false}) ? exe+'.assets' : join(root,'samples',p.app,'assets');
  }
}

function simulate(p,dir,exe,{files,seat,trial=false}) {
  const file=name=>join(dir,name);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('CW_')));
  Object.assign(env,p.env,{CW_WORKERS:'0',CW_START_CMDS:p.commands??'',CW_TRACE_EVENTS:'1',CW_STATE_TRACE:file(trial?'trial.jsonl':'trace.jsonl'),CW_TRACE_FIELDS:p.fields.join(' '),
    CW_SAVE_FILE:file(trial?'trial.save':'save.bin')});
  // Launch the game directly. Keep each scenario in its own process without
  // starting a second Node runtime or probing a graphics adapter per case.
  scrubDisplay(env);
  Object.assign(env,{CW_SIMULATE:'1',CW_FRAMES:String(p.frames),CW_SEED:String(p.seed),
    SDL_AUDIODRIVER:'dummy',SDL_VIDEODRIVER:'dummy'});
  if (trial) {
    rmSync(env.CW_SAVE_FILE,{force:true});
    writeFileSync(env.CW_STATE_TRACE,'');
  } else {
    env.CW_DEBUG_CMDS=seat===undefined?'why recent 64':'why recent 64;actions '+seat;
    env.CW_DEBUG_DUMP=file('state.json');
    env.CW_EVENT_TRACE=file('prefix.json');
    env.CW_EVENT_STREAM=file('decisions.jsonl');
  }
  if (p.input.length) {
    env.CW_INPUT=file(trial?'trial.txt':'input.txt');
    writeFileSync(env.CW_INPUT,nativeInput(p.input));
  }
  simulationAssets(env,p,exe,files);
  return simulationProcess(exe,files?[files.game]:[],env,trial?60000:120000);
}

// Keep exploratory trials isolated without a second JS driver per branch.
// A trial needs only its trace. The selected replay still gets a full record.
export function simulateTrial(p,dir,exe,files) {
  return simulate(p,dir,exe,{trial:true,files});
}

// The prefix and final 64 events stay in events.json for older readers.
// Only records that fell between them go into this optional stream.
export async function* middleDecisions(dir,history,code='ARTIFACT_CHANGED') {
  const input=createReadStream(join(dir,'decisions.jsonl'));
  const lines=createInterface({input,crlfDelay:Infinity});
  const prefix=history.prefix;
  let id=prefix.length,frame=prefix.at(-1).frame;
  const tail=history.events[0];
  try {
    for await (const line of lines) {
      let event;
      try { event=JSON.parse(line); } catch { check(false,'Invalid decision JSON',code); }
      check(event?.id===id++ && Number.isSafeInteger(event.frame) && event.frame>=frame &&
        event.frame<=tail.frame && event.id<tail.id,'Out-of-order decision stream',code);
      frame=event.frame;
      yield event;
    }
    check(id===tail.id,'Incomplete decision stream',code);
  } finally { lines.close(); input.destroy(); }
}

export async function record(p,dir,{reference,prefix,allowChange=false,decisions=false,seat,module=false,tcc=reference?.report.compiler==='tcc'}={}) {
  const start=performance.now();
  const dev=module || (!allowChange && reference?.report.mode==='module') ? await import('./dev.mjs') : null;
  const files=dev?.moduleFiles(p,tcc);
  const exe=files?.host??executable(p), binary=files?.binary??compiledDigest(exe,true).toString('hex');
  if (reference && !allowChange) check(reference.report.binary===binary,'Executable changed. Use verify for a new build.','BINARY_CHANGED');
  const file = name=>join(dir,name);
  write(file('plan.json'),p);
  write(file('input.json'),p.input);
  const r=await simulate(p,dir,exe,{files,seat});
  writeFileSync(file('run.log'),(r.stdout??'')+(r.stderr??''));
  const error=simulationError(r.stderr);
  if(error) check(false,error,'SIMULATION_ERROR',{dir,log:file('run.log')});
  check(r.status===0, r.error?.message || r.stderr?.slice(-900) || 'Simulation failed','RUN_FAILED',{dir});
  if (p.commands) writeFileSync(file('native.log'),r.stderr);
  const state = read(file('state.json'));
  check(!(state['cw.frame']<p.frames),'Game ended at frame '+state['cw.frame']+' before frame '+p.frames,
    'EARLY_EXIT',{frame:state['cw.frame'],expected:p.frames,dir});
  const count=seat===undefined?1:2;
  const replies=r.stdout.split('\n').filter(l=>l.startsWith('{')).slice(-count);
  check(replies.length===count,'Missing decision history','TRACE_FAILED');
  writeFileSync(file(seat===undefined?'events.json':'end.jsonl'),replies.join('\n')+'\n');
  let controls;
  if (seat!==undefined) {
    const [events,info]=readFileSync(file('end.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    check(Array.isArray(info?.actions), 'Rebuild with input action discovery support','UNSUPPORTED');
    controls=actionInputs({seat,...info});
    write(file('events.json'),events);
    write(file('actions.json'),controls);
  }
  const history = read(file('events.json'));
  check(Array.isArray(history.events) && history.tracing,history.error ?? 'No input history. Rebuild the executable with CW_TRACE_EVENTS support.','TRACE_FAILED');
  // A new host supplements the live reply only when its 64-event tail
  // lost decisions. Hash any intervening stream separately.
  if (statSync(file('prefix.json'),{throwIfNoEntry:false})) {
    const prefix=read(file('prefix.json'));
    check(Array.isArray(prefix.events) && prefix.total===history.events.at(-1)?.id+1 &&
      prefix.events.length===Math.min(4096,prefix.total) && prefix.events.every((e,i)=>e.id===i),
      'Incomplete decision history','TRACE_FAILED');
    history.prefix=prefix.events.slice(0,history.events[0].id);
    if (history.events[0].id>history.prefix.length && statSync(file('decisions.jsonl'),{throwIfNoEntry:false})) {
      history.stream=0;
      for await (const event of middleDecisions(dir,history,'TRACE_FAILED')) history.stream++;
    }
    writeFileSync(file('events.json'),JSON.stringify(history)+'\n');
    rmSync(file('prefix.json'));
  }
  check(state['cw.simulation']===1 && state['cw.frame']===p.frames && !Object.hasOwn(state,'cw.gpu.api'),
    'Expected a completed CPU simulation','INCOMPLETE_RUN');
  const {failure,last,pendingTemporal:pending}=await evaluateTrace(p,file('trace.jsonl'));
  const comparison = reference && prefix !== 0 ? await compare(reference.trace,file('trace.jsonl'),prefix) : undefined;
  const hashes = Object.fromEntries(['plan.json','trace.jsonl','events.json','state.json'].map(k=>[k,sha(file(k))]));
  if (history.stream) hashes['decisions.jsonl']=sha(file('decisions.jsonl'));
  if (controls) hashes['actions.json']=sha(file('actions.json'));
  const result={version:1,dir,app:p.app,mode:dev?'module':undefined,compiler:dev && tcc?'tcc':undefined,binary,hashes,last,controls,failure,pendingTemporal:pending,comparison,prefix,elapsedMs:performance.now()-start};
  if (decisions && comparison) {
    const {decisionParity}=await import('./explain.mjs');
    const parity=await decisionParity(reference,{dir,report:result},prefix??p.frames);
    comparison.decisions=parity;
    comparison.stateMatch=comparison.match;
    if (comparison.match && (!parity.complete || parity.firstDifference)) {
      comparison.match=false;
      comparison.reason=parity.firstDifference?'decision':'incomplete-history';
      if (parity.firstDifference) comparison.frame=parity.firstDifference.frame;
    }
  }
  write(file('report.json'),result);
  return result;
}

export function observeCheck(p,state,row) {
  for (const key of p.fields) check(Object.hasOwn(row.state,key),'Missing field '+key,'MISSING_FIELD',{frame:row.frame});
  state.failure ??= replayFailure(row,p,state.windows,state.last?.state);
  if (state.failure && !state.observation) state.observation=row;
  state.last=row;
}

export function finishCheck(p,{failure,last,observation,windows}) {
  check(last.frame===p.frames,'Incomplete trace','INCOMPLETE_RUN');
  return {failure,last,observation:observation??last,
    pendingTemporal:failure?undefined:pendingTemporal(p,windows,last.frame)};
}

async function evaluateTrace(p,trace) {
  const state={windows:[]};
  for await(const row of snapshots(trace)) observeCheck(p,state,row);
  return finishCheck(p,state);
}

// Evaluate independent rules on immutable evidence. No executable, input,
// or original assertion can be replaced through the rule file.
export const checkGroups=['assertions','limits','progress','rewardLoops','temporal','placements'];
export function recordedChecks(run,rules) {
  check(object(rules) && Object.keys(rules).every(k=>checkGroups.includes(k) &&
    Array.isArray(rules[k])) && Object.values(rules).some(group=>group.length),
    'Expected one or more checks in '+checkGroups.join(', '));
  const {app,frames}=run.plan;
  const plan=parsePlan({version:1,app,frames,...rules},run.dir);
  const missing=plan.fields.filter(k=>!run.plan.fields.includes(k));
  check(!missing.length,'Recording lacks required fields','MISSING_FIELD',{missing});
  return plan;
}

export async function checkRecording(run,rules) {
  const plan=recordedChecks(run,rules);
  const {frames}=plan;
  const {failure,observation,pendingTemporal:pending}=await evaluateTrace(plan,run.trace);
  const summary={offline:true,run:run.dir,trace:run.report.hashes['trace.jsonl'],
    frames,fields:plan.fields,failure,observation,pendingTemporal:pending};
  check(!failure,'Recorded gameplay failed the supplied checks','ASSERTION_FAILED',summary);
  return summary;
}

// Confirm the original failure from its hashed trace before building a candidate.
// A repair can intentionally diverge. All of the original checks must now pass.
export async function confirmedTrace(original) {
  const result=await evaluateTrace(original.plan,original.trace);
  check(isDeepStrictEqual(result.failure,original.report.failure),
    'Reported failure does not match the recorded trace','ARTIFACT_CHANGED');
  return result;
}

export async function confirmedFailure(original) {
  return (await confirmedTrace(original)).failure;
}

export async function retest(original,dir,{compile=build,...options}={}) {
  const previousFailure=await confirmedFailure(original);
  check(previousFailure,'Expected a failed recording. Use verify for trace parity.','NO_FAILURE');
  const summary=await compile(original.plan,dir,async compilation=>({
    ...await repairCase(original,dir,previousFailure,options),compilation
  }));
  check(!summary.repair.repeat || summary.repair.repeat.match,'Retest diverged on repeat','DIVERGED',summary);
  check(summary.repair.fixed,'Gameplay assertion failed during retest','ASSERTION_FAILED',summary);
  return summary;
}

export async function repairCase(original,dir,previousFailure,options={}) {
  const p=original.plan;
  const result=await record(p,dir,{...options,reference:original,allowChange:true});
  const repair={previousFailure,previousBinary:original.report.binary,
    previousTrace:original.report.hashes['trace.jsonl'],fixed:false};
  if (!result.failure) {
    const repeat=await record(p,artifact(join(dir,'repeat')),{reference:openRun(dir),decisions:options.decisions});
    repair.repeat=repeat.comparison;
    repair.fixed=repeat.comparison.match && !repeat.failure;
  }
  const summary={...result,repair};
  write(join(dir,'report.json'),summary);
  return summary;
}

// Keep earlier assertions as guards. A similar value at another tick is not a reproduction.
export async function minimize(original,dir,budget=128,byControl=false,useTimeline=false) {
  const {failure,observation:target}=await confirmedTrace(original);
  check(failure,'Expected a run with a failed assertion','NO_FAILURE');
  const p=trimPlan(original.plan,failure.frame);
  const initial=p.input.length;
  let trials=0;
  async function coldTest(input) {
    const tmp=mkdtempSync(join(dir,'trial-'));
    try {
      const r=await record({...p,input},tmp,{reference:original,prefix:0});
      return isDeepStrictEqual(r.failure,failure) && isDeepStrictEqual(r.last,target);
    } finally { rmSync(tmp,{recursive:true,force:true}); }
  }
  const fast=useTimeline?await (await import('./timeline.mjs')).reductionTimeline(original,p,failure,target):undefined;
  function test(input) {
    trials++;
    return fast?fast.test(input):coldTest(input);
  }
  let reduction;
  try {
    // Cheap coarse pass first. Finish with a full, unchanged sweep so a
    // later simplification cannot leave an earlier redundant input behind.
    for (let width=Math.ceil(initial/2); width>1 && trials<budget; width=Math.ceil(width/2)) {
      for (let i=0;i<p.input.length && trials<budget;) {
        const smaller=p.input.slice(0,i).concat(p.input.slice(i+width));
        if (await test(smaller)) p.input=smaller;
        else i+=width;
      }
    }
    const {reduceInputs}=await import('./control-edits.mjs');
    reduction=await reduceInputs(p.input,0,test,()=>trials<budget,byControl);
    p.input=reduction.input;
  } finally { await fast?.close(); }
  const result=await record(p,dir,{reference:original,prefix:0});
  check(isDeepStrictEqual(result.failure,failure) && isDeepStrictEqual(result.last,target) && await coldTest(p.input),
    'Failed to confirm the reduced reproduction','DIVERGED');
  return {failure,initial,retained:p.input.length,trials,...(fast?{timeline:fast.stats}:{}),complete:reduction.complete,
    removedControls:reduction.removedControls,plan:join(dir,'plan.json')};
}
