// Device-free by default. Pass --gpu on a graphics host. A surveyed surface with a UV cut and an outlier that
// must not shift the ground or center. Millimeters far from the origin.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {writePng} from '../tools/lib/png.mjs';

const dir=mkdtempSync(join(tmpdir(),'cw-scan-'));
const input=join(dir,'test.ply'),atlas=join(dir,'atlas.png');
let counter=0;
function run(ok,...args) {
  const r=spawnSync(process.execPath,['tools/cw.mjs',...args,'--out',join(dir,String(++counter))],
    {encoding:'utf8',timeout:30000});
  assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
  const result=JSON.parse(r.stdout);
  assert.equal(result.ok,ok);
  return result;
}
const convert=(ok,...args)=>run(ok,'scan',input,'--up','z','--scale','.001',...args);
const header=`ply
format ascii 1.0
element vertex 5
property double x
property double y
property double z
property uchar red
property uchar green
property uchar blue
element face 3
property list uchar int vertex_indices
property list uchar float texcoord
end_header
`;
const vertices=[[5000000000,0,20],[5000001000,0,20],[5000001000,1000,20],[5000000000,1000,20],[0,0,-100000]]
  .map(row=>[...row,128,255,0]);
const faces=[[3,0,0,1,6,0,0,0,0,1,0],[3,0,1,2,6,0,0,1,0,1,1],[3,0,2,3,6,.25,0,1,1,0,1]];
const ascii=header+[...vertices,...faces].map(r=>r.join(' ')).join('\n')+'\n';
function binary(big) {
  const chunks=[Buffer.from(header.replace('ascii',big?'binary_big_endian':'binary_little_endian'))];
  function put(value,kind,width) {
    const b=Buffer.alloc(width);
    b['write'+kind+(width===1?'':big?'BE':'LE')](value);
    chunks.push(b);
  }
  for(const row of vertices) row.forEach((v,i)=>i<3?put(v,'Double',8):put(v,'UInt8',1));
  for(const row of faces) row.forEach((v,i)=>i===0||i===4?put(v,'UInt8',1):put(v,i<4?'Int32':'Float',4));
  return Buffer.concat(chunks);
}
function glb(result) {
  const b=readFileSync(join(result.dir,result.model));
  const end=20+b.readUInt32LE(12),model=JSON.parse(b.toString('utf8',20,end));
  const attributes=model.meshes[0].primitives[0].attributes;
  return {model,attributes,read:(name,i)=>{
    const a=model.accessors[attributes[name]];
    return b.readFloatLE(end+8+model.bufferViews[a.bufferView].byteOffset+4*i);
  }};
}
try {
  writeFileSync(input,ascii);
  const a=convert(true);
  assert.deepEqual(a.origin,[5000000500,500,20]);
  assert.deepEqual(a.min,[-.5,0,-.5]);
  assert.deepEqual(a.max,[.5,0,.5]);
  assert.deepEqual([a.unusedVertices,a.removedTriangles,a.triangles,a.seamSplits,a.vertices],[1,1,2,1,5]);
  const mesh=glb(a);
  assert.equal(mesh.read('NORMAL',1),1);
  assert(Math.abs(mesh.read('COLOR_0',0)-.21586)<.00001);
  assert.equal(mesh.read('TEXCOORD_0',1),1);
  for(const big of [true,false]) {
    writeFileSync(input,binary(big));
    assert.equal(convert(true).modelSha256,a.modelSha256);
  }
  writePng(atlas,2,2,new Uint8Array(16).fill(255));
  writeFileSync(input,ascii.replace('element vertex','comment TextureFile ../../secret.png\nelement vertex'));
  assert.equal(convert(false).code,'INVALID_SCAN');
  const textured=convert(true,'--texture',atlas);
  assert.equal(glb(textured).attributes.COLOR_0,undefined);
  assert.equal(glb(textured).model.images[0].mimeType,'image/png');
  const result=run(true,'assets',join(textured.dir,textured.roots),'--collision',textured.model);
  assert.equal(result.totals.triangles,2);
  assert.equal(result.totals.collapsedUvTriangles,0);
  assert.deepEqual(result.collision.min,a.min);
  assert.deepEqual(result.collision.max,a.max);
  for(const bad of [binary(false).subarray(0,-1),ascii.replace('3 0 1 2','3 0 1 5'),
    ascii.replace('3 0 1 2','4 0 1 2'),ascii.replace('5000000000','nan'),
    ascii.replace('vertex 5','vertex 999999999'),ascii+'junk',header.split('element face')[0]+'end_header\n']) {
    writeFileSync(input,bad);
    assert.equal(convert(false).code,'INVALID_SCAN');
  }
  writeFileSync(input,ascii);
  assert.equal(run(false,'scan',input,'--scale','1e-70').code,'INVALID_SCAN');
  assert.equal(convert(false,'--texture',input).code,'INVALID_SCAN');
  assert.equal(run(false,'scan',input,'--scale=-1').code,'USAGE');
  assert.equal(run(false,'assets',input,'--up','z').code,'USAGE');
  const sample=run(true,'scan','tests/fixtures/scan.ply','--up','z','--scale','.001');
  assert.equal(sample.vertices,6);
  assert.equal(sample.triangles,8);
  if(process.argv.includes('--gpu')) {
    const views=[];
    for(const gpu of ['gl','webgpu']) {
      const {turntable}=run(true,'assets',join(sample.dir,sample.roots),'--turntable',sample.model,'--gpu',gpu);
      assert.equal(turntable.views.length,12);
      // One mesh draw and a fullscreen triangle.
      assert(turntable.views.every(v=>!v.clipped && v.visible>10000 && v.calls===2 && v.triangles===9),JSON.stringify(turntable.views));
      views.push(turntable.views);
    }
    for(const [i,v] of views[0].entries()) assert(Math.abs(v.visible-views[1][i].visible)<100);
    console.log('ok   vertex color turntable on GL and WebGPU');
  }
  console.log('ok   PLY encodings, grounding, normals, color, UV seams, texture, collision and malformed records');
} finally { rmSync(dir,{recursive:true,force:true}); }
