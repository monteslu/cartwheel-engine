// Evaluate rendering work in the same streaming pass as gameplay parity.
// Keep a separate digest so counters cannot change gameplay identity.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { compareCulling } from './culling.mjs';
import { compare } from '../state-trace.mjs';
import { check, read } from './playtest.mjs';

const originalMetrics=['draw_calls','triangles','visible','frustum_culled','occlusion_culled',
  'reflection_captures','grid_updates','grid_deferred','lod_peak_px'];

const lightingMetrics=['clustered_lights','lights_dropped','cluster_references','cluster_peak','cluster_dropped',
  'shadow_faces','shadow_cascades'];
const litMetrics=[...originalMetrics,...lightingMetrics];
const targetMetrics=['target_bytes','target_excess_bytes','target_trim_bytes'];
const attachments=[...litMetrics,...targetMetrics];
const assetMetrics=['texture_bytes','geometry_bytes','asset_bytes'];
export const renderMetrics=[...attachments,...assetMetrics];

const maximum=n=>Number.isFinite(n) && n>=0;
export function readBudget(file,frames,paired=false) {
  const budget=read(file);
  check(budget && typeof budget==='object' && !Array.isArray(budget) && Object.keys(budget).length,
    'Expected at least one render limit','INVALID_LIMITS');
  for (const [metric,spec] of Object.entries(budget)) {
    check(renderMetrics.includes(metric),'Expected one of '+renderMetrics.join(', '),'INVALID_LIMITS',{metric});
    if (maximum(spec)) continue;
    const from=spec?.from===undefined?1:spec.from, to=spec?.to===undefined?frames:spec.to;
    const key=paired && spec?.maxIncrease!==undefined?'maxIncrease':'max';
    check(maximum(spec?.[key]) && Object.keys(spec).every(k=>[key,'from','to'].includes(k)) &&
      Number.isSafeInteger(from) && Number.isSafeInteger(to) && from>=1 && from<=to && to<=frames,
      'Expected a nonnegative maximum or {max,from,to} within the replay. maxIncrease requires --against','INVALID_LIMITS',{metric});
  }
  return budget;
}

// Report movement in both directions. More culling or a smaller list
// of lights need interpretation, so neither sign is a failure by itself.
function difference(metric) {
  const summary={metric};
  let run;
  function observe(frame,tick,work,prior) {
    const candidate=work[metric],baseline=prior[metric],delta=candidate-baseline;
    const direction=delta>0?'increase':delta<0?'decrease':null;
    if (run && direction!==run.direction) {
      run.interval.endedAt=frame;
      run=undefined;
    }
    if (!direction) return;
    const side=summary[direction]??={frames:0,intervals:0};
    if (!run) {
      run={direction,interval:{from:frame,through:frame,frames:0,endedAt:null}};
      side.intervals++;
    }
    const {interval}=run;
    interval.frames++;
    interval.through=frame;
    side.frames++;
    if (!side.longest || interval.frames>side.longest.frames) side.longest=interval;
    if (side.peak && Math.abs(delta)<=Math.abs(side.peak.delta)) return;
    side.peak={frame,tick,baseline,candidate,delta};
    side.first??=side.peak;
  }
  return {summary,observe};
}

export async function measure(dir,image,budget,baseline,inspect=[],sampledWork) {
  const {backend,frames,peaks}=image;
  const counters=Object.entries(budget).map(([metric,spec])=>({
    metric,delta:spec.maxIncrease!==undefined,limit:spec.maxIncrease??spec.max??spec,from:spec.from??1,to:spec.to??frames,over:0,first:null,peak:null
  }));
  const hash=createHash('sha256');
  const differences=inspect.map(difference);
  const baseHash=baseline && createHash('sha256');
  // Older captures remain usable for their original counters. A new
  // limit always requires that counter in every compared frame.
  const schema=row=>assetMetrics.some(k=>Object.hasOwn(row??{},k)) ? renderMetrics :
    targetMetrics.some(k=>Object.hasOwn(row??{},k)) ? attachments :
    lightingMetrics.some(k=>Object.hasOwn(row??{},k)) ? litMetrics : originalMetrics;
  let metrics=schema({...peaks?.metrics,...budget});
  let complete=peaks?.rendered_frames===frames && peaks.last_frame===frames;
  function sample({frame,tick,work},reference) {
    if (!complete) return;
    // A partial peak table can still accompany a modern trace. A change
    // of counter schema halfway through is never a valid legacy recording.
    const observed=schema(work);
    if (observed.length>metrics.length) {
      if (frame!==1) { complete=false; return; }
      metrics=observed;
    }
    if (work?.rendered!==true || work.frame!==frame || work.tick!==tick ||
        !metrics.every(k=>maximum(work[k])) ||
        (metrics===renderMetrics && (!assetMetrics.every(k=>Number.isSafeInteger(work[k])) ||
          work.asset_bytes!==work.texture_bytes+work.geometry_bytes)) ||
        counters.some(row=>row.delta && !maximum(reference?.work?.[row.metric]))) {
      complete=false;
      return;
    }
    hash.update(JSON.stringify(work)+'\n');
    if (baseHash) {
      if(sampledWork?.has(frame)) sampledWork.set(frame,{before:reference.work,after:work});
      baseHash.update(JSON.stringify(reference.work)+'\n');
      for (const d of differences) d.observe(frame,tick,work,reference.work);
    }
    for (const row of counters) {
      const {metric,limit,from,to}=row;
      if (frame<from || frame>to) continue;
      const value=row.delta?work[metric]-reference.work[metric]:work[metric];
      if (value>limit) row.over++;
      if (row.peak && value<=row.peak.value) continue;
      row.peak={frame,tick,value};
      if (row.delta) Object.assign(row.peak,{baseline:reference.work[metric],candidate:work[metric]});
      if (metric==='lod_peak_px' && work.mesh)
        Object.assign(row.peak,{mesh:work.mesh,chunk:work.chunk,level:work.level});
      if (!row.first && value>limit) row.first=row.peak;
    }
  }
  let comparison;
  try {
    const color=backend+'-color.jsonl';
    comparison=await compare(baseline?join(baseline,color):join(dir,'cpu','trace.jsonl'),join(dir,color),Infinity,sample);
  } catch (error) {
    check(false,'Invalid replay evidence: '+error.message,'INVALID_CAPTURE',{backend});
  }
  check(comparison.match,'Gameplay changed during diagnostic capture','DIVERGED',{backend,comparison});
  const digest=complete && comparison.frames===frames?hash.digest('hex'):null;
  if (counters.length) check(digest,'Missing full replay render counters','INCOMPLETE_REPORT',{backend});
  const violations=[];
  for (const {metric,limit,first,peak,over,from,to,delta} of counters) {
    if (!delta && from===1 && to===frames) {
      const reported=peaks.metrics?.[metric];
      check(reported?.frame===peak.frame && reported.tick===peak.tick && reported.value===peak.value,
        'Render trace disagrees with peak counters','INCOMPLETE_REPORT',{backend,metric});
    }
    if (first) violations.push({backend,metric,limit,...peak,first,over});
  }
  return {comparison,digest,violations,metrics,baselineDigest:baseHash?.digest('hex'),
    changes:differences.map(d=>d.summary).filter(d=>d.increase || d.decrease)};
}

