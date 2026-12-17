import assert from 'node:assert/strict';
import { capture, host, gpu } from './lib/gi-room.mjs';

function run(name,strength,extra) {
  return capture('spec',name+'-'+strength,{GI_SSAO:'1',GI_SPECULAR_AO:String(strength),
    GI_FILTER_EDIT:'idle',GI_SSGI:'0',GI_AA:'0',...extra},16);
}
function delta(a,b,side=0) {
  let darker=0,brighter=0,energy=0;
  for(let i=0;i<a.rgba.length;i+=4) {
    const left = (i/4)%a.w < a.w/2;
    if ((side===1 && !left) || (side===2 && left)) continue;
    for(let c=i;c<i+3;c++) {
      const d=a.rgba[c]-b.rgba[c];
      if (d>1) darker++;
      if (d< -1) brighter++;
      energy+=d;
    }
  }
  return {darker,brighter,energy};
}
let fused;
for (const [name,options] of [['fused',{}],['separate',{CW_TEST_AO_SSR:'0'}],['mirror',{GI_PLANE:'0',GI_HIZ:'1',GI_HISTORY:'0.8'}],['split',{GI_SPLIT:'1'}],['noao',{GI_SSAO:'0'}],['nossr',{GI_SSR:'0'}]]) {
  const a=run(name,0,options);
  const b=run(name,1,options);
  const effect=delta(a,b);
  console.log(host,gpu,name,effect);
  if (name==='noao' || name==='nossr') {
    assert.equal(effect.darker+effect.brighter,0,'both passes are required');
    continue;
  }
  assert.ok(effect.darker>10000,'occlusion did not reach reflections');
  assert.equal(effect.brighter,0,'occlusion brightened a reflection');
  if (name==='fused') {
    fused=effect.energy;
    const half=run(name,0.5,options);
    const ratio=delta(a,half).energy/fused;
    assert.ok(ratio>0.3 && ratio<0.7,'strength does not interpolate');
    assert.ok(delta(half,b).brighter===0);
  }
  if (name==='separate') assert.ok(Math.abs(effect.energy/fused-1)<0.03,'double occlusion after SSAO composite');
  if (name==='split') {
    const balance=delta(a,b,1).energy/delta(a,b,2).energy;
    assert.ok(Math.abs(balance-1)<0.02,'the two views have different visibility');
  }
}
