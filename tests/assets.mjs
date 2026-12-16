import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(),'cw-assets-'));
const save = (name,value) => writeFileSync(join(dir,name),value);
let step = 0;
function run(ok,limits={},source=join(dir,'roots.txt')) {
  save('limits.json',JSON.stringify(limits));
  const r = spawnSync(process.execPath,['tools/cw.mjs','assets',source,'--limits',join(dir,'limits.json'),
    '--out',join(dir,'pack'+step++)],{encoding:'utf8',timeout:60000});
  assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
  const data = JSON.parse(r.stdout);
  assert.equal(data.ok,ok);
  return data;
}
// Reconstruct every triangle corner from the packed indices and streams.
// Check values as well as counts, allowing triangle reordering.
function corners(result) {
  const b = readFileSync(join(result.dir,'assets/quad.gltf'));
  const end = 20 + b.readUInt32LE(12);
  const gltf = JSON.parse(b.toString('utf8',20,end));
  const p = gltf.meshes[0].primitives[0];
  function slice(index, vertex) {
    const a = gltf.accessors[index], v = gltf.bufferViews[a.bufferView];
    const size = {SCALAR:2,VEC2:8,VEC3:12}[a.type];
    const start = end+8+(v.byteOffset??0)+(a.byteOffset??0)+vertex*(v.byteStride??size);
    return b.subarray(start,start+size);
  }
  const triangles=[];
  for(let i=0;i<6;i+=3) {
    const triangle=[];
    for(let j=i;j<i+3;j++) {
      const index = p.indices===undefined ? j : slice(p.indices,j).readUInt16LE();
      triangle.push([p.attributes.POSITION,p.attributes.NORMAL,p.attributes.TEXCOORD_0,p.targets[0].POSITION]
        .map(k=>slice(k,index).toString('hex')).join('/'));
    }
    triangles.push(triangle.join(','));
  }
  return triangles.sort();
}
try {
  // A non-indexed quad. The second triangle repeats two full vertices.
  const model = {asset:{version:'2.0'},nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0,
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1,TEXCOORD_0:2},targets:[{POSITION:3}],material:0}]}],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0}}}],
    images:[{uri:'checker.png'}],textures:[{source:0}],accessors:[],bufferViews:[]};
  copyFileSync('tests/unit/res_project/textures/checker.png',join(dir,'checker.png'));
  function fixture(seam=false,morph=false) {
    const parts=[];
    model.accessors=[];
    model.bufferViews=[];
    let byteLength=0;
    for (const [i,a] of [
      [0,0,0,1,0,0,1,1,0,0,0,0,1,1,0,0,1,0],
      Array(6).fill([0,0,1]).flat(),
      [0,0,1,0,1,1,seam?0.5:0,0,1,1,0,1],
      Array.from({length:18},(_,k)=>Number(morph&&k===14))
    ].entries()) {
      const b = Buffer.from(new Float32Array(a).buffer);
      model.bufferViews.push({buffer:0,byteOffset:byteLength,byteLength:b.length});
      model.accessors.push({bufferView:i,count:6,componentType:5126,type:i===2?'VEC2':'VEC3'});
      parts.push(b);
      byteLength+=b.length;
    }
    model.buffers=[{uri:'quad.bin',byteLength}];
    save('quad.bin',Buffer.concat(parts));
    save('quad.gltf',JSON.stringify(model));
  }
  fixture();
  save('roots.txt','quad.gltf\n');
  const original = run(true);
  assert.equal(original.totals.vertices,6);
  save('roots.txt','set mesh.deduplicate true\nquad.gltf\n');
  const welded = run(true);
  assert.equal(welded.totals.vertices,4);
  assert.equal(welded.totals.triangles,2);
  assert.deepEqual(corners(welded),corners(original));
  const cached = run(true);
  assert.deepEqual(readFileSync(join(cached.dir,'game.cwpak')),readFileSync(join(welded.dir,'game.cwpak')));
  assert.deepEqual(JSON.parse(readFileSync(join(cached.dir,'imports.json'))).cached.sort(),['checker.png','quad.gltf']);
  fixture(true);
  assert.equal(run(true).totals.vertices,5);
  fixture(true,true);
  assert.equal(run(true).totals.vertices,6);
  const budget = run(false,{missingNotices:0,triangles:1,packBytes:1});
  assert.equal(budget.code,'ASSET_BUDGET');
  assert.equal(budget.violations.length,3);
  save('quad.LICENSE.md','Example notice');
  save('same.txt','Example notice');
  save('roots.txt','quad.gltf\nquad.LICENSE.md\nsame.txt\n');
  const dup = run(false,{duplicateBytes:0,missingNotices:0});
  assert.deepEqual(dup.violations,[{field:'duplicateBytes',limit:0,actual:14}]);
  model.materials[0].pbrMetallicRoughness.baseColorTexture.texCoord=1;
  fixture();
  const invalid = run(false);
  assert.equal(invalid.code,'ASSET_INVALID');
  assert.equal(invalid.errors[0].code,'MISSING_UV');
  assert.equal(run(false,{typo:1}).code,'INVALID_PLAN');
  model.materials[0].pbrMetallicRoughness.baseColorTexture.texCoord=0;
  model.materials[0].normalTexture={index:0};
  fixture();
  const mixed=run(false,{textureTransferConflicts:0,textureEdge:63,textureRgbaBytes:16383});
  assert.equal(mixed.code,'ASSET_BUDGET');
  assert.equal(mixed.violations.length,3);
  assert.equal(mixed.totals.textureRgbaBytes,64*64*4);
  const textures=r=>JSON.parse(readFileSync(join(r.dir,'assets.json'))).textures;
  const [map]=textures(mixed);
  assert(map.transferConflict);
  assert.deepEqual(map.uses.map(u=>u.transfer).sort(),['linear','srgb']);
  assert.equal(map.width,64);
  assert.equal(map.height,64);
  assert.equal(map.format,'png');
  // Embedded clearcoat normals must remain linear even when all other
  // images default to sRGB. Exercise the real KTX2 encoder and mip chain.
  model.materials=[{extensions:{KHR_materials_clearcoat:{clearcoatNormalTexture:{index:0}}}}];
  model.extensionsUsed=['KHR_materials_clearcoat'];
  fixture();
  const bin=readFileSync(join(dir,'quad.bin')),image=readFileSync(join(dir,'checker.png'));
  model.images=[{bufferView:model.bufferViews.length,mimeType:'image/png'}];
  model.bufferViews.push({buffer:0,byteOffset:bin.length,byteLength:image.length});
  model.buffers[0].byteLength+=image.length;
  save('quad.bin',Buffer.concat([bin,image]));
  save('quad.gltf',JSON.stringify(model));
  save('roots.txt','set texture.format ktx2\nset texture.mips true\nquad.gltf\n');
  const coat=run(true,{textureTransferConflicts:0,unknownTextures:0});
  const [normal]=textures(coat);
  assert.equal(normal.transfer,'linear');
  assert.equal(normal.uses[0].slot,'clearcoatNormalTexture');
  assert.equal(normal.levels,7);
  assert.equal(coat.totals.textureRgbaBytes,21844);
  // Unsupported formats must be visible when enforcing a memory budget.
  save('unknown.webp','unknown');
  save('roots.txt','unknown.webp\n');
  const unknown=run(false,{unknownTextures:0});
  assert.deepEqual(unknown.violations,[{field:'unknownTextures',limit:0,actual:1}]);
  save('bad.ies','invalid photometric data');
  save('roots.txt','bad.ies\n');
  const malformed=run(false);
  assert.equal(malformed.code,'PACK_FAILED');
  assert.match(malformed.message,/not an IES/);
  const scene = run(true,{missingNotices:0,missingLods:0},'samples/gltf_scene/project/roots.txt');
  assert(scene.totals.triangles>9000);
  assert.equal(scene.totals.unknownTextures,0);
  assert.equal(scene.totals.textureTransferConflicts,0);
  assert.equal(scene.totals.textureEdge,2048);
  const maps=textures(scene);
  assert.equal(maps.find(t=>t.path==='textures/ground.png').format,'ktx2');
  assert(maps.some(t=>t.format==='jpeg' && t.width===1024));
  assert(maps.some(t=>t.transfer==='linear' && t.uses.length===2));
  console.log('ok   packed models, vertex welding, seams, morphs, caching, UVs, texture budgets, colour space, notices and malformed IES');
} finally { rmSync(dir,{recursive:true,force:true}); }
