// Compare a stationary emissive edit with manual invalidation and a frozen region.
import assert from 'node:assert/strict';
import { capture, gpu, host } from './lib/gi-room.mjs';

function run(key,mode,frame) {
  const image=capture('emission',key+'-'+mode+'-'+frame,{
    [key]:String(mode),GI_AA:'0',GI_SSGI:'0',GI_SSR:'0',
    ...(key==='GI_LAYOUT'?{GI_FILTER_EDIT:'idle'}:{})
  },frame);
  const s=image.state;
  const counters=key==='GI_LAYOUT'?['left','right']:['refreshed','peak_refresh','remaining'];
  const counts=counters.map(k=>s['gi.'+k]);
  console.log(host,gpu,key,mode,frame,counts);
  return {rgba:Buffer.from(image.rgba),counts};
}
function check(key,mode,frame,expected) {
  const auto=run(key,mode,frame), manual=run(key,mode+1,frame), frozen=run(key,mode+2,frame);
  assert.deepEqual(frozen.counts,key==='GI_LAYOUT'?[1,1]:[0,0,0]);
  assert.deepEqual(manual.counts,expected);
  assert.deepEqual(auto.counts,expected);
  assert(auto.rgba.equals(manual.rgba),'Automatic and explicit refresh disagree');
  let changed=0;
  for(let i=0;i<auto.rgba.length;i+=4) {
    if(Math.abs(auto.rgba[i]-frozen.rgba[i])>3 || Math.abs(auto.rgba[i+2]-frozen.rgba[i+2])>3) changed++;
  }
  console.log('changed pixels against frozen lighting',changed);
  assert(changed>100);
}
check('GI_DIRTY',21,15,[8,2,0]);
check('GI_DIRTY',21,22,[16,2,0]);
check('GI_LAYOUT',9,14,[2,1]);
