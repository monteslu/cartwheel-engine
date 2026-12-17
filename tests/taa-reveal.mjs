import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';
function reveal(mode,frame=25) {
  return captureApp('motion_vectors','reveal',mode+'-'+frame,{MV_REF:'3', MV_REVEAL:String(mode)},frame);
}
const before=reveal(0,24), off=reveal(0), on=reveal(1), ref=reveal(2);
let a=0,b=0,n=0,changed=0;
for(let i=0;i<ref.rgba.length;i+=4) {
  if(Math.abs(ref.rgba[i]-before.rgba[i])<12)continue;
  n++;
  for(let k=i;k<i+3;k++) {
    a+=Math.abs(ref.rgba[k]-off.rgba[k]);
    b+=Math.abs(ref.rgba[k]-on.rgba[k]);
    changed+=Math.abs(on.rgba[k]-off.rgba[k]);
  }
}
console.log(host,gpu,{n,a,b,changed});
assert.ok(n>100 && a>100 && b<0.8*a);
