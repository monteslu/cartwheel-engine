// Compare the clean, interleaved runs produced by tools/perf-frame.mjs.
// Never pool different scenes, hosts or backends into one score.
import { isDeepStrictEqual } from 'node:util';
import { row as perfRow, stateKeys, validState, targets, display, mismatch, renderIssue } from './perf-report.mjs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { decodeImage } from './png.mjs';
import { auditPlan } from './visual.mjs';
import { assetOwners } from './asset-owners.mjs';
import { check, read } from './playtest.mjs';

const metrics=['wall','p95','p99','gpu_ms','sim','update','render','present','draws','tris'];
export const stallLimits=['maxRunP95Ms','maxRunP99Ms','peakFrameMs','maxConsecutiveOverBudget','maxMissesPerFrame',
  'maxExcessMs','maxFrameSwingMs','maxBrowserGapMs','maxFrameRegressionMs'];
function validCalls(r) {
  return Array.isArray(r.hostCalls) && r.hostCalls.length===r.intervals.length &&
    r.hostCalls.every((v,i)=>Number.isFinite(v) && v>=0 && v<=r.intervals[i]);
}

// The browser measures host intervals, the engine measures its own clock.
// Match the frame number, without treating the two durations as interchangeable.
function explainPeak(r,frame,wall,details) {
  const d=r.perf.detail;
  const valid=value=>Number.isFinite(value) && value>=0;
  const requireDetail=(ok,field)=>check(ok,'Invalid peak frame evidence','INCOMPLETE_REPORT',{...details,frame,field});
  requireDetail(d?.work?.rendered===true && d.work.frame===frame && Number.isSafeInteger(d.work.tick) &&
    d.work.tick>=0 && valid(d.frame_ms) && (r.host!=='native' || d.frame_ms===wall),'frame');
  let host;
  if(r.host==='chromium' && r.hostCalls!==undefined) {
    requireDetail(validCalls(r),'hostCalls');
    const callMs=r.hostCalls[frame-r.first];
    host={callMs,betweenCallsMs:wall-callMs};
  }
  const advice={
    input:'Inspect event dispatch and input processing.',
    sim:'Check fixed steps, physics and gameplay decisions at this tick.',
    update:'Inspect variable-step updates and animation work.',
    render:'Check visibility, draw submissions and shader builds in the frame trace.',
    present:'Check presentation waits, frame pacing and GPU timestamps.',
    audio:'Check mixing and audio delivery.',
    unmeasured:'Inspect scheduling and work between the last phase and the next frame start.'
  };
  let phase='unmeasured',largest=0,total=0;
  for(const key of ['input','sim','update','render','present','audio']) {
    const item=d.phases?.[key];
    requireDetail(valid(item?.ms) && (item.main_thread_ms===undefined || valid(item.main_thread_ms)),key);
    total+=item.ms;
    if(item.ms>largest) { largest=item.ms; phase=key; }
  }
  requireDetail(total<=d.frame_ms+Math.max(.00001,d.frame_ms*1e-6),'phases');
  const unmeasuredMs=Math.max(0,d.frame_ms-total);
  if(unmeasuredMs>largest) phase='unmeasured';
  // Host and engine clocks can overlap. Never add the two breakdowns.
  const suggestion=host && host.betweenCallsMs>host.callMs ?
    'Most host time elapsed between game calls. Check browser scheduling and frame pacing.' : advice[phase];
  const assets=assetOwners(d,d.work.asset_bytes,d.work.texture_bytes,d.work.geometry_bytes,{...details,frame});
  return {engineMs:d.frame_ms,phases:d.phases,unmeasuredMs,work:d.work,assets,phase,host,suggestion};
}

