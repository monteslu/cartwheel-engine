// Cartwheel Chrome traces store microseconds. GPU timestamps are laid out
// for display, so only args.frame can attribute a sample to an engine frame.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePng } from './png.mjs';
import { check } from './playtest.mjs';

const ms=us=>Math.round(us*1000)/1e6;
const valid=(ok,message)=>check(ok,message,'INVALID_TRACE');
const time=x=>Number.isFinite(x)&&x>=0;
const id=x=>Number.isSafeInteger(x)&&x>=0;
const sortNumbers=(a,b)=>a-b;
function percentile(sorted,p) {
  return sorted.length ? ms(sorted[Math.ceil(p*sorted.length)-1]) : null;
}
function add(map,name,duration) {
  const entry=map.get(name)??{calls:0,total:0,self:0};
  entry.calls++;
  entry.self+=duration;
  entry.total+=duration;
  map.set(name,entry);
  return entry;
}

// Subtract the union of child intervals once, including recursive calls.
// A worker can span multiple frames. Clip both parent and child at the
// same boundary. Never add parallel lanes to the main thread.
function zones(lane,frames) {
  lane.sort((a,b)=>a.ts-b.ts||b.dur-a.dur);
  let start=0;
  for (const f of frames) {
    while(start<lane.length && lane[start].ts+lane[start].dur<=f.ts) start++;
    const stack=[];
    for(let i=start;i<lane.length && lane[i].ts<f.end;i++) {
      const e=lane[i], begin=Math.max(f.ts,e.ts), end=Math.min(f.end,e.ts+e.dur);
      if (end<=begin) continue;
      while(stack.length && stack.at(-1).end<=begin+0.001) stack.pop();
      const parent=stack.at(-1);
      valid(!parent || end<=parent.end+0.002,'Overlapping sibling zones on thread '+e.tid);
      let map=f.lanes.get(e.tid);
      if (!map) f.lanes.set(e.tid,map=new Map());
      if (parent) parent.entry.self-=end-begin;
      else if (e.tid===0) {
        const cpuEnd=f.ts+f.dur;
        f.cpuCovered+=Math.max(0,Math.min(end,cpuEnd)-begin);
        f.afterCovered+=Math.max(0,end-Math.max(begin,cpuEnd));
      }
      stack.push({end,entry:add(map,e.name,end-begin)});
    }
  }
}

function rows(map,controls=[],gpu=false) {
  return Array.from(map??[],([name,r])=>{
    const peers=controls.filter(m=>!gpu||m?.has(name)).map(m=>m?.get(name)?.self??0).sort(sortNumbers);
    const selfMs=ms(Math.max(0,r.self)), medianMs=percentile(peers,0.5);
    return {name,calls:r.calls,selfMs,inclusiveMs:ms(r.total),samples:peers.length,medianMs,
      excessMs:medianMs===null?null:ms(1000*(selfMs-medianMs))};
  }).sort((a,b)=>b.selfMs-a.selfMs || (a.name<b.name?-1:a.name>b.name?1:0));
}

function advice(name,lane) {
  if (/glyph_bake/.test(name)) return 'Preload the displayed strings with cw_font_preload_text during loading. Check for glyph bakes on first display.';
  if (/present/.test(name)) return 'Check frame pacing and GPU queue waits with vsync controlled. Present time can include waiting.';
  if (/flush|canvas/.test(name)) return 'Compare batch counts, atlas uploads and first-use pipeline creation with the same overlay already warm.';
  if (/shadow/.test(name)) return 'Compare shadow redraw counts and shadow atlas resolution on the same camera path.';
  if (/water/.test(name)) return 'Test lower reflection and refraction resolution scales and compare the waterline captures.';
  if (/physics|fixed_update/.test(name)) return 'Compare fixed tick counts, active bodies and collision pairs on the same replay.';
  if (/geometry.stream|resources/.test(name)) return 'Check pending reads, placement tests and the frame that installs each resource.';
  if (lane==='gpu') return 'Vary this pass alone. Replay the camera path and compare pass time and image quality.';
  return 'Add CW_PROFILE_SCOPE inside this zone and repeat the same input to isolate the remaining self time.';
}

// GPU results may arrive several frames after rendering. Score the prior
// estimate saved at consumption, never the estimate fitted to this sample.
export const resolutionSpec={frame:'resolution',stalls:'resolution',unit:'ms',
  source:'cw_quality_dynamic_sample or cw_quality_dynamic_poll',clock:'sample consumption frame'};
