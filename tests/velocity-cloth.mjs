// The exact same cloth simulation with and without local vertex velocities.
import assert from 'node:assert/strict';
import {captureApp,gpu,host} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';
for(const tick of [63,132]) {
  const shot=enabled=>captureApp('cloth_demo','velocity-cloth',tick+'-'+enabled,{CLOTH_VELOCITY:String(enabled)},tick);
  const off=shot(0), on=shot(1);
  for(const name of ['flag.hash','cape.hash','rope.hash','chain.hash','phys.hash','crate.pos','hero.pos']) {
    assert.ok(Object.hasOwn(on.state,name));
    assert.deepEqual(on.state[name],off.state[name],name);
  }
  const count=img=>img.state['cw.velocity.objects'];
  const diff=diffImages(on,off);
  console.log(host,gpu,tick,count(off),count(on),diff.any,diff.max);
  // Flag, cape and rope each contribute one dynamic mesh. The chain
  // consists of rigid links and already contributes in both runs.
  assert.equal(count(on)-count(off),3);
  assert.ok(diff.any>0.005 && diff.any<0.05 && diff.max>=4);
}
