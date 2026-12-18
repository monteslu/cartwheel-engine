// Check a local, portable trial bundle without executing submitted code.
import { isDeepStrictEqual } from 'node:util';
import { gradeJump, gradeRace, maxCaptureBytes, raceCapture } from './agent-controls.mjs';
import { pickupResults } from './agent-oracle.mjs';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export function inside(root, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path)) throw Error('Expected relative evidence path');
  const file = realpathSync(resolve(root, path));
  const rel = relative(root, file);
  if (!rel || rel === '..' || rel.startsWith('..'+sep) || isAbsolute(rel)) throw Error('Outside evidence directory');
  return file;
}

// Acceptance requires every positive and negative control, even if a
// submitted summary claims success. Never launch games while scoring.
export function passingReport(report,engines) {
  const {task,results:r,errors}=report;
  engines ??= task==='jump' ? ['godot','cartwheel','three','bevy'] : task==='race' ? ['godot','cartwheel','three'] : ['godot','cartwheel'];
  if(report.version!==1 || !engines.includes(report.engine) || report.ok!==true || !Array.isArray(r) || !r.length ||
     r.some(row=>!row || typeof row.name!=='string' || typeof row.sha256!=='string' || !/^[a-f0-9]{64}$/.test(row.sha256)) ||
     (task!=='repair' && (!Array.isArray(errors) || errors.length))) return false;
  const names=expected=>isDeepStrictEqual(r.map(row=>row.name),expected);
  if(task==='repair') return errors===undefined && ['starter','fixed'].includes(report.mode) && isDeepStrictEqual(r,pickupResults(report));
  if(task==='pickups') {
    const {seeds,input}=report;
    if(report.mode!==undefined || r.length!==6 || !Array.isArray(seeds) || seeds.length!==2 || seeds[0]===seeds[1] ||
       !seeds.every(n=>Number.isInteger(n) && n>=0 && n<=0xffffffff) ||
       !Array.isArray(input) || !input.length || input.length>600 ||
       input.some((e,i)=>!Number.isInteger(e?.frame) || e.frame<1 || e.frame>600 || (i && e.frame<=input[i-1].frame) ||
         !Array.isArray(e.buttons) || e.buttons.length>2 || new Set(e.buttons).size!==e.buttons.length ||
         e.buttons.some(b=>!['left','right'].includes(b)))) return false;
    return r[0].pickup!==r[1].pickup && r.slice(0,2).every(({pickup})=>
      Number.isInteger(pickup) && pickup>=16 && pickup<=624 && Math.abs(pickup-64)>24) &&
      (r[0].collected===null)!==(r[1].collected===null) && isDeepStrictEqual(r,pickupResults(report));
  }
  if(task==='jump') {
    const {takeoff,second,blocked,landing}=report, goal=r[0].goal;
    if(![takeoff,second,blocked,landing,goal].every(Number.isSafeInteger) ||
       !(2<=takeoff && takeoff+2<=second && second+2<=blocked && blocked<landing && landing<goal && goal<=3600)) return false;
    const retry=[second+2,second+3].filter(t=>t<landing).map(t=>'retry-'+t);
    return names(['route','repeat','without-third','without-first','without-second',...retry,'reset']) &&
      r.slice(1,3).every(row=>row.sha256===r[0].sha256 && row.goal===goal);
  }
  if(task==='race') {
    const ids=Array.from({length:8},(_,i)=>i);
    if(!names(['headless','rendered','grid','racing',...ids.map(i=>'hold-'+i)]) ||
       new Set(r.map(row=>row.sha256)).size!==11 || r[0].sha256!==r[1].sha256 || !isDeepStrictEqual(r[0].ticks,r[1].ticks)) return false;
    return r.every(({ticks,order},index)=>{
      if(!Array.isArray(ticks) || ticks.length!==8 || !ticks.every((t,i)=>
        index===2 || index===3 || i===index-4 ? t===0 : Number.isInteger(t) && t>=6 && t<=3600)) return false;
      return isDeepStrictEqual(order,ids.filter(i=>ticks[i]).sort((a,b)=>ticks[a]-ticks[b] || a-b));
    });
  }
  return false;
}

// Only derive filenames after validating the complete, ordered control list.
// The filenames in a submitted report never choose arbitrary files to read.
export function observationNames(report,engines) {
  if (!report.ok || !['jump','race'].includes(report.task)) return [];
  if (!passingReport(report,engines)) throw Error('Incompatible grader report');
  const files=[];
  for (const {name} of report.results) {
    files.push(name+'.json',name+'.trace.json');
    if (report.task==='race') {
      if (name!=='grid' && name!=='racing') files.push(name+'.check.json');
      if (['grid','racing','rendered'].includes(name)) files.push(name+'.png');
    }
  }
  return files;
}

