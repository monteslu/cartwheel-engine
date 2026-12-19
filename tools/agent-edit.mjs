// Warm edit -> verified first tick. Paired CLI processes start afresh.
// --session measures one persistent Cartwheel driver separately.
// Run from the source checkout. Original projects are never modified.
import { prepareBevy } from './lib/agent-replay.mjs';
import { pairedEdits } from './lib/paired-trials.mjs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir, cpus, platform, arch } from 'node:os';
import { resolve, join } from 'node:path';
import { root } from './lib/playtest.mjs';
import { createHash } from 'node:crypto';

const three=process.argv.includes('--three');
const bevy=process.argv.includes('--bevy');
const peer=bevy?'bevy':three?'three':'godot';
const tiny=process.argv.includes('--tcc');
const session=process.argv.includes('--session');
const driver=session?'session':process.argv.includes('--dev')?'dev':'test';
const argv=process.argv.slice(2);
const flag=argv.indexOf('--sdk');
const sdk=flag<0?null:resolve(argv.splice(flag,2)[1] || '');
const cli=join(sdk??root,'tools/cw.mjs');
const [dest,count='20',...extra]=argv.filter(k=>k!=='--three' && k!=='--bevy' && k!=='--tcc' && k!=='--dev' && k!=='--session');
const runs=Number(count);
if ((bevy && three) || (tiny && driver==='test') || !dest || extra.length || !Number.isInteger(runs) || runs<2 || runs>500 || (session && (three || bevy || process.argv.includes('--dev'))))
  throw Error('Usage: node tools/agent-edit.mjs NEW_DIR [RUNS_PER_ENGINE] [--dev|--session] [--three|--bevy] [--tcc] [--sdk DIR]');
const compiler=tiny ? spawnSync('tcc',['-v'],{encoding:'utf8'}):null;
const versionLine=tiny?(compiler.stdout+compiler.stderr).split('\n').find(line=>line.startsWith('tcc version')):undefined;
if (tiny && !versionLine) throw Error('Set PATH to a TinyCC installation');
const out=resolve(dest), starters=join(root,'tests/agent-repair');
const godot=process.env.GODOT_BIN||'godot';
const version=session||three||bevy?null:spawnSync(godot,['--version'],{encoding:'utf8',timeout:10000});
if (version && version.status!==0) throw Error('Set GODOT_BIN to a Godot 4 executable');
function toolVersion(tool) {
  const r=spawnSync(tool,['--version'],{encoding:'utf8',timeout:10000});
  if (r.status!==0) throw Error('Install Rust and Cargo for --bevy: '+tool+' --version failed');
  return r.stdout.trim();
}
const rust=bevy?{cargo:toolVersion('cargo'),rustc:toolVersion('rustc')}:undefined;
mkdirSync(out);
const temp=mkdtempSync(join(tmpdir(),'relay-edit-'));
const cp=join(temp,'cartwheel'),other=join(temp,peer);
const peerSource=bevy?join(root,'tests/agent-bevy/regression.rs'):three?join(root,'tests/agent-three/regression.mjs'):join(starters,'godot/main.gd');
const peerPlan=join(temp,peer+'.json');
const plan=join(temp,'plan.json');
const tracked=spawnSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,encoding:'utf8'});
const report={version:1,complete:false,runs,driver,tcc:versionLine,trackedChanges:tracked.status===0?!!tracked.stdout.trim():null,cpu:cpus()[0]?.model,platform:platform(),arch:arch(),ldflags:process.env.LDFLAGS??'',timedCompilerCache:false,node:process.version,
  three:three?'0.187.0':undefined,godot:version?.stdout.trim(),revision:spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).stdout?.trim(),rounds:[]};
