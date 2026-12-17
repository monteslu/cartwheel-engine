// Requires hardware WebGPU with texture-compression-bc. Pass a fresh output directory.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {readImage} from '../tools/lib/png.mjs';

const dir=process.argv[2];
mkdirSync(dir);
function orbit(name,settings) {
  const output=join(dir,name);
  const r=spawnSync(process.execPath,[process.argv[3]??'tools/cw.mjs','assets','samples/gltf_scene/project/roots.txt',
    '--gpu','webgpu','--turntable','models/WaterBottle.glb','--out',output],
    {encoding:'utf8',timeout:180000,env:{...process.env,CW_KTX2_TARGET:'',CW_WGPU_BC:'1',CW_WGPU_FEATURE_LEVEL:'core',...settings}});
  assert.equal(r.status,0,r.stderr+r.stdout);
  const {turntable:t}=JSON.parse(r.stdout);
  assert.equal(t.ktx2Target,name==='bc7'?'bc7':'rgba8');
  assert.equal(t.views.length,12);
  console.log(name,t.adapter,t.load.resourceBytes,'resource bytes');
  return {...t,output};
}
const bc=orbit('bc7',{});
for(const ref of [orbit('disabled',{CW_WGPU_BC:'0'}),orbit('compat',{CW_WGPU_FEATURE_LEVEL:'compat'}),orbit('forced',{CW_KTX2_TARGET:'rgba8'})]) {
  assert.equal(bc.load.fileBytes,ref.load.fileBytes);
  assert(bc.load.resourceBytes<ref.load.resourceBytes*0.27);
  const scores=[];
  for(const [i,view] of bc.views.entries()) {
    assert.equal(view.degrees,ref.views[i].degrees);
    const a=readImage(join(bc.output,view.file)).rgba;
    const b=readImage(join(ref.output,ref.views[i].file)).rgba;
    assert.equal(a.length,b.length);
    let sum=0,n=0;
    // Compare the union of the foreground masks so clear pixels cannot inflate PSNR.
    const clear=(p,j)=>p[j]===p[0] && p[j+1]===p[1] && p[j+2]===p[2];
    for(let j=0;j<a.length;j+=4) {
      if(clear(a,j) && clear(b,j)) continue;
      for(let c=0;c<3;c++) sum+=(a[j+c]-b[j+c])**2;
      n+=3;
    }
    assert(n>30000);
    const score=10*Math.log10(255**2*n/sum);
    assert(score>=40,view.file+' foreground PSNR '+score+' dB');
    scores.push(score);
  }
  console.log(ref.output,'minimum foreground PSNR',Math.min(...scores),'dB');
}
