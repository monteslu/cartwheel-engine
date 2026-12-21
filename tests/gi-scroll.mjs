import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { readImage } from '../tools/lib/png.mjs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/gi-scroll-');
console.log(dir);
for (const gpu of ['gl','webgpu']) {
  function run(mode,frames,updates,reused,pending=0,local=0) {
    const base=dir+'/'+gpu+'-'+mode+'-'+frames;
    execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--app','gi_room','--gpu',gpu,
      '--frames',String(frames),'--shot',base+'.png','--state',base+'.json'],
      {env:{...process.env,GI_ROOMS:String(mode)},timeout:90000});
    const s=JSON.parse(readFileSync(base+'.json'));
    const actual=['global','reused','remaining','peak_refresh','left'].map(k=>s['gi.'+k]);
    console.log(gpu,mode,frames,actual);
    assert.equal(s['cw.gpu.errors'],0);
    assert.equal(s['render.skipped'],0);
    assert.deepEqual(actual,[updates,reused,pending,10,local]);
    return readImage(base+'.png').rgba;
  }
  function compare(reference,moved) {
    let peak=0,sum=0;
    for(let i=0;i<reference.length;i++) {
      const d=Math.abs(reference[i]-moved[i]);
      peak=Math.max(peak,d);
      sum+=d;
    }
    console.log(gpu,'peak',peak,'mean',sum/reference.length);
    assert(peak<=3 && sum/reference.length<0.02);
  }
  // Keep the view fixed and compare the advancing edge on each frame
  // with both settled endpoints. Select green pixels that really change.
  const prior=run(37,14,60,0), destination=run(38,14,60,0);
  for(let frame=8;frame<=11;frame++) {
    const image=run(39,frame,60+3*(frame-7),48,frame<11?1:0);
    let pixels=0,dips=0,worst=0;
    for(let i=1;i<image.length;i+=4) {
      const floor=Math.min(prior[i],destination[i]);
      if (floor<100 || prior[i]===destination[i]) continue;
      pixels++;
      const drop=floor-image[i];
      if (drop>10) dips++;
      worst=Math.max(worst,drop);
    }
    console.log(gpu,'edge',frame,{pixels,dips,worst});
    assert(pixels>image.length/400,'Expected visible changes at the edge');
    assert.equal(dips,0);
    assert(worst<=4);
    if(frame===11) compare(destination,image);
  }
  // The diagonal step retains 3 x 2 x 3 probes. A fresh bake must
  // agree after all 42 newly exposed probes have been refreshed.
  compare(run(40,22,60,0),run(41,22,102,18));
  compare(run(65,22,60,0),run(66,22,102,18)); // depth rows move with the SH coefficients
  // 5 x 3 x 4. A one-cell X step preserves 4 x 3 x 4 probes.
  const east=run(24,14,60,0);
  const dark=run(34,14,60,0);
  let lit=0;
  for(let i=0;i<east.length;i+=4) if(east[i+1]-dark[i+1]>50) lit++;
  assert(lit>east.length/400,'Expected visible green bounce light');
  run(25,8,63,48,1);
  compare(east,run(25,14,72,48));
  compare(east,run(31,14,72,48)); // camera moves during the first bake
  compare(run(26,24,60,0),run(27,24,96,24)); // -X, +Y, -Z
  compare(run(32,14,8,0,0,60),run(33,14,8,0,0,72)); // coarse grid stays put
  run(70,15,84,48,1); // default crosses the midpoint at 0.51
  run(71,15,60,0); // 0.49 to 0.51 oscillation costs no captures
  compare(east,run(72,16,72,48)); // cross 0.625 once, then wobble on the far side
  run(73,19,84,48); // crossing back at 0.375 refreshes the opposite edge
  run(74,14,120,0); // teleport still reaches the destination immediately
  run(28,18,60,0); // sub-cell motion
  run(29,14,120,0); // teleport
  compare(run(36,18,60,0),run(35,18,84,39)); // carry nine unfinished probes into a second step
  run(30,14,75,48); // reverse direction with nine outstanding probes
}
