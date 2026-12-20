import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {writePng} from '../tools/lib/png.mjs';

const dir=mkdtempSync(join(tmpdir(),'cw-sight-'));
const file=name=>join(dir,name);
function run(ok,...args) {
  const r=spawnSync(process.execPath,['tools/cw.mjs',...args],{encoding:'utf8',timeout:20000});
  assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
  return JSON.parse(r.stdout);
}
try {
  const images=[],node='/root/Pilot';
  function add(view,row) {
    const shot='gl-'+view+'.png';
    const bytes=Uint8Array.from([...row,...row].flatMap(n=>[n&255,n>>8&255,n>>16&255,255]));
    writePng(file(shot),5,2,bytes);
    const entry={view,shot,backend:'gl',frames:5,trace:'e'.repeat(64),
      sha256:createHash('sha256').update(readFileSync(file(shot))).digest('hex')};
    images.push(entry);
    return entry;
  }
  const mask=add('object_id',[0,1,2,3,0].map(i=>i*0x3779b1));
  // Adjacent parts of one subject. The internal 180-level jump must
  // not hide the low contrast on either side. Pilot2 is a separate mesh.
  const meshes=[node+'/Body',node+'/Wing',node+'2'].map((path,i)=>({id:i+1,path}));
  mask.objects=meshes.map((o,i)=>({...o,pixels:2,box:[i+1,0,1,2]}));
  writeFileSync(file('gl-object_id.passes.jsonl'),JSON.stringify({meshes}));
  const gray=values=>values.map(v=>v*0x010101);
  const color=add('color',gray([10,20,200,230,0]));
  color.settings={light_off:5};
  const light=add('light_off',gray([10,10,210,230,0]));
  light.settings={light_off:0};
  light.effect={target:'Key energy',original:5,disabled:0};
  function save() {
    writeFileSync(file('capture.json'),JSON.stringify({version:1,frames:5,size:{w:5,h:2},images,backends:['gl']}));
  }
  save();
  const subject=run(true,'visibility',dir,node).backends.gl;
  assert.equal(subject.state,'visible');
  assert.equal(subject.screenFraction,.4);
  assert.deepEqual(subject.box,[1,0,2,2]);
  const s=subject.silhouette;
  assert.equal(s.pixels,4);
  assert.equal(s.edges,4);
  assert.equal(s.borderPixels,4);
  assert.equal(s.meanLumaGap,20);
  assert.equal(s.p10LumaGap,10);
  assert.equal(s.controls[0].p10LumaGap,0);
  assert.equal(s.meanMaxChannelGap,20);
  assert.equal(s.meanLuma,110);
  assert.equal(s.controls[0].gapChangeWhenDisabled,-10);
  assert.deepEqual(s.weakest,{inside:[1,0],outside:[0,0],gap:10});
  assert.equal(run(true,...subject.probe).backends.gl.objectId,1);
  const missing=run(true,'visibility',dir,'/root/Absent').backends.gl;
  assert.equal(missing.state,'unobserved');
  assert.equal(missing.silhouette.meanLumaGap,null);
  const audit=(ok,minEdgeGap,minEdgeGapP10,maxWorldSize,sizeRatio)=>{
    writeFileSync(file('plan.json'),JSON.stringify({version:1,frames:[{frame:5,capture:'.',backend:'gl'}],
      regions:[{name:'ship',node,minEdgeGap,minEdgeGapP10,maxWorldSize,sizeRatio}]}));
    return run(ok,'visual',file('plan.json'));
  };
  assert.equal(audit(true,20).frames[0].regions[0].silhouette.meanLumaGap,20);
  const failed=audit(false,21);
  assert.equal(failed.issues[0].issue,'weak silhouette');
  assert.deepEqual(failed.next.argv,subject.probe);
  assert.equal(audit(false,-1).code,'INVALID_REGION');
  assert.equal(audit(true,20,10).frames[0].regions[0].silhouette.p10LumaGap,10);
  const weak=audit(false,20,11);
  assert.equal(weak.issues[0].issue,'weak outline detail');
  assert.equal(weak.issues[0].observed,10);
  assert.deepEqual(weak.next.argv,subject.probe);
  assert.equal(audit(false,undefined,256).code,'INVALID_REGION');
  const size=(ok,limit)=>audit(ok,undefined,undefined,limit);
  assert.equal(size(false,[1,2,3]).code,'INVALID_CAPTURE');
  for(const [i,worldSize] of [[0,[1,2,3]],[1,[4,1,0]]]) {
    meshes[i].worldSize=worldSize;
    mask.objects[i]={...meshes[i],pixels:2,box:[i+1,0,1,2]};
  }
  writeFileSync(file('gl-object_id.passes.jsonl'),JSON.stringify({meshes}));
  save();
  assert.equal(size(true,[4,2,3]).frames[0].regions[0].sizes.length,2);
  const large=size(false,[3,2,3]);
  assert.equal(large.issues.length,1);
  assert.equal(large.issues[0].path,node+'/Wing');
  assert.equal(large.issues[0].observed,4);
  assert.equal(run(true,...large.next.argv).backends.gl.objectId,2);
  const ratio=(ok,rule)=>audit(ok,undefined,undefined,undefined,rule);
  const relative={axis:'y',reference:node+'/Wing',referenceAxis:'x',max:.5};
  const parts=ratio(true,relative).frames[0].regions[0].sizes;
  assert.deepEqual(parts.map(p=>p.ratio.observed),[.5,.25]);
  const short=ratio(false,{...relative,min:.3});
  assert.equal(short.issues[0].issue,'mesh ratio too small');
  assert.equal(short.issues[0].reference.objectId,2);
  assert.equal(run(true,...short.next.argv).backends.gl.objectId,2);
  for(const rule of [null,{}, {...relative,axis:'xx'}, {...relative,referenceAxis:1},
      {...relative,min:.6},{...relative,max:-1},{...relative,max:undefined}])
    assert.equal(ratio(false,rule).code,'INVALID_REGION');
  for(const rule of [{...relative,referenceAxis:'z'},{...relative,reference:node},{...relative,reference:node+'2'}])
    assert.equal(ratio(false,rule).code,'INVALID_CAPTURE');
  // Red and green on the left have equal rounded luma but differ by
  // 255 in red. The right edge changes by only five levels in all channels.
  const rgb=add('color',[255,75<<8,...gray([80,85,0])]);
  images.pop();
  color.sha256=rgb.sha256;
  save();
  const colored=run(true,'visibility',dir,node).backends.gl.silhouette;
  assert.equal(colored.p10LumaGap,0);
  assert.equal(colored.p10MaxChannelGap,5);
  assert.equal(colored.meanMaxChannelGap,130);
  assert.deepEqual(colored.weakest.inside,[1,0]);
  assert.deepEqual(colored.weakestChannel,{gap:5,inside:[2,0],outside:[3,0]});
  assert.equal(colored.controls[0].channelGapChangeWhenDisabled,-120);
  function checkColor(ok,limits) {
    writeFileSync(file('edges.json'),JSON.stringify({version:1,frames:[{frame:5,capture:'.',backend:'gl'}],
      regions:[{name:'ship',node,...limits}]}));
    return run(ok,'visual',file('edges.json'));
  }
  checkColor(true,{minChannelGap:130,minChannelGapP10:5});
  const weakColor=checkColor(false,{minChannelGapP10:6});
  assert.deepEqual(weakColor.issues[0].neighbor,[3,0]);
  assert.equal(run(true,...weakColor.next.argv).backends.gl.objectId,2);
  assert.equal(checkColor(false,{minChannelGap:131}).issues[0].observed,130);
  assert.equal(checkColor(false,{minChannelGapP10:256}).code,'INVALID_REGION');
  assert.equal(checkColor(false,{minChannelGap:130,minEdgeGapP10:1}).issues[0].issue,'weak outline detail');
  light.effect.original=9;
  save();
  assert.equal(run(false,'visibility',dir,node).code,'INVALID_CAPTURE');
  light.effect.original=5;
  light.trace='a'.repeat(64);
  save();
  assert.equal(run(false,'visibility',dir,node).code,'INVALID_CAPTURE');
  light.trace=color.trace;
  save();
  writeFileSync(file(light.shot),'changed');
  assert.equal(run(false,'visibility',dir,node).code,'ARTIFACT_CHANGED');
  console.log('ok   silhouette edges, subtree separation, controls, probe, budget and tamper checks');
} finally {rmSync(dir,{recursive:true,force:true});}
