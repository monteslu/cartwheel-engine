import { checkElapsed, failure as cliFailure, version } from './cli-protocol.mjs';
// Fast native replay. Only gameplay is linked into the module. Start a
// clean host per test to reset static data, engine objects and input state.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync, existsSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createInterface } from 'node:readline';
import { dirname, resolve, join } from 'node:path';
import { withBuildLock } from './build-lock.mjs';
import { configureProject, onPath } from './project-config.mjs';
import { compilerDiagnostics } from './compiler.mjs';
import { build, check, confirmedFailure, repairCase, retest as retestRun, loadPlan, openRun, parsePlan, read, record, root, sdk, compiledDigest } from './playtest.mjs';
import { readProject } from '../cwexport/util.mjs';
function moduleHost(p) {
  return sdk ? join(root,'bin/cwhot') : join(p.build,'cwhot');
}
function suffix(p,tcc) {
  return tcc?'_tiny':sdk || p.project?'_dev':'_hot';
}
export function moduleFiles(p,tcc=false) {
  const app=read(join(p.build,'apps',p.app+'.json'));
  const host=moduleHost(p), game=sdk ? (tcc?app.tiny:app.dev) : app.binary+suffix(p,tcc)+'.so';
  if (sdk) {
    check(game && app.host && existsSync(app.host) && realpathSync(app.host)===realpathSync(host),
      'Configure the game with Ninja and this SDK before module playback','PROJECT_MISMATCH');
  }
  check(!p.exe || p.exe===app.binary,'Module playback requires the project executable path','USAGE');
  const hash=createHash('sha256');
  for(const file of [host,game,app.pak].filter(Boolean)) {
    hash.update(compiledDigest(file,file===host));
  }
  return {host,game,pak:app.pak,assets:app.assets,binary:hash.digest('hex')};
}

// Allow replay variations only. Every case must run the same build.
export function scenarios(source,cases,jobs=1) {
  check(Array.isArray(cases) && cases.length>0 && cases.length<=256,'Expected 1..256 replay cases','USAGE');
  check(Number.isSafeInteger(jobs) && jobs>=1 && jobs<=32,'Use 1..32 workers','USAGE');
  const base=read(source);
  const plans=cases.map((patch,index)=>{
    check(patch && typeof patch==='object' && !Array.isArray(patch) &&
      Object.keys(patch).every(k=>['frames','seed','input','fields','assertions','progress','rewardLoops','temporal','placements','limits','commands','env'].includes(k)),
      'Invalid replay overrides at case '+index,'INVALID_PLAN',{caseIndex:index});
    try { return parsePlan({...base,...patch},dirname(resolve(source))); }
    catch (error) {
      error.details={...error.details,caseIndex:index};
      throw error;
    }
  });
  return {plans,jobs:Math.min(jobs,plans.length)};
}

export async function testBatch(batch,dir,reviewFailure) {
  const first=batch.plans[0];
  const test=()=>build(first,dir,compiled=>runCases({...batch,native:true,reviewFailure},dir,compiled));
  return first.project ? test() : withBuildLock(first.build,test,console.error);
}

// Use case indices because copied batches can contain obsolete absolute paths.
function checkTarget(plan,target) {
  check(!target || ['app','project','build','exe'].every(k=>target[k]===plan[k]),
    'Recording belongs to another game or build','PROJECT_MISMATCH');
}

