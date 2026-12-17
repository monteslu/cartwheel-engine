import assert from 'node:assert/strict';
import { shadowPages } from '../tools/shadow-pages.mjs';

const frame=(frame,x,epoch,z,dirty=1)=>({frame,state:{
  'cw.csm.grid':[x,0,128,epoch,z,dirty,...Array(18).fill(0)],
  'cw.gpu.errors':0,'cw.three.missing':0,'cw.csm.rendered':dirty
}});
// One page, then two straddling zero, both held, a depth change and a new caster.
const rows=[frame(1,-128,1,20),frame(2,-64,1,20),frame(3,-64,1,20,0),
  frame(4,-64,1,21),frame(5,-64,2,21)];
const r=shadowPages(rows);
assert.equal(r.frames,5);
assert.equal(r.rendered,4);
assert.equal(r.peakPages,2);
assert.equal(r.peakBytes32,2*132**2*4);
assert.equal(r.strictPages,6);
assert.equal(r.rebasedPages,4);
assert.equal(r.fullTexels,4*128**2);
assert.equal(shadowPages(rows,64,0).strictPages,14);
assert.throws(()=>shadowPages([rows[0],rows[2]]),/consecutive/);
assert.throws(()=>shadowPages([{frame:1,state:{}}]),/Missing/);
assert.throws(()=>shadowPages(rows,0),/Invalid/);
console.log('ok shadow-pages');
