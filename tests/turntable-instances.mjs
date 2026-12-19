// Compare all model pixels on the same backend before and after conversion.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {instanceModel} from './lib/instance-model.mjs';

const [, ,dir,cli='tools/cw.mjs']=process.argv;
mkdirSync(dir);
const roots=join(dir,'roots.txt');
for(const gpu of ['gl','webgpu']) {
  function render(name,ordinary,expand,baseline) {
    instanceModel(dir,{ordinary});
    writeFileSync(roots,'set mesh.expand_instances '+expand+'\ninstances.gltf\n');
    const output=join(dir,gpu+'-'+name);
    return JSON.parse(execFileSync(process.execPath,[cli,'assets',roots,'--turntable','instances.gltf',
      '--gpu',gpu,'--out',output,...(baseline?['--against',baseline]:[])],{encoding:'utf8',timeout:180000}));
  }
  const reference=render('reference',true,false);
  const control=render('control',false,false);
  const result=render('expanded',false,true,reference.dir);
  assert.equal(result.comparison.views,12);
  assert.equal(result.comparison.changedPixels,0);
  assert.equal(result.totals.sceneTriangles,48);
  assert.equal(control.totals.sceneTriangles,24);
  for(const [i,v] of result.turntable.views.entries()) {
    assert(v.visible>0 && !v.clipped);
    assert.equal(v.triangles,49);
    assert.notEqual(v.sha256,control.turntable.views[i].sha256);
  }
  console.log(gpu,'12 exact views, 12 different controls');
}
