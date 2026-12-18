import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { auditPlan } from '../tools/lib/visual.mjs';
import { probe } from '../tools/lib/capture.mjs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/materials-')+'/frame';
const {images,size:{w,h}}=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',
  'tests/playtests/materials.json','--gpu','both','--post','Room/Post','--at','3',
  '--views','roughness,metalness,diffuse,object_id,material_id','--out',dir],{encoding:'utf8'}));
assert.equal(images.length,12);
const masks=images.filter(i=>i.view==='object_id');
assert.equal(masks.length,2);
for (const {objects} of masks) {
  assert.equal(objects.length,8);
  assert(objects.every(o=>o.path?.startsWith('/root/Room/') && o.uid));
}
const [gl,wgpu]=masks.map(m=>new Map(m.objects.map(o=>[o.path,o.pixels])));
for (const [path,count] of gl) assert(Math.abs(count-wgpu.get(path))<w*h*.001,path);
for (const backend of ['gl','webgpu']) {
  const track=(node,minPixels,frame=5)=>auditPlan({version:1,frames:[{frame,capture:'.',backend}],
    regions:[{name:'target',node,minPixels}]},dir);
  const floor=track('/root/Room/Floor',500000).frames[0].regions[0];
  assert.equal(floor.pixels,masks.find(m=>m.backend===backend).objects[0].pixels);
  assert(track('/root/Room',w*h*.9).frames[0].regions[0].pixels>floor.pixels);
  assert.throws(()=>track('/root/Room/Floor',w*h),{code:'VISUAL_REGRESSION'});
  assert.throws(()=>track('/root/Room/Invisible',1),{code:'VISUAL_REGRESSION'});
  assert.throws(()=>track('/root/Room',1,6),{code:'INVALID_CAPTURE'});
}
// Compare reconstructed values with the authored linear materials. The
// metallic floor's diffuse component is 40% of its base color.
for (const [x,y,r,m,d,name] of [
  [.5,.92,.12,.6,[.02,.02,.024],'floor'], [.08,.45,.85,0,[.7,.06,.04],'left'],
  [.92,.45,.85,0,[.05,.45,.1],'right'], [.5,.32,.8,0,[.6,.6,.58],'back'],
]) {
  for (const frameDir of [dir,dir+"/frame-3"]) {
    const result=probe(frameDir,Math.floor(w*x),Math.floor(h*y));
    for (const backend of ['gl','webgpu']) {
      const values=result.backends[backend];
      const object=values.object;
      assert(object?.id>0 && object.path.toLowerCase().endsWith('/room/'+name),JSON.stringify({backend,name,values}));
      assert.ok(values.materialId>0 && values.material.id===values.materialId);
      assert.deepEqual(values.materialSlots,[0]);
      assert.ok(values.material.bindings.some(b=>b.path===object.path && b.uid===object.uid));
      assert.ok(Math.abs(values.material.roughness-r)<1e-5 && Math.abs(values.material.metalness-m)<1e-5);
      assert.ok(values.material.color.every((v,i)=>Math.abs(v*(1-m)-d[i])<1e-5));
      const [left,top,width,height]=object.box;
      assert(result.x>=left && result.x<left+width && result.y>=top && result.y<top+height);
      assert(object.pixels>10000 && object.pixels<=width*height);
      const actual=[values.roughness,values.metalness,...values.diffuseLinear];
      const expected=[r,m,...d];
      assert(actual.every((v,i)=>Math.abs(v-expected[i])<2/255),JSON.stringify({x,y,backend,actual,expected}));
    }
  }
}
console.log('ok   GL and WebGPU roughness, metalness, linear diffuse contribution and object IDs match scene materials');

// River Canyon uses textured and vertex-colored unlit meshes without
// normals. A G-buffer shader requiring normals gave an empty WebGPU mask.
const canyon=mkdtempSync('out/gate/canyon-objects-')+'/frame';
const result=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',
  'tests/playtests/canyon.json','--gpu','both','--post','Root/Post',
  '--views','object_id,material_id','--out',canyon],{encoding:'utf8'}));
const counts=[];
for (const backend of ['gl','webgpu']) {
  const mask=result.images.find(i=>i.view==='object_id' && i.backend===backend);
  assert(mask.objects.every(o=>o.path?.startsWith('/root/Root/')));
  const materials=result.images.find(i=>i.view==='material_id' && i.backend===backend).materials;
  assert.ok(materials.some(m=>m.map && m.bindings.length));
  assert.equal(materials.reduce((n,m)=>n+m.pixels,0),mask.objects.reduce((n,o)=>n+o.pixels,0));
  const check=auditPlan({version:1,frames:[{frame:24,capture:'.',backend}],
    regions:['Gorge','West','East','Driftwood0'].map(name=>({
      name,node:'/root/Root/'+name,requireMap:['West','East'].includes(name),minPixels:name==='Driftwood0'?500:50000
    }))},canyon);
  assert.throws(()=>auditPlan({version:1,frames:[{frame:24,capture:'.',backend}],
    regions:[{name:'cliff',node:'/root/Root/Gorge',minEdgeGap:255}]},canyon),e=>{
    const {evidence:[inside,outside],hotspot,neighbor}=e.details.issues[0];
    assert.equal(inside.path,'/root/Root/Gorge');
    assert.notEqual(inside.objectId,outside.objectId);
    assert.deepEqual([inside.x,inside.y],hotspot);
    assert.deepEqual([outside.x,outside.y],neighbor);
    assert.deepEqual(inside.materialSlots,[0]);
    return e.code==='VISUAL_REGRESSION';
  });
  counts.push(check.frames[0].regions.map(r=>r.pixels));
}
for(const [i,n] of counts[0].entries()) assert(Math.abs(counts[1][i]-n)<n*.02,JSON.stringify(counts));
console.log('ok   River Canyon unlit cliffs, textured banks and driftwood coverage match across GL and WebGPU');
