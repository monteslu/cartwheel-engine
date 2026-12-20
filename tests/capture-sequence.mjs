// A camera move and a temporary occlusion, captured without restarting
// the game for each sample. Requires a graphics host with both backends.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {explainVisibility} from '../tools/lib/visibility.mjs';
import {auditPlan} from '../tools/lib/visual.mjs';
import {probe} from '../tools/lib/capture.mjs';

mkdirSync('out/gate',{recursive:true});
const root=mkdtempSync('out/gate/sequence-');
function run(plan,post,name,at) {
  const file=join(root,name+'.json');
  writeFileSync(file,JSON.stringify(plan));
  const r=spawnSync(process.execPath,['tools/cw.mjs','capture',file,'--gpu','both','--post',post,
    '--views','object_id','--out',join(root,name),...(at?['--at',at]:[])],{encoding:'utf8'});
  assert.equal(r.status,0,r.stdout+r.stderr);
  return JSON.parse(r.stdout);
}
const room={version:1,app:'gi_room',frames:10,env:{GI_NONE:'1'},fields:['gi.tick'],
  commands:'@5 set Room/Gold position vec3(0, 2, -6);@8 set Room/Gold position vec3(2.4, 0.7, 4.3)'};
const shots=run(room,'Room/Post','room','3,4,6,7,9,10');
assert.deepEqual(shots.samples.map(s=>s.frame),[3,4,6,7,9]);
const final=run(room,'Room/Post','single');
assert.deepEqual(shots.images.map(i=>i.sha256),final.images.map(i=>i.sha256));
function frames(result,backend) {
  return [...result.samples,{frame:result.frames,path:'.'}].map(({frame,path})=>({frame,backend,capture:path}));
}
for (const backend of ['gl','webgpu']) {
  const regions=[{name:'ball',node:'/root/Room/Gold',minPixels:50000}];
  assert.throws(()=>auditPlan({version:1,frames:frames(shots,backend),regions},shots.dir),e=>{
    assert.equal(e.code,'VISUAL_REGRESSION');
    assert.deepEqual(e.details.issues.map(i=>[i.frame,i.observed]),[[6,0],[7,0]]);
    return true;
  });
  const at=(n)=>probe(join(shots.dir,'frame-'+n),1500,675).backends[backend].object?.path;
  assert.equal(at(4),'/root/Room/Gold');
  assert.notEqual(at(6),'/root/Room/Gold');
  assert.equal(at(9),'/root/Room/Gold');
}
console.log('ok   temporary occlusion, reappearance and final frame parity');
const river=run(JSON.parse(readFileSync('tests/playtests/canyon.json')),'Root/Post','river','3,12,23');
const logNode='/root/Root/Driftwood0';
const outline=explainVisibility(river.dir,logNode,undefined,true,{weakGap:32});
for (const backend of ['gl','webgpu']) {
  const regions=[{name:'log',node:logNode,minPixels:500,weakOutline:{below:32,maxConnected:100000}}];
  const plan={version:1,frames:frames(river,backend),regions};
  const tracked=auditPlan(plan,river.dir).frames.map(f=>f.regions[0]);
  assert.notDeepEqual(tracked[0].box,tracked.at(-1).box);
  const patches=tracked.map(r=>r.silhouette.weakOutline);
  assert.deepEqual(patches,outline.timeline.map(f=>f.backends[backend].weakOutline));
  const peak=Math.max(...patches.map(p=>p.largest));
  assert(peak>0);
  console.log(backend,'driftwood weak boundary edges',patches.map(p=>p.largest));
  assert.throws(()=>auditPlan({...plan,regions:[{...regions[0],weakOutline:{below:32,maxConnected:peak-1}}]},river.dir),e=>{
    const issue=e.details.issues[0];
    assert.equal(issue.issue,'connected weak outline');
    assert.equal(issue.observed,peak);
    const [,folder,x,y]=issue.probe;
    assert(probe(folder,+x,+y).backends[backend].object.path.startsWith(logNode));
    return e.code==='VISUAL_REGRESSION';
  });
  for(const view of ['color','object_id']) {
    const path=join(river.dir,'frame-12',backend+'-'+view+'.png');
    const saved=readFileSync(path);
    try {
      writeFileSync(path,readFileSync(join(river.dir,backend+'-'+view+'.png')));
      assert.throws(()=>auditPlan(plan,river.dir),{code:'ARTIFACT_CHANGED'});
      assert.throws(()=>probe(join(river.dir,'frame-12'),0,0),{code:'ARTIFACT_CHANGED'});
    } finally { writeFileSync(path,saved); }
  }
}
console.log('ok   moving camera, first-frame visibility and substituted image rejection');

