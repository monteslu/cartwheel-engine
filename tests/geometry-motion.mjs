import assert from 'node:assert/strict';
import {captureApp} from './lib/render-capture.mjs';

function view(frame, budget) {
  const {state:s}=captureApp('geometry_stream','geometry-motion',frame+'-'+budget,{PAGE_VERIFY_COUNTS:'1',PAGE_BYTES:String(budget)},frame);
  assert.equal(s['pages.tick'],frame);
  assert.equal(s['pages.failures'],0);
  assert.ok(s['pages.count_checks']>0);
  assert.equal(s['pages.count_mismatches'],0);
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

// A 20 cm camera oscillation straddles the first detail threshold.
// With a release margin the first refinement should survive every cycle.
function oscillate(margin) {
  const {state:s}=captureApp('geometry_stream','geometry-motion','oscillate-'+margin,
    {PAGE_VERIFY_COUNTS:'1',PAGE_OSCILLATE:String(margin),PAGE_BYTES:'180000'},34);
  assert.equal(s['pages.failures'],0);
  assert.ok(s['pages.count_checks']>0);
  assert.equal(s['pages.count_mismatches'],0);
  assert.ok(s['pages.bytes']<=180000);
  console.log('margin',margin,'requests',s['pages.requests'],'evictions',s['pages.evictions']);
  return s;
}
const immediate=oscillate(0);
const stable=oscillate(0.15);
assert.ok(immediate['pages.evictions']>=4);
assert.ok(stable['pages.requests']>0 && stable['pages.requests']<immediate['pages.requests']);
assert.equal(stable['pages.evictions'],0);
assert.ok(stable['pages.refined']>0);
