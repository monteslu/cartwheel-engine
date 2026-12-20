// Equivalent model translations, relative targets, and absolute targets.
import assert from 'node:assert/strict';
import {captureApp,host,gpu} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';

function shot(mode,frame) {
  const img = captureApp('motion_vectors', 'morph', mode+'-'+frame, {MV_MORPH:String(mode)}, frame);
  console.log(host,gpu,mode,frame,img.state['cw.velocity.objects'],img.state['cw.three.missing']);
  assert.equal(img.state['cw.three.missing'],0);
  assert.equal(img.state['cw.velocity.objects'],frame===12 && ![7,8,9].includes(mode)?1:0);
  return img;
}
const ref = shot(0,12), rest = shot(0,20);
assert.ok(diffImages(ref,rest).any > 0.01);
for (const mode of [3,1,2,4,5,6,10]) {
  const moving = diffImages(ref,shot(mode,12));
  const still = diffImages(rest,shot(mode,20));
  console.log(host,gpu,mode,moving.max,still.max);
  assert.equal(moving.max,0);
  assert.equal(still.max,0);
}
// Disabled tracking, a missing frame and a new position attribute each
// suppress local motion. None should borrow stale vertex coordinates.
for (const mode of [7,8,9]) {
  assert.equal(diffImages(rest,shot(mode,12)).max,0);
}
// A subdivided box bends at the waist. A rigid translation cannot match it.
const bent=shot(11,12);
assert.ok(diffImages(bent,ref).any>0.005);
assert.equal(diffImages(bent,shot(12,12)).max,0);
assert.equal(diffImages(rest,shot(12,20)).max,0);

// Two copies of one dynamic geometry. Matrix motion and local translation
// must compose exactly, including the case with no matrix updates at all.
const pair = shot(13,12), shared = shot(15,12);
assert.ok(diffImages(pair,shared).any>0.005);
for (const [expected,mode] of [[pair,14],[shared,16],[pair,17]]) {
  assert.equal(diffImages(expected,shot(mode,12)).max,0);
  assert.equal(diffImages(rest,shot(mode,20)).max,0);
}