// Ordered samples expose isolated stalls and their duration. Rebuild the
// original summary before trusting either the order or the frame labels.
function frameStalls(series,records,limits,violations) {
  const budgetMs=limits.wall??16.7;
  const runs=series.map(row=>records.get(row));
  const detailed=runs.some(r=>r.perf.detail!==undefined);
  if(!detailed && !runs.some(r=>r.intervals!==undefined) && !stallLimits.some(k=>k in limits)) return;
  let peak=null,longest=null,over=0;
  const worstRun={};
  for(const [i,r] of runs.entries()) {
    const ms=r.intervals, run=i+1;
    const details={app:r.app,host:r.host,gpu:r.gpu,build:r.build,run};
    check(Array.isArray(ms) && ms.length===r.perf.frames && ms.length<=2048 &&
      ms.every(v=>Number.isFinite(v) && v>=0) && r.first===r.end-ms.length && r.last===r.end-1,
      'Collect ordered frame intervals with perf-frame','INCOMPLETE_REPORT',details);
    const sorted=ms.slice().sort((a,b)=>a-b);
    const at=q=>sorted[Math.floor(q*ms.length)];
    const measured=r.host==='native'?r.perf.frame:r.wall;
    const computed={avg:ms.reduce((sum,v)=>sum+v,0)/ms.length,p50:at(.5),p95:at(.95),p99:at(.99),max:sorted.at(-1)};
    for(const [field,value] of Object.entries(computed)) {
      const tolerance=r.host==='native'?.000051+value*1e-8:.005001;
      check(Number.isFinite(measured[field]) && Math.abs(measured[field]-value)<=tolerance,
        'Frame intervals disagree with timing summary','INCOMPLETE_REPORT',{...details,field});
    }
    // Use the original intervals, before display rounding or cross-run aggregation.
    for(const key of ['p95','p99']) {
      const value=computed[key];
      if(!worstRun[key] || value>worstRun[key].ms)
        worstRun[key]={run,frame:r.first+ms.indexOf(value),ms:value};
    }
    const worst=ms.indexOf(computed.max);
    const explanation=detailed?explainPeak(r,r.first+worst,computed.max,details):undefined;
    let consecutive=0;
    for(const [index,value] of ms.entries()) {
      const frame=r.first+index;
      if(index===worst && (!peak || value>peak.ms)) peak={run,frame,ms:value,...(detailed?{explanation}:{})};
      if(value<=budgetMs) { consecutive=0; continue; }
      over++;
      consecutive++;
      if(!longest || consecutive>longest.count)
        longest={run,first:frame-consecutive+1,last:frame,count:consecutive};
    }
  }
  for(const [metric,key] of [['p95','maxRunP95Ms'],['p99','maxRunP99Ms']]) {
    const {run,frame,ms:value}=worstRun[metric];
    if(value>limits[key]) violations.push({key,value,limit:limits[key],run,frame});
  }
  if(peak.ms>limits.peakFrameMs)
    violations.push({key:'peakFrameMs',value:peak.ms,limit:limits.peakFrameMs,run:peak.run,frame:peak.frame});
  if((longest?.count??0)>limits.maxConsecutiveOverBudget)
    violations.push({key:'maxConsecutiveOverBudget',value:longest.count,limit:limits.maxConsecutiveOverBudget,...longest});
  return {budgetMs,over,peak,longest,worstRun};
}

