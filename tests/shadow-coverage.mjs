// A raised plate casts onto an unobstructed part of the floor. Compare
// the same visible plate with fractional and solid shadow coverage.
import assert from 'node:assert/strict';
import {capture,gpu,host} from './lib/gi-room.mjs';

function plate(opacity,solid=false) {
  const img=capture('coverage',opacity+(solid?'-solid':''),{
    GI_NO_CEILING:'1',GI_SSGI:'0',GI_SSR:'0',GI_AA:'0',GI_GRID:'0',GI_PROBES:'0',GI_SUN_CASCADES:'3',
    GI_BLOCKER_HEIGHT:'1.6',GI_SUN_RADIUS:'5',GI_SUN_SAMPLES:'32',
    GI_SHADOW_OPACITY:String(opacity),...(solid?{GI_SOLID_SHADOW:'1'}:{})
  },10);
  assert.equal(img.state['render.skipped'],0);
  assert.equal(img.w,1920);
  assert.equal(img.h,1080);
  let light=0, count=0;
  for(let y=692;y<725;y++) for(let x=910;x<1010;x++){
    light+=img.rgba[4*(img.w*y+x)+1];
    count++;
  }
  console.log(host,gpu,opacity,solid?'solid':'fractional',light/count);
  return {light:light/count,rgba:Buffer.from(img.rgba)};
}
const open=plate(0),thin=plate(.25),half=plate(.5),dense=plate(.75),opaque=plate(1);
const solid=plate(.5,true);
console.log('range',open.light-opaque.light, 'control',solid.light);
const span=open.light-opaque.light;
assert.ok(span>25 && Math.abs(solid.light-opaque.light)<1,'solid shadow control');
for(const [i,p] of [thin,half,dense].entries()){
  const loss=(open.light-p.light)/span;
  assert.ok(Math.abs(loss-(i+1)/4)<.18,'unexpected light loss '+loss);
}
assert.ok(open.light>thin.light && thin.light>half.light && half.light>dense.light && dense.light>opaque.light);
const platePixels=img=>img.rgba.subarray(448*1920*4,480*1920*4);
assert.ok(platePixels(half).equals(platePixels(solid)),'coverage changed visible plate');
assert.ok(!platePixels(half).equals(platePixels(open)),'plate region must contain visible geometry');
