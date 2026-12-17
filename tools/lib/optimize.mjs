// Compare the clean, interleaved runs produced by tools/perf-frame.mjs.
// Never pool different scenes, hosts or backends into one score.
import { isDeepStrictEqual } from 'node:util';
import { row as perfRow, stateKeys, validState, targets, display, mismatch, renderIssue } from './perf-report.mjs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { decodeImage } from './png.mjs';
import { auditPlan } from './visual.mjs';
import { check, read } from './playtest.mjs';

const metrics=['wall','p95','p99','gpu_ms','sim','update','render','present','draws','tris'];
function median(values) {
  const v=values.slice().sort((a,b)=>a-b);
  return (v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2;
}
const round=x=>Math.round(x*10000)/10000;
const caseKey=({app,host,gpu})=>JSON.stringify([app,host,gpu]);
const object=v=>v && typeof v==='object' && !Array.isArray(v);
function verifyRows(report,target,displays) {
  const clean=report.results.filter(r=>r.mode==='clean'),ends=new Map();
  for(const [i,r] of clean.entries()) {
    const saved=report.rows[i];
    const requireRun=(ok,field)=>check(ok,'Performance row disagrees with clean run','INCOMPLETE_REPORT',{row:i,field});
    requireRun(object(saved) && typeof r.app==='string' && ['native','chromium'].includes(r.host),'labels');
    const expected=perfRow(r);
    for(const [key,value] of Object.entries(expected)) requireRun((saved[key]??null)===(value??null),key);
    const key=caseKey(saved);
    if(target) {
      const field=mismatch(target,r.gpu,r.display);
      check(!field,'Timing run does not match the hardware target','TARGET_MISMATCH',
        {row:i,target,field,observed:r.display??null});
      check(!displays.has(key)||isDeepStrictEqual(displays.get(key),r.display),
        'Display changed between runs','TARGET_MISMATCH',{row:i,target,field:'display',observed:r.display});
      displays.set(key,r.display);
    }
    if(r.display!==undefined) {
      requireRun(!renderIssue(r.gpu,r.display),'display');
      if(r.host==='chromium') requireRun(r.display.renderer===(r.gpu==='webgpu'?r.adapter?.description:r.renderer),'renderer');
    }
    requireRun(Number.isSafeInteger(r.end) && r.end>report.window && (!ends.has(key) || ends.get(key)===r.end),'end');
    ends.set(key,r.end);
    requireRun(r.perf?.frames===report.window,'frames');
    if(r.host==='chromium') requireRun(r.frames===report.window,'frames');
    if(r.host==='chromium' || r.first!==undefined || r.last!==undefined)
      requireRun(r.first===r.end-report.window && r.last===r.end-1,'window');
  }
  return ends;
}

function prepareVisual(file,groups,builds,against,recorded,stateFields,ends,displays) {
  const plan=read(file), base=dirname(file), cases=new Map(), hashes=new Map();
  check(plan?.version===1 && Array.isArray(plan.cases) && plan.cases.length===groups.size,
    'Provide visual evidence for each performance case','INCOMPLETE_VISUAL');
  const id=(key,build,frame)=>JSON.stringify([key,build,frame]);
  const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
  if(stateFields!==undefined) check(Array.isArray(recorded) && Array.isArray(stateFields) &&
    stateFields.every(k=>typeof k==='string' && k.length) && stateKeys.every(k=>stateFields.includes(k)),
    'Invalid state fields','INCOMPLETE_VISUAL');
  if (recorded!==undefined) {
    check(Array.isArray(recorded) && recorded.length,'Invalid visual record','INCOMPLETE_VISUAL');
    for(const shot of recorded) {
      const key=shot && id(caseKey(shot),shot.build,shot.frame);
      check(key && !hashes.has(key) && digest(shot.sha256) &&
        (stateFields ? digest(shot.stateSha256) : shot.stateSha256===undefined),'Invalid or duplicate screenshot hash','INCOMPLETE_VISUAL');
      hashes.set(key,shot);
    }
  }
  let count=0;
  for(const entry of plan.cases) {
    const key=object(entry) && caseKey(entry);
    check(groups.has(key) && !cases.has(key) && Array.isArray(entry.frames) && entry.frames.length,
      'Unknown, duplicate or empty visual case','INCOMPLETE_VISUAL',{key});
    const evidence=new Map(),states=new Map();
    if(stateFields) for(const frame of [ends.get(key)-1,ends.get(key)])
      check(entry.frames.some(f=>f?.frame===frame),'Missing final comparison frame','INCOMPLETE_VISUAL',{key,frame});
    for(const pair of entry.frames) {
      const {frame,shots}=pair??{};
      check(Number.isSafeInteger(frame) && !evidence.has(frame) && object(shots) &&
        Object.keys(shots).length===builds.length && builds.every(b=>Object.hasOwn(shots,b) &&
          typeof shots[b]==='string' && shots[b].length),'Provide a screenshot for every build at each frame',
        'INCOMPLETE_VISUAL',{key,frame});
      const paths=new Map();
      for(const build of builds) {
        const path=resolve(base,shots[build]), hash=hashes.get(id(key,build,frame));
        check(!paths.has(path) && (!recorded || hash),'Missing or reused screenshot','INCOMPLETE_VISUAL',{key,build,frame});
        if(stateFields) {
          const details={key,frame,build,path:path+'.json'};
          let bytes;
          try { bytes=readFileSync(details.path); }
          catch { check(false,'Missing screenshot state','INCOMPLETE_VISUAL',details); }
          check(createHash('sha256').update(bytes).digest('hex')===hash.stateSha256,
            'Screenshot state changed','ARTIFACT_CHANGED',details);
          let state;
          try { state=JSON.parse(bytes); }
          catch { check(false,'Unreadable screenshot state','INCOMPLETE_VISUAL',details); }
          check(frame>0 && frame<=ends.get(key) && validState(state,entry.gpu,frame,stateFields),
            'Invalid screenshot state','INCOMPLETE_VISUAL',details);
          if(displays.has(key)) check(isDeepStrictEqual(display(hash.renderer,state),displays.get(key)),
            'Screenshot display differs from timing run','INCOMPLETE_VISUAL',details);
          states.set(id(key,build,frame),state);
        }
        paths.set(path,{build,frame,path:shots[build],sha256:hash?.sha256,stateSha256:hash?.stateSha256});
        count++;
      }
      evidence.set(frame,paths);
    }
    function load(path,frame) {
      const shot=evidence.get(frame).get(path);
      let bytes;
      try { bytes=readFileSync(path); }
      catch { check(false,'Cannot read screenshot','INCOMPLETE_VISUAL',{key,frame,path}); }
      const sha256=createHash('sha256').update(bytes).digest('hex');
      check(!shot.sha256 || shot.sha256===sha256,'Screenshot changed','ARTIFACT_CHANGED',{key,frame,path});
      shot.sha256=sha256;
      return decodeImage(bytes,path);
    }
    cases.set(key,build=>{
      const frames=entry.frames.map(({shots,...pair})=>({...pair,actual:shots[build],reference:shots[against]}));
      let issues=[];
      try { auditPlan({...entry,version:1,frames},base,load); }
      catch(error) {
        if(error.code!=='VISUAL_REGRESSION') throw error;
        issues=error.details.issues;
      }
      if(stateFields) for(const {frame} of frames) {
        const actual=states.get(id(key,build,frame)), reference=states.get(id(key,against,frame));
        for(const field of stateFields) if(!isDeepStrictEqual(actual[field],reference[field]))
          issues.push({issue:'state mismatch',frame,field,expected:reference[field],observed:actual[field]});
      }
      const shots=frames.map(f=>evidence.get(f.frame).get(resolve(base,f.actual)));
      return {shots,issues};
    });
  }
  check(!recorded || count===hashes.size,'Incomplete screenshot coverage','INCOMPLETE_VISUAL');
  return cases;
}

export function optimize(file,against,limitsFile,visualFile,gain,targetName) {
  check(targetName===undefined||Object.hasOwn(targets,targetName),'Unknown hardware target','USAGE');
  const target=targetName===undefined?undefined:{name:targetName,...targets[targetName]};
  const displays=new Map();
  const minGain=gain===undefined?undefined:Number(gain);
  check(minGain===undefined || (minGain>0 && minGain<=100),'Expected --min-gain above 0 and at most 100','USAGE');
  const report=read(file),limits=limitsFile?read(limitsFile):{};
  check(typeof against==='string' && against.length,'Choose the reference build with --against','USAGE');
  check(Array.isArray(report?.rows) && report.rows.length && Number.isSafeInteger(report.window) && report.window>0,
    'Expected a perf-frame report with a window and rows');
  check(Array.isArray(report.results) && report.results.every(r=>r && !r.error) &&
    report.results.filter(r=>r.mode==='clean').length===report.rows.length,'Failed or missing measurements','INCOMPLETE_REPORT');
  check(limits && typeof limits==='object' && !Array.isArray(limits) &&
    Object.entries(limits).every(([k,v])=>metrics.includes(k) && Number.isFinite(v) && v>=0),'Invalid performance limits');
  if(target) {
    for(const metric of ['wall','p95']) limits[metric]=Math.min(target.ms,limits[metric]??Infinity);
    check(!visualFile||report.stateFields,'Target comparisons require measured screenshot states','INCOMPLETE_VISUAL');
  }
  const ends=verifyRows(report,target,displays);
  const groups=new Map(), builds=[];
  for (const row of report.rows) {
    check(row && ['app','host','gpu','build'].every(k=>typeof row[k]==='string' && row[k].length),'Invalid measurement labels');
    const key=caseKey(row);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
    if (!builds.includes(row.build)) builds.push(row.build);
  }
  check(builds.length>=2 && builds.includes(against),'Expected the reference build and at least one alternative');
  check((report.visual===undefined && report.stateFields===undefined) || visualFile,'This report requires --visual FILE','INCOMPLETE_VISUAL');
  const visual=visualFile && prepareVisual(visualFile,groups,builds,against,report.visual,report.stateFields,ends,displays);
  const cases=[];
  for (const rows of groups.values()) {
    const {app,host,gpu}=rows[0],runs=rows.length/builds.length;
    check(Number.isInteger(runs) && runs>=3 && rows.every((r,i)=>r.build===builds[i%builds.length]),
      'Use at least three complete interleaved runs per build','INCOMPLETE_REPORT',{app,host,gpu});
    const perBuild=builds.map(build=>rows.filter(r=>r.build===build));
    const base=perBuild[builds.indexOf(against)];
    const measurements=perBuild.map(series=>{
      const stats={},violations=[];
      for (const key of metrics) {
        const valid=r=>Number.isFinite(r[key]) && r[key]>=0;
        if (!series.every(valid) || !base.every(valid)) {
          check(!['wall','p95','p99'].includes(key) && !(key in limits),'Missing required metric','INCOMPLETE_REPORT',{app,host,gpu,key});
          continue;
        }
        const values=series.map(r=>r[key]), deltas=values.map((v,i)=>v-base[i][key]);
        const value=round(median(values));
        stats[key]={median:value,pairedDelta:round(median(deltas)),fasterRuns:deltas.filter(v=>v<0).length};
        if (value>limits[key]) violations.push({key,value,limit:limits[key]});
      }
      const build=series[0].build;
      const quality=visual?.get(caseKey(series[0]))(build);
      if(quality?.issues.length) violations.push({key:'visual',count:quality.issues.length});
      return {build,stats,violations,visual:quality};
    });
    // Only guard a switch if keeping the reference is itself feasible.
    const reference=measurements[builds.indexOf(against)];
    if(minGain!==undefined && !reference.violations.length) {
      const meets=(a,b)=>b>0 && a*100<=b*(100-minGain);
      for(const [i,m] of measurements.entries()) if(m!==reference) {
        const wins=perBuild[i].filter((r,j)=>meets(r.p95,base[j].p95)).length;
        if(wins*2<=runs || !meets(m.stats.p95.median,reference.stats.p95.median))
          m.violations.push({key:'minGain',percent:minGain,wins,required:Math.floor(runs/2)+1});
      }
    }
    const eligible=measurements.filter(m=>!m.violations.length);
    eligible.sort((a,b)=>a.stats.p95.median-b.stats.p95.median || a.stats.p99.median-b.stats.p99.median ||
      Number(b.build===against)-Number(a.build===against));
    const end=ends.get(caseKey(rows[0]));
    cases.push({app,host,gpu,display:displays.get(caseKey(rows[0])),runs,first:end-report.window,last:end-1,measurements,selected:eligible[0]?.build??null});
  }
  const summary={against,target,window:report.window,limits,minGain,stateFields:report.stateFields,cases};
  check(cases.every(c=>c.selected),'No eligible build in one or more cases',visual?'OPTIMIZATION_FAILED':'PERFORMANCE_BUDGET',summary);
  return summary;
}
