// Keep the sampled world points fixed while a white card crosses x = -1.
// The red room stops at that face. The outdoor grid has green bounce.
import assert from 'node:assert/strict';
import {capture, gpu, host} from './lib/gi-room.mjs';

function run(mode,frame,force=false) {
  const img=capture('doorway',mode+'-'+frame+(force?'-every':''),{
    GI_DOOR:String(mode), CW_TEST_GI_FILL_EVERY:force?'1':'0'
  },frame);
  assert.equal(img.state['gi.remaining'],mode===51 && frame<8?1:0);
  assert.equal(img.state['render.skipped'],0);
  const noPair=[42,44,46,50,55].includes(mode) || (mode===51 && frame<8);
  const edited=mode===52 || mode===53;
  assert.equal(img.state['gi.blend_copies'],noPair?0:edited?3:2,'copy only changed grids in mode '+mode);
  const ppm=img.h/(2*Math.tan(25*Math.PI/180)*3.55);
  // Six samples through the 20 cm strip, plus one on either side.
  const row=[-.4,-.2,-.16,-.12,-.08,-.04,0,.2].map(distance=>{
    const x=Math.floor(img.w/2+(-1+distance)*ppm);
    return [0,1,2].map(channel=>{
      let sum=0;
      for(let y=img.h/2-4;y<img.h/2+4;y++) sum+=img.rgba[(y*img.w+x)*4+channel];
      return Math.round(sum/8);
    });
  });
  console.log(host,gpu,mode,frame,JSON.stringify(row));
  return row;
}
const before=run(42,4), after=run(42,6);
const entry=run(43,4),exit=run(43,6);
const dark=run(44,6),parent=run(45,6),outside=run(46,6);
const zero=run(47,6),disabled=run(48,7),uncached=run(43,6,true);
const mixed=run(49,6),tall=run(50,4),short=run(50,6);
const pending=run(51,6),ready=run(51,10);
const outerEdit=run(52,7),innerEdit=run(53,7);
const reversed=run(54,6),low=run(55,4),high=run(55,6);

function near(actual,expected) {
  assert(actual.flat().every((v,i)=>Math.abs(v-expected.flat()[i])<=3),
    JSON.stringify({actual,expected}));
}
function endpoints(blend,local,outer) {
  near(blend.slice(0,2),local.slice(0,2));
  near(blend.slice(6),outer.slice(6));
}
assert(after[6][1]-before[6][1]>90,'hard boundary control must jump');
near(after,outside);
near(entry,exit);
near(exit,uncached);
near(disabled,after);
endpoints(exit,before,after);
for(let i=2;i<=6;i++) {
  const delta=exit[i][1]-exit[i-1][1];
  assert(delta>=4 && delta<45,'expected gradual green bounce across the strip');
}
near(dark[0],before[0]);
near(dark[7],[0,0,0]);
near(zero[0],[0,0,0]);
near(zero[7],outside[7]);
near(parent[0],before[0]);
assert(parent[7][1]>130 && parent[7][2]>outside[7][2]+5,'enclosing box must supply light');
endpoints(mixed,tall,short);
endpoints(reversed,low,high);
near(pending,zero);
near(ready,exit);
near(outerEdit[0],before[0]);
near(innerEdit[7],outside[7]);
assert(outerEdit[7][2]>outside[7][2]+80 && innerEdit[0][2]>before[0][2]+160,
  'each rebake must update its own half of the packed atlas');