function decision(r) {
  if(r===undefined) return;
  valid(r && id(r.count) && r.count>0 && time(r.sample_ms) && r.sample_ms>0 && r.sample_ms<=250 &&
    time(r.budget_ms) && r.budget_ms>0 && time(r.prior_ms) && r.prior_ms<=250 &&
    time(r.estimate_ms) && r.estimate_ms>0 && r.estimate_ms<=250 &&
    [r.scale,r.next_scale].every(v=>time(v) && v>=.5 && v<=1) &&
    id(r.samples) && r.samples>=1 && r.samples<=120 && (r.samples===1)===(r.prior_ms===0) &&
    id(r.over) && r.over<=12 && id(r.under) && r.under<=90 && !(r.over && r.under),
    'Invalid dynamic resolution sample');
  const action=r.scale===r.next_scale?'hold':r.next_scale<r.scale?'lower':'raise';
  valid(action==='hold'||(action==='lower'?r.over===12 && r.samples>=30:r.under===90 && r.samples>=90),
    'Resolution change without enough sustained samples');
  return {action,scale:r.scale,nextScale:r.next_scale,sampleMs:r.sample_ms,budgetMs:r.budget_ms,
    priorMs:r.prior_ms||null,errorMs:r.prior_ms?ms((r.sample_ms-r.prior_ms)*1000):null,
    estimateMs:r.estimate_ms,samplesAtScale:r.samples,over:r.over,under:r.under,omitted:r.count-1};
}

function resolutionWindow(frames) {
  const sampled=frames.filter(f=>f.resolution);
  if(!sampled.length) return;
  const errors=[],steps=[];
  let worst=null,overBudget=0,unexpectedOver=0,unexpectedUnder=0,omitted=0;
  for(const {number:frame,resolution:r} of sampled) {
    omitted+=r.omitted;
    if(r.action!=='hold') steps.push({frame,...r});
    const late=r.sampleMs>r.budgetMs;
    if(late) overBudget++;
    if(r.priorMs===null) continue;
    if(late && r.priorMs<=r.budgetMs) unexpectedOver++;
    if(!late && r.priorMs>r.budgetMs) unexpectedUnder++;
    const abs=Math.abs(r.errorMs);
    errors.push(abs*1000);
    if(!worst || abs>Math.abs(worst.errorMs)) worst={frame,...r};
  }
  errors.sort(sortNumbers);
  return {observations:sampled.length,omitted,overBudget,predictions:errors.length,unexpectedOver,unexpectedUnder,
    meanAbsoluteErrorMs:errors.length?ms(errors.reduce((a,b)=>a+b,0)/errors.length):null,
    p95AbsoluteErrorMs:percentile(errors,.95),worst,changes:steps.length,steps:steps.slice(0,10)};
}

function parseTrace(trace,tiles=false) {
  valid(trace?.otherData?.engine==='cartwheel' && Array.isArray(trace.traceEvents),'Expected a Cartwheel profile trace');
  const frames=[],byId=new Map(),threads=new Map(),names=new Map(),gpu=[],counters=[];
  for (const e of trace.traceEvents) {
    valid(e && typeof e.name==='string' && id(e.tid),'Invalid trace event');
    if (e.ph==='M') {
      if (e.name==='thread_name') names.set(e.tid,e.args?.name);
      continue;
    }
    valid(time(e.ts),'Invalid trace timestamp');
    if (e.ph==='C') {
      if (e.tid===0 && Number.isFinite(e.args?.value)) counters.push(e);
      continue;
    }
    valid(e.ph==='X' && time(e.dur) && time(e.ts+e.dur),'Expected complete duration events');
    if (e.cat==='frame') {
      const a=e.args;
      check(tiles || a?.tile===undefined,'Use timing TRACE tiles for a scissored scan','INVALID_TRACE');
      valid(e.tid===0 && id(a?.frame) && !byId.has(a.frame) && time(a.cpu_ms) && time(a.wall_ms) &&
        Math.abs(a.cpu_ms*1000-e.dur)<0.1 && a.wall_ms*1000>=e.dur-0.1 &&
        (a.wall_complete===undefined||typeof a.wall_complete==='boolean') &&
        (a.gpu_truncated===undefined||typeof a.gpu_truncated==='boolean'),'Invalid or duplicate frame');
      const frame={...e,number:a.frame,resolution:decision(a.resolution),cpuCovered:0,afterCovered:0,gpu:new Map(),lanes:new Map()};
      byId.set(frame.number,frame);
      frames.push(frame);
    } else if (e.cat==='gpu') gpu.push(e);
    else {
      if (!threads.has(e.tid)) threads.set(e.tid,[]);
      threads.get(e.tid).push(e);
    }
  }
  valid(frames.length && frames.length===trace.otherData.frames,'Missing trace frames');
  frames.sort((a,b)=>a.ts-b.ts);
  for (let i=0;i<frames.length;i++) {
    const f=frames[i],next=frames[i+1],wall=f.args.wall_ms*1000;
    const contiguous=next?.number===f.number+1;
    // Older captures substitute CPU duration when the next frame has not begun.
    f.complete=f.args.wall_complete??(contiguous||wall>f.dur+0.1);
    valid(!next || (next.number>f.number && next.ts>=f.ts+f.dur-0.002),'Overlapping or unordered frames');
    valid(!contiguous || (f.complete && Math.abs(next.ts-f.ts-wall)<0.1),'Invalid frame interval');
    f.end=contiguous?next.ts:f.ts+(f.complete?Math.max(f.dur,wall):f.dur);
    valid(!next || next.ts+0.1>=f.end,'Wall time overlaps the next frame');
    f.elapsed=f.end-f.ts;
  }
  for (const e of gpu) {
    const f=byId.get(e.args?.frame);
    valid(f,'GPU sample references a missing frame');
    add(f.gpu,e.name,e.dur);
  }
  const complete=frames.filter(f=>f.complete);
  for (const lane of threads.values()) zones(lane,frames);
  return {frames,byId,names,counters,complete};
}

