// Two startup bakes are invisible in the final frame. Both backends must
// preserve their costs and frames even when only the last image is saved.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/render-budget-');
const plan={version:1,app:'gi_room',frames:8,env:{GI_DIRTY:'8'},fields:['cw.tick','gi.tick']};
function capture(name,budget,commands) {
  writeFileSync(dir+'/plan.json',JSON.stringify({...plan,commands}));
  writeFileSync(dir+'/limits.json',JSON.stringify(budget));
  const r=spawnSync(process.execPath,['tools/cw.mjs','capture',dir+'/plan.json','--gpu','both',
    '--post','Room/Post','--views','color','--at','violations','--limits',dir+'/limits.json','--out',dir+'/'+name],{encoding:'utf8'});
  console.log(name,r.stdout.slice(-1100),r.stderr.slice(-300));
  const result=JSON.parse(r.stdout);
  assert.equal(r.status,result.ok?0:1);
  return result;
}
const fail=capture('fail',{grid_updates:74});
assert.equal(fail.code,'RENDER_BUDGET');
assert.deepEqual(fail.violations,['gl','webgpu'].map(backend=>({
  backend,metric:'grid_updates',limit:74,value:75,frame:1,tick:1,over:2,first:{value:75,frame:1,tick:1}
})));
assert.deepEqual(JSON.parse(readFileSync(dir+'/fail/capture.json')).violations,fail.violations);
for (const {work,peaks} of fail.images) {
  assert.equal(work.grid_updates,1);
  assert.equal(work.grid_deferred,1);
  assert.equal(work.tick,8);
  assert.ok(work.target_bytes>0);
  assert.equal(work.asset_bytes,work.texture_bytes+work.geometry_bytes);
  assert.equal(work.target_excess_bytes,0);
  assert.equal(work.target_trim_bytes,0);
  assert(work.draw_calls>0 && work.triangles>0);
  assert.deepEqual(peaks.metrics.grid_deferred,{value:1,frame:8,tick:8});
}
function offline(budget,...options) {
  writeFileSync(dir+'/limits.json',JSON.stringify(budget));
  const r=spawnSync(process.execPath,['tools/cw.mjs','budget',dir+'/fail','--limits',dir+'/limits.json',...options],{encoding:'utf8'});
  const result=JSON.parse(r.stdout);
  assert.equal(r.status,result.ok?0:1);
  return result;
}
const memory=offline({target_bytes:1});
assert.equal(memory.code,'RENDER_BUDGET');
for (const v of memory.violations) {
  assert.equal(v.over,8);
  assert.equal(v.first.frame,1);
  assert.equal(v.value,fail.images.find(i=>i.backend===v.backend).peaks.metrics.target_bytes.value);
}
assert.deepEqual(fail.violationFrames,[1]);
assert.deepEqual(fail.samples,[{frame:1,path:'frame-1'}]);
const first=JSON.parse(readFileSync(dir+'/fail/frame-1/capture.json'));
assert.deepEqual(first.images.map(i=>[i.backend,i.work.grid_updates]),[['gl',75],['webgpu',75]]);
assert.deepEqual(offline({grid_updates:74}).violations,fail.violations);
assert(offline({grid_updates:{max:1,from:3}}).ok);
assert(offline({grid_deferred:{max:0,to:7}}).ok);
assert.equal(offline({grid_updates:{max:1,from:9}}).code,'INVALID_LIMITS');
const later=offline({grid_updates:{max:0,from:3}});
assert.equal(later.code,'RENDER_BUDGET');
for (const violation of later.violations) assert.equal(violation.first.frame,8);
// Both runs peak at 75. Only one has extra lighting work in gameplay.
plan.env.GI_DIRTY='1';
assert(capture('baseline',{grid_updates:75}).ok);
plan.env.GI_DIRTY='8';
const inspect=spawnSync(process.execPath,['tools/cw.mjs','budget',dir+'/fail','--against',dir+'/baseline'],{encoding:'utf8'});
assert.equal(inspect.status,0,inspect.stdout+inspect.stderr);
const differences=JSON.parse(inspect.stdout).differences;
for (const backend of ['gl','webgpu']) {
  const {increase}=differences[backend].changes.find(c=>c.metric==='grid_updates');
  assert.equal(increase.frames,1);
  assert.deepEqual(increase.peak,{frame:8,tick:8,baseline:0,candidate:1,delta:1});
  assert.deepEqual(increase.longest,{from:8,through:8,frames:1,endedAt:null});
}
const paired=offline({grid_updates:{maxIncrease:0}},'--against',dir+'/baseline');
assert.equal(paired.code,'RENDER_BUDGET',JSON.stringify(paired));
assert.deepEqual(paired.violations.map(v=>[v.backend,v.frame,v.value,v.baseline,v.candidate,v.over]),
  [['gl',8,1,0,1,1],['webgpu',8,1,0,1,1]]);
