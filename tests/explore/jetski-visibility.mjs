// Optional check using the human rider. A visible rider alone is not
// evidence that the near hull drew, and the far model should stay hidden.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {root} from '../../tools/lib/playtest.mjs';
import {explainVisibility} from '../../tools/lib/visibility.mjs';
import {probe} from '../../tools/lib/capture.mjs';

if(!process.argv[2]) throw Error('Run node tests/explore/jetski-visibility.mjs NEW_DIRECTORY [BUILD]');
const out=resolve(process.argv[2]),build=resolve(process.argv[3]??'build/campaign');
mkdirSync(out);
const file=join(out,'stand.json'),dir=join(out,'capture');
writeFileSync(file,JSON.stringify({version:1,app:'jetski',build,exe:join(build,'project/games/jetski/jetski'),
  frames:36,commands:'craft 1;course 0;race',fields:['cw.tick','race.level'],
  assertions:[{frame:36,field:'race.level',equals:0}]}));
const captured=spawnSync(process.execPath,[join(root,'tools/cw.mjs'),'capture',file,'--gpu','both',
  '--at','12,24','--post','Root/Post','--views','object_id,material_id,overdraw','--out',dir],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024});
assert.equal(captured.status,0,captured.error?.message || captured.stdout+captured.stderr);
const craft='/root/Root/Props/Craft0/';
for(const part of ['Stand0','Stand0Far','Rider0']) {
  const result=explainVisibility(dir,craft+part);
  if(part==='Stand0Far') assert.equal(result.comparison.iou,null);
  else {
    const run=explainVisibility(dir,craft+part,.99,true,{minPixels:10000,maxPixelDrop:.25});
    assert.deepEqual(run.timeline.map(s=>s.frame),[12,24,36]);
    console.log(part,run.timeline.map(s=>s.comparison.iou));
  }
  for(const backend of ['gl','webgpu']) {
    const row=result.backends[backend];
    console.log(backend,part,row.state,row.silhouette.pixels,row.meshes?.hidden,row.meshes?.indexed);
    assert.equal(row.state,part==='Stand0Far'?'hidden':'visible');
    assert.ok(row.meshes.indexed>0);
    if(part==='Stand0Far') assert.equal(row.meshes.hidden,row.meshes.indexed);
    else assert.ok(row.screenFraction>.003,'Expected a substantial silhouette, beyond a lone decal');
  }
}
// The vest is an opaque, skinned, rim-lit surface. Its color used to
// survive while the ID mask treated it as background.
for(const [x,y,part,material] of [[850,815,'Rider0','vest'],[1000,890,'Stand0','hood']]) {
  const sample=probe(dir,x,y);
  for(const backend of ['gl','webgpu']) {
    const row=sample.backends[backend];
    assert.equal(row.object?.path,craft+part);
    assert.equal(row.material?.name,material);
    assert.ok(row.materialSlots?.length);
    assert.ok(row.overdraw>0);
  }
}
for(const {backend,view} of JSON.parse(captured.stdout).images) {
  const state=JSON.parse(readFileSync(join(dir,backend+'-'+view+'.json')));
  assert.equal(state['ground.pose_frames'],35,backend+' '+view+' pose sync');
  assert.equal(state['cw.three.missing'],0);
}
