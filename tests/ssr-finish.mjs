// Only the polished left panel should reflect. Mask the matte right
// panel and compare both sides with a frame rendered without SSR.
import assert from 'node:assert/strict';
import { capture, gpu, host } from './lib/gi-room.mjs';

function run(name, extra={}, frame=25) {
  return capture('finish', name, { GI_AA:'0', GI_SSGI:'0', GI_ROUGH_SEAM:'0.8', GI_SSR_MASK:'0.4,0.4,0,0', ...extra }, frame);
}
function energy(a,b,start,end) {
  let sum = 0;
  for (let y=Math.floor(a.h*0.68); y<a.h*0.94; y++)
    for (let x=a.w/2+start; x<a.w/2+end; x++)
      for (let i=(y*a.w+x)*4, stop=i+3; i<stop; i++) sum += Math.abs(a.rgba[i]-b.rgba[i]);
  return sum;
}
for (const mode of ['plain','history']) {
  const env = mode==='plain' ? {} : {GI_HISTORY:'0.8',GI_HIZ:'1'};
  const ref = run(mode+'-off',{...env,GI_SSR:'0'});
  const base = run(mode+'-base',env);
  const filter = run(mode+'-filter',{...env,GI_ROUGH_FILTER:'1'});
  const leak = energy(ref,base,0,16);
  const remaining = energy(ref,filter,0,16);
  console.log(host,gpu,mode,'reflection spill',leak,'->',remaining);
  assert.ok(leak>0,'control did not cross the material boundary');
  assert.equal(remaining,0,'reflection leaked onto the masked surface');
  assert.ok(energy(ref,filter,-24,-2)>0,'polished surface lost its reflection');
  assert.equal(energy(base,filter,-24,-2),0,'filter changed the polished interior');
}