assert(offline({grid_updates:{maxIncrease:1}},'--against',dir+'/baseline').ok);
assert.equal(offline({grid_updates:{maxIncrease:1}}).code,'INVALID_LIMITS');
writeFileSync(dir+'/baseline/cpu/input.json','[{"frame":3,"keys":["a"]}]');
assert.equal(offline({grid_updates:{maxIncrease:1}},'--against',dir+'/baseline').code,'UNPAIRED');
// Change a non-peak value. Even with a permissive limit it must invalidate the digest.
const trace=dir+'/fail/webgpu-color.jsonl';
const lines=readFileSync(trace,'utf8').trim().split('\n').map(JSON.parse);
lines[3].work.grid_updates=2;
writeFileSync(trace,lines.map(row=>JSON.stringify(row)).join('\n')+'\n');
assert.equal(offline({grid_updates:75}).code,'INVALID_CAPTURE');
const pass=capture('pass',{grid_updates:75,grid_deferred:1});
assert(pass.ok && !pass.samples);
assert.deepEqual(pass.violationFrames,[]);
const last=capture('last',{grid_deferred:0});
assert.equal(last.code,'RENDER_BUDGET');
assert.deepEqual(last.violationFrames,[8]);
assert(!last.samples);
assert.equal(capture('reset',{grid_updates:75},'@5 perf reset').code,'INCOMPLETE_REPORT');
assert.equal(capture('invalid',{grid_update:0}).code,'INVALID_LIMITS');

for (const gpu of ['gl','webgpu']) {
  const file=dir+'/'+gpu+'.jsonl';
  const r=spawnSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,
    '--app','procedural_lod','--frames','8','--end-cmds','perf render 7;perf slow 1;perf peaks;perf render;perf;pipeline memory',
    '--end-out',file],{encoding:'utf8',env:{...process.env,PL_CHUNKS:'1',PL_BUDGET:'4',PL_RIM:'1'}});
  assert.equal(r.status,0,r.stderr);
  const [previous,slow,peaks,last,current,targets]=readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
  console.log(gpu,previous,peaks.metrics.lod_peak_px);
  assert.deepEqual(previous,slow.slowest.work);
  assert.equal(previous.frame,7);
  assert.equal(last.frame,8);
  assert.equal(targets.total, last.target_bytes);
  assert.equal(targets.pooled+targets.persistent+targets.warm+targets.msaa, targets.total);
  assert.equal(targets.over_budget,false);
  assert.ok(targets.largest_key && targets.largest_bytes>0);
  assert.equal(last.triangles,current.triangles);
  assert.equal(last.draw_calls,current.draw_calls);
  const lod=peaks.metrics.lod_peak_px;
  assert(lod.value>0 && lod.value<=4 && lod.value>=previous.lod_peak_px);
  assert(lod.level>0 && lod.chunk>=0 && /^\d+$/.test(lod.mesh));
}
