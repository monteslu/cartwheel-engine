import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,copyFileSync,mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {saveMissingPrograms} from '../tools/lib/capture.mjs';
import {silhouette} from '../tools/lib/visibility.mjs';
import {writePng} from '../tools/lib/png.mjs';

const dir=mkdtempSync(join(tmpdir(),'cw-sight-'));
const file=name=>join(dir,name);
function run(ok,...args) {
  const r=spawnSync(process.execPath,['tools/cw.mjs',...args],{encoding:'utf8',timeout:20000});
  assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
  return JSON.parse(r.stdout);
}
try {
  // Closed loops count their final edge. A corner joins two boundaries,
  // but a single strong section must not bridge separated weak segments.
  function patch(rows) {
    const w=rows[0].length,h=rows.length;
    const mask={rgba:Uint8Array.from([...rows.join('')].flatMap(c=>c==='#'?[177,121,55,255]:[0,0,0,255]))};
    const image={rgba:Uint8Array.from([...rows.join('')].flatMap(c=>[c==='!'?12:0,0,0,255]))};
    return silhouette({mask,w,h,image},[{id:1}],{weakGap:12}).weakOutline;
  }
  const loop=patch(['.....','.###.','.###.','.....']);
  assert.equal(loop.largest,10);
  assert.equal(loop.components,1);
  assert.equal(patch(['....','.#..','..#.','....']).largest,8);
  const split=patch(['.#.','.#.','!#!','.#.']);
  assert.deepEqual([split.edges,split.components,split.largest],[6,4,2]);
  assert.equal(patch(['###','###']).largest,0);
  const base=file('gl-object_id');
  assert.equal(saveMissingPrograms(base,{}),undefined);
  assert.equal(saveMissingPrograms(base,{missing_states:'\n'}),undefined);
  const programs=saveMissingPrograms(base,{missing_states:'basic+xgibuf\nstandard+xgi\nbasic+xgibuf\n'});
  assert.deepEqual(programs,{file:base+'.missing.txt',first:'basic+xgibuf',count:2});
  assert.equal(readFileSync(programs.file,'utf8'),'basic+xgibuf\nstandard+xgi\n');
  const images=[],node='/root/Pilot';
  function add(view,row,backend="gl") {
    const shot=backend+'-'+view+'.png';
    const bytes=Uint8Array.from([...row,...row].flatMap(n=>[n&255,n>>8&255,n>>16&255,255]));
    writePng(file(shot),row.length,2,bytes);
    const entry={view,shot,backend,frames:5,trace:'e'.repeat(64),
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
  function save(w=5) {
    writeFileSync(file('capture.json'),JSON.stringify({version:1,frames:5,size:{w,h:2},images,backends:['gl']}));
  }
  save();
  const subject=run(true,'visibility',dir,node).backends.gl;
  assert.equal(subject.state,'visible');
  assert.equal(subject.screenFraction,.4);
  assert.deepEqual(subject.box,[1,0,2,2]);
  assert.equal(subject.neighborCount,2);
  assert.deepEqual(subject.neighbors.map(n=>[n.objectId,n.path,n.edges,n.fraction,n.meanLumaGap,n.meanMaxChannelGap]),
    [[0,null,2,.5,10,10],[3,node+'2',2,.5,30,30]]);
  assert.deepEqual(subject.neighbors[1].weakest,{inside:[2,0],outside:[3,0],gap:30});
  assert.equal(subject.neighbors[0].controls[0].gapChangeWhenDisabled,-10);
  assert.equal(subject.neighbors[1].controls[0].channelGapChangeWhenDisabled,-10);
  assert.equal(run(true,...subject.neighbors[1].probe).backends.gl.objectId,3);
  assert.equal(run(true,'capabilities','visibility').details.neighbors.limit,8);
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
  assert.equal(subject.comparison,undefined);
  assert.equal(run(false,'visibility',dir,node,'--min-iou','1').code,'INVALID_CAPTURE');
  for(const value of ['0','1.01','bad'])
    assert.equal(run(false,'visibility',dir,node,'--min-iou',value).code,'USAGE');
  const caps=run(true,'capabilities','visibility','--schema');
  assert.equal(caps.schemas.input.properties.options.properties['min-iou'].type,'string');
  assert.equal(run(true,'capabilities','visibility').details.comparison.maximum,1);

  assert.equal(caps.schemas.input.properties.options.properties['min-pixels'].type,'string');
  assert.equal(caps.schemas.input.properties.options.properties['max-pixel-drop'].type,'string');
  assert.equal(run(true,'visibility',dir,node,'--min-pixels','4').minPixels,4);
  const smallHull=run(false,'visibility',dir,node,'--min-pixels','5');
  assert.deepEqual(smallHull.belowMinimum,['gl']);
  assert.equal(smallHull.next.field,'backends');
  for(const value of ['0','-1','1.1','NaN','Infinity'])
    assert.equal(run(false,'visibility',dir,node,'--min-pixels='+value).code,'USAGE');
  for(const value of ['','1','1.1','bad'])
    assert.equal(run(false,'visibility',dir,node,'--all','--max-pixel-drop='+value).code,'USAGE');
  assert.equal(run(false,'visibility',dir,node,'--max-pixel-drop','0').code,'USAGE');

  // Equal area but shifted by one pixel. IDs vary across processes.
  const wc=add('color',gray([10,20,200,230,0]),'webgpu');
  const wm=add('object_id',[0,0,4,4,0].map(i=>i*0x3779b1),'webgpu');
  const webWing={id:4,path:node+'/Wing'};
  wm.objects=[{...webWing,pixels:4,box:[2,0,2,2]}];
  writeFileSync(file('webgpu-object_id.passes.jsonl'),JSON.stringify({meshes:[webWing]}));
  const both=()=>writeFileSync(file('capture.json'),JSON.stringify({version:1,frames:5,
    size:{w:5,h:2},images,backends:['webgpu','gl']}));
  both();
  const compare=(ok,path,min)=>run(ok,'visibility',dir,path,'--min-iou',String(min));
  const shifted=compare(false,node,.34);
  assert.equal(shifted.code,'VISUAL_REGRESSION');
  assert.equal(shifted.next.field,'comparison');
  assert.deepEqual(shifted.comparison,{intersection:2,union:6,iou:1/3,minIou:.34,only:{gl:2,webgpu:2},
    probes:{gl:['probe',dir,'1','0'],webgpu:['probe',dir,'3','0']}});
  assert.equal(run(true,...shifted.comparison.probes.gl).backends.webgpu.objectId,0);
  assert.equal(run(true,...shifted.comparison.probes.webgpu).backends.webgpu.objectId,4);
  assert.equal(compare(true,node,1/3).comparison.iou,1/3);
  assert.equal(compare(false,node+'/Body',.01).comparison.iou,0);
  assert.equal(compare(false,'/root/Absent',.01).comparison.iou,null);
  const sequence=JSON.parse(readFileSync(file('capture.json')));
  sequence.binary='d'.repeat(64);
  sequence.samples=[4,1,3].map(frame=>({frame,path:'frame-'+frame}));
  function sample(frame) {
    const folder=file('frame-'+frame);
    mkdirSync(folder);
    const entries=images.filter(i=>frame>=3 || i.view==='color').map(i=>({...i,frames:frame}));
    for(const entry of entries) {
      copyFileSync(file(entry.shot),join(folder,entry.shot));
      if(entry.view==='object_id') {
        const path=entry.backend+'-object_id.passes.jsonl';
        copyFileSync(file(path),join(folder,path));
      }
    }
    const {samples,...common}=sequence;
    const data={...common,frames:frame,traceFrames:5,images:entries};
    writeFileSync(join(folder,'capture.json'),JSON.stringify(data));
    return data;
  }
  const four=sample(4);
  sample(1);
  sample(3);
  writeFileSync(file('capture.json'),JSON.stringify(sequence));
  const all=(ok,value)=>run(ok,'visibility',dir,node,'--all','--min-iou',value);
  const timeline=all(true,'.3');
  assert.deepEqual(timeline.skipped,[1]);
  assert.deepEqual(timeline.timeline.map(s=>s.frame),[3,4,5]);
  const weakSeries=run(true,'visibility',dir,node,'--all','--weak-gap','11');
  assert.deepEqual(weakSeries.timeline.map(f=>f.backends.gl.weakOutline.largest),[2,2,2]);
  assert.equal(run(true,...weakSeries.timeline[0].inspect).backends.gl.silhouette.weakOutline.edges,2);
  for(const value of ['0','1.5','256','bad'])
    assert.equal(run(false,'visibility',dir,node,'--weak-gap',value).code,'USAGE');
  const failureAt=all(false,'.4');
  assert.equal(failureAt.code,'VISUAL_REGRESSION');
  assert.equal(failureAt.firstFailure.frame,3);
  assert.equal(run(true,...failureAt.next.argv).frames,3);
  // Remove one drawable for one sample. The separate subject on the
  // right still draws. Switching back to the full mask is a recovery.
  const frameFour=file('frame-4/capture.json'),shotFour=file('frame-4/'+mask.shot);
  const original=readFileSync(shotFour);
  const data=structuredClone(four);
  const m=data.images.find(i=>i.view==='object_id' && i.backend==='gl');
  const rgba=[0,1,0,3,0].map(id=>id*0x3779b1).flatMap(n=>[n&255,n>>8&255,n>>16&255,255]);
  writePng(shotFour,5,2,Uint8Array.from([...rgba,...rgba]));
  m.sha256=createHash('sha256').update(readFileSync(shotFour)).digest('hex');
  m.objects=m.objects.filter(o=>o.id!==2);
  writeFileSync(frameFour,JSON.stringify(data));
  const watch=(ok,...args)=>run(ok,'visibility',dir,node,'--all',...args);
  const drop=watch(false,'--max-pixel-drop','.49','--min-pixels','3');
  assert.equal(drop.code,'VISUAL_REGRESSION');
  assert.equal(drop.firstFailure.frame,4);
  assert.deepEqual(drop.firstFailure.failures.map(f=>[f.backend,f.metric,f.observed]),
    [['gl','minPixels',2],['gl','maxPixelDrop',.5]]);
  assert.equal(drop.firstFailure.backends.webgpu.drop,0);
  assert.equal(drop.timeline.at(-1).backends.gl.drop,0);
  assert.equal(run(true,...drop.next.argv).frames,4);
  assert.equal(run(true,...drop.firstFailure.failures[1].inspectPrevious).frames,3);
  watch(true,'--max-pixel-drop','.5','--min-pixels','2');
  const single=manifest=>({...manifest,backends:['gl'],images:manifest.images.filter(i=>i.backend==='gl')});
  const saved=new Map();
  for(const path of ['capture.json','frame-1/capture.json','frame-3/capture.json','frame-4/capture.json']) {
    const before=readFileSync(file(path));
    saved.set(path,before);
    writeFileSync(file(path),JSON.stringify(single(JSON.parse(before))));
  }
  assert.equal(watch(false,'--max-pixel-drop','0').firstFailure.frame,4);
  const lostWing=run(false,'visibility',dir,node+'/Wing','--all','--max-pixel-drop','.9');
  assert.equal(lostWing.firstFailure.backends.gl.drop,1);
  assert.equal(lostWing.timeline.at(-1).backends.gl.drop,null);
  writeFileSync(file('capture.json'),JSON.stringify({...single(sequence),samples:[sequence.samples[1]]}));
  assert.equal(watch(false,'--max-pixel-drop','0').code,'INVALID_CAPTURE');
  for(const [path,contents] of saved) writeFileSync(file(path),contents);
  writeFileSync(shotFour,original);
  // A later foreign sample invalidates the run even after an earlier failure.
  four.binary='a'.repeat(64);
  writeFileSync(file('frame-4/capture.json'),JSON.stringify(four));
  assert.equal(all(false,'.4').code,'INVALID_CAPTURE');
  sequence.samples[0].path='../other';
  writeFileSync(file('capture.json'),JSON.stringify(sequence));
  assert.equal(all(false,'.4').code,'INVALID_CAPTURE');
  wm.trace=wc.trace='a'.repeat(64);
  both();
  assert.equal(compare(false,node,.01).code,'INVALID_CAPTURE');
  assert.equal(run(true,'visibility',dir,node).comparison,undefined);
  images.splice(-2);
  save();
  const missing=run(true,'visibility',dir,'/root/Absent').backends.gl;
  assert.equal(missing.state,'unobserved');
  assert.equal(missing.neighborCount,0);
  assert.deepEqual(missing.neighbors,[]);
  assert.equal(missing.silhouette.meanLumaGap,null);
  // A rider can remain visible while every drawable in the hull is
  // hidden. Verify both a disabled imported submesh and a hidden parent.
  assert.equal(subject.meshes,undefined);
  const hull=node+'/Hull',index={visibility:1,meshes:[...meshes,
    {path:hull,id:11,hiddenBy:11,hiddenName:'Hull'},{path:hull+'/Deck',id:12,hiddenBy:10},
    {path:'/root/Offscreen',id:13}]};
  const indexFile=file('gl-object_id.passes.jsonl');
  writeFileSync(indexFile,JSON.stringify(index));
  mask.meshIndexSha256=createHash('sha256').update(JSON.stringify(index)).digest('hex');
  save();
  const hidden=run(true,'visibility',dir,hull).backends.gl;
  assert.equal(hidden.state,'hidden');
  assert.deepEqual(hidden.meshes,{indexed:2,hidden:2,examples:[
    {path:hull,id:11,hiddenBy:11,hiddenName:'Hull',source:'mesh'},
    {path:hull+'/Deck',id:12,hiddenBy:10,source:'ancestor'}]});
  assert.equal(hidden.probe,null);
  const pilot=run(true,'visibility',dir,node).backends.gl;
  assert.equal(pilot.state,'visible');
  assert.equal(pilot.meshes.indexed,4);
  assert.equal(pilot.meshes.hidden,2);
  for(const path of ['/root/Offscreen','/root/Absent']) {
    const row=run(true,'visibility',dir,path).backends.gl;
    assert.equal(row.state,'unobserved');
    assert.equal(row.meshes.indexed,path==='/root/Absent'?0:1);
  }
  writeFileSync(file('hidden.json'),JSON.stringify({version:1,frames:[{frame:5,capture:'.',backend:'gl'}],
    regions:[{name:'craft',node:hull,minPixels:1}]}));
  const failure=run(false,'visual',file('hidden.json'));
  assert.equal(failure.code,'VISUAL_REGRESSION');
  assert.deepEqual(failure.issues[0].meshes,hidden.meshes);
  assert.deepEqual(failure.next.argv,['visibility',dir,hull]);
  assert.deepEqual(run(true,...failure.next.argv).backends.gl,hidden);
  index.meshes.at(-2).hiddenBy=12;
  writeFileSync(indexFile,JSON.stringify(index));
  assert.equal(run(false,'visibility',dir,hull).code,'ARTIFACT_CHANGED');
  assert.equal(run(false,'probe',dir,'1','0').code,'ARTIFACT_CHANGED');
  delete mask.meshIndexSha256;
  writeFileSync(indexFile,JSON.stringify({meshes}));
  save();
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
  const weakOutline={below:6,maxConnected:1};
  const lost=checkColor(false,{weakOutline,minChannelGap:130});
  const patchReport=lost.frames[0].regions[0].silhouette.weakOutline;
  assert.deepEqual(patchReport.box,[2,0,1,2]);
  assert.equal(patchReport.meanMaxChannelGap,5);
  assert.equal(patchReport.controls[0].restored,2);
  assert.equal(patchReport.controls[0].channelGapChangeWhenDisabled,15);
  assert.equal(lost.issues[0].issue,'connected weak outline');
  assert.equal(lost.issues[0].observed,2);
  assert.deepEqual(lost.issues[0].hotspot,[2,1]);
  assert.deepEqual(lost.issues[0].neighbor,[3,1]);
  assert.equal(run(true,...lost.next.argv).backends.gl.objectId,2);
  checkColor(true,{weakOutline,edgeAgainst:0});
  checkColor(true,{weakOutline:{below:5,maxConnected:0}});
  checkColor(true,{weakOutline:{below:6,maxConnected:2}});
  assert.equal(checkColor(false,{weakOutline,edgeAgainst:'/root/Away'}).issues[0].issue,'no visible boundary');
  for(const invalid of [null,{}, {...weakOutline,below:256},{...weakOutline,maxConnected:-1},{...weakOutline,typo:true}])
    assert.equal(checkColor(false,{weakOutline:invalid}).code,'INVALID_REGION');
  const border=checkColor(true,{minChannelGap:255,edgeAgainst:0}).frames[0].regions[0].silhouette;
  assert.equal(border.edges,2);
  assert.equal(border.pixels,4);
  assert.equal(border.meanLumaGap,0);
  const wing=checkColor(false,{minChannelGapP10:6,edgeAgainst:node+'2'}).issues[0];
  assert.equal(wing.observed,5);
  assert.equal(wing.edgeAgainst,node+'2');
  assert.deepEqual(wing.evidence.map(p=>p.objectId),[2,3]);
  assert.equal(checkColor(false,{minEdgeGap:0,edgeAgainst:'/root/Away'}).issues[0].issue,'no visible boundary');
  for(const edgeAgainst of [null,false,1,'0',node,node+'/Wing','/root/'])
    assert.equal(checkColor(false,{edgeAgainst,minEdgeGap:1}).code,'INVALID_REGION');
  assert.equal(checkColor(false,{edgeAgainst:0}).code,'INVALID_REGION');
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
  // Ten touching objects. The outermost two have half as many edge
  // pairs. Retain the eight longest borders in stable ID order.
  images.length=0;
  const strip=Array.from({length:19},(_,x)=>x%2?1:2+x/2);
  add('color',gray(strip));
  const outline=add('object_id',strip.map(i=>i*0x3779b1));
  const owners=[{id:1,path:node},...strip.filter(id=>id!==1).map(id=>({id,path:'/root/Tree'+id}))];
  outline.objects=owners.map(({id,path})=>({id,path,pixels:id===1?18:2,
    box:id===1?[1,0,17,2]:[2*(id-2),0,1,2]}));
  writeFileSync(file('gl-object_id.passes.jsonl'),JSON.stringify({meshes:owners}));
  save(strip.length);
  const crowded=run(true,'visibility',dir,node).backends.gl;
  assert.equal(crowded.neighborCount,10);
  assert.deepEqual(crowded.neighbors.map(n=>n.objectId),[3,4,5,6,7,8,9,10]);
  assert(crowded.neighbors.every(n=>n.edges===4 && n.fraction===4/36 && n.controls.length===0));
  // A contact omitted from the eight-entry summary can still be gated.
  const small=checkColor(true,{edgeAgainst:'/root/Tree2',minEdgeGap:1});
  assert.equal(small.frames[0].regions[0].silhouette.edges,2);
  console.log('ok   silhouette edges, subtree separation, controls, probe, budget and tamper checks');
} finally {rmSync(dir,{recursive:true,force:true});}
