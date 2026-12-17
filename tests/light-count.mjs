// A moving camera in a 218-light street. Limiting every cluster to one
// candidate must clamp precisely the pixels that originally had lights.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {auditPlan} from '../tools/lib/visual.mjs';
import {hotspots,probe} from '../tools/lib/capture.mjs';
import {readImage} from '../tools/lib/png.mjs';

mkdirSync('out/gate',{recursive:true});
const root=mkdtempSync('out/gate/street-');
const plan=JSON.parse(readFileSync('tests/playtests/street.json'));
function run(name,changes={}) {
  const file=root+'/'+name+'.json';
  writeFileSync(file,JSON.stringify({...plan,...changes}));
  const r=spawnSync(process.execPath,['tools/cw.mjs','capture',file,'--post','Street/Post',
    '--views',name==='full'?'light_count,object_id':'light_count','--at','3','--out',root+'/'+name,'--gpu','both'],{encoding:'utf8'});
  const result=JSON.parse(r.stdout);
  assert.equal(r.status,name==='forward'?1:0,r.stdout+r.stderr);
  return result;
}
const street=run('full');
const limited=run('limited',{commands:'@2 set Street/Lighting max_per_cluster 1'});
assert.equal(run('forward',{env:{NS_FORWARD:'1'}}).code,'VIEW_FAILED');
for(const image of street.images.filter(i=>i.view==='light_count')) {
  assert(image.lighting.clustered>=200 && image.lighting.overflowed===0);
  const control=limited.images.find(i=>i.view===image.view && i.backend===image.backend);
  assert(control.lighting.overflowed>0 && control.lighting.overflow_dropped>0);
}
for(const sub of ['','frame-3/']) {
  const ranking=hotspots(street.dir+'/'+sub);
  const load=(result,backend)=>readImage(result.dir+'/'+sub+backend+'-light_count.png');
  const gl=load(street,'gl');
  for(const backend of ['gl','webgpu']) {
    const map=load(street,backend), control=load(limited,backend);
    let changed=0,lit=0,empty=0;
    for(let i=2;i<map.rgba.length;i+=4) {
      if(gl.rgba[i]!==map.rgba[i]) changed++;
      const count=map.rgba[i];
      if(count>1) lit++;
      if(!count) empty++;
      assert.equal(control.rgba[i],Math.min(1,count));
    }
    assert(lit>map.w*map.h*.5 && empty>10000 && changed<map.w*map.h*.001);
    const frame=sub?3:8, dir=street.dir+'/'+sub;
    const check=maxLightCount=>auditPlan({version:1,frames:[{frame,capture:'.',backend}],
      regions:[{name:'street',box:[0,0,map.w,map.h],maxLightCount}]},dir);
    const counts=check(255).frames[0].regions[0].lightCount;
    const ranked=ranking.backends[backend].lightCandidates;
    assert.equal(ranked.total,counts.candidates);
    assert.equal(ranked.total,ranked.top.reduce((n,r)=>n+r.total,ranked.other+ranked.background));
    const leader=ranked.top[0];
    const hit=probe(dir,...leader.hotspot).backends[backend];
    assert.equal(hit.objectId,leader.id);
    assert.equal(hit.lightCount,leader.peak);
    assert(counts.peak>20 && counts.peak<=64);
    assert.equal(probe(dir,...counts.hotspot).backends[backend].lightCount,counts.peak);
    if(!sub) assert.deepEqual(counts,street.images.find(i=>i.backend===backend && i.view==='light_count').lightCount);
    assert.throws(()=>check(counts.peak-1),e=>e.code==='VISUAL_REGRESSION' && e.details.issues[0].observed===counts.peak);
    assert.throws(()=>check(256),{code:'INVALID_REGION'});
    console.log('ok   clustered light count',frame,backend,counts);
  }
}

// Find both failures automatically. Recheck only the last two
// frames offline to confirm that a restored light list costs no drops.
const costs={cluster_dropped:0,lights_dropped:0};
const limits=root+'/limits.json', spike='tests/playtests/street-overflow.json';
writeFileSync(limits,JSON.stringify(costs));
const r=spawnSync(process.execPath,['tools/cw.mjs','capture',spike,'--gpu','both','--views','light_count,object_id','--at','violations',
  '--post','Street/Post','--limits',limits,'--out',root+'/spikes'],{encoding:'utf8'});
const failed=JSON.parse(r.stdout);
assert.equal(failed.code,'RENDER_BUDGET',r.stdout.slice(0,600));
assert.equal(failed.violations.length,4);
assert.deepEqual(failed.violationFrames,[3,4,6]);
assert.deepEqual(failed.samples.map(s=>s.frame),[3,4,6]);
for (const {frame,path} of failed.samples) {
  const dir=root+'/spikes/'+path;
  const {images}=JSON.parse(readFileSync(dir+'/capture.json'));
  assert.equal(images.length,6);
  for (const backend of ['gl','webgpu']) {
    const work=images.find(i=>i.backend===backend && i.view==='color').work;
    assert.equal(work.frame,frame);
    assert.equal(work.cluster_dropped>0,frame<=4);
    assert.equal(work.lights_dropped>0,frame===6);
    const map=images.find(i=>i.backend===backend && i.view==='light_count');
    if (frame<=4) assert.equal(map.lightCount.peak,frame===4?1:8);
  }
  hotspots(dir);
}
for(const backend of ['gl','webgpu']) {
  const {work,peaks}=failed.images.find(i=>i.backend===backend);
  assert.equal(work.lights_dropped,0);
  assert.equal(work.cluster_dropped,0);
  assert(peaks.metrics.shadow_faces.value>0);
  assert(work.clustered_lights>200 && work.cluster_references>100000 && work.cluster_peak>20);
  const issues=failed.violations.filter(i=>i.backend===backend);
  assert.deepEqual(issues.map(i=>[i.metric,i.first.frame,i.frame,i.over]),[
    ['cluster_dropped',3,4,2],['lights_dropped',6,6,1]]);
}
writeFileSync(limits,JSON.stringify({cluster_dropped:{max:0,from:7},lights_dropped:{max:0,from:7}}));
const replay=spawnSync(process.execPath,['tools/cw.mjs','budget',root+'/spikes','--limits',limits],{encoding:'utf8'});
assert.equal(replay.status,0,replay.stdout+replay.stderr);
console.log('ok   independent grid and global light drops between screenshots');
