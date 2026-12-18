// At frame 12 the active prefix moves as usual. Newly active slots
// have no prior pose, just like stationary slots in the full reference.
import assert from 'node:assert/strict';
import {captureApp,host,gpu} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';

function shot(mode,env={},frame=12) {
  return captureApp('motion_vectors','resize',mode+'-'+frame+(Object.keys(env).length?'-off':''),
    {MV_RESIZE:mode,...env},frame);
}
const full=shot('full'),half=shot('half');
assert.equal(full.state['cw.velocity.objects'],1);
for(const [mode,expected] of [['grow',full],['shrink',half],['return',full]]) {
  const actual=shot(mode);
  const diff=diffImages(expected,actual);
  console.log(host,gpu,mode,actual.state['cw.velocity.objects'],diff.any,diff.max);
  assert.equal(diff.max,0);
  assert.equal(actual.state['cw.velocity.objects'],1);
}
assert.ok(diffImages(full,shot('full',{CW_TEST_VELOCITY_OBJECTS:'0'})).max>0);

const swapped=shot('swap');
assert.equal(swapped.state['mv.remap'],1);
assert.equal(diffImages(full,swapped).max,0);
assert.ok(diffImages(full,shot('unmapped')).max>0);
// At frame 13 both runs have used the same slot order for two frames.
// Compare with that order to avoid a depth tie changing the winning pixel.
assert.equal(diffImages(shot('unmapped',{},13),shot('swap',{},13)).max,0);
