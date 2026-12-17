import assert from 'node:assert/strict';
import { capture, gpu, host } from './lib/gi-room.mjs';

function run(mode,frames=14,extra={}) {
  return capture('layout',mode+'-'+frames,{ GI_AA:'0', GI_SSGI:'0', GI_SSR:'0', GI_FILTER_EDIT:'idle',
    GI_LAYOUT:String(mode), ...extra },frames);
}
const moving = run(7,18).state;
assert.equal(moving['gi.left'],2,'old box did not refresh');
assert.equal(moving['gi.right'],5,'new box, hide, show and removal should each refresh');
const stationary = run(8);
const local = run(1);
const manual = run(2);
const stale = run(3);
const spread = run(4,28);
const far = run(5,4);
const fair = run(6,15,{GI_SPLIT:'2'}).state;
const reset = run(6,20).state;
assert.equal(local.state['gi.probes'],2);
assert.equal(local.state['gi.queued'],1);
assert.equal(local.state['gi.repeated'],0);
assert.equal(local.state['gi.left'],2);
assert.equal(local.state['gi.right'],1);
assert.equal(local.state['gi.remaining'],0);
assert.equal(local.state['gi.bound'],2);
assert.equal(Buffer.compare(stationary.rgba,manual.rgba),0,'stationary region missed wall edit');
assert.equal(Buffer.compare(local.rgba,manual.rgba),0,'automatic refresh differs from manual');
assert.notEqual(Buffer.compare(local.rgba,stale.rgba),0,'wall edit invisible in reflections');
assert.equal(spread.state['gi.peak_before'],2,'need two concurrent jobs before lowering the cap');
assert.equal(spread.state['gi.peak_steps'],1,'in-flight jobs exceeded the reduced cap');
assert.ok(Math.min(spread.state['gi.left'],spread.state['gi.right']) >= 3,'spread jobs stalled');
assert.equal(far.state['gi.probes'],65);
assert.equal(far.state['gi.first_capture'],64,'scheduler missed nearest probe beyond first 64');
assert.equal(far.state['gi.peak_deferred'],64);
assert.equal(far.state['gi.remaining'],62);
assert.equal(fair['gi.peak_steps'],1);
assert.equal(fair['gi.left'],6);
assert.equal(fair['gi.right'],6);
assert.equal(reset['gi.peak_before'],2,'clearing the cap did not restore the quality preset');
assert.equal(reset['gi.left'],11);
assert.equal(reset['gi.right'],11);
console.log(host,gpu,'reflection placement, regional refresh, spread and split-screen budgets passed');
