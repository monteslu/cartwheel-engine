// Tree placement, seasonal changes and undergrowth from the same canopy.
import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';
function grove(name, mode, compute=false) {
  const im=captureApp('scatter_layers','grove',name,compute?{SL_GPU:'1'}:{},32,host,['grove '+mode]);
  console.log(host,gpu,name,...['trees','instances','gpu'].map(k=>im.state['scatter.'+k]));
  return im;
}
const near=grove('near','');
const wide=grove('wide','wide');
const fall=grove('autumn','wide autumn');
const clear=grove('clear','wide clear');
const floor=grove('floor','floor');
assert.ok(near.state['scatter.trees']>500);
assert.equal(clear.state['scatter.trees'],0);
for (const im of [wide,fall,floor]) assert.equal(im.state['scatter.trees'],near.state['scatter.trees']);
for (const [a,b] of [[wide,fall],[wide,clear],[near,floor]]) {
  const diff=diffImages(a,b);
  console.log(diff);
  assert.ok(diff.gt16>0.002);
}
if (gpu==='webgpu') {
  const compute=grove('gpu','wide',true);
  assert.ok(compute.state['scatter.gpu']>0);
  assert.equal(compute.state['scatter.instances'],wide.state['scatter.instances']);
  assert.ok(diffImages(wide,compute).gt16<0.002);
}
if (host==='native' && gpu==='gl') {
  let last;
  for (const frame of [12,42,72,102,132]) {
    const shot=captureApp('scatter_layers','grove','walk'+frame,{},frame,host,['grove walk']);
    assert.equal(shot.state['scatter.trees'],near.state['scatter.trees']);
    if (last) assert.ok(diffImages(last,shot).gt16>0.1);
    last=shot;
  }
}
