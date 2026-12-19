// A fixed viewpoint and lighting isolate the effect of changing the LOD
// budget. Color, object and material masks must switch on the same tick.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {auditPlan} from '../tools/lib/visual.mjs';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/lod-switch-')+'/frame';
const result=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture','tests/playtests/lod-switch.json',
  '--gpu','both','--post','Room/Post','--views','lod,material_id','--at','3,4,5,6,7','--out',dir],{encoding:'utf8'}));
for(const backend of ['gl','webgpu']) {
  const node='/root/Room/Gold';
  const frames=[...result.samples,{frame:7,path:'.'}].map(({frame,path})=>({frame,capture:path,backend}));
  const shots=frames.map(({capture})=>JSON.parse(readFileSync(dir+'/'+capture+'/capture.json')).images.filter(i=>i.backend===backend));
  for(const view of ['color','object_id','material_id','lod']) {
    const hashes=shots.map(images=>images.find(i=>i.view===view).sha256);
    assert.notEqual(hashes[1],hashes[2]);
    assert.deepEqual(hashes,[hashes[0],hashes[0],hashes[2],hashes[2],hashes[0]]);
  }
  for(const [index,images] of shots.entries()) {
    const gold=images.find(i=>i.view==='object_id').objects.find(o=>o.path===node);
    assert.equal(gold.lod,[0,0,3,3,0][index]);
    const {legend,source}=images.find(i=>i.view==='lod');
    assert.equal(source,backend+'-object_id.png');
    assert.ok(legend.levels.find(l=>l.level===gold.lod).pixels>=gold.pixels);
    assert.equal(legend.levels.reduce((n,l)=>n+l.pixels,legend.background.pixels+legend.unknown.pixels),
      result.size.w*result.size.h);
    const material=images.find(i=>i.view==='material_id').materials.find(m=>m.bindings?.some(b=>b.path===node));
    assert.equal(gold.pixels,material.pixels);
  }
  const limit=maxLodLevel=>auditPlan({version:1,frames,regions:[{name:'gold',node,maxLodLevel}]},dir);
  assert.deepEqual(limit(3).frames.map(f=>f.regions[0].lodLevels[0].level),[0,0,3,3,0]);
  assert.throws(()=>limit(2),e=>e.code==='VISUAL_REGRESSION' && e.details.issues.map(i=>i.frame).join(',')==='5,6');
  assert.throws(()=>limit(-1),{code:'INVALID_REGION'});
  const audit=(maxLodPop,series=frames)=>auditPlan({version:1,frames:series,regions:[{name:'gold',node,maxLodPop}]},dir);
  const changes=audit(1).frames.flatMap(f=>f.regions[0].lod?.changes??[]);
  assert.deepEqual(changes.map(c=>[c.from,c.to]),[[0,3],[3,0]]);
  for(const c of changes) {
    assert.ok(c.silhouette>10000 && c.color>5000 && c.samples.length===8);
    assert.equal(c.fraction,(c.silhouette+c.color)/c.pixels);
  }
  assert.throws(()=>audit(0),e=>e.code==='VISUAL_REGRESSION' && e.details.issues.map(i=>i.frame).join(',')==='5,7');
  assert.throws(()=>audit(0,[frames[0],{...frames[1],cut:true}]),{code:'MISSING_LOD_WINDOW'});
  assert.throws(()=>audit(2),{code:'INVALID_REGION'});
  console.log(backend,changes[0].fraction);
}
