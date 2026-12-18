import assert from 'node:assert/strict';
import { captureApp, gpu, host } from './lib/render-capture.mjs';

function run(mode, tag='still', env={}) {
  const image = captureApp('surface_inputs','variation',mode+'-'+tag,{SI_LAYER:String(mode),...env},12);
  assert.equal(image.state['si.skipped'],0);
  return image;
}
// In this top-down view the six-metre plane spans 3/4 of the image height.
// Measure red channel autocorrelation one texture period apart.
function measure(a,b,u,v,wide=false) {
  let n=0, x=0, y=0, xx=0, yy=0, xy=0;
  const radius = Math.floor(a.h*(wide ? 0.1 : 0.25));
  for (let j=-radius; j<radius; j++) for (let i=-radius; i<radius; i++) {
    const index = (a.h/2+j)*a.w+a.w/2+i;
    const l = a.rgba[index*4], r = b.rgba[(index+u+v*a.w)*4];
    x+=l; y+=r; xx+=l*l; yy+=r*r; xy+=l*r; n++;
  }
  const sx = Math.sqrt((xx-x*x/n)/n), sy = Math.sqrt((yy-y*y/n)/n);
  return { correlation:(xy-x*y/n)/(n*sx*sy), contrast:sx };
}
for (const mode of [9,11]) {
  const plain=run(mode), varied=run(mode+1), shifted=run(mode+1,'pan',{SI_PAN:'1'});
  const wide=run(mode+1,'wide',{SI_WIDE:'1'});
  const period=Math.round(plain.h*0.075);
  assert.ok(measure(varied,shifted,-period,0).correlation > 0.98,'pattern slid during camera motion');
  for (const [u,v] of [[period,0],[0,period]]) {
    const control=measure(plain,plain,u,v), result=measure(varied,varied,u,v);
    // The wider view shows two periods over the same number of pixels.
    const far=measure(wide,wide,u,v,true);
    console.log(host,gpu,mode,u,v,result.correlation,far.correlation,result.contrast/control.contrast);
    assert.ok(control.correlation > 0.97,'control tile did not repeat');
    assert.ok(Math.abs(result.correlation) < 0.15 && Math.abs(far.correlation) < 0.15,'repeat visible');
    assert.ok(result.contrast > control.contrast*0.8,'lost texture contrast');
  }
}