// Compare only validated, aligned windows. Pair the nth candidate run with
// the nth reference run before taking a median at each simulation frame.
function pacing(series,base,records,{stalls,violations},limits) {
  if(!stalls) return;
  const runs=series.map(row=>records.get(row)), refs=base.map(row=>records.get(row));
  const {first,host,build}=runs[0], {budgetMs}=stalls;
  const gaps=host==='chromium' && ('maxBrowserGapMs' in limits || runs.some(r=>r.hostCalls!==undefined));
  const misses=[],regressions=[];
  let swing,excess,gap;
  for(const [i,r] of runs.entries()) {
    const run=i+1;
    if(gaps) check(validCalls(r),'Collect browser call durations with perf-frame','INCOMPLETE_REPORT',{build,run});
    let total=0;
    for(const [j,ms] of r.intervals.entries()) {
      const frame=first+j, previous=r.intervals[j-1];
      total+=Math.max(0,ms-budgetMs);
      if(j && (!swing || Math.abs(ms-previous)>swing.ms))
        swing={run,frame,previous,current:ms,ms:Math.abs(ms-previous)};
      if(gaps && (!gap || ms-r.hostCalls[j]>gap.ms))
        gap={run,frame,callMs:r.hostCalls[j],intervalMs:ms,ms:ms-r.hostCalls[j]};
    }
    if(!excess || total>excess.ms) excess={run,ms:total};
  }
  const paired=refs.every(r=>Array.isArray(r.intervals));
  for(const j of runs[0].intervals.keys()) {
    const frame=first+j;
    const count=runs.filter(r=>r.intervals[j]>budgetMs).length;
    if(count) misses.push({frame,count});
    if(paired && build!==refs[0].build) {
      const deltas=runs.map((r,i)=>r.intervals[j]-refs[i].intervals[j]);
      const ms=median(deltas);
      if(ms>0) regressions.push({frame,ms,slowerRuns:deltas.filter(v=>v>0).length});
    }
  }
  misses.sort((a,b)=>b.count-a.count);
  regressions.sort((a,b)=>b.ms-a.ms);
  function budget(key,value,evidence) {
    if(value>limits[key]) violations.push({key,value,limit:limits[key],...evidence});
  }
  budget('maxMissesPerFrame',misses[0]?.count??0,misses[0]);
  budget('maxExcessMs',excess.ms,excess);
  budget('maxFrameSwingMs',swing?.ms??0,swing);
  budget('maxBrowserGapMs',gap?.ms??0,gap);
  budget('maxFrameRegressionMs',regressions[0]?.ms??0,regressions[0]);
  return {misses:misses.slice(0,5),excess,swing,gap,regressions:paired?regressions.slice(0,5):undefined};
}

export const memoryLimits=['peakTargetBytes','peakAssetBytes'];
function memoryPeak(series,records,limits,violations,assets) {
  const key=assets?'peakAssetBytes':'peakTargetBytes';
  const runs=series.map(row=>records.get(row));
  const present=r=>assets?r.perf.asset_peak!==undefined:r.perf.rendered_frames!==undefined;
  if(!runs.some(present) && !(key in limits)) return;
  let worst;
  for(const [i,r] of runs.entries()) {
    const {rendered_frames,first,last,frames}=r.perf;
    const peak=assets?r.perf.asset_peak:r.perf.target_peak;
    const bytes=v=>Number.isSafeInteger(v) && v>=0;
    check(rendered_frames===frames && first===r.first && last===r.last &&
      bytes(peak?.bytes) && Number.isSafeInteger(peak.frame) && peak.frame>=first && peak.frame<=last &&
      (!assets || (bytes(peak.textures) && bytes(peak.geometry) && peak.textures+peak.geometry===peak.bytes)),
      'Missing or mismatched '+(assets?'asset':'render target')+' measurements',
      'INCOMPLETE_REPORT',{app:r.app,host:r.host,gpu:r.gpu,build:r.build,run:i+1,first,last,rendered_frames});
    const owners=assets && assetOwners(peak,peak.bytes,peak.textures,peak.geometry,
      {app:r.app,host:r.host,gpu:r.gpu,build:r.build,run:i+1,frame:peak.frame});
    if(!worst || peak.bytes>worst.bytes) worst={run:i+1,frame:peak.frame,bytes:peak.bytes,
      ...(assets?{textures:peak.textures,geometry:peak.geometry,...owners}:{})};
  }
  if(worst.bytes>limits[key]) {
    violations.push({key,value:worst.bytes,limit:limits[key],run:worst.run,frame:worst.frame});
    if(assets && worst.largest) worst.bytesOver=worst.bytes-limits[key];
  }
  return worst;
}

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

