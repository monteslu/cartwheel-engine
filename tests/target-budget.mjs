// Pressure after bloom and while TAA owns a live history. The one-byte
// ceiling deliberately cannot hold a frame and must remain a soft limit.
import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';
for (const frame of [55, 236, 266, 305]) {
  const base = captureApp('post_stack', 'target-budget', 'base'+frame, {}, frame);
  const trim = captureApp('post_stack', 'target-budget', 'trim'+frame, {POST_TRIM:'1'}, frame);
  const bytes = trim.state['post.target_bytes'];
  const freed = trim.state['post.target_reclaimed'];
  const before = base.state['post.target_bytes'];
  const diff = diffImages(base, trim);
  console.log(host, gpu, frame, {before, bytes, freed, max:diff.max});
  assert.ok(freed > 0 && bytes > 1 && before >= bytes);
  if (frame === 55 || frame === 266) assert.ok(before > bytes);
  assert.equal(base.state['post.target_reclaimed'], 0);
  assert.ok(trim.state['post.target_peak'] >= bytes);
  assert.equal(trim.state['post.target_persistent'], base.state['post.target_persistent']);
  const samples = trim.state['post.target_msaa'];
  if (frame === 266) {
    assert.equal(samples, 0);
    assert.ok(before - bytes >= base.state['post.target_msaa']);
  }
  if (frame === 236 || frame === 305) {
    assert.ok(samples > 0);
    assert.equal(samples, base.state['post.target_msaa']);
  }
  // A repeated GL cart capture with no changes differs by up to two
  // display levels in TAA. Keep exact checks on the other paths.
  if (host === 'romdev' && gpu === 'gl' && frame >= 266)
    assert.ok(diff.max <= 2 && diff.any < 0.003);
  else assert.equal(diff.max, 0);
}
