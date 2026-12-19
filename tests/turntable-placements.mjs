// Compare static counts with actual submissions. Every triangle is inside
// the frustum, with no LODs or shadow passes. Repeated placements batch automatically.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const [, ,dir,cli='tools/cw.mjs']=process.argv;
mkdirSync(dir);
const model='discs.gltf',manifest=join(dir,'roots.txt');
const data=[0,1,0,0,1,0,0,1,0],accessors=[],bufferViews=[];
function stream(offset) {
  const bufferView=bufferViews.length;
  bufferViews.push({buffer:0,byteOffset:offset*4,byteLength:36});
  accessors.push({bufferView,type:'VEC3',count:3,componentType:5126});
  return bufferView;
}
const NORMAL=stream(0);
const edge=i=>[Math.cos(i*Math.PI/35),0,Math.sin(i*Math.PI/35)];
const primitives=Array.from({length:70},(_,i)=>{
  const POSITION=stream(data.length);
  data.push(0,0,0,...edge(i+1),...edge(i));
  return {attributes:{POSITION,NORMAL},material:0};
});
const bytes=Buffer.from(new Float32Array(data).buffer);
const g={asset:{version:'2.0'},buffers:[{uri:'vertices.bin',byteLength:bytes.length}],
  bufferViews,accessors,materials:[{pbrMetallicRoughness:{metallicFactor:0}}],
  meshes:[{primitives},{primitives:[primitives[0]]}],
  nodes:[{mesh:0,translation:[-2.5,0,0],children:[2]},{mesh:0},{mesh:1,translation:[0,1,0]}],
  scenes:[{nodes:[0,1]}]};
writeFileSync(manifest,model+'\n');
writeFileSync(join(dir,model),JSON.stringify(g));
writeFileSync(join(dir,'vertices.bin'),bytes);
for(const gpu of ['gl','webgpu']) {
  const out=join(dir,gpu);
  const result=JSON.parse(execFileSync(process.execPath,[cli,'assets',manifest,'--out',out,
    '--turntable',model,'--gpu',gpu],{encoding:'utf8',timeout:180000}));
  const inventory=JSON.parse(readFileSync(join(out,'assets.json'))).inventory;
  const geom=inventory.find(item=>item.path===model).geometry;
  assert.equal(geom.triangles,71);
  assert.equal(geom.sceneTriangles,141);
  assert.equal(geom.scenePrimitives,141);
  assert.equal(result.turntable.views.length,12);
  for(const view of result.turntable.views) {
    // three.c counts the sRGB output pass as one triangle and one call.
    // The 70 shared pairs batch into 70 draws plus one attached triangle.
    assert.equal(view.triangles,geom.sceneTriangles+1);
    assert.equal(view.calls,72);
    assert(view.visible>0 && !view.clipped);
  }
  console.log(gpu,'matched all 141 submitted triangles in 12 views');
}
