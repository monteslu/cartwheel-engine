import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';
function tree(name,frame,still=false) {
  const im=captureApp('scatter_layers','branches',name,{},frame,host,['grove branches'+(still?' still':'')]);
  console.log(host,gpu,name,im.state['scatter.tip_x']);
  return im;
}
const frozen=tree('still',38,true);
const moving=tree('move',38);
const change=diffImages(moving,frozen);
console.log(change);
assert.ok(change.gt16>0.01);
assert.ok(Math.abs(frozen.state['scatter.tip_x']-moving.state['scatter.tip_x'])>0.01);
const later=tree('later',78);
assert.ok(Math.abs(later.state['scatter.tip_x']-moving.state['scatter.tip_x'])>0.005);