function prepareVisual(file,groups,builds,against,recorded,stateFields,ends,displays,baseline) {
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
          if(baseline && build===against) {
            // Output size and preset vary across targets. Tick and explicit
            // gameplay channels must still identify the same workload.
            const fields=stateFields.filter(k=>k==='cw.tick'||!stateKeys.includes(k));
            baseline[JSON.stringify([entry.app,entry.host,entry.gpu,frame])]=Object.fromEntries(fields.map(k=>[k,state[k]]));
          }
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
      const image=decodeImage(bytes,path);
      const view=displays.get(key)?.view;
      check(!view || (image.w===view[2] && image.h===view[3]),
        'Screenshot size differs from timing run','INCOMPLETE_VISUAL',{key,frame,path});
      return image;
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

export function optimize(file,against,limitsFile,visualFile,gain,targetName,matrix=false) {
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
    Object.entries(limits).every(([k,v])=>(metrics.includes(k) || stallLimits.includes(k) || memoryLimits.includes(k)) &&
      (!['maxConsecutiveOverBudget','maxMissesPerFrame',...memoryLimits].includes(k) || Number.isSafeInteger(v)) && Number.isFinite(v) && v>=0),'Invalid performance limits');
  if(target) {
    for(const metric of ['wall','p95']) limits[metric]=Math.min(target.ms,limits[metric]??Infinity);
    check(!visualFile||report.stateFields,'Target comparisons require measured screenshot states','INCOMPLETE_VISUAL');
  }
  check(!('maxBrowserGapMs' in limits) || report.rows.some(r=>r?.host==='chromium'),
    'Browser gap budget requires Chromium measurements','INCOMPLETE_REPORT');
  const ends=verifyRows(report,target,displays);
  const binaries=new Map();
  if(matrix) for(const run of report.results) if(run.mode==='clean') {
    const key=JSON.stringify([run.app,run.host,run.build]);
    check(typeof run.binarySha256==='string' && /^[0-9a-f]{64}$/.test(run.binarySha256),
      'Collect matrix reports with perf-frame --target to record binary hashes','INCOMPLETE_REPORT',{key});
    check(!binaries.has(key) || binaries.get(key)===run.binarySha256,
      'Build changed between measurements','BINARY_CHANGED',{key});
    binaries.set(key,run.binarySha256);
  }
  const records=new Map(report.results.filter(r=>r.mode==='clean').map((r,i)=>[report.rows[i],r]));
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
  const baseline=matrix && visualFile ? {} : undefined;
  const visual=visualFile && prepareVisual(visualFile,groups,builds,against,report.visual,report.stateFields,ends,displays,baseline);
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
      const stalls=frameStalls(series,records,limits,violations);
      return {build,stats,stalls,targetPeak:memoryPeak(series,records,limits,violations,false),
        assetPeak:memoryPeak(series,records,limits,violations,true),violations,visual:quality};
    });
    for(const [i,m] of measurements.entries()) m.pacing=pacing(perBuild[i],base,records,m,limits);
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
  const summary={against,target,baseline,binaries:matrix?Object.fromEntries(binaries):undefined,window:report.window,limits,minGain,stateFields:report.stateFields,cases};
  check(cases.every(c=>c.selected),'No eligible build in one or more cases',visual?'OPTIMIZATION_FAILED':'PERFORMANCE_BUDGET',summary);
  return summary;
}

// Count verified build/case combinations, not raw rows or filenames.
// Each measurement has already checked its complete series of repetitions.
export const matrixEvidence=['intervals','peakDetail','targetMemory','assetMemory','visual'];
function evidenceFor({target,cases},required) {
  const counts=Object.fromEntries(matrixEvidence.map(k=>[k,0]));
  let total=0,firstMissing;
  for(const {app,host,gpu,measurements} of cases) for(const m of measurements) {
    total++;
    const present={intervals:m.stalls,peakDetail:m.stalls?.peak.explanation,
      targetMemory:m.targetPeak,assetMemory:m.assetPeak,visual:m.visual?.shots.length};
    for(const key of matrixEvidence) if(present[key]) counts[key]++;
    if(!firstMissing) {
      const missing=required.filter(key=>!present[key]);
      if(missing.length) firstMissing={app,host,gpu,build:m.build,missing};
    }
  }
  return {target:target.name,total,counts,firstMissing};
}