export function timing(trace,selector,budgetMs) {
  check(selector==='stalls'||selector==='worst'||(/^\d+$/.test(selector)&&id(Number(selector))),'Expected a recorded frame number, worst or stalls','USAGE');
  if (selector==='stalls') return stalls(trace,parseTrace(trace),budgetMs);
  const {frames,byId,names,counters,complete}=parseTrace(trace);
  const selected=selector==='worst'?frames.reduce((a,b)=>b.elapsed>a.elapsed?b:a):byId.get(Number(selector));
  check(selected,'Frame outside this trace','FRAME_NOT_FOUND',{first:frames[0].number,last:frames.at(-1).number});
  const f=selected,peers=complete.filter(p=>p!==f),lost=!!trace.otherData.lost_zones;
  const wall=complete.map(p=>p.elapsed).sort(sortNumbers);
  const main=rows(f.lanes.get(0),lost?[]:peers.map(p=>p.lanes.get(0)));
  const passes=rows(f.gpu,f.args.gpu_truncated?[]:peers.filter(p=>!p.args.gpu_truncated).map(p=>p.gpu),true);
  const otherThreads=Array.from(f.lanes,([tid,map])=>({tid,name:names.get(tid),zones:rows(map)})).filter(l=>l.tid!==0);
  const warnings=[];
  if (wall.length!==frames.length) warnings.push('Wall percentiles exclude unfinished intervals.');
  if (!f.complete) warnings.push('No next frame start. Elapsed time is a lower bound.');
  if (lost) warnings.push('Profiler ring overflow. CPU attribution is incomplete.');
  if (f.args.gpu_truncated) warnings.push('GPU pass capacity exceeded. Some samples were dropped.');
  if (!passes.length) warnings.push('No GPU samples for this frame. Use CW_PROFILE_GPU=1 where supported and allow time for query results.');
  else warnings.push('GPU times cover sampled passes only. GPU, worker and main-thread times can overlap.');
  const opportunities=[];
  for (const [lane,list] of [['main',main],['gpu',passes]]) {
    if (lane==='main'?lost:f.args.gpu_truncated) continue;
    const deltas=list.filter(r=>r.excessMs>0 && r.samples>=3).sort((a,b)=>b.excessMs-a.excessMs);
    for (const r of (deltas.length?deltas:list).slice(0,3)) {
      if (!r.selfMs) continue;
      opportunities.push({lane,name:r.name,selfMs:r.selfMs,aboveMedianMs:deltas.length?r.excessMs:null,
        experiment:advice(r.name,lane)});
    }
  }
  const elapsedMs=ms(f.elapsed);
  const duringCpuMs=ms(Math.max(0,f.dur-f.cpuCovered));
  const afterCpuMs=ms(Math.max(0,f.elapsed-f.dur-f.afterCovered));
  const unattributedMs=ms(1000*(duringCpuMs+afterCpuMs));
  if (unattributedMs>elapsedMs/2) {
    warnings.push('Over half the interval is outside recorded main-thread zones.');
    opportunities.unshift({lane:'unattributed',name:afterCpuMs>duringCpuMs?'after CPU frame':'inside CPU frame',
      selfMs:Math.max(duringCpuMs,afterCpuMs),aboveMedianMs:null,
      experiment:afterCpuMs>duringCpuMs?'Trace the host loop, pacing and presentation before changing gameplay.':
        'Instrument unmeasured work inside the frame with CW_PROFILE_SCOPE.'});
  }
  return {frame:f.number,resolution:f.resolution,tick:f.args.tick,ticks:f.args.ticks,budgetMs,elapsedMs,wallComplete:f.complete,
    overBudget:elapsedMs>budgetMs?true:f.complete?false:null,cpuMs:ms(f.dur),
    unattributedMs,gaps:{duringCpuMs,afterCpuMs:f.complete?afterCpuMs:null},
    window:{frames:frames.length,complete:wall.length,overBudget:wall.filter(d=>d>budgetMs*1000).length,
      p50Ms:percentile(wall,.5),p95Ms:percentile(wall,.95),p99Ms:percentile(wall,.99)},
    counters:Object.fromEntries(counters.filter(e=>e.ts===f.ts).map(e=>[e.name,e.args.value])),
    main,otherThreads,passes,opportunities,warnings};
}

