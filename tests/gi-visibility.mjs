import assert from 'node:assert/strict';
import {capture, gpu, host} from './lib/gi-room.mjs';

function run(mode,frame=6) {
  const img=capture('visibility',mode+'-'+frame,{GI_DOOR:String(mode)},frame);
  assert.equal(img.state['gi.remaining'],0);
  assert.equal(img.state['render.skipped'],0);
  const ppm=img.h/(2*Math.tan(25*Math.PI/180)*3.55);
  if(mode===57 || mode===61) checkSurface(img,ppm);
  const row=[-1.4,-.7,-.25,.25,.7,1.4].map(distance=>{
    const x=Math.floor(img.w/2+distance*ppm);
    return [0,1].map(channel=>{
      let sum=0;
      for(let y=img.h/2-4;y<img.h/2+4;y++) sum+=img.rgba[(y*img.w+x)*4+channel];
      return Math.round(sum/8);
    });
  });
  console.log(host,gpu,mode,frame,JSON.stringify(row));
  return row;
}
const off=run(56), closed=run(57), permissive=run(58);
const open=run(59), restored=run(59,9), enabled=run(60), disabled=run(60,9), fine=run(61);
function partition(mode) {
  const img=capture('visibility',String(mode),{GI_DOOR:String(mode)},6);
  const ppm=img.h/(2*Math.tan(25*Math.PI/180)*3.55);
  const result=[-.7,.7].map(y=>{
    const x=Math.floor(img.w/2-.25*ppm);
    return img.rgba[(Math.floor(img.h/2-y*ppm)*img.w+x)*4+1];
  });
  console.log(host,gpu,mode,result);
  return result;
}
const upper=partition(62),lower=partition(63),paired=run(64);

for (const row of [closed, enabled, restored, fine, paired]) {
  row.forEach((pixel,i)=>{
    const side=Number(i>=3);
    assert.ok(pixel[side]>175 && pixel[1-side]<90,'strong local light, little cross-wall light at '+i);
  });
}
for (const row of [off, permissive, disabled, open]) {
  assert.ok(row[2][1]>115 && row[3][0]>115,'both colors reach the center');
}
function near(a,b) {
  a.flat().forEach((v,i)=>assert.ok(Math.abs(v-b.flat()[i])<=3,'toggle or bias changed sample '+i));
}
near(closed,enabled);
near(off,disabled);
near(off,permissive);
assert.ok(upper[0]>upper[1]+30 && lower[1]>lower[0]+30,'partial wall should block only its own half');
near(upper,lower.slice().reverse());
// Scan both white cards. A few isolated sample points can miss abrupt
// changes when a ray crosses from one depth texel to the next.
function checkSurface(img,ppm) {
  let jump=0;
  for (const side of [-1,1]) {
    const center=Math.round(img.w/2+side*ppm);
    const radius=Math.floor(.9*ppm);
    for(let y=img.h/2-radius;y<img.h/2+radius;y++) {
      for(let x=center-radius;x<center+radius;x++) {
        const p=(y*img.w+x)*4;
        for(let i=p;i<p+2;i++) {
          jump=Math.max(jump,Math.abs(img.rgba[i]-img.rgba[i+4]),Math.abs(img.rgba[i]-img.rgba[i+img.w*4]));
        }
      }
    }
  }
  console.log(host,gpu,'largest adjacent channel change',jump);
  assert.ok(jump<=5,'visible discontinuity on a flat card');
}
