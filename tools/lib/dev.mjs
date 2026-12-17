// Fast native replay. Only gameplay is linked into the module. Start a
// clean host per test to reset static data, engine objects and input state.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, statSync, mkdirSync, mkdtempSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, resolve, join } from 'node:path';
import { withBuildLock } from './build-lock.mjs';
import { configureProject, onPath } from './project-config.mjs';
import { compilerDiagnostics } from './compiler.mjs';
import { check, loadPlan, parsePlan, read, record, root } from './playtest.mjs';
import { readProject } from '../cwexport/util.mjs';
import { nativeInput } from './input-script.mjs';

// Only reuse content digests for unchanged files in the same process.
const digests=new Map();
function digest(path,host) {
  const {dev,ino,size,mtimeNs,ctimeNs}=statSync(path,{bigint:true});
  const key=[dev,ino,size,mtimeNs,ctimeNs].join(':');
  const cached=digests.get(path);
  if (cached?.key===key) return cached.hash;
  const bytes=readFileSync(path);
  if (host) check(bytes.includes('CW_SIMULATE'),'Rebuild cwhot for simulation','UNSUPPORTED');
  const hash=createHash('sha256').update(bytes).digest();
  if (digests.size>=12) digests.clear();
  digests.set(path,{key,hash});
  return hash;
}

export function moduleFiles(p,tcc=false) {
  const app=read(join(p.build,'apps',p.app+'.json'));
  const host=join(p.build,'cwhot'), game=app.binary+(tcc?'_tiny.so':p.project?'_dev.so':'_hot.so');
  check(!p.exe || p.exe===app.binary,'Module playback requires the project executable path','USAGE');
  const hash=createHash('sha256');
  for(const file of [host,game,app.pak].filter(Boolean)) {
    hash.update(digest(file,file===host));
  }
  return {host,game,pak:app.pak,assets:app.assets,binary:hash.digest('hex')};
}

export async function runModule(p,files,env,file) {
  const input=file('input.txt');
  writeFileSync(input,nativeInput(p.input));
  Object.assign(env,{CW_INPUT:input,CW_SIMULATE:'1',CW_HOT_MANUAL:'1',CW_FRAMES:String(p.frames),
    CW_SEED:String(p.seed),CW_DEBUG_CMDS:'why recent 64',CW_DEBUG_DUMP:file('state.json'),
    SDL_AUDIODRIVER:'dummy',SDL_VIDEODRIVER:'dummy'});
  if (files.pak) env.CW_PAK=files.pak;
  if (files.assets) env.CW_ASSETS=files.assets;
  const result=await new Promise(done=>{
    const child=execFile(files.host,[files.game],{env,encoding:'utf8',timeout:120000,killSignal:'SIGKILL',maxBuffer:8<<20},
      (error,stdout,stderr)=>done({status:error ? 1 : 0,error,stdout,stderr}));
    child.stdin?.end();
  });
  if (result.status===0) {
    const lines=result.stdout.split('\n').filter(l=>l.startsWith('{'));
    check(lines.length,'Missing decision history','TRACE_FAILED');
    writeFileSync(file('events.json'),lines.at(-1)+'\n');
  }
  return result;
}

// Allow replay variations only. Every case must run the same build.
export function scenarios(source,cases,jobs=1) {
  check(Array.isArray(cases) && cases.length>0 && cases.length<=256,'Expected 1..256 replay cases','USAGE');
  check(Number.isSafeInteger(jobs) && jobs>=1 && jobs<=32,'Use 1..32 workers','USAGE');
  const base=read(source);
  const plans=cases.map((patch,index)=>{
    check(patch && typeof patch==='object' && !Array.isArray(patch) &&
      Object.keys(patch).every(k=>['frames','seed','input','fields','assertions','progress','limits','commands','env'].includes(k)),
      'Invalid replay overrides at case '+index,'INVALID_PLAN');
    return parsePlan({...base,...patch},dirname(resolve(source)));
  });
  return {plans,jobs:Math.min(jobs,plans.length)};
}

