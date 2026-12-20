// Optional full-resolution graphics check. Keep captures for visual review.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from '../tools/lib/playtest.mjs';
import { audit } from '../tools/lib/visual.mjs';
import { readImage } from '../tools/lib/png.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';

await enterGpuSandbox();
await takeSuiteLock('water-motion.mjs');
testEnv(process.env);
for(const gpu of ['gl','webgpu']) {
  const views=new Set();
  for(const [index,name] of ['boat','wide','surface','swell'].entries()) {
    const track=index<2;
    const dir=join(root,'out/gate/water-motion',gpu,name);
    mkdirSync(dir,{recursive:true});
    const frames=[];
    let last;
    for(const frame of [39,40,41]) {
      const actual=frame+'.png', shot=join(dir,actual), state=join(dir,frame+'.json');
      execFileSync(process.execPath,[join(root,'tools/run-cart.mjs'),'--host','native','--app','water_open_sea',
        '--gpu',gpu,'--frames',String(frame),'--shot',shot,'--state',state],{
        env:{...process.env,WATER_OPEN_SEA_OCEAN:String(index+1)},stdio:'inherit'});
      const snapshot=JSON.parse(readFileSync(state));
      assert.equal(snapshot['water.tick'],frame);
      const {w,h,rgba}=readImage(shot);
      assert.deepEqual([w,h],[1920,1080]);
      // A fixed waterline camera can be submerged for this entire clip.
      // Keep an independent above-water view with a visible horizon.
      if(name==='swell') {
        // Blue sky (B > G) above teal water (G > R), even in dim light.
        let sky=0,sea=0;
        for(let x=0;x<w;x++) {
          const top=(80*w+x)*4;
          sky+=rgba[top+2]-rgba[top+1];
          const bottom=((h-80)*w+x)*4;
          sea+=rgba[bottom+1]-rgba[bottom];
        }
        assert(sky/w>10 && sea/w>15,'Swell camera lost its sky or foreground');
      }
      const hash=createHash('sha256').update(rgba).digest('hex');
      assert.notEqual(last,hash,'Frozen water capture');
      if(frame===40) views.add(hash);
      last=hash;
      const item={frame,actual};
      if(track) {
        const uv=snapshot['sea.uv'];
        assert.equal(uv.length,8);
        item.planes={trackedSea:Array.from({length:4},(_,i)=>[
          Math.round(uv[2*i]*w),Math.round(uv[2*i+1]*h)])};
      }
      frames.push(item);
    }
    const file=join(dir,'plan.json');
    // Approximate the undisturbed sea left of the boat. The surface
    // camera is too close to the swell for a planar approximation.
    const plane=name==='wide' ?
      {corners:[[373,200],[860,200],[800,1040],[20,1040]],size:[620,800]} :
      {corners:[[501,650],[800,650],[634,1040],[26,1040]],size:[450,380]};
    const box=[0,0,1920,1080],regions=[{name:'screen',box}];
    if(track) regions.push({name:'sea',box,tilingPlane:plane,
      motifs:false,motionMotifs:false,seams:false});
    if(track) {
      assert.notDeepEqual(frames[0].planes,frames.at(-1).planes);
      regions.push({name:'trackedSea',box,tilingPlane:{tracked:true,size:plane.size},
        tiling:false,motionTiling:true,motifs:false,motionMotifs:false,seams:false});
    }
    writeFileSync(file,JSON.stringify({version:1,regions,tiling:true,tilingWindows:[256,512,1024],motifs:true,motifScales:[1,2,3,4],motionTiling:true,motionMotifs:true,seams:true,frames},null,2));
    const save=report=>writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2));
    try {
      save(audit(file));
    } catch(error) {
      if(error.details) save(error.details);
      throw error;
    }
    console.log('ok  ',gpu,name,file);
  }
  assert.equal(views.size,4,'Expected four distinct camera views');
}
