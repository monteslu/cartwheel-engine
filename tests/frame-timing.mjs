import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {timing,compareTiming} from '../tools/lib/frame-timing.mjs';

const event=(name,ts,dur,tid=0,cat='cpu',args)=>({name,ts,dur,tid,cat,ph:'X',pid:1,args});
const frames=[0,10000,20000,30000,54000].map((ts,i)=>{
  const cpu=i===3?18:8,wall=i===3?24:i===4?8:10;
  return event('frame',ts,cpu*1000,0,'frame',{frame:i+10,tick:100+i,ticks:1,cpu_ms:cpu,wall_ms:wall,wall_complete:i!==4});
});
const trace={otherData:{engine:'cartwheel',first_frame:10,frames:5},traceEvents:[
  ...frames,...frames.slice(0,3).map(e=>event('render',e.ts,2000)),
  event('present',48000,5000),event('render',30000,18000),
  event('draw',34500,1500),event('draw',38000,4000),event('draw',39000,1000),
  event('work',25000,31000,2,'job'),event('nested',29000,3000,2,'job'),
  {ph:'M',name:'thread_name',tid:2,args:{name:'worker'}},
  {ph:'C',name:'geometry.batch_tests',ts:30000,tid:0,args:{value:95}},
  // Synthetic GPU positions overlap later frames. Frame 12 had no sample.
  event('water',54000,6000,1000,'gpu',{frame:13}),event('water',34000,800,1000,'gpu',{frame:10}),
  event('water',60000,400,1000,'gpu',{frame:13}),event('water',31000,700,1000,'gpu',{frame:11})
].reverse()};
const report=timing(trace,'worst',16);
assert.deepEqual(report,timing(trace,'13',16));
assert.equal(report.elapsedMs,24);
assert.equal(report.cpuMs,18);
assert.equal(report.unattributedMs,1);
assert.deepEqual(report.gaps,{duringCpuMs:0,afterCpuMs:1});
assert.equal(timing(trace,'10',16).opportunities[0].lane,'unattributed');
assert.equal(report.overBudget,true);
assert.deepEqual(report.window,{frames:5,complete:4,overBudget:1,p50Ms:10,p95Ms:24,p99Ms:24});
assert.equal(report.counters['geometry.batch_tests'],95);
assert.equal(report.main[0].name,'render');
assert.equal(report.main[0].selfMs,12.5);
assert.equal(report.main[0].excessMs,10.5);
assert.equal(report.main[1].selfMs,5.5);
assert.equal(report.main[1].calls,3);
assert.equal(report.main[2].name,'present');
assert.equal(report.otherThreads[0].zones[0].selfMs,22);
assert.equal(report.otherThreads[0].name,'worker');
assert.deepEqual(report.passes,[{name:'water',calls:2,selfMs:6.4,inclusiveMs:6.4,samples:2,medianMs:0.7,excessMs:5.7}]);
assert.equal(report.opportunities[0].aboveMedianMs,10.5);
assert.equal(timing(trace,'12',16).passes.length,0);
const last=timing(trace,'14',16);
assert.equal(last.overBudget,null);
assert.equal(last.wallComplete,false);
assert.equal(timing(trace,'14',4).overBudget,true);
const legacy=structuredClone(trace);
for(const e of legacy.traceEvents) if(e.cat==='frame') delete e.args.wall_complete;
assert.deepEqual(timing(legacy,'worst',16),report);
const partial=structuredClone(trace);
partial.otherData.lost_zones=true;
partial.traceEvents.find(e=>e.cat==='frame' && e.args.frame===13).args.gpu_truncated=true;
assert.deepEqual(timing(partial,'13',16).opportunities,[]);
for(const bad of [event('overlap',34000,1000),event('bad',34000,-1),event('bad',32000,500,1000,'gpu',{frame:99}),frames[0]]) {
  assert.throws(()=>timing({...trace,traceEvents:[...trace.traceEvents,bad]},'13',16),{code:'INVALID_TRACE'});
}
const one=timing(trace,'stalls',16);
assert.deepEqual(one.window,{...report.window,meanMs:13.5,fps:74.074,excessMs:8,runCount:1,longestRun:1});
assert.equal(one.runs[0].main[0].selfMs,12.5);
assert.equal(one.runs[0].passes[0].sampledFrames,1);
assert.equal(one.runs[0].passes[0].selfMs,6.4);
const all=timing(trace,'stalls',9);
assert.equal(all.runs.length,1);
assert.equal(all.runs[0].first,10);
assert.equal(all.runs[0].last,13);
assert.equal(all.runs[0].peakFrame,13);
assert.equal(all.runs[0].excessMs,18);
assert.equal(all.runs[0].passes[0].sampledFrames,3);
assert.equal(all.runs[0].main[0].selfMs,18.5);
const clipped=timing(partial,'stalls',16);
assert.equal(clipped.runs[0].main,null);
assert.equal(clipped.runs[0].passes,null);
function makeTrace(durations) {
  let ts=0;
  const traceEvents=durations.map((d,frame)=>{
    const ev=event('frame',ts,d*1000,0,'frame',{frame,tick:frame,ticks:1,cpu_ms:d,wall_ms:d,wall_complete:true});
    ts+=d*1000;
    return ev;
  });
  return {otherData:{engine:'cartwheel',frames:traceEvents.length},traceEvents};
}
{
  const dr=makeTrace([10,12,14,16,18]);
  const base={scale:1,next_scale:1,count:1,samples:1,over:0,under:0,budget_ms:16,
    sample_ms:12,prior_ms:0,estimate_ms:12};
  const samples=[base,{...base,samples:30,over:12,sample_ms:20,prior_ms:15,estimate_ms:18,next_scale:.75},
    {...base,scale:.75,next_scale:.75},{...base,samples:90,under:90,scale:.75,sample_ms:6,
      prior_ms:18,estimate_ms:7,count:3}];
  samples.forEach((r,i)=>dr.traceEvents[i].args.resolution=r);
  const r=timing(dr,'stalls',1).resolution;
  assert.equal(r.observations,4);
  assert.equal(r.omitted,2);
  assert.equal(r.predictions,2);
  assert.equal(r.overBudget,1);
  assert.equal(r.unexpectedOver,1);
  assert.equal(r.unexpectedUnder,1);
  assert.equal(r.meanAbsoluteErrorMs,8.5);
  assert.equal(r.p95AbsoluteErrorMs,12);
  assert.equal(r.worst.frame,3);
  assert.equal(r.worst.errorMs,-12);
  assert.deepEqual(r.steps.map(s=>s.action),['lower','raise']);
  assert.equal(timing(dr,'2',16).resolution.priorMs,null);
  assert.equal(timing(dr,'4',16).resolution,undefined);
  assert.equal(compareTiming(dr,dr,'1',16).comparison.resolution.errorMs,5);
  assert.equal(compareTiming(dr,dr,'stalls',16).comparison.resolution.predictions,2);
  for(const invalid of [{budget_ms:0},{prior_ms:1},{next_scale:.5},{count:-1},{samples:0},{scale:1.1}]) {
    dr.traceEvents[0].args.resolution={...base,...invalid};
    assert.throws(()=>timing(dr,'stalls',16),{code:'INVALID_TRACE'});
  }
}
const gaps=makeTrace([11,12,12]);
gaps.traceEvents[2].args.frame=4;
assert.deepEqual(timing(gaps,'stalls',10).runs.map(r=>[r.first,r.last]),[[0,1],[4,4]]);
const moved=compareTiming(makeTrace([16,13,10,10,28]),makeTrace([10,10,11,12,27]),'stalls',10);
assert.equal(moved.comparison.recovered,2);
assert.equal(moved.comparison.regressed,2);
assert.equal(moved.comparison.excessDeltaMs,-7);
assert.equal(moved.comparison.worstIncrease.frame,3);
assert.equal(moved.comparison.largestDecrease.frame,0);
assert.equal(moved.runs[0].first,4);
assert.equal(moved.runs[1].first,0);
assert.equal(moved.comparison.window.longestRun,3);
// A moved hitch has zero net change. A large constant zone must not hide
// the small one that changed. GPU passes with no peer cannot be timed.
{
  const a=makeTrace([14,9,8]),b=makeTrace([9,14,9]);
  for(const [trace,slow] of [[a,0],[b,1]]) {
    for(const frame of trace.traceEvents.slice()) {
      trace.traceEvents.push(event('steady',frame.ts,6000));
      if(frame.args.frame===slow) trace.traceEvents.push(event('text.glyph_bake',frame.ts+6000,3000));
      if(frame.args.frame===2) trace.traceEvents.push(event('under-budget',frame.ts+6000,trace===a?100:2000));
      trace.traceEvents.push(event('water',60000,frame.args.frame===slow?4000:1500,1000,'gpu',{frame:frame.args.frame}));
    }
  }
  a.traceEvents.push(event('unpaired',0,12000,1000,'gpu',{frame:0}));
  const work=()=>compareTiming(a,b,'stalls',10).comparison.work;
  const {increased,decreased}=work();
  for(const [group,sign,frame] of [[increased,1,1],[decreased,-1,0]]) {
    assert.equal(group.frames,1);
    assert.equal(group.excessDeltaMs,4*sign);
    assert.deepEqual(group.main.map(r=>[r.name,r.deltaMs,r.peakFrame]),[['text.glyph_bake',3*sign,frame]]);
    assert.deepEqual(group.passes.map(r=>[r.name,r.deltaMs,r.peakFrame]),[['water',2.5*sign,frame]]);
  }
  a.otherData.lost_zones=1;
  b.traceEvents[0].args.gpu_truncated=true;
  assert.equal(work().decreased.main,null);
  assert.equal(work().decreased.truncatedGpuFrames,1);
  assert.deepEqual(work().decreased.passes,[]);
  assert.equal(work().increased.passes[0].sampledFrames,1);
}
{
  const a=makeTrace(Array(15).fill(10)),b=makeTrace(Array(15).fill(11));
  for(const frame of b.traceEvents.slice()) b.traceEvents.push(event('present',frame.ts,500));
  const result=compareTiming(a,b,'stalls',10).comparison;
  assert.equal(result.changes.length,10);
  assert.equal(result.work.increased.frames,15);
  assert.equal(result.work.increased.main[0].deltaMs,7.5);
  assert.equal(result.work.increased.main[0].peakFrame,0);
}
const many=makeTrace(Array.from({length:28},(_,i)=>i%2?8:22));
assert.equal(timing(many,'stalls',16).window.runCount,14);
assert.equal(timing(many,'stalls',16).runs.length,10);
const unfinished=makeTrace([30]);
unfinished.traceEvents[0].args.wall_complete=false;
assert.equal(timing(unfinished,'stalls',10).window.fps,null);
assert.equal(timing(unfinished,'stalls',10).runs.length,0);
for (const pair of [[unfinished,unfinished],[unfinished,makeTrace([30])],[gaps,makeTrace([11,12,12])],[many,trace]])
  assert.throws(()=>compareTiming(...pair,'stalls',10),{code:'INVALID_COMPARISON'});
