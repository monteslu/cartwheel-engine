import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';

function view(mode, budget=180000, frame=12) {
  const image = captureApp('geometry_stream','geometry-views',mode+'-'+budget+'-'+frame,
    {PAGE_SPLIT:String(mode),PAGE_BYTES:String(budget)},frame);
  const s = image.state;
  assert.equal(s['pages.failures'],0);
  assert.equal(s['pages.cancelled'],0);
  assert.equal(s['pages.pending'],mode===5 && frame===11 ? 2 : 0);
  assert.ok(s['pages.bytes']<=budget);
  assert.equal(s['pages.visible'], mode===3 || (mode>=4 && frame<11) ? 2 : 4);
  return image;
}
const both=view(1), reversed=view(2), left=view(3), tight=view(2,86480);
assert.equal(both.state['pages.refined'],4);
assert.equal(left.state['pages.refined'],2);
assert.equal(tight.state['pages.refined'],2);
assert.equal(reversed.state['pages.requests'],4);
assert.equal(Buffer.compare(both.rgba,reversed.rgba),0,'camera order changed the rendered detail');
const changed=[0,0];
for (let i=0; i<both.rgba.length; i+=4) {
  if (Math.abs(both.rgba[i]-left.rgba[i])>8)
    changed[Number((i/4)%both.w>=both.w/2)]++;
}
console.log(host,gpu,changed);
assert.equal(changed[0],0,'second camera changed detail in the first view');
assert.ok(changed[1]>500,'no visible refinement in the second view');

const ahead=view(4,180000,10), cold=view(5,180000,10), capped=view(4,86480,10);
assert.equal(ahead.state['pages.ahead'],2);
assert.equal(ahead.state['pages.refined'],2);
assert.equal(capped.state['pages.ahead'],0);
assert.equal(capped.state['pages.refined'],2);
assert.equal(Buffer.compare(ahead.rgba,cold.rgba),0,'prediction changed the live view');
const reveal=view(4,180000,11), late=view(5,180000,11);
assert.equal(reveal.state['pages.prepared'],2);
assert.equal(reveal.state['pages.refined'],4);
assert.equal(reveal.state['pages.requests'],4);
assert.equal(Buffer.compare(reveal.rgba,both.rgba),0,'refinement missed the first visible frame');
assert.equal(Buffer.compare(late.rgba,left.rgba),0,'cold control should still show the fallback');