function auditControls(report,observations) {
  const {spec,task}=report;
  if (!spec || (task==='jump' && ['takeoff','second','blocked','landing'].some(k=>spec[k]!==report[k])))
    throw Error('Missing or inconsistent '+task+' specification');
  const grade=task==='jump'?gradeJump:gradeRace;
  const {results,errors}=grade(spec,{
    replay(name,plan) {
      // The machine-specific project directory is never resolved or run.
      const {project,...observed}=observations.get(name+'.json');
      if (typeof project!=='string' || !project || !isDeepStrictEqual(observed,plan))
        throw Error('Control plan mismatch '+name);
      return observations.get(name+'.trace.json');
    },
    checkDriver:name=>observations.get(name+'.check.json'),
    capture:name=>raceCapture(observations.get(name+'.png'),name+'.png')
  });
  if (errors.length || !isDeepStrictEqual(results,report.results))
    throw Error('Invalid '+task+' observations: '+JSON.stringify(errors[0]??'trace result mismatch'));
}

export async function evidenceFile(dir,name,json=true) {
  const file = inside(dir, name);
  const stat = statSync(file);
  if (!stat.isFile() || !stat.size || (json && stat.size > 16*1024*1024))
    throw Error('Invalid evidence file '+file);
  const image = name.endsWith('.png');
  if (image && stat.size>maxCaptureBytes) throw Error('Oversized capture '+file);
  const digest = createHash('sha256');
  const bytes = json || image ? readFileSync(file) : null;
  if (bytes) digest.update(bytes);
  else for await (const chunk of createReadStream(file)) digest.update(chunk);
  return {file,digest:digest.digest('hex'),value:json?JSON.parse(bytes):bytes??undefined};
}

// The single-report check is useful before a session has usage records.
// A sealed suite also pins each input, trace, image and checker output.
export async function auditReport(dir,report,hashes,{engine,record}={}) {
  const engines=engine===undefined?undefined:[engine];
  if (!passingReport(report,engines)) throw Error('Incompatible grader report in '+dir);
  const observations=new Map();
  const traces=new Map(report.results.map(r=>[r.name+'.trace.json',r.sha256]));
  for (const name of observationNames(report,engines)) {
    const {digest,value}=await evidenceFile(dir,name,name.endsWith('.json'));
    if (hashes && hashes[name]!==digest) throw Error('Evidence checksum mismatch '+name+' in '+dir);
    if (traces.has(name) && traces.get(name)!==digest) throw Error('Trace checksum mismatch '+name+' in '+dir);
    record?.(name,digest);
    observations.set(name,value);
  }
  if (observations.size) auditControls(report,observations);
  return {ok:true,task:report.task,engine:report.engine,controls:report.results.length};
}

export async function verifyEvidence(receipts, rows) {
  const root = realpathSync(dirname(receipts));
  const sessions = new Set();
  for (const a of rows) {
    const dir = inside(root, a.evidence);
    const hashes = a.sha256;
    if (!hashes || typeof hashes !== 'object') throw Error('Missing evidence hashes');
    async function artifact(name, json = true) {
      const {file,digest,value}=await evidenceFile(dir,name,json);
      if (digest!==hashes[name]) throw Error('Evidence checksum mismatch '+file);
      return value;
    }
    if (Object.hasOwn(hashes,'checks.json') && !isDeepStrictEqual(await artifact('checks.json'),a.checks))
      throw Error('Grading mismatch in '+dir);
    const usage = await artifact('usage.json');
    for (const k of ['engine','revision','model','task','trial','machine','protocol','promptHash',
                     'limitMs','elapsedMs','inputTokens','cachedInputTokens','outputTokens',
                     'tools','interventions','costUSD'])
      if (usage[k] !== a[k]) throw Error('Usage mismatch '+k+' in '+dir);
    if (typeof usage.session !== 'string' || !usage.session.trim() || sessions.has(usage.session))
      throw Error('Missing or reused session in '+dir);
    sessions.add(usage.session);
    if (!a.accepted && !Object.hasOwn(hashes,'report.json')) {
      // Timeouts and failed builds still count. Preserve the failure log.
      await artifact('failure.log', false);
      continue;
    }
    const report = await artifact('report.json');
    if (report.version !== 1 || report.task !== a.task || report.engine !== a.engine ||
        typeof report.ok !== 'boolean' || (report.ok && !passingReport(report)) || (a.accepted && !report.ok) ||
        !Array.isArray(report.results) || !report.results.length ||
        (a.task === 'repair' && report.mode !== 'fixed'))
      throw Error('Incompatible grader report in '+dir);
    if (report.ok) await auditReport(dir,report,hashes);
    await artifact('build', false);
    if (a.accepted && a.task === 'repair') {
      const starter = await artifact('starter.json');
      if (starter.version !== 1 || starter.engine !== a.engine || starter.task !== a.task ||
          starter.mode !== 'starter' || !passingReport(starter))
        throw Error('Missing original bug reproduction in '+dir);
    }
  }
  return {verifiedAttempts: sessions.size};
}
