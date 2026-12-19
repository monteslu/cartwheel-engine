// A wall is one node but its visible chunks can use different geometry.
// The derived LOD mask and each failed limit must agree at actual pixels.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {probe} from '../tools/lib/capture.mjs';
import {auditPlan} from '../tools/lib/visual.mjs';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/lod-chunks-')+'/walk';
const result=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture','tests/playtests/lod-canyon.json',
  '--gpu','both','--post','World/Post','--views','lod','--at','48,300,301,306','--out',dir],{encoding:'utf8'}));
for(const backend of ['gl','webgpu']) {
  const regions=['WallE','WallW'].map(name=>({name,node:'/root/World/'+name,maxLodLevel:7}));
  const frames=[...result.samples,{frame:result.frames,path:'.'}].map(({frame,path})=>({frame,capture:path,backend}));
  for(const {capture} of frames) {
    const state=JSON.parse(readFileSync(join(dir,capture,backend+'-object_id.json')));
    assert.equal(state['cw.three.missing'],0);
  }
  const review=auditPlan({version:1,frames,regions},dir);
  const rim=review.frames.at(-1);
  const {legend}=result.images.find(i=>i.backend===backend && i.view==='lod');
  const coarse=legend.levels.filter(l=>l.level>0).reduce((n,l)=>n+l.pixels,0);
  assert.ok(legend.background.pixels>0 && coarse>0);
  let counted=0;
  for(const item of rim.regions) {
    assert.ok(item.lodLevels.length>1 && item.lodLevels[0].level===0);
    assert.equal(item.lodLevels.reduce((n,l)=>n+l.pixels,0),item.pixels);
    counted+=item.lodLevels.slice(1).reduce((n,l)=>n+l.pixels,0);
  }
  assert.equal(counted,coarse);
  const limit=regions.map(r=>({...r,maxLodLevel:0}));
  assert.throws(()=>auditPlan({version:1,frames:frames.slice(-1),regions:limit},dir),error=>{
    assert.equal(error.code,'VISUAL_REGRESSION');
    const {issues}=error.details;
    assert.equal(issues.reduce((n,i)=>n+i.pixels,0),coarse);
    const [first]=issues;
    const point=probe(dir,...first.hotspot).backends[backend];
    assert.equal(point.objectId,first.id);
    assert.equal(point.lod.level,first.observed);
    assert.deepEqual(point.rgb.lod,legend.levels.find(l=>l.level===first.observed).rgb);
    return true;
  });
  console.log(backend,coarse,'visible coarse wall pixels');
}