async function runCases({plans,jobs},dir,compilation,tcc) {
  const start=performance.now(), results=new Array(plans.length);
  let next=0;
  async function lane() {
    while (next<plans.length) {
      const index=next++, path=join(dir,'case-'+index);
      try {
        mkdirSync(path);
        const recordData=await record(plans[index],path,{module:true,tcc});
        results[index]={index,ok:!recordData.failure,...recordData};
      } catch (e) {
        results[index]={index,dir:path,ok:false,code:e.code??'RUN_FAILED',message:e.message,...e.details};
      }
    }
  }
  await Promise.all(Array.from({length:jobs},lane));
  const failures=results.filter(r=>!r.ok);
  const summary={version:1,dir,compilation,jobs,count:results.length,failed:failures.length,
    first:failures[0],elapsedMs:performance.now()-start,report:join(dir,'batch.json'),results};
  writeFileSync(summary.report,JSON.stringify(summary,null,2)+'\n');
  const error=failures.find(r=>r.code);
  if (error) check(false,'Replay case '+error.index+' could not run','RUN_FAILED',summary);
  check(!failures.length,'One or more gameplay assertions failed','ASSERTION_FAILED',summary);
  return summary;
}

export async function dev(p,dir,batch,tcc=false) {
  if (tcc) {
    check(p.project && process.arch==='x64','--tcc requires a standalone Linux x64 project','UNSUPPORTED');
    check(onPath('tcc'),'Install TinyCC on PATH or omit --tcc','UNSUPPORTED');
  }
  check(process.platform==='linux','cw dev needs the Linux native module host','UNSUPPORTED');
  check(!p.project || readProject(p.project).keys.app===p.app,'Plan app differs from project.cwproj','PROJECT_MISMATCH');
  check(!p.project || !existsSync(join(p.project,'plugins')),'Use cw test for projects with plugins','UNSUPPORTED');
  return withBuildLock(p.build,async()=>{
    const log=join(dir,'build.log'), start=performance.now();
    let output='';
    function run(command,args) {
      return new Promise(resolve=>{
        execFile(command,args,{env:{...process.env,LC_ALL:'C',GCC_COLORS:''},encoding:'utf8',maxBuffer:32<<20},(err,stdout,stderr)=>{
          output+=[stdout,stderr,!stderr && err?.message].filter(Boolean).join('\n');
          resolve(err ? 1 : 0);
        });
      });
    }
    const configured=!p.project || await configureProject(root,p.project,p.build,'native',true,run,s=>{output+=s+'\n';});
    let ok=false;
    if (configured) {
      const building=run('ninja',['-C',p.build,'cwhot',p.app+(tcc?'_tiny':p.project?'_dev':'_hot')]);
      // Hash the resident host while Ninja compiles gameplay. It may be
      // absent or mid-link. moduleFiles checks its identity again after
      // Ninja succeeds and reads any replacement before starting replay.
      try { digest(join(p.build,'cwhot'),true); } catch { /* speculative read only */ }
      ok=await building===0;
    }
    writeFileSync(log,output);
    check(ok,'Could not build '+p.app+' module','BUILD_FAILED',{log,diagnostics:compilerDiagnostics(output),tail:output.slice(-600)});
    const compilation={log,ms:performance.now()-start};
    if (batch) return runCases(batch,dir,compilation,tcc);
    const result=await record(p,dir,{module:true,tcc});
    check(!result.failure,'Gameplay assertion failed','ASSERTION_FAILED',{...result,compilation});
    return {...result,compilation};
  },console.error);
}

// One request per line. The driver persists. The game starts clean on each
// request, including after a failed compile, bad plan or failed assertion.
export async function session(source,base,tcc=false) {
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
  for await (const line of lines) {
    let id,dir;
    const started=performance.now();
    try {
      const req=JSON.parse(line);
      check(req && typeof req==='object' && !Array.isArray(req) && Object.keys(req).every(k=>['id','cases','jobs'].includes(k)) &&
        (req.id===undefined || typeof req.id==='string' || Number.isSafeInteger(req.id)),
        'Expected an object with an optional string or integer id','USAGE');
      id=req.id;
      check(req.jobs===undefined || req.cases!==undefined,'jobs requires cases','USAGE');
      const batch=req.cases===undefined ? null : scenarios(source,req.cases,req.jobs);
      const p=batch?.plans[0] ?? loadPlan(source);
      dir=mkdtempSync(join(base,'run-'));
      const data=await dev(p,dir,batch,tcc);
      console.log(JSON.stringify({command:'dev',id,ok:true,...data,totalMs:performance.now()-started}));
    } catch(e) {
      console.log(JSON.stringify({version:1,command:'dev',id,ok:false,dir,code:e.code??'INVALID_PLAN',message:e.message,...e.details}));
    }
  }
}
