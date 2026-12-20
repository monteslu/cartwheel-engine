import {copyFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {root} from './playtest.mjs';
import {forestData} from './agent-forest-data.mjs';

export async function prepareForest(project,pkg,input) {
  const {shapes,colors,pieces}=await forestData(pkg);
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
