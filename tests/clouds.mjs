import assert from 'node:assert/strict';
import {captureApp, gpu} from './lib/render-capture.mjs';

function shot(name, frame, ...changes) {
  return captureApp('fog_valley','cloud',name,{},frame,undefined,
    ['clouds', ...changes.map(c=>'set Valley/'+c)]);
}

function diff(a,b,top,bottom) {
  let visible=0, total=0;
  const first=Math.floor(a.h*top)*a.w, last=Math.floor(a.h*bottom)*a.w;
  for (let i=first;i<last;i++) {
    const d=a.rgba[i*4+1]-b.rgba[i*4+1];
    if (Math.abs(d)>5) visible++;
    total+=d;
  }
  return {fraction:visible/(last-first),mean:total/(last-first)};
}

const a=shot('layer',42);
const clear=shot('clear',42,'Fog cloud_coverage 0');
const light=shot('lit',42,'Fog cloud_shadow 0');
const next=shot('next',58);
const still=shot('still',42,'Fog cloud_wind vec2(0, 0)');
const fixed=shot('fixed',58,'Fog cloud_wind vec2(0, 0)');
const wide=shot('wide',50,'Camera fov 94','Camera rotation vec3(0.55, 0, 0)');
const noHistory=shot('instant',42,'Fog volumetric_temporal 0');
const sky=diff(a,clear,0,0.35),ground=diff(light,a,0.78,1),motion=diff(a,next,0,0.35),
  jitter=diff(still,fixed,0,0.35),temporal=diff(a,noHistory,0,0.35);
console.log(gpu,{sky,ground,motion,jitter,temporal});
assert.ok(sky.fraction>0.1,'clouds change the sky');
assert.ok(ground.fraction>0.05 && ground.mean>1,'cloud shadows reach the ground');
assert.equal(diff(a,light,0,0.35).fraction,0,'surface shadows must leave the sky alone');
assert.ok(motion.fraction>jitter.fraction+0.02,'wind transports clouds');
assert.ok(temporal.fraction>0.02,'history affects the result');
assert.equal(wide.state['fog.grid'],1);
