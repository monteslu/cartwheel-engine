// Real packed turntables. Run on a graphics host with a fresh directory.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const [, ,dir,cli='tools/cw.mjs']=process.argv;
mkdirSync(dir);
const roots=join(dir,'roots.txt'),model='box.glb';
const source=readFileSync('deps/three.c/test/assets/BoxTextured.glb');
const end=20+source.readUInt32LE(12);
function write(tint,double=false) {
  const g=JSON.parse(source.toString('utf8',20,end));
  g.materials.unshift({name:'unused',normalTexture:{index:0}});
  g.textures.unshift({source:0});
  g.images.unshift({...g.images[0]}); // the live image shares this buffer view
  g.meshes[0].primitives[0].material=1;
  g.materials[1].pbrMetallicRoughness.baseColorTexture.index=1;
  g.textures[1].source=1;
  if(double) g.meshes[0].primitives.push(g.meshes[0].primitives[0]);
  if(tint) g.materials[1].pbrMetallicRoughness.baseColorFactor=[1,.2,.25,1];
  const json=JSON.stringify(g),meta=Buffer.from(json.padEnd(Math.ceil(json.length/4)*4));
  const bytes=Buffer.concat([source.subarray(0,20),meta,source.subarray(end)]);
  bytes.writeUInt32LE(bytes.length,8);
  bytes.writeUInt32LE(meta.length,12);
  writeFileSync(join(dir,model),bytes);
}
for(const gpu of ['gl','webgpu']) {
  const baseline=join(dir,gpu+'-base');
  const limits=join(dir,'growth.json');
  writeFileSync(limits,JSON.stringify({previewTrianglesGrowth:0,previewCallsGrowth:0}));
  function run(name,code) {
    const output=join(dir,gpu+'-'+name);
    writeFileSync(roots,'set mesh.prune_unused '+(name!=='base')+'\n'+model+'\n');
    const r=spawnSync(process.execPath,[cli,'assets',roots,'--out',output,'--gpu',gpu,'--turntable',model,
      ...(name==='base'?[]:['--against',baseline,'--limits',limits])],{encoding:'utf8',timeout:180000});
    assert.equal(r.status,code?1:0,r.stdout+r.stderr);
    const report=JSON.parse(r.stdout);
    assert.equal(report.code,code,r.stdout);
    assert.deepEqual(report.comparison,JSON.parse(readFileSync(join(output,'assets.json'))).comparison);
    return report;
  }
  write(false);
  run('base');
  const clean=run('compact');
  assert.deepEqual(clean.pruned,[{path:model,materials:1,textures:1,images:1,samplers:0}]);
  assert.equal(clean.comparison.views,12);
  assert.equal(clean.comparison.changedPixels,0);
  assert(clean.comparison.packBytesSaved>0);
  write(false,true);
  const doubled=run('double','ASSET_BUDGET');
  assert.equal(doubled.comparison.changedPixels,0);
  assert.equal(doubled.comparison.growth.previewTrianglesGrowth.actual,12);
  assert.equal(doubled.comparison.growth.previewCallsGrowth.actual,1);
  assert(doubled.comparison.growth.previewResourceBytesGrowth.actual>0);
  assert.equal(doubled.violations.find(v=>v.field==='previewTrianglesGrowth').views.length,12);
  write(true);
  const tinted=run('tinted','VISUAL_REGRESSION');
  assert.equal(tinted.next.field,'comparison');
  assert.equal(tinted.comparison.changes.length,12);
  assert(tinted.comparison.changes.every(v=>v.changed>1000&&v.peak>10));
  console.log('ok  ',gpu,'12 matching views after pruning, duplicate geometry caught and 12 changed views after tint');
}