function changes(before,after,gpu) {
  const left=new Map(before.map(r=>[r.name,r])),right=new Map(after.map(r=>[r.name,r]));
  const result=[];
  for (const name of new Set([...left.keys(),...right.keys()])) {
    const a=left.get(name),b=right.get(name);
    // The GPU may not have a query result yet. Missing samples are not
    // evidence that a pass disappeared.
    const beforeMs=a?.selfMs??(gpu?null:0),afterMs=b?.selfMs??(gpu?null:0);
    result.push({name,beforeMs,afterMs,deltaMs:beforeMs===null||afterMs===null?null:ms(1000*(afterMs-beforeMs)),
      beforeCalls:a?.calls??(gpu?null:0),afterCalls:b?.calls??(gpu?null:0)});
  }
  return result.sort((a,b)=>Math.abs(b.deltaMs??0)-Math.abs(a.deltaMs??0));
}

export function compareTiming(before,after,selector,budgetMs) {
  if (selector==='stalls') return compareStalls(before,after,budgetMs);
  const a=timing(before,selector,budgetMs);
  const b=timing(after,String(a.frame),budgetMs);
  check(id(a.tick)&&id(a.ticks)&&a.tick===b.tick && a.ticks===b.ticks,
    'Frame ticks differ. Replay the same input and fixed-step schedule.','INVALID_COMPARISON',
    {frame:a.frame,beforeTick:a.tick,afterTick:b.tick,beforeTicks:a.ticks,afterTicks:b.ticks});
  const mainLost=before.otherData.lost_zones||after.otherData.lost_zones;
  const truncated=[before,after].some(t=>t.traceEvents.some(e=>e.cat==='frame' && e.args.frame===a.frame && e.args.gpu_truncated));
  const complete=a.wallComplete && b.wallComplete;
  return {...a,comparison:{frame:b.frame,resolution:b.resolution,elapsedMs:b.elapsedMs,wallComplete:b.wallComplete,
    deltaMs:complete?ms(1000*(b.elapsedMs-a.elapsedMs)):null,overBudget:b.overBudget,
    cpuMs:b.cpuMs,cpuDeltaMs:ms(1000*(b.cpuMs-a.cpuMs)),
    main:mainLost||!complete?null:changes(a.main,b.main,false),
    passes:truncated?null:changes(a.passes,b.passes,true),warnings:b.warnings}};
}

// Only complete wall intervals can establish the duration of a stall.
// A missing frame splits a run, even when both neighbors miss budget.
export const stallLimit=10;
function rankedWork(run,lane) {
  const totals=new Map();
  for (const frame of run) {
    const map=lane==='gpu'?frame.gpu:frame.lanes.get(0);
    for (const [name,r] of map??[]) add(totals,name,Math.max(0,r.self));
  }
  return rows(totals).slice(0,3).map(({name,selfMs,calls})=>({
    name,selfMs,sampledFrames:calls,experiment:advice(name,lane)
  }));
}

