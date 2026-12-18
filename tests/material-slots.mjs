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
  '--views','object_id,material_id,bloom_off','--out',dir],{encoding:'utf8'}));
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
  const [copper,blue]=audit({material:'Copper',maxBloomSpread:1},{material:'Blue enamel',maxBloomSpread:1}).frames[0].regions;
  for(const face of [copper,blue]) {
    assert.equal(face.bloom.pixels,face.pixels);
    console.log(backend,face.material,face.pixels,face.bloom.edges,face.bloom.spread,face.bloom.peak);
    assert(face.bloom.spread>0 && face.bloom.edges>0);
    assert.equal(probe(dir,...face.bloom.hotspot).backends[backend].material.name,face.material);
  }
  // The triangle boxes overlap. Every bright pixel and both ends of
  // every washed-out edge must still belong to the requested slot.
  assert.throws(()=>audit(...[copper,blue].map(face=>({
    material:face.material,maxBloomSpread:0,maxBloomWashout:0
  }))),e=>{
    assert.equal(e.code,'VISUAL_REGRESSION');
    for(const [i,face] of [copper,blue].entries()) {
      const hits=e.details.issues.filter(issue=>issue.name==='face'+i);
      assert.equal(hits[0].observed,face.bloom.spread);
      assert.equal(hits.length,face.bloom.lost?2:1);
      for(const hit of hits) for(const pixel of hit.evidence) {
        assert.equal(pixel.material,face.material);
        assert.deepEqual(pixel.materialSlots,[i]);
      }
    }
    return true;
  });
  const tile={material:'Copper',minWorldSize:[1.49,1.49,.19],maxWorldSize:[1.51,1.51,.21]};
  const sizeRatio={reference:'/root/Room/Left',axis:'y',min:.375,max:.375};
  const [measured]=audit({...tile,sizeRatio}).frames[0].regions[0].sizes;
  assert.equal(measured.ratio.observed,.375);
  assert.equal(measured.ratio.reference.length,4);
  assert.throws(()=>audit({...tile,sizeRatio:{...sizeRatio,min:0,max:.3}}),e=>{
    const [issue]=e.details.issues;
    assert.equal(issue.issue,'mesh ratio too large');
    assert.equal(issue.reference.path,sizeRatio.reference);
    assert.equal(issue.evidence[0].material,'Copper');
    return e.code==='VISUAL_REGRESSION';
  });
  const {sizes}=audit(tile).frames[0].regions[0];
  assert.deepEqual(sizes,[{objectId:first.objectId,path:'/root/Room',worldSize:first.object.worldSize}]);
  assert.throws(()=>audit({...tile,minWorldSize:[2,1,0],maxWorldSize:[3,2,.1]}),e=>{
    assert.deepEqual(e.details.issues.map(i=>[i.axis,i.issue,i.limit,i.evidence[0].material]),
      [['x','mesh too small',2,'Copper'],['z','mesh too large',.1,'Copper']]);
    return e.code==='VISUAL_REGRESSION';
  });
  assert.throws(()=>audit({maxWorldSize:[0,0,0]}),e=>e.code==='VISUAL_REGRESSION' &&
    e.details.issues.some(i=>i.objectId===first.objectId && i.evidence[0].objectId===first.objectId));
  for(const minWorldSize of [[0,0],[-1,0,0],[2,1,1],null])
    assert.throws(()=>audit({...tile,minWorldSize}),{code:'INVALID_REGION'});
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
