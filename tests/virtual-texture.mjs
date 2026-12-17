import assert from 'node:assert/strict';
import {captureApp} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';
function view(name,side,env={},frame=24) {
  const im=captureApp('virtual_texture','vt',name,{VT_SIDE:String(side),...env},frame);
  const s=im.state;
  console.log(name,s['vt.level'],s['vt.ready'],s['vt.evictions'],s['vt.failures']);
  assert.equal(s['vt.failures'],0);
  assert.equal(s['vt.pending'],0);
  return im;
}
const reference=view('reference',1,{VT_REFERENCE:'1'});
const full=view('full',5);
const diff=diffImages(reference,full);
console.log(diff);
assert.ok(diff.colorsA>100 && diff.max<=2);
assert.equal(full.state['vt.ready'],16);
const medium=view('medium',3);
assert.equal(medium.state['vt.level'],1);
assert.equal(medium.state['vt.ready'],4);
const root=view('root',1);
assert.equal(root.state['vt.level'],2);
assert.equal(root.state['vt.installs'],0);
assert.ok(diffImages(root,full).gt16>0.01);
for (const frame of [10,24]) {
  const crop=view('pan'+frame,3,{VT_PAN:'1'},frame);
  const target=view('crop'+frame,1,{VT_PAN:'1',VT_REFERENCE:'1'},frame);
  assert.equal(crop.state['vt.evictions'],frame<12?0:4);
  assert.equal(crop.state['vt.ready'],4);
  assert.ok(diffImages(crop,target).max<=2);
}
