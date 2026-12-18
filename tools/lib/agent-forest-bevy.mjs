// Export the exact tree placements, rotations, vertex colors and topology
// from the shared forest. No browser or GPU is needed to prepare a project.
import {copyFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {root} from './playtest.mjs';
import {createGame} from '../../tests/agent-three/forest.mjs';

export async function prepareForest(project,pkg,input) {
  const THREE=await import(pathToFileURL(resolve(pkg,'build/three.module.js')));
  const {scene}=createGame({THREE});
  const shapes=[],colors=[],pieces=[],meshes=new Map(),materials=new Map();
  for(const object of scene.children) {
    if(!object.isMesh) continue;
    const {geometry,material,position,quaternion,scale}=object;
    if(!meshes.has(geometry)) {
      meshes.set(geometry,shapes.length);
      const {attributes}=geometry.index?geometry.toNonIndexed():geometry;
      const vectors=a=>Array.from({length:a.count},(_,i)=>[a.getX(i),a.getY(i),a.getZ(i)]);
      shapes.push({positions:vectors(attributes.position),normals:vectors(attributes.normal),
        colors:attributes.color?vectors(attributes.color):null});
    }
    if(!materials.has(material)) {
      materials.set(material,colors.length);
      colors.push(material.color.toArray());
    }
    pieces.push([meshes.get(geometry),materials.get(material),position.toArray(),quaternion.toArray(),scale.toArray()]);
  }
  mkdirSync(project);
  mkdirSync(join(project,'src'));
  for(const file of ['Cargo.lock','Cargo.toml','src/main.rs'])
    copyFileSync(join(root,'tests/agent-bevy/forest',file),join(project,file));
  writeFileSync(join(project,'forest.json'),JSON.stringify({shapes,colors,pieces})+'\n');
  writeFileSync(join(project,'input.json'),JSON.stringify(input)+'\n');
}

export function measureForest(exe,input,captureDir) {
  const output=execFileSync(exe,[input,...(captureDir?[captureDir]:[])],{
    timeout:180000,encoding:'utf8',maxBuffer:4<<20});
  const data=JSON.parse(output);
  if(!data.device || /swiftshader|llvmpipe|software|lavapipe/i.test(data.device))
    throw Error('Hardware rendering required');
  return data;
}
