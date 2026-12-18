// The impact must affect the pool and both particle systems must contribute
// visible pixels. Test each against the same view at the same moment.
import assert from 'node:assert/strict';
import {captureApp, gpu, host} from './lib/render-capture.mjs';

function shot(tag, hidden=[], dry=false) {
  const image=captureApp('river_canyon','waterfall',tag,
    {CANYON_FALLS:'1',...(dry?{CANYON_DRY:'1'}:{})},150,host,
    hidden.map(name=>'set Root/'+name+' visible false'));
  if (!hidden.includes('Spray')) assert.equal(image.state['canyon.spray'],dry?0:700);
  if (!hidden.includes('Mist')) assert.equal(image.state['canyon.mist'],dry?0:64);
  return image;
}
function compare(label,a,b) {
  assert.equal(a.state['canyon.hash'],b.state['canyon.hash']);
  let changed=0;
  for(let i=0;i<a.rgba.length;i+=4) {
    if (Math.abs(a.rgba[i+1]-b.rgba[i+1])>12) changed++;
  }
  console.log(host,gpu,label,changed,'changed pixels');
  assert.ok(changed>a.w*a.h*0.0005,label);
}
const full=shot('full');
compare('spray',full,shot('no-spray',['Spray']));
compare('mist',full,shot('no-mist',['Mist']));
compare('surface',shot('pool',['Spray','Mist']),shot('dry',[],true));
