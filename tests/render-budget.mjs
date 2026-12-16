// A one-frame bake is invisible in the final frame. Both backends must
// preserve its cost and frame even when only the last image is saved.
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
    '--post','Room/Post','--views','color','--limits',dir+'/limits.json','--out',dir+'/'+name],{encoding:'utf8'});
  console.log(name,r.stdout.slice(-1100),r.stderr.slice(-300));
  const result=JSON.parse(r.stdout);
  assert.equal(r.status,result.ok?0:1);
  return result;
}
const fail=capture('fail',{grid_updates:74});
assert.equal(fail.code,'RENDER_BUDGET');
assert.deepEqual(fail.violations,['gl','webgpu'].map(backend=>({
  backend,metric:'grid_updates',limit:74,value:75,frame:1,tick:1
})));
assert.deepEqual(JSON.parse(readFileSync(dir+'/fail/capture.json')).violations,fail.violations);
for (const {work,peaks} of fail.images) {
  assert.equal(work.grid_updates,1);
  assert.equal(work.grid_deferred,1);
  assert.equal(work.tick,8);
  assert(work.draw_calls>0 && work.triangles>0);
  assert.deepEqual(peaks.metrics.grid_deferred,{value:1,frame:8,tick:8});
}
assert(capture('pass',{grid_updates:75,grid_deferred:1}).ok);
assert.equal(capture('reset',{grid_updates:75},'@5 perf reset').code,'INCOMPLETE_REPORT');
assert.equal(capture('invalid',{grid_update:0}).code,'INVALID_LIMITS');

for (const gpu of ['gl','webgpu']) {
  const file=dir+'/'+gpu+'.jsonl';
  const r=spawnSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,
    '--app','procedural_lod','--frames','8','--end-cmds','perf render 7;perf slow 1;perf peaks;perf render;perf',
    '--end-out',file],{encoding:'utf8',env:{...process.env,PL_CHUNKS:'1',PL_BUDGET:'4',PL_RIM:'1'}});
  assert.equal(r.status,0,r.stderr);
  const [previous,slow,peaks,last,current]=readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
  console.log(gpu,previous,peaks.metrics.lod_peak_px);
  assert.deepEqual(previous,slow.slowest.work);
  assert.equal(previous.frame,7);
  assert.equal(last.frame,8);
  assert.equal(last.triangles,current.triangles);
  assert.equal(last.draw_calls,current.draw_calls);
  const lod=peaks.metrics.lod_peak_px;
  assert(lod.value>0 && lod.value<=4 && lod.value>=previous.lod_peak_px);
  assert(lod.level>0 && lod.chunk>=0 && /^\d+$/.test(lod.mesh));
}