function stalls(trace,{frames,complete},budgetMs) {
  const budget=budgetMs*1000,groups=[];
  let total=0,overBudget=0,excess=0,group;
  for (const f of complete) {
    total+=f.elapsed;
    if (f.elapsed<=budget) continue;
    if (!group || group.last+1!==f.number) {
      group={first:f.number,last:f.number,peak:f,excess:0,run:[]};
      groups.push(group);
    }
    group.run.push(f);
    group.last=f.number;
    if (f.elapsed>group.peak.elapsed) group.peak=f;
    group.excess+=f.elapsed-budget;
    excess+=f.elapsed-budget;
    overBudget++;
  }
  const sorted=complete.map(f=>f.elapsed).sort(sortNumbers);
  const lost=!!trace.otherData.lost_zones;
  const warnings=[];
  if (frames.length!==complete.length) warnings.push('Unfinished intervals excluded from stalls and frame statistics.');
  if (lost) warnings.push('Profiler ring overflow. CPU rankings omitted.');
  if (complete.some(f=>f.args.gpu_truncated)) warnings.push('GPU rankings omitted for runs with dropped passes.');
  groups.sort((a,b)=>b.excess-a.excess||a.first-b.first);
  const runs=groups.slice(0,stallLimit).map(({first,last,peak,excess,run})=>({
    first,last,frames:run.length,peakFrame:peak.number,peakMs:ms(peak.elapsed),excessMs:ms(excess),
    main:lost?null:rankedWork(run,'main'),
    passes:run.some(f=>f.args.gpu_truncated)?null:rankedWork(run,'gpu')
  }));
  return {budgetMs,resolution:resolutionWindow(frames),window:{frames:frames.length,complete:complete.length,overBudget,
    meanMs:complete.length?ms(total/complete.length):null,
    fps:total?Math.round(1e9*complete.length/total)/1000:null,
    p50Ms:percentile(sorted,.5),p95Ms:percentile(sorted,.95),p99Ms:percentile(sorted,.99),
    excessMs:ms(excess),runCount:groups.length,longestRun:groups.reduce((n,g)=>Math.max(n,g.run.length),0)},
    runs,warnings};
}

// Keep the two directions separate so a hitch that moved between frames
// cannot cancel itself out. Compare the same pass at the same frame ID.
export const stallWorkSpec={groups:['increased','decreased'],maxPerLane:3,gpu:'paired samples only'};
function stallWork(points,left,right,lost,direction,budget) {
  const main=new Map(),passes=new Map();
  let frames=0,excess=0,truncated=0;
  function accumulate(map,a,b,frame,gpu) {
    for(const name of new Set([...(a?.keys()??[]),...(b?.keys()??[])])) {
      const x=a?.get(name),y=b?.get(name);
      if(gpu && (!x || !y)) continue;
      const row=map.get(name)??{name,before:0,after:0,samples:0,peak:0};
      const old=Math.max(0,x?.self??0),now=Math.max(0,y?.self??0);
      row.before+=old;
      row.after+=now;
      row.samples++;
      if(direction*(now-old)>direction*row.peak) {
        row.peak=now-old;
        row.peakFrame=frame;
      }
      map.set(name,row);
    }
  }
  for(const point of points) {
    const a=left.byId.get(point.frame),b=right.byId.get(point.frame);
    const delta=Math.max(0,b.elapsed-budget)-Math.max(0,a.elapsed-budget);
    if(direction*delta<=0) continue;
    frames++;
    excess+=delta;
    if(!lost) accumulate(main,a.lanes.get(0),b.lanes.get(0),a.number,false);
    if(a.args.gpu_truncated || b.args.gpu_truncated) truncated++;
    else accumulate(passes,a.gpu,b.gpu,a.number,true);
  }
  function rank(map,lane) {
    return Array.from(map.values(),r=>({name:r.name,sampledFrames:r.samples,
      beforeMs:ms(r.before),afterMs:ms(r.after),deltaMs:ms(r.after-r.before),
      peakFrame:r.peakFrame,peakDeltaMs:ms(r.peak),experiment:advice(r.name,lane)}))
      .filter(r=>direction*r.deltaMs>0)
      .sort((a,b)=>direction*(b.deltaMs-a.deltaMs)||a.peakFrame-b.peakFrame||(a.name<b.name?-1:1))
      .slice(0,stallWorkSpec.maxPerLane);
  }
  return {frames,excessDeltaMs:ms(excess),truncatedGpuFrames:truncated,
    main:lost?null:rank(main,'main'),passes:rank(passes,'gpu')};
}