// Force two opaque surfaces to alternate at a known pixel. The apparent
// ownership changes even if a color-only comparison cannot separate them.
const blink=run({...room,frames:8,commands:[5,6,7,8].map(t=>
  '@'+t+' set Room/Gold position '+(t%2?'vec3(0, 2, -6)':'vec3(2.4, 0.7, 4.3)')).join(';')},
  'Room/Post','blink','3,4,5,6,7');
for(const backend of ['gl','webgpu']) {
  const series=frames(blink,backend);
  const regions=[{name:'ball',box:[1490,665,20,20],maxObjectFlicker:0}];
  const audit=frames=>auditPlan({version:1,frames,regions},blink.dir);
  assert.equal(audit(series.slice(0,4)).frames[3].regions[0].objectFlicker.pixels,0);
  assert.throws(()=>audit(series),e=>{
    assert.equal(e.code,'VISUAL_REGRESSION');
    const hit=e.details.issues[0];
    console.log(backend,hit.frame,hit.observed,hit.samples[0]);
    assert.equal(hit.frame,7);
    assert.ok(hit.samples[0].paths.includes('/root/Room/Gold'));
    assert.ok(hit.samples[0].ids.every(Boolean));
    return true;
  });
  assert.throws(()=>audit(series.slice(-4).map((p,i)=>({...p,cut:i===2}))),{code:'MISSING_OBJECT_WINDOW'});
}

// With two frames per pose the ordinary adjacent-frame test should
// stay quiet. An opt-in hold still locates the final reversal.
const held=run({...room,commands:[5,7,9].map(t=>
  '@'+t+' set Room/Gold position '+(t===7?'vec3(2.4, 0.7, 4.3)':'vec3(0, 2, -6)')).join(';')},
  'Room/Post','held','4,5,6,7,8,9');
for(const backend of ['gl','webgpu']) {
  const series=frames(held,backend);
  const inspect=(frames,flickerHold)=>auditPlan({version:1,frames,
    regions:[{name:'ball',box:[1490,665,20,20],maxObjectFlicker:0.1,maxShimmer:0.1,flickerHold}]},held.dir);
  inspect(series,0);
  assert.throws(()=>inspect(series,1),e=>{
    assert.equal(e.code,'VISUAL_REGRESSION');
    assert.deepEqual(e.details.issues.map(i=>[i.issue,i.from,i.frame]),[['alternating visible objects',4,9],['possible shimmer',4,9]]);
    const [objects,color]=e.details.issues;
    for (const issue of [objects,color])
      assert.deepEqual(issue.sequence.observations.map(p=>p.frame),[4,5,7,9]);
    for(const point of objects.sequence.observations) {
      const [cmd,dir,x,y]=point.probe;
      assert.equal(cmd,'probe');
      assert.equal(point.backend,backend);
      assert.equal(probe(dir,+x,+y).backends[backend].object.id,point.objectId);
    }
    return true;
  });
  assert.throws(()=>inspect(series.map((f,i)=>i%2?{...f,backend:backend==='gl'?'webgpu':'gl'}:f),1),
    {code:'MISSING_OBJECT_WINDOW'});
}
console.log('ok   held poses, exact reversal frames and backend boundaries');