const dir=mkdtempSync(join(tmpdir(),'cw-timing-'));
try {
  const file=join(dir,'trace.json');
  writeFileSync(file,JSON.stringify(trace));
  function cli(ok,...args) {
    const r=spawnSync(process.execPath,['tools/cw.mjs',...args],{encoding:'utf8'});
    assert.equal(r.status,ok?0:1,r.stderr||r.stdout);
    const value=JSON.parse(r.stdout);
    assert.equal(value.ok,ok);
    return value;
  }
  assert.equal(cli(true,'capabilities').timing.offline,true);
  assert.equal(cli(true,'timing',file,'worst','--budget-ms','30').overBudget,false);
  assert.equal(cli(false,'timing',file,'tiles').code,'MISSING_TILES');
  for(const args of [['app.wasc','--tiles','2'],['--session','x','--tiles','3'],['app','--tiles','9'],
      ['app','--tiles','4','--frames','8'],['app','--tiles','2','--frames','1025']])
    assert.equal(spawnSync(process.execPath,['tools/cwtrace.mjs',...args]).status,2);
  assert.equal(cli(false,'timing',file,'tiles','--against',file).code,'MISSING_TILES');
  assert.equal(cli(false,'timing',file,'tiles','--budget-ms','16').code,'USAGE');
  assert.equal(cli(false,'timing',file,'worst','--out',dir).code,'USAGE');
  const scan=makeTrace(Array(36).fill(10));
  const tileFile=join(dir,'tiles.json');
  const scanFrames=scan.traceEvents.slice();
  for(const [i,f] of scanFrames.entries()) {
    const slot=i%6-2;
    f.args.tile={slot,grid:2,width:101,height:57,camera:32,draws:5,triangles:200};
    // Timers arrive late. A zero reading is a real sample. Frame 5 has none.
    if(i!==5) scan.traceEvents.push(event('scene',f.ts+36000,[700,100,200,0,450,230][slot+2],1000,'gpu',{frame:i}));
  }
  writeFileSync(tileFile,JSON.stringify(scan));
  const result=cli(true,'timing',tileFile,'tiles','--out',join(dir,'map'));
  assert.equal(result.full.medianMs,.7);
  assert.equal(result.control.medianMs,.1);
  assert.equal(result.peakSlot,2);
  assert.equal(result.missing,1);
  assert.equal(result.tiles[3].samples,5);
  assert.equal(result.tiles[1].deltaMs,-.1);
  assert.equal(result.tiles[2].deltaMs,.35);
  assert.deepEqual(result.tiles.map(t=>t.box),[[0,0,50,28],[50,0,51,28],[0,28,50,29],[50,28,51,29]]);
  const {readImage}=await import('../tools/lib/png.mjs');
  const map=readImage(result.map.path);
  const chart=readFileSync(result.map.chart,'utf8');
  assert.match(chart,/Full scene 0.700 ms/);
  assert.match(chart,/>[+]0.350</);
  assert.match(chart,/>-0.100</);
  assert.equal((chart.match(/<title>Tile /g)??[]).length,4);
  for(const {box:[x,y],rgb} of result.tiles) {
    const i=(y*map.w+x)*4;
    assert.deepEqual([...map.rgba.slice(i,i+3)],rgb);
  }
  assert.equal(cli(false,'timing',tileFile,'worst').code,'INVALID_TRACE');
  assert.equal(cli(false,'timing',tileFile,'stalls').code,'INVALID_TRACE');
  assert.equal(cli(false,'timing',tileFile,'tiles','--out',join(dir,'map')).code,'EEXIST');
  const candidate=join(dir,'candidate.json');
  const edited=structuredClone(scan);
  for(const e of edited.traceEvents) {
    if(e.cat==='frame') e.args.tile.draws++;
    // Fixed work varies by sweep. Two tiles change independently of it.
    if(e.cat==='gpu') e.dur+=Math.floor(e.args.frame/6)*10+[0,0,-50,80,0,0][e.args.frame%6];
  }
  writeFileSync(candidate,JSON.stringify(edited));
  const delta=cli(true,'timing',tileFile,'tiles','--against',candidate,'--out',join(dir,'diff')).comparison;
  assert.deepEqual(delta.tiles.map(t=>t.medianMs),[-.05,.08,0,0]);
  assert.deepEqual(delta.tiles.map(t=>t.direction),['faster','slower','overlap','overlap']);
  assert.equal(delta.control.medianMs,.02);
  assert.equal(delta.full.medianMs,.02);
  assert.equal(delta.adjustedFull.medianMs,0);
  assert.equal(delta.tiles[0].raw.medianMs,-.03);
  assert.equal(delta.tiles[3].samples,5);
  assert.equal(delta.missing,1);
  assert.ok(delta.warnings.some(s=>s.includes('Geometry')));
  assert.match(readFileSync(delta.map.chart,'utf8'),/After minus before/);
  const diffImage=readImage(delta.map.path);
  assert.deepEqual([...diffImage.rgba.slice(200,203)],[255,148,65]);
  function compareScan(mutate,code) {
    const change=structuredClone(scan);
    mutate(change.traceEvents);
    writeFileSync(candidate,JSON.stringify(change));
    const value=cli(!code,'timing',tileFile,'tiles','--against',candidate);
    if(code) assert.equal(value.code,code);
    return value.comparison;
  }
  compareScan(events=>events[3].args.tick++,'INVALID_COMPARISON');
  compareScan(events=>[events[2].args.tile,events[3].args.tile]=[events[3].args.tile,events[2].args.tile],'INVALID_COMPARISON');
  for(const field of ['camera','width','height','gpu'])
    compareScan(events=>events.slice(0,36).forEach(e=>e.args.tile[field]=field==='gpu'?'gl:0:0:0':12),'INVALID_COMPARISON');
  // A missing control invalidates all adjusted samples in this sweep.
  // Losing it in sweep 2 leaves just four paired readings for tile 3.
  compareScan(events=>events.splice(events.findIndex(e=>e.cat==='gpu'&&e.args.frame===7),1),'INCOMPLETE_REPORT');
  const lost=compareScan(events=>events.splice(37,1));
  assert.equal(lost.tiles[2].samples,5);
  assert.equal(lost.tiles[2].raw.samples,6);
  assert.equal(lost.tiles[3].samples,5);
  function rejects(mutate,code) {
    const changed=structuredClone(scan);
    mutate(changed.traceEvents,changed.traceEvents[2].args.tile);
    writeFileSync(tileFile,JSON.stringify(changed));
    assert.equal(cli(false,'timing',tileFile,'tiles').code,code);
  }
  for(const field of ['camera','width','height','draws','triangles','grid'])
    rejects((events,tile)=>tile[field]++,'UNPAIRED');
  rejects((events,tile)=>tile.slot=-1,'INVALID_TRACE');
  rejects(events=>events[0].args.gpu_truncated=true,'INVALID_TRACE');
  rejects(events=>events.push(events.at(-1)),'INVALID_TRACE');
  rejects(events=>events.pop(),'INCOMPLETE_REPORT');
  rejects(events=>events.splice(36),'INCOMPLETE_REPORT');
  const second=join(dir,'after.json'),after=structuredClone(trace);
  after.traceEvents=after.traceEvents.filter(e=>!(e.cat==='gpu'&&e.args.frame===13) && e.name!=='draw');
  const target=after.traceEvents.find(e=>e.cat==='frame' && e.args.frame===13);
  target.args.wall_ms=28;
  after.traceEvents.find(e=>e.cat==='frame'&&e.args.frame===14).ts+=4000;
  writeFileSync(second,JSON.stringify(after));
  const compared=cli(true,'timing',file,'worst','--against',second).comparison;
  assert.equal(compared.frame,13);
  assert.equal(compared.deltaMs,4);
  assert.equal(compared.main.find(r=>r.name==='draw').deltaMs,-5.5);
  assert.equal(compared.passes[0].deltaMs,null);
  const window=cli(true,'timing',file,'stalls','--against',second).comparison;
  assert.equal(window.excessDeltaMs,4);
  assert.equal(window.changes[0].frame,13);
  target.args.tick++;
  writeFileSync(second,JSON.stringify(after));
  assert.equal(cli(false,'timing',file,'13','--against',second).code,'INVALID_COMPARISON');
  assert.equal(cli(false,'timing',file,'stalls','--against',second).code,'INVALID_COMPARISON');
  writeFileSync(second,'{');
  assert.equal(cli(false,'timing',second,'13').code,'INVALID_TRACE');
  assert.equal(cli(false,'timing',file,'15').code,'FRAME_NOT_FOUND');
  assert.equal(cli(false,'timing',file,'3.5').code,'USAGE');
  assert.equal(cli(false,'timing',file,'worst','--budget-ms','0').code,'USAGE');
  assert.equal(cli(false,'capabilities','--budget-ms','10').code,'USAGE');
} finally { rmSync(dir,{recursive:true,force:true}); }
console.log('ok   exclusive CPU time, worker overlap, GPU samples, trace loss and CLI errors');