// Compare the same workloads on every device. A fast run on a desktop
// must never cancel out a missed budget on an integrated GPU.
export function optimizeMatrix(file,against,gain) {
  const plan=read(file), seen=new Set(), reports=[];
  const path=value=>value===undefined?undefined:resolve(dirname(file),value);
  check(object(plan) && plan.version===1 && Object.keys(plan).every(k=>['version','targets','requiredEvidence'].includes(k)) &&
    Array.isArray(plan.targets) && plan.targets.length>=2,'Expected version 1 and at least two hardware targets');
  const required=plan.requiredEvidence===undefined?[]:plan.requiredEvidence;
  check(Array.isArray(required) && required.length===new Set(required).size &&
    required.every(k=>matrixEvidence.includes(k)),'Expected distinct evidence names','INVALID_PLAN',
    {available:matrixEvidence});
  for(const entry of plan.targets) {
    check(object(entry) && Object.entries(entry).every(([k,v])=>
      ['target','report','limits','visual'].includes(k) && typeof v==='string' && v.trim()) &&
      entry.report && Object.hasOwn(targets,entry.target) && !seen.has(entry.target),
      'Expected distinct hardware targets with a report and optional limits and visual files');
    seen.add(entry.target);
    try {
      reports.push(optimize(path(entry.report),against,path(entry.limits),path(entry.visual),gain,entry.target,true));
    } catch(error) {
      // Still show the other machines when every build failed on this one.
      if(['PERFORMANCE_BUDGET','OPTIMIZATION_FAILED'].includes(error.code)) reports.push(error.details);
      else {
        error.details={...error.details,matrixTarget:entry.target};
        throw error;
      }
    }
  }
  const evidence=reports.map(report=>evidenceFor(report,required));
  const incomplete=evidence.find(row=>row.firstMissing);
  if(incomplete) check(false,'Collect the required measurements on every target','INCOMPLETE_REPORT',
    {matrixTarget:incomplete.target,first:incomplete.firstMissing,evidence,requiredEvidence:required});
  const [first]=reports;
  const builds=first.cases[0].measurements.map(m=>m.build);
  const coverage=report=>new Map(report.cases.map(c=>[caseKey(c),{
    first:c.first,last:c.last,runs:c.runs,builds:c.measurements.map(m=>m.build),
    frames:c.measurements[0].visual?.shots.map(s=>s.frame).sort((a,b)=>a-b)
  }]));
  const expected=coverage(first);
  for(const report of reports.slice(1)) {
    check(isDeepStrictEqual(coverage(report),expected) && isDeepStrictEqual(report.stateFields,first.stateFields),
      'Match cases, windows, repetitions, build order and visual coverage on every device',
      'INCOMPLETE_REPORT',{matrixTarget:report.target.name});
    if(first.baseline) for(const [key,state] of Object.entries(first.baseline)) {
      const observed=report.baseline[key];
      for(const [field,expected] of Object.entries(state)) check(isDeepStrictEqual(expected,observed?.[field]),
        'Reference gameplay state differs across devices','INCOMPLETE_VISUAL',
        {matrixTarget:report.target.name,caseFrame:JSON.parse(key),field,expected,observed:observed?.[field]});
    }
    for(const [key,hash] of Object.entries(first.binaries))
      check(report.binaries[key]===hash,'Devices measured different builds','BINARY_CHANGED',
        {matrixTarget:report.target.name,key,expected:hash,observed:report.binaries[key]});
  }
  const candidates=builds.map(build=>{
    let worst;
    const violations=[];
    for(const {target,cases} of reports) for(const c of cases) {
      const measured=c.measurements.find(m=>m.build===build);
      const location={target:target.name,app:c.app,host:c.host,gpu:c.gpu};
      const p95=measured.stats.p95.median, ratio=p95/target.ms;
      if(!worst || ratio>worst.ratio) worst={...location,p95,ratio};
      for(const violation of measured.violations) violations.push({...location,...violation});
    }
    return {build,worst,violations};
  });
  const eligible=candidates.filter(c=>!c.violations.length);
  eligible.sort((a,b)=>a.worst.ratio-b.worst.ratio || Number(b.build===against)-Number(a.build===against));
  const selected=eligible[0]?.build??null;
  const summary={against,selected,candidates,evidence,requiredEvidence:required,reports};
  check(selected,'No single build meets every hardware target','PERFORMANCE_BUDGET',
    {...summary,violations:candidates.flatMap(c=>c.violations.map(v=>({build:c.build,...v})))});
  return summary;
}
