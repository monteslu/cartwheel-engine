import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';

function scene(mode,budget) {
  const image=captureApp('geometry_stream','geometry-scene',mode+'-'+budget,
    {PAGE_SCENE:String(mode),PAGE_BYTES:String(budget)},10);
  const s=image.state;
  assert.equal(s['pages.failures'],0);
  assert.equal(s['pages.placements'],4);
  assert.equal(s['pages.visible'],2);
  assert.equal(s['pages.pending'],0);
  assert.ok(s['pages.bytes']<=budget);
  return image;
}
const packed=scene(1,5648), control=scene(2,5648), coarse=scene(1,0);
assert.equal(packed.state['pages.requests'],2);
assert.equal(packed.state['pages.triangles'],512);
assert.ok(coarse.state['pages.triangles']<512);
assert.equal(coarse.state['pages.requests'],0);
const colors=[];
for(const image of [packed,control]) {
  const quadrants=[0,0,0,0];
  for (let y=0;y<image.h;y++) for(let x=0;x<image.w;x++) {
    const i=4*(y*image.w+x);
    if (image.rgba[i+2]>image.rgba[i]+50)
      quadrants[Number(x>=image.w/2)+2*Number(y>=image.h/2)]++;
  }
  colors.push(quadrants);
}
console.log(host,gpu,colors);
assert.ok(colors[0][0]>10000 && colors[0][3]>10000,'opposite rotations missing');
assert.ok(colors[0][1]<100 && colors[0][2]<100,'material in wrong quadrant');
assert.deepEqual(colors[1],[0,0,0,0]);
