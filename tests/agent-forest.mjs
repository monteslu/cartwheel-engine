// Graphics host only. Control for the grader, never an agent score.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pairedGains} from '../tools/lib/agent-optimize.mjs';

mkdirSync('out/gate',{recursive:true});
const base=mkdtempSync('out/gate/forest-'),project=join(base,'project'),out=join(base,'attempt');
console.log(base);
const tool=(...args)=>execFileSync(process.execPath,['tools/agent-forest.mjs',...args],{encoding:'utf8',timeout:360000});
tool('prepare','three',project);
const path=join(project,'game.mjs');
const source=readFileSync(path,'utf8');
// Preserve all transforms and materials. Batch only identical shape-material pairs.
writeFileSync(path,source.replace('  let distance=0',`
  const groups=new Map();
  for (const mesh of scene.children.slice()) {
    if (!mesh.isMesh || mesh===ground) continue;
    const key=mesh.geometry.id+'/'+mesh.material.id;
    if (!groups.has(key)) groups.set(key,[]);
    mesh.updateMatrix();
    groups.get(key).push(mesh);
    scene.remove(mesh);
  }
  for (const batch of groups.values()) {
    const instances=new THREE.InstancedMesh(batch[0].geometry,batch[0].material,batch.length);
    batch.forEach((mesh,i)=>instances.setMatrixAt(i,mesh.matrix));
    scene.add(instances);
  }
  let distance=0`));
const report=JSON.parse(tool('grade','three',project,out));
console.log(JSON.stringify(report));
for (const image of Object.values(report.images)) assert(image.comparable && image.gt16<.001);
const runs=JSON.parse(readFileSync(join(out,'optimize/runs.json')));
const hashes={build:runs.runs[1].build,'optimize/baseline':runs.runs[0].build,'optimize/input.json':runs.runs[0].input};
runs.runs[4].states[1].distance++;
assert.throws(()=>pairedGains(runs,hashes,runs.runs.at(-1).ms),/state changed/);
console.log('ok   instanced forest preserved all three views, rejected divergent gameplay');