function manifest(dir) {
  const data=read(join(dir,'capture.json'));
  const {version,images,backends,frames}=data;
  check(version===1 && Array.isArray(images) && Array.isArray(backends) && backends.length &&
    new Set(backends).size===backends.length && backends.every(k=>['gl','webgpu'].includes(k)) &&
    Number.isSafeInteger(frames) && frames>0,'Capture lacks a render trace manifest','INCOMPLETE_REPORT');
  return data;
}

async function verified(dir,data,backend,budget) {
  const matches=data.images.filter(i=>i.backend===backend && i.view==='color');
  const [image]=matches;
  check(matches.length===1 && image.frames===data.frames && image.workSha256,
    'Missing color trace','INCOMPLETE_REPORT',{backend});
  const result=await measure(dir,image,budget);
  check(result.comparison.sha256===image.trace && result.digest===image.workSha256,
    'Capture trace changed','INVALID_CAPTURE',{backend});
  return {image,violations:result.violations,metrics:result.metrics};
}

export async function rebudget(dir,limits,against,culling=false,gain) {
  const minGain=gain===undefined?undefined:Number(gain);
  check(!culling || against?.trim(),'Use --culling with --against CAPTURE','USAGE');
  check(minGain===undefined || (culling && minGain>0 && minGain<=100),
    'Use --min-gain with --culling and a percentage above 0 and at most 100','USAGE');
  check((limits || against) && limits!=='' && against!=='','Supply --limits FILE or --against CAPTURE','USAGE');
  const data=manifest(dir), {backends,frames}=data;
  const budget=limits?readBudget(limits,frames,!!against):{}, violations=[];
  const differences=limits?undefined:{};
  const base=against && manifest(against);
  if (base) {
    check(!limits || Object.values(budget).some(s=>s.maxIncrease!==undefined),
      'Use at least one maxIncrease limit with --against','INVALID_LIMITS');
    const settings=path=>{
      const {app,seed,commands,input,frames:planned}=read(join(path,'cpu','plan.json'));
      check(typeof app==='string' && app && Number.isSafeInteger(seed) && planned===frames &&
        Array.isArray(input) && isDeepStrictEqual(input,read(join(path,'cpu','input.json'))),
        'Missing or inconsistent replay settings','UNPAIRED');
      return {app,seed,commands,input};
    };
    check(base.frames===frames && [data.size?.w,data.size?.h].every(n=>Number.isSafeInteger(n) && n>0) &&
      isDeepStrictEqual(base.size,data.size) &&
      isDeepStrictEqual(base.backends,backends) && isDeepStrictEqual(settings(dir),settings(against)),
      'Expected matching game, seed, commands, input, dimensions, backends and frame count','UNPAIRED');
  }
  const sampledWork=culling?new Map([[frames,null]]):undefined;
  if(culling && Array.isArray(data.samples))
    for(const s of data.samples) sampledWork.set(s?.frame,null);
  for (const backend of backends) {
    const current=await verified(dir,data,backend,base?{}:budget);
    if (base) {
      const prior=await verified(against,base,backend,{});
      check(prior.image.trace===current.image.trace,'Selected gameplay traces differ','DIVERGED',{backend});
      const common=current.metrics.filter(k=>prior.metrics.includes(k));
      const paired=await measure(dir,current.image,budget,against,differences?common:[],
        backend==='webgpu'?sampledWork:undefined);
      check(paired.digest===current.image.workSha256 && paired.baselineDigest===prior.image.workSha256 &&
        paired.comparison.sha256===current.image.trace,'Capture changed during comparison','INVALID_CAPTURE',{backend});
      if (differences) differences[backend]={metrics:common,changes:paired.changes};
      violations.push(...paired.violations);
    } else violations.push(...current.violations);
  }
  const report={budget,backends,frames,against,violations,differences};
  if(culling) report.culling=compareCulling(dir,data,against,base,minGain,violations,sampledWork);
  check(!violations.length,'Replay exceeded render limits','RENDER_BUDGET',report);
  return report;
}
