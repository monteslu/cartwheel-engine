import assert from 'node:assert/strict';
import { captureApp, gpu } from './lib/render-capture.mjs';

function shot(name, env, tick = 12) {
  return captureApp('weathering','weather',name,env,tick);
}
const dry = { WE_RAIN:'0' };
const base = shot('dry', dry);
const rain = shot('rain', { WE_RAIN:'0.8' });
function changes(a, b) {
  let changed = 0, delta = 0;
  for (let i=0; i<a.rgba.length; i+=4) {
    const v = a.rgba[i+1] - b.rgba[i+1];
    delta += v;
    if (Math.abs(v)>6) changed++;
  }
  return {changed,delta};
}
const area = base.w*base.h;
const wet = changes(base,rain);
assert.ok(wet.changed > area*0.3 && wet.delta > area*3, 'rain must darken the slab');

// Compare the high-frequency detail one U repeat apart. The slab is
// eight metres wide, eight repeats, seen straight down at six metres.
function periodicity({ w, h, rgba }) {
  const pitch = h/(12*Math.tan(Math.PI/8));
  const at = i => rgba[i+1] - rgba[i+9];
  let best = -1;
  for (const dx of [Math.floor(pitch),Math.ceil(pitch)]) {
    let aa=0, bb=0, ab=0;
    for (let y=Math.floor(h*0.22); y<h*0.78; y+=2) {
      for (let x=Math.floor(w*0.42); x<w*0.74; x+=2) {
        const i = (y*w+x)*4, a = at(i), b = at(i+dx*4);
        aa+=a*a; bb+=b*b; ab+=a*b;
      }
    }
    best = Math.max(best,ab/Math.sqrt(aa*bb));
  }
  return best;
}
for (const k of ['WE_WEAR','WE_DIRT','WE_VARIATION','WE_SCATTER','WE_POOLS']) {
  const pool = k==='WE_POOLS';
  const img = shot(k,{ WE_RAIN:pool?'0.8':'0', [k]:'0' });
  const diff = changes(pool?rain:base,img);
  console.log(gpu,k,diff);
  assert.ok(diff.changed>area*0.01,k);
  if (k==='WE_WEAR') assert.ok(diff.delta>0);
  if (k==='WE_DIRT'||pool) assert.ok(diff.delta<0);
  if (k==='WE_SCATTER') {
    const plain = periodicity(img), scattered = periodicity(base);
    console.log(gpu,{plain,scattered});
    assert.ok(plain>0.6 && Math.abs(scattered)<0.25);
  }
}
let previous = 0;
for (const frame of [20,45,85]) {
  const delta = changes(base,shot('cycle'+frame,{},frame)).delta;
  assert.ok(delta>previous,'slab should darken as rain builds');
  previous = delta;
}
assert.ok(changes(base,shot('wide',{ WE_HEIGHT:'11' })).changed>area*0.25);

// Matched times and seeds. Isolate each precipitation system and the
// actual light pulse, independently of the station's debug readings.
function station(name, mode, frame, control, env = {}) {
  const commands = ['weather ' + mode];
  if (control) commands.push('set Bench/Station' + (control.startsWith('/') ? '' : ' ') + control);
  return captureApp('weathering', 'station', name, env, frame, undefined, commands);
}
for (const [mode, system, frame] of [['storm','Rain',65],['storm','Hail',65],['snow','Snow',106]]) {
  const a = station(system, mode, frame);
  const b = station(system+'Off', mode, frame, '/'+system+' visible false');
  const d = changes(a,b);
  console.log(gpu,system,d);
  assert.ok(d.changed > area*0.0002 && d.delta > 0,system+' reaches the frame');
}
const lightning = station('flash','storm',185);
const unlit = station('unlit','storm',185,'flash_energy 0');
const pulse = changes(lightning,unlit);
console.log(gpu,'lightning',pulse);
assert.ok(pulse.changed > area*0.25 && pulse.delta > 2*area,'flash lights the slab');
const wide = {WE_HEIGHT:'11'};
const early = station('early','storm',60,null,wide);
const late = station('late','storm',67,null,wide);
assert.ok(changes(early,late).changed>area*0.0005,'precipitation moves at wide zoom');
