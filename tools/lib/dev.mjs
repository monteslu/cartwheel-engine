// Fast native replay. Only gameplay is linked into the module. Start a
// clean host per test to reset static data, engine objects and input state.
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, statSync, mkdtempSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { withBuildLock } from './build-lock.mjs';
import { configureProject } from './project-config.mjs';
import { compilerDiagnostics } from './compiler.mjs';
import { check, loadPlan, read, record, root } from './playtest.mjs';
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

export function moduleFiles(p) {
  const app=read(join(p.build,'apps',p.app+'.json'));
  const host=join(p.build,'cwhot'), game=app.binary+(p.project?'_dev.so':'_hot.so');
  check(!p.exe || p.exe===app.binary,'Module playback requires the project executable path','USAGE');
  const hash=createHash('sha256');
  for(const file of [host,game,app.pak].filter(Boolean)) {
    hash.update(digest(file,file===host));
  }
  return {host,game,pak:app.pak,assets:app.assets,binary:hash.digest('hex')};
}

export function runModule(p,files,env,file) {
  const input=file('input.txt');
  writeFileSync(input,nativeInput(p.input));
  Object.assign(env,{CW_INPUT:input,CW_SIMULATE:'1',CW_HOT_MANUAL:'1',CW_FRAMES:String(p.frames),
    CW_SEED:String(p.seed),CW_DEBUG_CMDS:'why recent 64',CW_DEBUG_DUMP:file('state.json'),
    SDL_AUDIODRIVER:'dummy',SDL_VIDEODRIVER:'dummy'});
  if (files.pak) env.CW_PAK=files.pak;
  if (files.assets) env.CW_ASSETS=files.assets;
  const result=spawnSync(files.host,[files.game],{env,encoding:'utf8',timeout:120000,killSignal:'SIGKILL',maxBuffer:8<<20});
  if (result.status===0) {
    const lines=result.stdout.split('\n').filter(l=>l.startsWith('{'));
    check(lines.length,'Missing decision history','TRACE_FAILED');
    writeFileSync(file('events.json'),lines.at(-1)+'\n');
  }
  return result;
}

export async function dev(p,dir) {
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
      const building=run('ninja',['-C',p.build,'cwhot',p.app+(p.project?'_dev':'_hot')]);
      // Hash the resident host while Ninja compiles gameplay. It may be
      // absent or mid-link. moduleFiles checks its identity again after
      // Ninja succeeds and reads any replacement before starting replay.
      try { digest(join(p.build,'cwhot'),true); } catch { /* speculative read only */ }
      ok=await building===0;
    }
    writeFileSync(log,output);
    check(ok,'Could not build '+p.app+' module','BUILD_FAILED',{log,diagnostics:compilerDiagnostics(output),tail:output.slice(-600)});
    const compilation={log,ms:performance.now()-start};
    const result=await record(p,dir,{module:true});
    check(!result.failure,'Gameplay assertion failed','ASSERTION_FAILED',{...result,compilation});
    return {...result,compilation};
  },console.error);
}

// One request per line. The driver persists. The game starts clean on each
// request, including after a failed compile, bad plan or failed assertion.
export async function session(source,base) {
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
  for await (const line of lines) {
    let id,dir;
    const started=performance.now();
    try {
      const req=JSON.parse(line);
      check(req && typeof req==='object' && !Array.isArray(req) && Object.keys(req).every(k=>k==='id') &&
        (req.id===undefined || typeof req.id==='string' || Number.isSafeInteger(req.id)),
        'Expected an object with an optional string or integer id','USAGE');
      id=req.id;
      const p=loadPlan(source);
      dir=mkdtempSync(join(base,'run-'));
      const data=await dev(p,dir);
      console.log(JSON.stringify({command:'dev',id,ok:true,...data,totalMs:performance.now()-started}));
    } catch(e) {
      console.log(JSON.stringify({version:1,command:'dev',id,ok:false,dir,code:e.code??'INVALID_PLAN',message:e.message,...e.details}));
    }
  }
}
