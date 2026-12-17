import assert from 'node:assert/strict';
import { captureApp, gpu } from './lib/render-capture.mjs';
import { diffImages } from '../tools/lib/png.mjs';

function patch(img, x, y) {
  const sum = [0, 0, 0];
  for (let row = -5; row <= 5; row++) for (let col = -5; col <= 5; col++) {
    const i = (Math.floor(y * img.h + row) * img.w + Math.floor(x * img.w + col)) * 4;
    for (let j = 0; j < 3; j++) sum[j] += img.rgba[i+j];
  }
  return sum.map(v => Math.round(v / 121));
}

// A change in optical path length moves the dark stripe. A change in
// absorption alone should leave its screen position fixed.
function stripe({ w, h, rgba }) {
  let sum = 0, n = 0;
  for (let y = Math.floor(0.60 * h); y < 0.68 * h; y++) {
    if (rgba[4 * (y * w + Math.floor(w/2))] < 110) { sum += y; n++; }
  }
  assert.ok(n > 0.01 * h && n < 0.04 * h);
  return sum / (n * h);
}

const pics = [];
for (const host of process.argv.includes('--cart') ? ['native', 'romdev'] : ['native']) {
  const shot = (name, env = {}) => captureApp('optics', 'optics', name, env, 12, host);
  const bench = shot('bench');
  pics.push(bench);
  const clear = shot('clear', { OPTICS_DISTANCE: '0' });
  const thick = shot('thick', { OPTICS_DEPTH: '0.8' });
  const short = shot('short', { OPTICS_DISTANCE: '0.1' });
  const film = shot('film', { OPTICS_FILM: '170' });
  const painted = shot('painted', { OPTICS_MAP: '1' });
  const disabled = shot('disabled', { OPTICS_MAP: '0' });
  const [white, amber, dense, equivalent] = [clear, bench, thick, short].map(img => patch(img, 0.5, 0.76));
  const change = diffImages(bench, film).gt16;
  console.log(host, gpu, { white, amber, dense, equivalent, change });
  assert.ok(white[2] > 140 && Math.max(...white) - Math.min(...white) <= 3);
  assert.ok(amber[0] > amber[1] + 15 && amber[1] > amber[2] + 15 && white[2] > amber[2] + 35);
  assert.ok(dense[1] < amber[1] - 15 && dense[2] < amber[2] - 10);
  assert.ok(dense.every((v,i) => Math.abs(v - equivalent[i]) <= 3));
  assert.ok(change > 0.001 && change < 0.06);
  assert.deepEqual(patch(film, 0.5, 0.76), amber);
  assert.ok(stripe(bench) - stripe(thick) > 0.002);
  assert.ok(Math.abs(stripe(bench) - stripe(short)) < 0.001);
  assert.equal(diffImages(bench, disabled).gt16, 0);
  const left = patch(painted, 0.44, 0.76), right = patch(painted, 0.56, 0.76);
  console.log(host, gpu, 'painted', left, right);
  assert.ok(left[2] > right[2] + 18);
  const upper = img => ({ ...img, h: Math.floor(img.h/2), rgba: img.rgba.subarray(0, 4*img.w*Math.floor(img.h/2)) });
  assert.ok(diffImages(upper(bench), upper(painted)).gt16 > 0.001);
}
if (pics.length === 2) assert.ok(diffImages(...pics).gt16 < 0.003);