function compareStalls(before,after,budgetMs) {
  const left=parseTrace(before),right=parseTrace(after);
  check(left.complete.length && left.frames.length===right.frames.length,
    'Expected matching frame windows with completed intervals','INVALID_COMPARISON');
  const budget=budgetMs*1000,changes=[];
  let recovered=0,regressed=0;
  for (const a of left.frames) {
    const b=right.byId.get(a.number);
    check(b && a.complete===b.complete && id(a.args.tick) && id(a.args.ticks) &&
      a.args.tick===b.args.tick && a.args.ticks===b.args.ticks,
      'Frame, completion or tick schedule differs','INVALID_COMPARISON',{frame:a.number});
    if (!a.complete) continue;
    const delta=Math.max(0,b.elapsed-budget)-Math.max(0,a.elapsed-budget);
    if (!delta) continue;
    if (a.elapsed<=budget) regressed++;
    if (b.elapsed<=budget) recovered++;
    changes.push({frame:a.number,beforeMs:ms(a.elapsed),afterMs:ms(b.elapsed),excessDeltaMs:ms(delta)});
  }
  const lost=before.otherData.lost_zones||after.otherData.lost_zones;
  const work={increased:stallWork(changes,left,right,lost,1,budget),decreased:stallWork(changes,left,right,lost,-1,budget)};
  changes.sort((a,b)=>Math.abs(b.excessDeltaMs)-Math.abs(a.excessDeltaMs)||a.frame-b.frame);
  const a=stalls(before,left,budgetMs),b=stalls(after,right,budgetMs);
  const worstIncrease=changes.find(c=>c.excessDeltaMs>0)??null;
  const largestDecrease=changes.find(c=>c.excessDeltaMs<0)??null;
  return {...a,comparison:{...b,recovered,regressed,work,worstIncrease,largestDecrease,
    excessDeltaMs:ms(1000*(b.window.excessMs-a.window.excessMs)),changes:changes.slice(0,stallLimit)}};
}

export const tileSpec={env:'CW_PROFILE_TILES',grid:[2,8],comparison:'paired-sweeps',minSamples:5,pass:'scene',map:'tiles.png',chart:'tiles.svg'};

// A tile run includes the fixed cost of submitting the scene. Compare
// each distribution to the one-pixel control without summing the tiles.
export function tileTimings(trace) {
  return scanTiles(parseTrace(trace,true).frames);
}

function tileStats(group) {
  group.sort(sortNumbers);
  return {samples:group.length,p25Ms:percentile(group,.25),medianMs:percentile(group,.5),
    p75Ms:percentile(group,.75),p95Ms:percentile(group,.95)};
}

function scanTiles(frames) {
  const first=frames[0].args.tile;
  check(first,'Record a native trace with CW_PROFILE_TILES=2..8','MISSING_TILES');
  const {grid,width,height,camera,draws,triangles,gpu}=first;
  valid(gpu===undefined || (typeof gpu==='string' && /^(gl|webgpu):[0-9]+:[0-9]+:[0-9]+$/.test(gpu)),'Invalid GPU identity');
  valid(id(grid) && grid>=2 && grid<=8 && id(width) && id(height) && width>=grid && height>=grid &&
    id(camera) && id(draws) && draws>0 && id(triangles),'Invalid tile dimensions or empty scene');
  const groups=Array.from({length:grid*grid+2},()=>[]);
  let missing=0;
  const seen=new Set();
  for(const [i,f] of frames.entries()) {
    const t=f.args.tile;
    check(t && t.grid===grid && t.width===width && t.height===height && t.camera===camera &&
      t.gpu===gpu && t.draws===draws && t.triangles===triangles,'Keep one camera, resolution and draw workload for the entire tile scan',
      'UNPAIRED',{frame:f.number,expected:first,actual:t});
    if(i%groups.length===0) seen.clear();
    valid(f.number===frames[0].number+i && Number.isInteger(t.slot) && t.slot>=-2 && t.slot<grid*grid && !seen.has(t.slot),
      'Missing frame, invalid slot or repeated tile in a sweep');
    seen.add(t.slot);
    const pass=f.gpu.get(tileSpec.pass);
    valid(!f.args.gpu_truncated && (!pass || pass.calls===1),'Dropped or duplicate GPU passes');
    if(!pass) { missing++; continue; }
    groups[t.slot+2].push(pass.total);
  }
  const counts=groups.map(g=>g.length);
  check(counts.every(n=>n>=tileSpec.minSamples),'Record a longer scan on a GPU with timestamp queries',
    'INCOMPLETE_REPORT',{minimum:tileSpec.minSamples,counts,missing});
  const [full,control,...regions]=groups.map(tileStats);
  check(full.medianMs>0,'Full scene has no measurable GPU duration','INCOMPLETE_REPORT');
  const tiles=regions.map((r,slot)=>{
    const x=slot%grid,y=Math.floor(slot/grid);
    const left=Math.floor(x*width/grid),top=Math.floor(y*height/grid);
    const box=[left,top,Math.floor((x+1)*width/grid)-left,Math.floor((y+1)*height/grid)-top];
    return {slot,box,...r,deltaMs:ms(1000*(r.medianMs-control.medianMs)),aboveControl:r.p25Ms>control.p75Ms};
  });
  const peak=tiles.reduce((a,b)=>b.deltaMs>a.deltaMs?b:a);
  const scaleMs=Math.max(0,peak.deltaMs);
  for(const t of tiles) {
    const v=scaleMs?Math.max(0,t.deltaMs)/scaleMs:0;
    t.rgb=[Math.round(16+239*v),Math.round(32+170*v*v),Math.round(100-80*v)];
  }
  const warnings=['Scissored scene timings overlap in fixed work. Do not add the tiles or use this trace for frame budgets.'];
  if(missing) warnings.push('Absent GPU timestamps were excluded from sample counts.');
  if(!peak.aboveControl) warnings.push('The peak interquartile range overlaps or falls below the one-pixel control.');
  return {grid,width,height,camera,gpu,draws,triangles,frames:frames.length,missing,full,control,scaleMs,
    peakSlot:scaleMs>0?peak.slot:null,tiles,warnings};
}

