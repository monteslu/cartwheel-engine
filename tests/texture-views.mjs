import assert from 'node:assert/strict';
import {captureApp,host,gpu} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';

function run(mode,frame=14,side=3) {
  const image=captureApp('virtual_texture','texture-views',mode+'-'+frame+'-'+side,
    {VT_SIDE:String(side),VT_VIEWS:String(mode)},frame);
  const s=image.state;
  console.log(host,gpu,mode,frame,side,s['vt.ready'],s['vt.ahead'],s['vt.pending'],s['vt.evictions']);
  assert.equal(s['vt.failures'],0);
  assert.equal(s['vt.cancelled'],0);
  assert.ok(s['vt.peak_pending']<=2);
  assert.ok(s['vt.wanted']+s['vt.ahead']<=side*side-1);
  return image;
}
function same(a,b) {
  assert.ok(diffImages(a,b).max<=2,'page mapping differs from the reference');
}
const overview=run(0), full=run(0,14,5), mixed=run(1);
assert.equal(mixed.state['vt.ready'],5);
assert.equal(mixed.state['vt.requests'],5);
assert.equal(mixed.state['vt.level'],0);
same(mixed,run(2));
same(mixed,run(5));
const restored=run(3,12);
assert.equal(restored.state['vt.evictions'],1);
assert.equal(restored.state['vt.requests'],5);
same(restored,overview);
const quarter=run(4);
assert.equal(quarter.state['vt.requests'],7,'fully covered parent should not take a slot');
for (const [image,n] of [[mixed,4],[quarter,2]]) {
  // In this sample the first row of the image sits at V=1.
  let changed=0;
  for (let y=0;y<image.h;y++) for (let x=0;x<image.w;x++) {
    const i=(y*image.w+x)*4;
    const zoom=x<image.w/n && y>=image.h-image.h/n;
    const target=zoom ? full : overview;
    for (let c=i;c<i+3;c++) {
      if (Math.abs(target.rgba[c]-image.rgba[c])>2) changed++;
    }
  }
  console.log('mixed mismatch',changed);
  assert.equal(changed,0);
}
const warm=run(6,10), cold=run(7,10);
same(warm,cold);
assert.equal(warm.state['vt.ahead'],4);
assert.equal(warm.state['vt.peak_ahead'],2);
const reveal=run(6,12), late=run(7,12);
assert.equal(reveal.state['vt.ready'],4);
assert.equal(reveal.state['vt.requests'],8);
assert.equal(late.state['vt.pending'],2);
assert.ok(diffImages(reveal,late).gt16>0.01);
same(reveal,run(7,16));

// A malformed second rectangle must not discard existing residency.
const invalid=run(8);
same(invalid,mixed);
assert.equal(invalid.state['vt.requests'],5);
const first=run(9,10), complete=run(9);
assert.equal(first.state['vt.retained'],1);
assert.equal(first.state['vt.pending'],2);
same(first,overview);
assert.equal(complete.state['vt.retained'],0);
same(complete,quarter);
const spare=run(10);
assert.equal(spare.state['vt.ready'],4);
assert.equal(spare.state['vt.ahead'],2,'the forecast should use coarser pages under pressure');
const capped=run(1,14,2);
assert.equal(capped.state['vt.level'],2);
assert.equal(capped.state['vt.requests'],0);
