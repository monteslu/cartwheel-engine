// Cartwheel Chrome traces store microseconds. GPU timestamps are laid out
// for display, so only args.frame can attribute a sample to an engine frame.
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

function parseTrace(trace) {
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
      valid(e.tid===0 && id(a?.frame) && !byId.has(a.frame) && time(a.cpu_ms) && time(a.wall_ms) &&
        Math.abs(a.cpu_ms*1000-e.dur)<0.1 && a.wall_ms*1000>=e.dur-0.1 &&
        (a.wall_complete===undefined||typeof a.wall_complete==='boolean') &&
        (a.gpu_truncated===undefined||typeof a.gpu_truncated==='boolean'),'Invalid or duplicate frame');
      const frame={...e,number:a.frame,cpuCovered:0,afterCovered:0,gpu:new Map(),lanes:new Map()};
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
  return {frame:f.number,tick:f.args.tick,ticks:f.args.ticks,budgetMs,elapsedMs,wallComplete:f.complete,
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
  return {...a,comparison:{frame:b.frame,elapsedMs:b.elapsedMs,wallComplete:b.wallComplete,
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
  return {budgetMs,window:{frames:frames.length,complete:complete.length,overBudget,
    meanMs:complete.length?ms(total/complete.length):null,
    fps:total?Math.round(1e9*complete.length/total)/1000:null,
    p50Ms:percentile(sorted,.5),p95Ms:percentile(sorted,.95),p99Ms:percentile(sorted,.99),
    excessMs:ms(excess),runCount:groups.length,longestRun:groups.reduce((n,g)=>Math.max(n,g.run.length),0)},
    runs,warnings};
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
  changes.sort((a,b)=>Math.abs(b.excessDeltaMs)-Math.abs(a.excessDeltaMs)||a.frame-b.frame);
  const a=stalls(before,left,budgetMs),b=stalls(after,right,budgetMs);
  const worstIncrease=changes.find(c=>c.excessDeltaMs>0)??null;
  const largestDecrease=changes.find(c=>c.excessDeltaMs<0)??null;
  return {...a,comparison:{...b,recovered,regressed,worstIncrease,largestDecrease,
    excessDeltaMs:ms(1000*(b.window.excessMs-a.window.excessMs)),changes:changes.slice(0,stallLimit)}};
}