export async function verifyBatch(source,dir,jobs,{retest=false,strict=false,decisions=false,buildDir,module=false,tcc=false,target}={}) {
  check(Number.isSafeInteger(jobs) && jobs>=1 && jobs<=32,'Use 1..32 workers','USAGE');
  const batch=read(join(source,'batch.json'));
  if(batch?.kind==='simulation') {
    check(!decisions && !module && !tcc && !target,'Simulation batches use native state traces only','USAGE');
    return (await import('./timeline.mjs')).verifySimulation(source,dir,jobs,{buildDir,retest,strict},batch);
  }
  check(!strict,'--strict requires a simulation batch','USAGE');
  check(batch.version===1 && Array.isArray(batch.results) && batch.count===batch.results.length &&
    batch.count>=1 && batch.count<=256,'Expected a cw dev or test batch','INVALID_BATCH');
  let first;
  const references=batch.results.map((entry,index)=>{
    check(entry?.index===index && entry.mode===batch.results[0].mode && [undefined,'module'].includes(entry.mode) && entry.binary && entry.hashes,
      'Missing recording at case '+index,'INVALID_BATCH',{index});
    const run=openRun(join(source,'case-'+index),buildDir);
    checkTarget(run.plan,target);
    first ??= run;
    check(run.report.mode===entry.mode && isDeepStrictEqual(entry.hashes,run.report.hashes) &&
      entry.binary===run.report.binary && entry.binary===first.report.binary &&
      ['app','project','build','exe'].every(k=>first.plan[k]===run.plan[k]),
      'Inconsistent recording at case '+index,'ARTIFACT_CHANGED',{index});
    return run;
  });
  const failures=[];
  if (retest) {
    for (const run of references) failures.push(await confirmedFailure(run));
    check(failures.some(Boolean),'Expected at least one failed recording','NO_FAILURE');
  }
  const cases={plans:references.map(r=>r.plan),jobs:Math.min(jobs,batch.count),references,failures,decisions};
  return module ? dev(first.plan,dir,cases,tcc) : testBatch(cases,dir);
}

async function runCases({plans,jobs,references,native,failures:previous,decisions,reviewFailure},dir,compilation,tcc) {
  const start=performance.now(), results=new Array(plans.length);
  let next=0;
  async function lane() {
    while (next<plans.length) {
      const index=next++, path=join(dir,'case-'+index);
      try {
        mkdirSync(path);
        const options={module:!native,tcc:!!tcc,decisions};
        if (previous?.[index]) {
          const result=await repairCase(references[index],path,previous[index],options);
          results[index]={index,ok:result.repair.fixed,...result};
          continue;
        }
        if (references) Object.assign(options,{reference:references[index],allowChange:true});
        const recordData=await record(plans[index],path,options);
        const match=recordData.comparison?.match!==false;
        results[index]={index,ok:match && !recordData.failure,...recordData};
      } catch (e) {
        results[index]={index,dir:path,ok:false,code:e.code??'RUN_FAILED',message:e.message,...e.details};
      }
    }
  }
  await Promise.all(Array.from({length:jobs},lane));
  const binary=results.find(r=>r.binary)?.binary;
  for (const result of results) {
    if (result.binary && result.binary!==binary)
      Object.assign(result,{ok:false,code:'BINARY_CHANGED',message:'Build changed within the batch'});
  }
  const failures=results.filter(r=>!r.ok);
  const summary={version:1,dir,compilation,jobs,count:results.length,failed:failures.length,
    repaired:previous?.length ? results.filter(r=>r.repair?.fixed).length : undefined,
    first:failures[0],elapsedMs:performance.now()-start,report:join(dir,'batch.json'),results};
  const error=failures.find(r=>r.code);
  if (reviewFailure && !error && summary.first?.failure) await reviewFailure(summary,plans);
  writeFileSync(summary.report,JSON.stringify(summary,null,2)+'\n');
  if (error) check(false,'Replay case '+error.index+' could not run','RUN_FAILED',summary);
  check(!failures.some(r=>(r.repair ? r.repair.repeat : r.comparison)?.match===false),native?'Standalone trace diverged':'Module trace diverged','DIVERGED',summary);
  check(!failures.length,'One or more gameplay assertions failed','ASSERTION_FAILED',summary);
  return summary;
}

