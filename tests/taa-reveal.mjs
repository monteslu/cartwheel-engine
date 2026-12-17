// Two stationary posts overlap. At frame 25 the front one disappears.
// Compare the revealed area against a run with the back post alone.
import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';

function reveal(mode, frame = 25) {
  return captureApp('motion_vectors', 'reveal', mode + '-' + frame, {MV_REF:'3', MV_REVEAL:String(mode)}, frame);
}

const reference = reveal(2);
for (const [mode, material] of [[0, 'opaque'], [3, 'glass']]) {
  const before = reveal(mode, 24), off = reveal(mode), on = reveal(mode + 1);
  let baseline = 0, corrected = 0, pixels = 0;
  for (let i = 0; i < reference.rgba.length; i += 4) {
    if (Math.abs(reference.rgba[i] - before.rgba[i]) < 12) continue;
    pixels++;
    for (let k = i; k < i + 3; k++) {
      baseline += Math.abs(reference.rgba[k] - off.rgba[k]);
      corrected += Math.abs(reference.rgba[k] - on.rgba[k]);
    }
  }
  console.log(host, gpu, material, {pixels, baseline, corrected});
  assert.ok(pixels > 100 && baseline > 100 && corrected < 0.8 * baseline);
}
