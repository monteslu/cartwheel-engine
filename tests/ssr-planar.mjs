// At x=4.31 the emissive post is beyond the right edge of the main
// camera. Its reflection is still visible near the foot of the image.
import assert from 'node:assert/strict';
import { capture, host, gpu } from './lib/gi-room.mjs';

function run(name,extra={}) {
  const image = capture('plane',name,{GI_AA:'0',GI_SSGI:'0',GI_FILTER_EDIT:'idle',...extra},16);
  const views = extra.GI_PLANE && +extra.GI_PLANE < 1.9 ? (extra.GI_SPLIT ? 2 : 1) : 0;
  assert.equal(image.state['gi.planar_views'],views,name);
  return image;
}
function changes(a,b,x0=0,y0=0,x1=1,y1=1,threshold=10) {
  let count = 0;
  for (let y=Math.floor(a.h*y0);y<a.h*y1;y++) {
    for (let x=Math.floor(a.w*x0);x<a.w*x1;x++) {
      const i=(y*a.w+x)*4;
      for (let k=i;k<i+3;k++) if (Math.abs(a.rgba[k]-b.rgba[k])>threshold) { count++; break; }
    }
  }
  return count;
}
const base = run('base');
const on = run('on',{GI_PLANE:'0'});
assert.ok(changes(base,on)>base.w*base.h*0.05,'missing floor mirror');
assert.equal(changes(base,on,0,0,1,0.48),0,'reflections outside the floor');
for (const h of ['-1','2']) assert.equal(changes(base,run('wrong'+h,{GI_PLANE:h})),0,'unrelated plane');
const off = {GI_PROBES:'0'};
const mirror = {...off,GI_PLANE:'0'};
const visible = run('inside',{...off,GI_MARKER:'3.9'});
const outside = run('outside',{...off,GI_MARKER:'4.31'});
const absent = run('absent',{...off,GI_MARKER:'6'});
const reflected = run('reflected',{...mirror,GI_MARKER:'4.31'});
const empty = run('empty',{...mirror,GI_MARKER:'6'});
const corner = (a,b) => changes(a,b,0.975,0.89,1,1,60);
assert.ok(corner(visible,absent)===0,'inside post reached outside corner');
assert.equal(corner(outside,absent),0,'ordinary trace reached the offscreen marker');
assert.ok(corner(reflected,empty)>500,'mirror lost the offscreen marker');
assert.ok(changes(visible,absent,0.92,0.65,1,0.89)>500,'inside control missing');
const pair = run('pair',{GI_PLANE:'0',GI_SPLIT:'1'});
const turned = run('turned',{GI_PLANE:'0',GI_SPLIT:'2'});
assert.equal(changes(pair,turned,0,0,0.5,1),0,'second camera affected the first');
assert.ok(changes(pair,turned,0.5)>5000,'second view unchanged');
const features = {GI_HIZ:'1',GI_HISTORY:'0.8',GI_SSAO:'1'};
assert.ok(changes(run('ao',features),run('combo',{...features,GI_PLANE:'0'}))>10000,'fused path missed mirror');
console.log(host,gpu,'offscreen reflection pixels',corner(reflected,empty));
