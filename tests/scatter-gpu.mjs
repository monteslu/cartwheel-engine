import assert from 'node:assert/strict';
import {captureApp,gpu,host} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';
function run(name,env,frame=18) {
  const im=captureApp('scatter_layers','scatter-gpu',name,{SL_FIELD:'1',...env},frame);
  const s=im.state;
  console.log(host,gpu,name,...['cpu','gpu','candidates','kept','instances'].map(k=>s['scatter.'+k]));
  assert.ok(s['scatter.instances']>1000);
  if (gpu==='webgpu' && env.SL_GPU) {
    assert.ok(s['scatter.gpu']>1 && s['scatter.kept']>1000);
    assert.ok(s['scatter.candidates']>s['scatter.kept']);
  } else assert.equal(s['scatter.gpu'],0);
  return im;
}
const placed=run('placed',{SL_GPU:'1'});
const cpu=run('cpu',{});
const diff=diffImages(placed,cpu);
console.log(diff);
assert.equal(placed.state['scatter.instances'],cpu.state['scatter.instances']);
assert.ok(diff.gt16<0.002);
const reset=run('reset',{SL_GPU:'1',SL_RESET:'1'});
assert.ok(diffImages(placed,reset).gt16<0.002);

if (gpu==='webgpu' && host==='native') {
  const unmasked=run('unmasked', {SL_GPU:'1',SL_UNMASKED:'1'});
  assert.ok(placed.state['scatter.kept']<unmasked.state['scatter.kept']*0.85);
  for (const frame of [12,24,42]) run('move'+frame,{SL_MOVE:'1',SL_GPU:'1'},frame);
}

const autumn=run('autumn',{SL_GPU:'1',SL_SEASON:'1'});
const autumnCpu=run('autumn-cpu',{SL_SEASON:'1'});
assert.equal(placed.state['scatter.instances'],autumn.state['scatter.instances']);
console.log('seasonal tint',diffImages(placed,autumn));
assert.ok(diffImages(placed,autumn).gt16>0.01);
assert.ok(diffImages(autumn,autumnCpu).gt16<0.002);
