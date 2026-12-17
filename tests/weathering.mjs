import assert from 'node:assert/strict';
import { captureApp, gpu } from './lib/render-capture.mjs';

function shot(name, env, tick = 12) {
  return captureApp('weathering','weather',name,env,tick);
}
const dry = { WE_RAIN:'0' };
const base = shot('dry', dry);
const rain = shot('rain', { WE_RAIN:'0.8' });
function changes(a, b) {
  let changed = 0, delta = 0;
  for (let i=0; i<a.rgba.length; i+=4) {
    const v = a.rgba[i+1] - b.rgba[i+1];
    delta += v;
    if (Math.abs(v)>6) changed++;
  }
  return {changed,delta};
}
const area = base.w*base.h;
const wet = changes(base,rain);
assert.ok(wet.changed > area*0.3 && wet.delta > area*3, 'rain must darken the slab');

// Compare the high-frequency detail one U repeat apart. The slab is
// eight metres wide, eight repeats, seen straight down at six metres.
function periodicity({ w, h, rgba }) {
  const pitch = h/(12*Math.tan(Math.PI/8));
  const at = i => rgba[i+1] - rgba[i+9];
  let best = -1;
  for (const dx of [Math.floor(pitch),Math.ceil(pitch)]) {
    let aa=0, bb=0, ab=0;
    for (let y=Math.floor(h*0.22); y<h*0.78; y+=2) {
      for (let x=Math.floor(w*0.42); x<w*0.74; x+=2) {
        const i = (y*w+x)*4, a = at(i), b = at(i+dx*4);
        aa+=a*a; bb+=b*b; ab+=a*b;
      }
    }
    best = Math.max(best,ab/Math.sqrt(aa*bb));
  }
  return best;
}
for (const k of ['WE_WEAR','WE_DIRT','WE_VARIATION','WE_SCATTER','WE_POOLS']) {
  const pool = k==='WE_POOLS';
  const img = shot(k,{ WE_RAIN:pool?'0.8':'0', [k]:'0' });
  const diff = changes(pool?rain:base,img);
  console.log(gpu,k,diff);
  assert.ok(diff.changed>area*0.01,k);
  if (k==='WE_WEAR') assert.ok(diff.delta>0);
  if (k==='WE_DIRT'||pool) assert.ok(diff.delta<0);
  if (k==='WE_SCATTER') {
    const plain = periodicity(img), scattered = periodicity(base);
    console.log(gpu,{plain,scattered});
    assert.ok(plain>0.6 && Math.abs(scattered)<0.25);
  }
}
let previous = 0;
for (const frame of [20,45,85]) {
  const delta = changes(base,shot('cycle'+frame,{},frame)).delta;
  assert.ok(delta>previous,'slab should darken as rain builds');
  previous = delta;
}
assert.ok(changes(base,shot('wide',{ WE_HEIGHT:'11' })).changed>area*0.25);
