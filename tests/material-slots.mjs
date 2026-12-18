// Two pixels in opposite triangles of one mesh. The ID is a property of
// the material bound for a draw, independent of the mesh ID.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { auditPlan } from '../tools/lib/visual.mjs';
import { probe } from '../tools/lib/capture.mjs';
import assert from 'node:assert/strict';
mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/slots-')+'/frame';
const {size:{w,h}}=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',
  'tests/playtests/material-slots.json','--gpu','both','--post','Room/Post',
  '--views','object_id,material_id','--out',dir],{encoding:'utf8'}));
const at=(u,v)=>probe(dir,Math.floor(u*w),Math.floor(v*h)).backends;
const a=at(.44,.42), b=at(.56,.58);
for(const backend of ['gl','webgpu']) {
  const first=a[backend],second=b[backend];
  console.log(backend,first.objectId,second.objectId,first.material?.name,second.material?.name);
  assert.ok(first.objectId>0);
  assert.equal(first.objectId,second.objectId);
  assert.notEqual(first.materialId,second.materialId);
  assert.deepEqual(first.materialSlots,[0]);
  assert.deepEqual(second.materialSlots,[1]);
  assert.equal(first.material.name,'Copper');
  assert.equal(second.material.name,'Blue enamel');
  assert.ok(first.material.pixels>10000 && second.material.pixels>10000);
  assert.equal(first.material.pixels+second.material.pixels,first.object.pixels);
  const audit=(...rules)=>auditPlan({version:1,frames:[{frame:5,capture:'.',backend}],
    regions:rules.map((r,i)=>({name:'face'+i,node:'/root/Room',...r}))},dir);
  const [copper,blue]=audit({material:'Copper'},{material:'Blue enamel'}).frames[0].regions;
  assert.equal(copper.pixels,first.material.pixels);
  assert.deepEqual(blue.box,second.material.box);
  assert.equal(blue.pixels,second.material.pixels);
  assert.throws(()=>audit({material:'Gold'}),e=>e.code==='VISUAL_REGRESSION' && e.details.issues[0].observed===0);
  assert.throws(()=>audit({material:'Copper',minPixels:copper.pixels+1}),{code:'VISUAL_REGRESSION'});
  assert.throws(()=>audit({material:'Copper',requireMap:true,requireNormalMap:true}),e=>{
    assert.deepEqual(e.details.issues.map(i=>[i.issue,i.observed]),
      [['missing color map',copper.pixels],['missing normal map',copper.pixels]]);
    return e.code==='VISUAL_REGRESSION';
  });
  assert.throws(()=>audit({material:'Copper',requireMap:true},{material:'Blue enamel',requireNormalMap:true}),e=>{
    const issues=e.details.issues;
    assert.equal(issues.length,2);
    for(const [slot,expected] of [first,second].entries()) {
      const {evidence:[sample],hotspot}=issues[slot];
      assert.deepEqual([sample.x,sample.y],hotspot);
      assert.equal(sample.path,expected.object.path);
      assert.equal(sample.objectId,expected.objectId);
      assert.equal(sample.materialId,expected.materialId);
      assert.equal(sample.material,expected.material.name);
      assert.deepEqual(sample.materialSlots,[slot]);
      assert.equal(slot?sample.normalMap:sample.map,false);
    }
    return e.code==='VISUAL_REGRESSION';
  });
  assert.throws(()=>audit({requireMap:'false'}),{code:'INVALID_REGION'});
}
const path=dir+'/gl-material_id.passes.jsonl';
const text=readFileSync(path,'utf8');
try {
  writeFileSync(path,text.replace('Blue enamel','Changed'));
  assert.throws(()=>at(.56,.58),{code:'ARTIFACT_CHANGED'});
} finally { writeFileSync(path,text); }
