import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';

function scene(mode,budget) {
  const image=captureApp('geometry_stream','geometry-scene',mode+'-'+budget,
    {PAGE_VERIFY_COUNTS:'1',PAGE_SCENE:String(mode),PAGE_BYTES:String(budget)},10);
  const s=image.state;
  assert.equal(s['pages.failures'],0);
  assert.ok(s['pages.count_checks']>0);
  assert.equal(s['pages.count_mismatches'],0);
  assert.equal(s['pages.placements'],mode>=3?512:4);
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

// Both banks extend far outside the frame. The visible copies are identical
// to placed.bin, including at the root-only budget.
for (const budget of [0,5648]) {
  const grouped=scene(3,budget), separate=scene(4,budget);
  const state=grouped.state;
  assert.equal(state['pages.batches'],32);
  assert.equal(state['pages.batch_tests'],32);
  assert.equal(state['pages.tests'],64);
  assert.equal(separate.state['pages.tests'],512);
  assert.equal(state['pages.requests'],budget?2:0);
  const baseline=budget?packed:coarse;
  assert.equal(state['pages.triangles'],baseline.state['pages.triangles']*128);
  for (const other of [baseline,separate]) {
    let different=0;
    for (let i=0;i<grouped.rgba.length;i+=4) {
      if ([0,1,2].some(c=>Math.abs(grouped.rgba[i+c]-other.rgba[i+c])>16)) different++;
    }
    console.log(host,gpu,budget,'pixels differing by >16',different);
    assert.ok(different<grouped.w*grouped.h*0.0001);
  }
}
