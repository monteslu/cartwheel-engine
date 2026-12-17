import {captureApp, host, gpu} from './lib/render-capture.mjs';
import assert from 'node:assert/strict';

const toLin = new Float64Array(256), enc = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
for (let i = 0; i < 256; i++) { const c = i / 255; toLin[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
/** box-filter an image down by n in linear light */
function boxDown(img, n) {
  const w = img.w / n, h = img.h / n, out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 4; c++) {
        let s = 0;
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const v = img.rgba[((y * n + j) * img.w + x * n + i) * 4 + c]; s += c === 3 ? v / 255 : toLin[v]; }
        out[(y * w + x) * 4 + c] = c === 3 ? 255 : enc(s / (n * n));
      }
  return { w,h,rgba:out };
}
const scale=process.argv.includes('--hd') || host==='romdev' ? 3 : 1;
const ss=scale===1?4:2;
function reference(frame) {
  const full = captureApp('post_stack','reconstruct','ref-'+frame,
    {POST_TEMPORAL:'2',POST_MOTION_REF:frame?'1':'2',CW_RENDER_SCALE:String(scale*ss)},frame||45,'native');
  assert.equal(full.w,640*scale*ss);
  return boxDown(full,ss);
}
function shot(pct, mode, frame) {
  return captureApp('post_stack', 'reconstruct', [pct,mode,frame].join('-'), {POST_TEMPORAL:String(mode),CW_RENDER_SCALE:String(scale)}, frame,
    host, ['quality set resolution '+pct]);
}
function error(a, b, background) {
  let sum = 0, squares = 0, count = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (background && Math.abs(background.rgba[i] - a.rgba[i]) <= 10) continue;
    for (let j = i; j < i + 3; j++) {
      const d = Math.abs(a.rgba[j] - b.rgba[j]);
      sum += d;
      squares += d*d;
      count++;
    }
  }
  assert.ok(count > 1000);
  return {mean:sum/count, rms:Math.sqrt(squares/count)};
}

const room = reference(0);
for (const frame of [0,44,45,46]) {
  const mode = frame ? 2 : 0;
  const ref = frame ? reference(frame) : room;
  const base = shot(50,mode,frame || 45);
  const up = shot(50,mode+1,frame || 45);
  assert.equal(up.w,640*scale);
  for (const im of [base,up]) {
    assert.equal(im.w,ref.w);
    assert.equal(im.h,ref.h);
    assert.equal(im.state['post.overlay_w'],ref.w);
    assert.equal(im.state['post.overlay_h'],ref.h);
  }
  const previous = error(ref,base,frame && room), temporal = error(ref,up,frame && room);
  console.log(host,gpu,frame,previous,temporal);
  assert.ok(temporal.mean < previous.mean * 0.97);
  assert.ok(temporal.rms < previous.rms);
  assert.ok(up.state['post.target_persistent'] > base.state['post.target_persistent']);
}
