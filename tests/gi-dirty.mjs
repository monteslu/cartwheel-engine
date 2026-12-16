import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { readImage } from '../tools/lib/png.mjs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/gi-dirty-');
for (const gpu of ['gl','webgpu']) {
  function run(mode,frames=16) {
    const base=dir+'/'+gpu+'-'+mode+'-'+frames;
    execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--app','gi_room','--gpu',gpu,
      '--frames',String(frames),'--shot',base+'.png','--state',base+'.json'],
      {env:{...process.env,GI_DIRTY:String(mode)},timeout:90000});
    const state=JSON.parse(readFileSync(base+'.json'));
    const values=['queued','repeated','outside','remaining','refreshed','peak_refresh'].map(k=>state['gi.'+k]);
    assert.equal(state['cw.gpu.errors'],0);
    assert.equal(state['render.skipped'],0);
    console.log(gpu,mode,frames,values,state['gi.last_probe']);
    return {values,last:state['gi.last_probe'],image:readImage(base+'.png')};
  }
  const tracked=run(6,24),removed=run(7),stale=run(1),local=run(2),full=run(4),interrupted=run(5),spread=run(3,52);
  // High quality, two probes per frame. A move crosses two disjoint cells.
  assert.deepEqual(stale.values,[0,0,0,0,0,0]);
  assert.deepEqual(local.values,[8,0,0,0,8,2]);
  assert.deepEqual(tracked.values,[0,0,0,0,16,2]);
  assert.deepEqual(removed.values,[0,0,0,0,8,2]);
  assert.deepEqual(spread.values,[75,0,0,0,75,2]);
  assert.deepEqual(full.values,[0,0,0,0,75,75]);
  assert.equal(interrupted.values[5],75,'rebake must restart a partial sweep');
  // From (0,1.9,8.2) the closest of the 5x3x5 probes is (2,1,4).
  // A single slot alternates between that choice and the fair cursor.
  const first=run(8,8);
  assert.deepEqual(first.values,[75,0,0,74,1,1]);
  assert.equal(first.last,47);
  assert.equal(run(8,9).last,0);
  assert.equal(run(8,10).last,22);
  // Even if the closest probe is invalidated every tick, distant probes advance.
  assert.equal(run(9,11).last,1);
  const moving=run(9,18);
  assert.deepEqual(moving.values,[75,0,0,69,11,1]);
  assert.equal(moving.last,47);
  // A refresh on the left must change that side of the image. A full
  // refresh must also change the far right where the local one did not.
  function difference(a,b,direction=0) {
    const x=a.image.rgba,y=b.image.rgba;
    const bins=[0,0,0,0];
    for (let i=0;i<x.length;i+=4) {
      const delta=x[i]-y[i];
      if ((direction ? direction*delta : Math.abs(delta))>3) bins[Math.floor((i/4%a.image.w)*4/a.image.w)]++;
    }
    return bins.map(n=>4*n/(a.image.w*a.image.h));
  }
  // The region follows the parent through two disjoint cells, with one
  // shared slot per frame. Hiding then showing refreshes the cell twice.
  assert.deepEqual(run(11,8).values,[0,0,0,15,1,1]);
  assert.deepEqual(run(11,25).values,[0,0,0,0,16,1]);
  assert.deepEqual(run(12).values,[0,0,0,0,8,2]);
  assert.deepEqual(run(13,19).values,[0,0,0,0,16,2]);
  assert.deepEqual(run(14).values,[0,0,0,0,12,2]);
  assert.deepEqual(run(15).values,[0,0,0,0,8,2]);
  assert.deepEqual(run(16,24).values,[0,0,0,0,27,2]);
  const manual=run(10);
  assert.deepEqual(manual.values,[0,0,0,0,8,2]);
  // Match both entry on frame 2 and the stationary emission change on 8.
  const reference=run(17);
  assert.deepEqual(reference.values,local.values);
  assert(Buffer.from(manual.image.rgba).equals(Buffer.from(reference.image.rgba)),
    'region and explicit invalidations should render identical pixels');
  const emitter=run(18), frozen=run(19), explicit=run(20);
  assert.deepEqual(emitter.values,[0,0,0,0,16,2]);
  assert.deepEqual(frozen.values,[0,0,0,0,0,0]);
  assert(Buffer.from(emitter.image.rgba).equals(Buffer.from(explicit.image.rgba)));
  // The red glow must leave the left side and arrive on the right.
  const darker=difference(emitter,frozen,-1), brighter=difference(emitter,frozen,1);
  assert(darker[1]>.1 && brighter[1]<.002 && brighter[2]>.08 && darker[2]<.002,
    JSON.stringify({darker,brighter}));
  const near=difference(local,stale),all=difference(full,stale);
  assert(near[1]>.1 && near[3]<.02 && all[3]>.1,JSON.stringify({near,all}));
  console.log('ok   '+gpu+' local updates, movement, removal and full rebake');
}
