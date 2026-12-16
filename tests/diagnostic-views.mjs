// A horizontal floor has the same upward world normal despite the pitched camera.
// The view-space normal is deliberately different and catches an ignored view override.
import { execFileSync } from 'node:child_process';
import { readImage } from '../tools/lib/png.mjs';
import { mkdirSync, mkdtempSync } from 'node:fs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/normals-');
const {images}=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture','tests/playtests/room.json',
  '--gpu','both','--post','Room/Post','--views','normals,world_normals,depth,velocity','--out',dir+'/frame'],{encoding:'utf8'}));
assert.equal(images.length,10);
function get(gpu,view) {
  return readImage(dir+'/frame/'+images.find(x=>x.backend===gpu && x.view===view).shot);
}
function floor({w,h,rgba}) {
  const result=[0,0,0];
  let count=0;
  for (let y=Math.floor(.92*h);y<h;y+=3) for(let x=Math.floor(.42*w);x<.58*w;x+=3) {
    for (let k=0;k<3;k++) result[k]+=rgba[(y*w+x)*4+k];
    count++;
  }
  return result.map(c=>Math.round(c/count));
}
for (const gpu of ['gl','webgpu']) {
  const world=floor(get(gpu,'world_normals')), view=floor(get(gpu,'normals'));
  assert(world.every((n,i)=>Math.abs(n-[128,255,128][i])<=3),String(world));
  assert(view[2]>145,String(view));
}
const probe=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','probe',dir+'/frame','960','1010'],{encoding:'utf8'}));
for (const row of Object.values(probe.backends)) {
  assert(row.worldNormal[1]>.98 && row.viewNormal[2]>.12);
  assert(row.viewDepth>1 && row.viewDepth<4);
}
const a=get('gl','world_normals'),b=get('webgpu','world_normals');
let different=0;
for(let i=0;i<a.rgba.length;i+=4) {
  if ([0,1,2].some(k=>Math.abs(a.rgba[i+k]-b.rgba[i+k])>10)) different++;
}
assert(different<a.w*a.h*.01,String(different));
console.log('ok   CPU and rendered traces agree, world normals on GL and WebGPU',different,'pixels differ by >10');
