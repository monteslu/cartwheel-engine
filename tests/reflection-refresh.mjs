import assert from 'node:assert/strict';
import { capture, gpu, host } from './lib/gi-room.mjs';

function run(mode,frames) {
  return capture('refresh',mode+'-'+frames,{ GI_AA:'0', GI_SSGI:'0', GI_SSR:'0', GI_FILTER_EDIT:'idle',
    GI_LAYOUT:String(mode) },frames);
}
const reference = run(14,9);
assert.equal(reference.state['gi.discarded'],0);
const hook = run(15,7).state;
assert.equal(hook['gi.queued'],1);
assert.equal(hook['gi.left'],2,'lost update requested by the capture hook');
assert.equal(hook['gi.right'],1);
for (const mode of [12,13]) {
  const image = run(mode,9);
  const s = image.state;
  assert.equal(s['gi.discarded'],1,'expected a partial capture at the wall edit');
  assert.equal(s['gi.queued'],2);
  assert.equal(s['gi.repeated'],0);
  assert.equal(s['gi.peak_steps'],1);
  assert.equal(s['gi.remaining'],0,'obsolete capture delayed an explicit request');
  assert.equal(s['gi.left'],2);
  assert.equal(s['gi.right'],2);
  assert.equal(Buffer.compare(image.rgba,reference.rgba),0,'reflection differs from fresh captures');
}
console.log(host,gpu,'wall edit replaced unfinished faces and filter work within two slots');
