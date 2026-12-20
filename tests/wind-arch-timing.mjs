// Run manually on one GPU lane. Compare identical ticks, excluding the
// initial fills and last screenshot. Timings are observations, not CI limits.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {captureApp,gpu} from './lib/render-capture.mjs';

const prefix=resolve('out/gate/wind-timing-'+gpu);
const warm=20, end=720;
const report={gpu,firstTick:warm+1,lastTick:end,runs:[]};
const all={predict:[],reactive:[]};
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
  return {frameMs:stats(rows.map(r=>r.frame)),fixedMs:stats(rows.map(r=>r.fixed)),
    replacementFrameMs:stats(changes.map(r=>r.frame)),
    replacementFixedMs:stats(changes.map(r=>r.fixed)),
    otherFixedMs:stats(rows.filter(r=>!r.build).map(r=>r.fixed))};
}
for (const mode of ['reactive','predict','predict','reactive']) {
  const name=mode+'-'+report.runs.length;
  const trace=prefix+'-'+name+'.json',state=trace+'l';
  delete process.env.ARCH_REACTIVE;
  delete process.env.ARCH_COARSE;
  const shot=captureApp('wind_arch','wind-timing',name,{
    ...(mode==='reactive'?{ARCH_REACTIVE:'1'}:{}),
    CW_PROFILE_TRACE:trace,CW_PROFILE_TRACE_START:String(warm),CW_PROFILE_TRACE_FRAMES:String(end-warm),
    CW_STATE_TRACE:state,CW_TRACE_FIELDS:'arch.tick arch.turn arch.builds arch.drops arch.instances arch.hits arch.failures'
  },end+1,'native');
  assert.equal(shot.state['arch.failures'],0);
  const states=readFileSync(state,'utf8').trim().split('\n').map(line=>JSON.parse(line).state);
  assert.equal(states.length,end+1);
  assert.equal(states[end-1]['arch.hits']>0,mode==='predict');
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
    return {tick:t+1,build:states[t]['arch.builds']>states[t-1]['arch.builds'],
      fixed:fixed[i].dur/1000,frame:f.dur/1000};
  });
  all[mode].push(...rows);
  report.runs.push({name,...summarize(rows)});
}
for(const [mode,rows] of Object.entries(all)) {
  report[mode]=summarize(rows);
  console.log(gpu,mode,report[mode]);
}
writeFileSync(prefix+'.json',JSON.stringify(report,null,2)+'\n');
