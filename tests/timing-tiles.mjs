// Check that actual scene draws land in the reported quadrant. A GPU
// timestamp only covers the scene pass and can arrive several frames late.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {captureApp,gpu} from './lib/render-capture.mjs';
import {readImage} from '../tools/lib/png.mjs';

const dir=mkdtempSync(resolve('out/gate/tiles-'+gpu+'-'));
const trace=join(dir,'scan.json');
const env={GI_NONE:'1',CW_PROFILE_TRACE:trace,CW_PROFILE_TRACE_START:'20',CW_PROFILE_TRACE_FRAMES:'120',CW_PROFILE_TILES:'2'};
const image=captureApp('gi_room','tiles','sample',env,140);
const {traceEvents:events}=JSON.parse(readFileSync(trace));
const frames=events.filter(e=>e.cat==='frame');
assert.equal(frames.length,120);
const report=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','timing',trace,'tiles','--out',join(dir,'map')]));
const {width,height,tiles,full,control}=report;
assert.equal(width,image.w);
assert.equal(height,image.h);
assert.equal(tiles.length,4);
assert.equal(tiles.reduce((n,t)=>n+t.samples,control.samples+full.samples)+report.missing,frames.length);
assert(full.medianMs>control.medianMs,'Full scene should cost more than a one-pixel draw');
const map=readImage(report.map.path);
for(const {slot,rgb,box,samples} of tiles) {
  assert.ok(samples>=5);
  const [x,y,w,h]=box;
  const index=4*(Math.floor((y+h/2)*map.h/height)*map.w+Math.floor((x+w/2)*map.w/width));
  assert.deepEqual([...map.rgba.slice(index,index+3)],rgb);
  assert.equal(slot,Number(x>0)+2*Number(y>0));
}
const last=frames.at(-1).args.tile.slot;
assert.ok(last>=0);
const reference=captureApp('gi_room','tiles','reference',{GI_NONE:'1'},140);
assert.equal(reference.state['gi.tick'],image.state['gi.tick']);
const restored=captureApp('gi_room','tiles','restored',{...env,CW_PROFILE_TRACE:join(dir,'short.json'),
  CW_PROFILE_TRACE_FRAMES:'114'},140);
assert.deepEqual(restored.rgba,reference.rgba);
for(const {slot,box:[x,y,w,h]} of tiles) {
  let changed=0;
  // Keep AA filter taps away from quadrant boundaries.
  for(let j=y+8;j<y+h-8;j++) for(let i=x+8;i<x+w-8;i++) {
    const p=(j*width+i)*4;
    if(Math.abs(image.rgba[p]-reference.rgba[p])>8) changed++;
  }
  if(last===slot) assert.ok(changed<w*h*.001,JSON.stringify({last,slot,changed}));
  else assert.ok(changed>w*h*.5,JSON.stringify({last,slot,changed}));
}
console.log(gpu,report.missing,'missing timers',full.medianMs,control.medianMs,tiles.map(t=>t.medianMs));
