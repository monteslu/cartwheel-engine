import assert from 'node:assert/strict';
import {captureApp} from './lib/render-capture.mjs';

function view(frame, budget) {
  const {state:s}=captureApp('geometry_stream','geometry-motion',frame+'-'+budget,{PAGE_BYTES:String(budget)},frame);
  assert.equal(s['pages.tick'],frame);
  assert.equal(s['pages.failures'],0);
  assert.ok(s['pages.pending']<=2);
  assert.ok(s['pages.bytes']<=budget);
  console.log(frame,budget,s['pages.bytes'],s['pages.triangles'],s['pages.evictions']);
  return s['pages.triangles'];
}
const root=view(12,0);
assert.ok(root>0);
assert.equal(view(12,1),root);
for (const frame of [12,45,90]) {
  const mid=view(frame,86000);
  assert.ok(mid>root && mid<9216);
  assert.equal(view(frame,180000),9216);
}
