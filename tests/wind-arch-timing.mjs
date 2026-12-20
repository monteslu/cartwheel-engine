// Run manually on one GPU lane. Compare identical ticks, excluding the
// initial fills and last screenshot. Timings are observations, not CI limits.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
// Recheck existing profiler + debug trace pairs without launching a host.
const offline=process.argv.indexOf('--from');
if(offline>=0) assert.ok(process.argv[offline+1] && !process.argv[offline+1].startsWith('--'),'--from TRACE_DIRECTORY');
const {captureApp,gpu}=offline<0 ? await import('./lib/render-capture.mjs')
  : {gpu:process.argv[process.argv.indexOf('--gpu')+1]};
assert.ok(['gl','webgpu'].includes(gpu),'Specify --gpu gl or --gpu webgpu');
const prefix=resolve(offline<0?'out/gate':process.argv[offline+1],'wind-timing-'+gpu);
const warm=20, end=720;
const report={gpu,firstTick:warm+1,lastTick:end,runs:[]};
const all={predict:[],reactive:[],planes:[]};
let reference;
function stats(values) {
  const sorted=values.slice().sort((a,b)=>a-b);
  assert.ok(sorted.length && sorted.every(n=>Number.isFinite(n) && n>=0));
  const p=q=>sorted[Math.ceil(q*sorted.length)-1];
  return {n:values.length,mean:values.reduce((a,b)=>a+b,0)/values.length,
    median:p(.5),p95:p(.95),p99:p(.99),max:p(1)};
}
function summarize(rows) {
  const changes=rows.filter(r=>r.build);
  const complete=rows.filter(r=>r.wall!==null);
  return {wallMs:stats(complete.map(r=>r.wall)),replacementWallMs:stats(complete.filter(r=>r.build).map(r=>r.wall)),
    frameMs:stats(rows.map(r=>r.frame)),fixedMs:stats(rows.map(r=>r.fixed)),
    replacementFrameMs:stats(changes.map(r=>r.frame)),
    replacementFixedMs:stats(changes.map(r=>r.fixed)),
    otherFixedMs:stats(rows.filter(r=>!r.build).map(r=>r.fixed))};
}
for (const mode of ['reactive','planes','predict','predict','planes','reactive']) {
  const name=mode+'-'+report.runs.length;
  const trace=prefix+'-'+name+'.json',state=trace+'l';
  if(offline<0) {
    delete process.env.ARCH_PLANES_ONLY;
    delete process.env.ARCH_REACTIVE;
    delete process.env.ARCH_COARSE;
    const shot=captureApp('wind_arch','wind-timing',name,{
      ...(mode==='planes'?{ARCH_PLANES_ONLY:'1'}:{}),
      ...(mode==='reactive'?{ARCH_REACTIVE:'1'}:{}),
      CW_PROFILE_TRACE:trace,CW_PROFILE_TRACE_START:String(warm),CW_PROFILE_TRACE_FRAMES:String(end-warm),
      CW_STATE_TRACE:state,CW_TRACE_FIELDS:'arch.tick arch.turn arch.builds arch.drops arch.instances arch.hits arch.failures arch.shaded_ahead'
    },end+1,'native');
    assert.equal(shot.state['arch.failures'],0);
  }
  const states=readFileSync(state,'utf8').trim().split('\n').map(line=>JSON.parse(line).state);
  assert.equal(states.length,end+1);
  assert.ok(states.every(s=>s['arch.failures']===0));
  assert.equal(states[end-1]['arch.hits']>0,mode!=='reactive');
  assert.equal(states[end-1]['arch.shaded_ahead']>0,mode==='predict');
  const route=states.map(s=>[s['arch.turn'],s['arch.builds'],s['arch.drops'],s['arch.instances']]);
  reference??=route;
  assert.deepEqual(route,reference);
  const {traceEvents}=JSON.parse(readFileSync(trace));
  const frames=traceEvents.filter(e=>e.cat==='frame');
  const fixed=traceEvents.filter(e=>e.name==='fixed_update').sort((a,b)=>a.ts-b.ts);
  assert.equal(frames.length,end-warm);
  assert.equal(fixed.length,frames.length);
  const rows=frames.map((f,i)=>{
    const t=f.args.tick;
    assert.equal(t,warm+i);
    assert.equal(f.args.ticks,1);
    assert.equal(states[t]['arch.tick'],t+1);
    assert.ok(fixed[i].ts>=f.ts && fixed[i].ts+fixed[i].dur<=f.ts+f.dur+.002);
    // The trace stops before the next frame closes the final interval.
    assert.equal(f.args.wall_complete,i+1<frames.length);
    if(f.args.wall_complete) {
      const delta=(frames[i+1].ts-f.ts)/1000;
      assert.ok(Math.abs(f.args.wall_ms-delta)<.0001);
    }
    return {tick:t+1,wall:f.args.wall_complete?f.args.wall_ms:null,build:states[t]['arch.builds']>states[t-1]['arch.builds'],
      fixed:fixed[i].dur/1000,frame:f.dur/1000};
  });
  all[mode].push(...rows);
  report.runs.push({name,...summarize(rows)});
}
for(const [mode,rows] of Object.entries(all)) {
  report[mode]=summarize(rows);
  if(offline<0) console.log(gpu,mode,report[mode]);
}
if(offline>=0) console.log(JSON.stringify(report));
else writeFileSync(prefix+'.json',JSON.stringify(report,null,2)+'\n');