const save=()=>writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');
let worker,lines,closed;
async function measure(engine,i) {
  const cw=engine==='cartwheel';
  // Unique positions avoid benchmarking a compiler cache hit on an
  // earlier edit. Skip starts that touch either pickup after moving.
  let x=16+(48+i)%506;
  if (x>=164) x+=49;
  if (x>=420) x+=49;
  const file=cw?join(cp,'src/main.c'):join(other,bevy?'src/game.rs':three?'game.mjs':'main.gd');
  const original=readFileSync(cw?join(starters,'cartwheel/src/main.c'):peerSource,'utf8');
  const prefix=cw?'x = ':bevy?'x: ':three?'0x27ecd5,':'x := ';
  const text=original.replace(prefix+'64',prefix+x);
  const sourceHash=createHash('sha256').update(text).digest('hex');
  const expected=[1,x+4,599,0];
  const log=engine+'-'+i+'.log';
  function fail(reason,details) {
    report.failure={engine,round:i,warmup:i===0,sourceHash,expected,log,reason,...details};
    save();
    throw Error(engine+' '+reason+' in round '+i+' (see '+join(out,log)+')');
  }
  const run=join(out,'run-'+i);
  const args=cw?[cli,driver,plan,...(tiny?['--tcc']:[]),'--out',run]:
    bevy?['run','--quiet','--locked','--offline','--',peerPlan]:
    three?[join(root,'tools/lib/agent-three.mjs'),peerPlan]:
    ['--headless','--disable-render-loop','--fixed-fps','60','--path',other,'--script',join(starters,'replay.gd'),'--',plan];
  const env={...process.env};
  delete env.RACE_SCREENSHOT;
  if (i) env.CCACHE_DISABLE='1';
  if (bevy && !cw) {
    // A private target keeps the same dependency graph warm inside this
    // run without sharing a final executable across different edits.
    env.CARGO_TARGET_DIR=join(other,'target');
    env.RUSTC_WRAPPER=env.RUSTC_WORKSPACE_WRAPPER='';
    env.CARGO_INCREMENTAL='1';
  }
  writeFileSync(file,text);
  const start=performance.now();
  if (session) {
    worker.stdin.write(JSON.stringify({id:i})+'\n');
    const line=(await lines.next()).value;
    if (!line) {
      writeFileSync(join(out,log),'Session closed without a response\n');
      fail('missing-response',{});
    }
    let result;
    try { result=JSON.parse(line); } catch {
      writeFileSync(join(out,log),line+'\n');
      fail('invalid-response',{});
    }
    if (!result || typeof result!=='object') {
      writeFileSync(join(out,log),line+'\n');
      fail('invalid-response',{});
    }
    const state=result.last?.state;
    const observed=[result.last?.frame,state?.['game.x'],state?.['game.remaining'],state?.['game.score']];
    const valid=result.id===i && (!tiny || result.compiler==='tcc') && result.ok &&
      JSON.stringify(observed)===JSON.stringify(expected);
    const ms=performance.now()-start;
    writeFileSync(join(out,log),line+'\n');
    if (!valid) fail('session-validation',{observed,ms});
    return {engine,sourceHash,observed,buildMs:result.compilation.ms,ms};
  }
  const child=spawn(cw||three?process.execPath:bevy?'cargo':godot,args,{env,cwd:bevy&&!cw?other:undefined,timeout:i?30000:600000});
  let stdout='',stderr='',observed,buildMs,ms,invalid=false;
  child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
  // The message is usable before shutdown. Time both milestones so a
  // slow teardown cannot be mistaken for a slow edit or simulation.
  child.stdout.setEncoding('utf8').on('data',chunk=>{
    stdout+=chunk;
    if (observed || invalid) return;
    const line=stdout.match(cw?/^(\{.*\})\r?\n/m:/^TRACE (.*)\r?\n/m);
    if (!line) return;
    let data;
    try { data=JSON.parse(line[1]); } catch { invalid=true; return; }
    if (cw) {
      if (!data?.ok || !data.last?.state || !data.compilation || (tiny && data.compiler!=='tcc')) {
        invalid=true;
        return;
      }
      buildMs=data.compilation.ms;
      const {frame,state}=data.last;
      observed=[frame,state['game.x'],state['game.remaining'],state['game.score']];
    } else {
      if (!Array.isArray(data)) { invalid=true; return; }
      observed=data;
    }
    if (JSON.stringify(observed)===JSON.stringify(expected)) ms=performance.now()-start;
  });
  let spawnError;
  child.once('error',error=>{ spawnError=error.message; });
  const {code,signal}=await new Promise(done=>child.once('close',(code,signal)=>done({code,signal})));
  const exitMs=performance.now()-start;
  writeFileSync(join(out,log),stdout+stderr+(spawnError??''));
  const details={code,signal,observed,buildMs,ms,exitMs};
  if (spawnError) fail('process-error',details);
  if (code!==0) fail(ms?'exit-after-tick':'exit-before-verified-tick',details);
  if (/SCRIPT ERROR:|ERROR:/.test(stderr)) fail('engine-error',details);
  if (!ms) fail(invalid?'invalid-response':observed?'wrong-tick':'missing-tick',details);
  return {engine,sourceHash,observed,buildMs,ms,exitMs};
}
try {
  cpSync(join(starters,'cartwheel'),cp,{recursive:true});
  if(bevy) {
    prepareBevy('regression',other);
    const lock=readFileSync(join(other,'Cargo.lock'),'utf8');
    const version=lock.match(/^name = "bevy"\r?\nversion = "([^"]+)"/m)?.[1];
    if (!version) throw Error('Missing Bevy dependency in Cargo.lock');
    report.bevy={version,...rust,profile:'dev',incremental:true,lockHash:createHash('sha256').update(lock).digest('hex')};
  } else if(three) mkdirSync(other);
  else cpSync(join(starters,'godot'),other,{recursive:true});
  if (sdk) {
    const {target,version,commit}=JSON.parse(readFileSync(join(sdk,'manifest.json'),'utf8'));
    const cmake=join(cp,'CMakeLists.txt');
    writeFileSync(cmake,'cmake_minimum_required(VERSION 3.20)\nproject(relay C CXX)\nfind_package(cartwheel REQUIRED CONFIG)\n'+readFileSync(cmake,'utf8'));
    const start=performance.now();
    const setup=spawnSync('cmake',['-S',cp,'-B',join(cp,'build/native'),'-G','Ninja','-DCMAKE_BUILD_TYPE=Release',
      '-Dcartwheel_DIR='+join(sdk,'lib/cmake/cartwheel')],{encoding:'utf8'});
    if (setup.status!==0) throw Error(setup.stderr || setup.error);
    report.sdk={target,version,commit,configureMs:performance.now()-start};
  }
  const route={frames:1,fields:['game.x','game.remaining','game.score'],input:[{frame:1,buttons:['right']}]};
  writeFileSync(plan,JSON.stringify({version:1,...(sdk?{build:join(cp,'build/native')}:{project:cp}),app:'relay_pickups',...route}));
  if(three || bevy) writeFileSync(peerPlan,JSON.stringify(three?{project:other,...route}:route));
  if (session) {
    worker=spawn(process.execPath,[cli,'dev',plan,...(tiny?['--tcc']:[]),'--stdio','--out',join(out,'runs')],
      {stdio:['pipe','pipe','inherit'],env:{...process.env,CCACHE_DISABLE:'1'},timeout:900000});
    closed=once(worker,'close');
    lines=createInterface({input:worker.stdout})[Symbol.asyncIterator]();
  }
  const engines=session?['cartwheel']:['cartwheel',peer];
  report.warmup=[];
  for (const e of engines) report.warmup.push(await measure(e,0));
  save();
  for (let i=1;i<=runs;i++) {
    const round=[];
    report.rounds.push(round);
    for (const e of i%2?engines:engines.slice().reverse()) {
      round.push(await measure(e,i));
      save();
    }
  }
  if (session) {
    worker.stdin.end();
    const [code,signal]=await closed;
    worker=null;
    if (code!==0) {
      report.failure={engine:'cartwheel',reason:'session-exit',code,signal};
      save();
      throw Error('Session driver failed at shutdown');
    }
  } else report.paired=pairedEdits(report.rounds,peer);
  report.summary=engines.map(engine=>{
    const values=report.rounds.flat().filter(r=>r.engine===engine).map(r=>r.ms).sort((a,b)=>a-b);
    const exits=report.rounds.flat().filter(r=>r.engine===engine).map(r=>r.exitMs).sort((a,b)=>a-b);
    return {engine,exitP50:session?undefined:exits[Math.ceil(.5*runs)-1],p50:values[Math.ceil(.5*runs)-1],p95:values[Math.ceil(.95*runs)-1],max:values.at(-1)};
  });
  report.complete=true;
  save();
  console.log(JSON.stringify(report.summary));
} finally {
  if (worker) { worker.stdin.end(); await closed; }
  rmSync(temp,{recursive:true,force:true});
}
