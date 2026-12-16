import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { probe } from '../tools/lib/capture.mjs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/materials-')+'/frame';
const {images,size:{w,h}}=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',
  'tests/playtests/materials.json','--gpu','both','--post','Room/Post',
  '--views','roughness,metalness,diffuse','--out',dir],{encoding:'utf8'}));
assert.equal(images.length,8);
// Compare reconstructed values with the authored linear materials. The
// metallic floor's diffuse component is 40% of its base color.
for (const [x,y,r,m,d] of [
  [.5,.92,.12,.6,[.02,.02,.024]], [.08,.45,.85,0,[.7,.06,.04]],
  [.92,.45,.85,0,[.05,.45,.1]], [.5,.32,.8,0,[.6,.6,.58]],
]) {
  const result=probe(dir,Math.floor(w*x),Math.floor(h*y));
  for (const backend of ['gl','webgpu']) {
    const values=result.backends[backend];
    const actual=[values.roughness,values.metalness,...values.diffuseLinear];
    const expected=[r,m,...d];
    assert(actual.every((v,i)=>Math.abs(v-expected[i])<2/255),JSON.stringify({x,y,backend,actual,expected}));
  }
}
console.log('ok   GL and WebGPU roughness, metalness and linear diffuse contribution match scene materials');
