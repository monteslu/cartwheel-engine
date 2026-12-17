// Equivalent model translations, relative targets, and absolute targets.
import assert from 'node:assert/strict';
import {captureApp,host,gpu} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';

function shot(mode,frame) {
  const img = captureApp('motion_vectors', 'morph', mode+'-'+frame, {MV_MORPH:String(mode)}, frame);
  console.log(host,gpu,mode,frame,img.state['cw.velocity.objects'],img.state['cw.three.missing']);
  assert.equal(img.state['cw.three.missing'],0);
  assert.equal(img.state['cw.velocity.objects'],frame===12?1:0);
  return img;
}
const ref = shot(0,12), rest = shot(0,20);
assert.ok(diffImages(ref,rest).any > 0.01);
for (const mode of [3,1,2]) {
  const moving = diffImages(ref,shot(mode,12));
  const still = diffImages(rest,shot(mode,20));
  console.log(host,gpu,mode,moving.max,still.max);
  assert.equal(moving.max,0);
  assert.equal(still.max,0);
}