export function buildModule(p,dir,tcc,after) {
  if (tcc) {
    check((sdk || p.project) && process.arch==='x64','--tcc requires a standalone Linux x64 project','UNSUPPORTED');
    check(onPath('tcc'),'Install TinyCC on PATH or omit --tcc','UNSUPPORTED');
  }
  check(process.platform==='linux','cw dev needs the Linux native module host','UNSUPPORTED');
  check(!p.project || readProject(p.project).keys.app===p.app,'Plan app differs from project.cwproj','PROJECT_MISMATCH');
  check(!p.project || !existsSync(join(p.project,'plugins')),'Use cw test for projects with plugins','UNSUPPORTED');
  const queued=performance.now();
  return withBuildLock(p.build,async()=>{
    const log=join(dir,'build.log'), start=performance.now();
    const lockMs=start-queued;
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
    const configureMs=performance.now()-start;
    let ok=false;
    if (configured) {
      const building=run('ninja',['-C',p.build,...(sdk?[]:['cwhot']),p.app+suffix(p,tcc)]);
      // Hash the resident host while Ninja compiles gameplay. It may be
      // absent or mid-link. moduleFiles checks its identity again after
      // Ninja succeeds and reads any replacement before starting replay.
      try { compiledDigest(moduleHost(p),true); } catch { /* speculative read only */ }
      ok=await building===0;
    }
    writeFileSync(log,output);
    const compilation={log,ms:performance.now()-start,lockMs,configureMs};
    if(!ok) check(false,'Could not build '+p.app+' module','BUILD_FAILED',{log,compilation,diagnostics:compilerDiagnostics(output,p.project??root,p.build),tail:output.slice(-600)});
    return after(compilation);
  },console.error);
}

export function dev(p,dir,batch,tcc=false) {
  return buildModule(p,dir,tcc,async compilation=>{
    if (batch) return runCases(batch,dir,compilation,tcc);
    const result=await record(p,dir,{module:true,tcc});
    check(!result.failure,'Gameplay assertion failed','ASSERTION_FAILED',{...result,compilation});
    return {...result,compilation};
  });
}

export function retestModule(original,dir,tcc=false,target,decisions=false) {
  checkTarget(original.plan,target);
  return retestRun(original,dir,{
    compile:(p,out,after)=>buildModule(p,out,tcc,after),module:true,tcc,decisions
  });
}

// One request per line. The driver persists. The game starts clean on each
// request, including after a failed compile, bad plan or failed assertion.
export async function session(source,base,tcc=false,configuration,elapsedLimit) {
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
  for await (const line of lines) {
    let id,dir;
    const started=performance.now();
    try {
      let req;
      try { req=JSON.parse(line); } catch { check(false,'Expected a JSON request','USAGE'); }
      check(req && typeof req==='object' && !Array.isArray(req) && Object.keys(req).every(k=>['id','cases','jobs','retest','decisions'].includes(k)) &&
        (req.id===undefined || typeof req.id==='string' || Number.isSafeInteger(req.id)),
        'Expected an object with an optional string or integer id','USAGE');
      id=req.id;
      check(req.decisions===undefined || (typeof req.decisions==='boolean' && req.retest!==undefined),
        'decisions requires a retest and a boolean value','USAGE');
      let data;
      if (req.retest!==undefined) {
        check(typeof req.retest==='string' && req.retest.trim() && req.cases===undefined,
          'Use retest with a recording directory and no cases','USAGE');
        const recorded=resolve(req.retest), target=loadPlan(source);
        const batch=existsSync(join(recorded,'batch.json'));
        check(batch || req.jobs===undefined,'jobs requires a batch','USAGE');
        dir=mkdtempSync(join(base,'run-'));
        data=batch ? await verifyBatch(recorded,dir,req.jobs===undefined?1:req.jobs,{retest:true,module:true,tcc,target,decisions:req.decisions})
          : await retestModule(openRun(recorded),dir,tcc,target,req.decisions);
      } else {
        check(req.jobs===undefined || req.cases!==undefined,'jobs requires cases','USAGE');
        const batch=req.cases===undefined ? null : scenarios(source,req.cases,req.jobs);
        const p=batch?.plans[0] ?? loadPlan(source);
        dir=mkdtempSync(join(base,'run-'));
        data=await dev(p,dir,batch,tcc);
      }
      console.log(JSON.stringify(checkElapsed({configuration,...data,version,command:'dev',id,ok:true,totalMs:performance.now()-started},elapsedLimit,started)));
    } catch(e) {
      console.log(JSON.stringify(checkElapsed({configuration,...cliFailure(e,{command:'dev',id,dir})},elapsedLimit,started)));
    }
  }
}