// Compare the same scheduled frames. A missing one-pixel timestamp
// invalidates the adjusted differences for its sweep, never a later one.
export function compareTiles(before,after) {
  const a=parseTrace(before,true).frames,b=parseTrace(after,true).frames;
  const base=scanTiles(a),next=scanTiles(b);
  const {grid,width,height,camera}=base;
  check(grid===next.grid && width===next.width && height===next.height && camera===next.camera && a.length===b.length,
    'Use the same grid, resolution, camera and number of frames','INVALID_COMPARISON');
  check(base.gpu===next.gpu,'Use the same GPU backend and adapter for both scans','INVALID_COMPARISON',
    {before:base.gpu,after:next.gpu});
  const count=grid*grid+2;
  const raw=Array.from({length:count},()=>[]),adjusted=raw.map(()=>[]);
  for(let start=0;start<a.length;start+=count) {
    const sweep=new Map();
    for(let i=start;i<Math.min(start+count,a.length);i++) {
      const f=a[i],g=b[i],slot=f.args.tile.slot;
      check(f.number===g.number && id(f.args.tick) && f.args.tick===g.args.tick &&
        id(f.args.ticks) && f.args.ticks===g.args.ticks && slot===g.args.tile.slot,
        'Use the same frame, tick and tile schedule','INVALID_COMPARISON',{frame:f.number});
      const x=f.gpu.get(tileSpec.pass),y=g.gpu.get(tileSpec.pass);
      if(!x || !y) continue;
      const diff=y.total-x.total;
      sweep.set(slot,diff);
      raw[slot+2].push(diff);
    }
    if(sweep.has(-1)) for(const [slot,diff] of sweep)
      if(slot!==-1) adjusted[slot+2].push(diff-sweep.get(-1));
  }
  const counts=adjusted.map((g,i)=>i===1?raw[i].length:g.length);
  check(counts.every(n=>n>=tileSpec.minSamples),'Record longer scans for matching tile and control readings',
    'INCOMPLETE_REPORT',{minimum:tileSpec.minSamples,counts});
  const tiles=base.tiles.map(({slot,box},i)=>{
    const stats=tileStats(adjusted[i+2]);
    return {slot,box,...stats,raw:tileStats(raw[i+2]),direction:stats.p25Ms>0?'slower':stats.p75Ms<0?'faster':'overlap'};
  });
  const scaleMs=Math.max(...tiles.map(t=>Math.abs(t.medianMs)));
  for(const t of tiles) {
    const v=scaleMs?Math.abs(t.medianMs)/scaleMs:0;
    const target=t.medianMs>0?[255,148,65]:[62,210,248];
    t.rgb=[24,35,56].map((c,i)=>Math.round(c+(target[i]-c)*v));
  }
  const warnings=['Verify the same scene inputs and hardware. Quartiles describe variation across sweeps.'];
  if(!base.gpu) warnings.push('These traces lack GPU identity. Verify the backend and adapter separately.');
  else if(base.gpu.startsWith('gl:')) warnings.push('GL does not report adapter identity.');
  if(base.draws!==next.draws || base.triangles!==next.triangles) warnings.push('Geometry workload changed between scans.');
  return {...base,comparison:{grid,width,height,frames:a.length,draws:next.draws,triangles:next.triangles,
    missing:a.length-raw.reduce((sum,g)=>sum+g.length,0),full:tileStats(raw[0]),control:tileStats(raw[1]),
    adjustedFull:tileStats(adjusted[0]),scaleMs,tiles,warnings}};
}

