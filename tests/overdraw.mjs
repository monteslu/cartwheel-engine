// The visible mask must agree with nonzero coverage even where many layers
// overlap. Verify switching back from the diagnostic restores normal state.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {auditPlan} from '../tools/lib/visual.mjs';
import {probe,coverage} from '../tools/lib/capture.mjs';
import {readImage} from '../tools/lib/png.mjs';

mkdirSync('out/gate',{recursive:true});
const root=mkdtempSync('out/gate/overdraw-');
function capture(plan,name,post,views) {
  return JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',plan,
    '--post',post,'--views',views,'--out',root+'/'+name,'--gpu','both',
    ...(views==='color'?[]:['--at','3'])],{encoding:'utf8'}));
}
const file='tests/playtests/materials.json';
const room=capture(file,'room','Room/Post','overdraw');
const plan=JSON.parse(readFileSync(file));
plan.commands='@3 set Room/Post debug_view OVERDRAW;@5 set Room/Post debug_view NONE';
writeFileSync(root+'/reset.json',JSON.stringify(plan));
const reset=capture(root+'/reset.json','reset','Room/Post','color');
assert.deepEqual(reset.images.map(i=>i.sha256),room.images.filter(i=>i.view==='color').map(i=>i.sha256));
const river=capture('tests/playtests/canyon.json','river','Root/Post','overdraw,object_id');
const totals=[];
const ranks=['','frame-3/'].map(sub=>JSON.parse(execFileSync(process.execPath,
  ['tools/cw.mjs','hotspots',river.dir+'/'+sub],{encoding:'utf8'})));
for(const backend of ['gl','webgpu']) {
  const screen=room.images.find(i=>i.backend===backend && i.view==='overdraw').overdraw;
  assert.equal(screen.peak,4);
  assert.equal(screen.saturated,0);
  assert.equal(probe(room.dir,1500,675).backends[backend].overdraw,3);
  const check=maxOverdraw=>auditPlan({version:1,frames:[{frame:5,capture:'.',backend}],
    regions:[{name:'room',box:[0,0,room.size.w,room.size.h],maxOverdraw}]},room.dir);
  assert.deepEqual(check(4).frames[0].regions[0].overdraw,screen);
  assert.throws(()=>check(3),err=>err.code==='VISUAL_REGRESSION' &&
    err.details.issues[0].hotspot.join()===screen.hotspot.join());
  assert.throws(()=>check(255),{code:'INVALID_REGION'});
  for(const sub of ['','frame-3/']) {
    const prefix=river.dir+'/'+sub+backend+'-';
    const mask=readImage(prefix+'object_id.png'),layers=readImage(prefix+'overdraw.png');
    for(let i=0;i<mask.rgba.length;i+=4)
      assert.equal(!!layers.rgba[i+2],!!(mask.rgba[i]||mask.rgba[i+1]||mask.rgba[i+2]));
    const stats=coverage(layers);
    const ranked=ranks[sub?1:0].backends[backend].extraLayers;
    assert.equal(ranked.total,stats.fragments-stats.covered);
    assert.equal(ranked.saturated,stats.saturated);
    assert.equal(ranked.background,0);
    assert.equal(ranked.total,ranked.top.reduce((sum,item)=>sum+item.total,ranked.other));
    const leader=ranked.top[0];
    const point=probe(river.dir+'/'+sub,...leader.hotspot).backends[backend];
    assert.equal(point.objectId,leader.id);
    assert.equal(point.overdraw-1,leader.peak);
    assert(stats.peak>10 && stats.fragments>stats.covered*2);
    if(!sub) totals.push(stats.fragments);
  }
  const region=auditPlan({version:1,frames:[{frame:24,capture:'.',backend}],
    regions:[{name:'log',node:'/root/Root/Driftwood0',maxOverdraw:254}]},river.dir).frames[0].regions[0];
  assert(region.overdraw.peak>1);
}
assert(Math.abs(totals[0]-totals[1])<totals[0]*.001);
console.log('ok   additive coverage, visibility, limits, restoration and GL/WebGPU parity',totals);
