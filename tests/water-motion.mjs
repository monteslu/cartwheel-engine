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
  for(const [index,name] of ['boat','wide','surface'].entries()) {
    const dir=join(root,'out/gate/water-motion',gpu,name);
    mkdirSync(dir,{recursive:true});
    const frames=[];
    let last;
    for(const frame of [39,40,41]) {
      const actual=frame+'.png', shot=join(dir,actual), state=join(dir,frame+'.json');
      execFileSync(process.execPath,[join(root,'tools/run-cart.mjs'),'--host','native','--app','water_open_sea',
        '--gpu',gpu,'--frames',String(frame),'--shot',shot,'--state',state],{
        env:{...process.env,WATER_OPEN_SEA_OCEAN:String(index+1)},stdio:'inherit'});
      assert.equal(JSON.parse(readFileSync(state))['water.tick'],frame);
      const {w,h,rgba}=readImage(shot);
      assert.deepEqual([w,h],[1920,1080]);
      const hash=createHash('sha256').update(rgba).digest('hex');
      assert.notEqual(last,hash,'Frozen water capture');
      if(frame===40) views.add(hash);
      last=hash;
      frames.push({frame,actual});
    }
    const file=join(dir,'plan.json');
    // Approximate the undisturbed sea left of the boat. The surface
    // camera is too close to the swell for a planar approximation.
    const plane=name==='wide' ?
      {corners:[[373,200],[860,200],[800,1040],[20,1040]],size:[620,800]} :
      {corners:[[501,650],[800,650],[634,1040],[26,1040]],size:[450,380]};
    const box=[0,0,1920,1080],regions=[{name:'screen',box}];
    if(name!=='surface') regions.push({name:'sea',box,tilingPlane:plane,
      motifs:false,motionMotifs:false,seams:false});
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
  assert.equal(views.size,3,'Expected three distinct camera views');
}