export function writeTileMap(result,dir) {
  const {grid,width,height,tiles}=result;
  const scale=Math.min(1,1024/Math.max(width,height));
  const w=Math.max(grid,Math.round(width*scale)),h=Math.max(grid,Math.round(height*scale));
  const rgba=Buffer.alloc(w*h*4);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const {rgb}=tiles[(Math.ceil((y+1)*grid/h)-1)*grid+Math.ceil((x+1)*grid/w)-1];
    const i=4*(y*w+x);
    rgba[i]=rgb[0]; rgba[i+1]=rgb[1]; rgba[i+2]=rgb[2]; rgba[i+3]=255;
  }
  const path=join(dir,tileSpec.map);
  writePng(path,w,h,rgba);
  const chart=join(dir,tileSpec.chart);
  writeFileSync(chart,tileChart(result));
  return {path,w,h,chart};
}

// The PNG has no annotations and shares the target's orientation. Give
// reviewers a second view that also shows the magnitude and sample counts.
function tileChart({grid,width,height,tiles,full,control,missing,frames,adjustedFull}) {
  const diff=!!adjustedFull;
  const w=1080,h=Math.round(Math.max(104*grid,Math.min(1080,w*height/width)));
  const cw=w/grid,ch=h/grid,fs=Math.round(Math.min(40,cw/5.8,ch/3.2));
  const fmt=n=>n!==0 && Math.abs(n)<.0005?n.toPrecision(2):n.toFixed(3);
  const parts=[
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1160 ${h+254}" width="1160" height="${h+254}" role="img">`,
    '<title>GPU scene timing by region</title>',
    '<rect width="100%" height="100%" fill="#0d1424"/>',
    '<g font-family="system-ui,sans-serif" fill="#f2f6ff">',
    diff ? '<text x="40" y="47" font-size="28" font-weight="700">GPU scene time change by region</text>' :
    '<text x="40" y="47" font-size="28" font-weight="700">GPU scene time by region</text>',
    `<text x="1120" y="45" text-anchor="end" fill="#b5c6e5" font-size="18">${width} × ${height}  ·  ${frames} frames  ·  ${missing} missing samples</text>`,
    diff ? `<text x="40" y="88" font-size="19">After minus before (ms)   ·   Full scene ${fmt(full.medianMs)}   ·   One pixel ${fmt(control.medianMs)}   ·   Adjusted full scene ${fmt(adjustedFull.medianMs)}</text>` :
    `<text x="40" y="88" font-size="19">Full scene ${fmt(full.medianMs)} ms   ·   One pixel ${fmt(control.medianMs)} ms   ·   Median difference from one pixel (ms)</text>`,
    '<g transform="translate(40 118)" text-anchor="middle">'
  ];
  for(const tile of tiles) {
    const {slot,rgb,samples,p25Ms,p75Ms}=tile;
    const deltaMs=diff?tile.medianMs:tile.deltaMs;
    const mark=diff?tile.direction==='overlap':!tile.aboveControl;
    const [r,g,b]=rgb;
    const darkText=diff?(.2126*r+.7152*g+.0722*b>117):r+g>308;
    const label=(deltaMs>0?'+':'')+fmt(deltaMs);
    parts.push(
      `<g transform="translate(${slot%grid*cw} ${Math.floor(slot/grid)*ch})" fill="${darkText?'#10192a':'#fff'}">`,
      `<title>Tile ${slot}, middle 50% of ${diff?'adjusted changes':'scene times'} ${fmt(p25Ms)}–${fmt(p75Ms)} ms</title>`,
      `<rect width="${cw}" height="${ch}" fill="rgb(${r},${g},${b})" stroke="#0d1424" stroke-width="3"/>`,
      `<text x="${cw/2}" y="${ch/2}" font-weight="700" font-size="${fs}">${label}</text>`,
      `<text x="${cw/2}" y="${ch/2+fs*.9}" font-size="${Math.min(17,fs*.64)}">${samples} samples${mark?' *':''}</text></g>`
    );
  }
  parts.push('</g>',
    diff ? `<text x="40" y="${h+164}" font-size="18">Orange is slower, blue is faster. Each pair subtracts the change in one-pixel time from the same sweep.</text>` :
    `<text x="40" y="${h+164}" font-size="18">Brighter tiles have larger positive differences. Fixed GPU work repeats in each tile.</text>`,
    diff ? `<text x="40" y="${h+199}" font-size="17" fill="#b5c6e5">* The middle 50% of paired changes includes zero.</text>` :
    `<text x="40" y="${h+199}" font-size="17" fill="#b5c6e5">* The tile’s lower quartile is at or below the one-pixel control’s upper quartile.</text>`,
    '</g></svg>');
  return parts.join('\n');
}
