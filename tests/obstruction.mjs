// Hide one foreground mesh without moving the camera or the subject.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {auditPlan} from '../tools/lib/visual.mjs';
import {explainVisibility} from '../tools/lib/visibility.mjs';
import {probe} from '../tools/lib/capture.mjs';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/obstruction-');
const plan=JSON.parse(readFileSync('tests/playtests/obstruction.json'));
const rule={name:'ball',node:'/root/Room/Chrome',occluder:'/root/Room/Gold',maxObstruction:.25};
const args=(name,commands)=>{
  const file=dir+'/'+name+'.json';
  writeFileSync(file,JSON.stringify({...plan,commands}));
  return ['tools/cw.mjs','capture',file,'--gpu','both','--post','Room/Post','--at','4',
    ...(name==='part'?['--light','Room/Lamp','--views','occluder_off,light_off,shadow_off,ssgi_off']:['--views','occluder_off']),'--occluder','Room/Gold','--out',dir+'/'+name];
};
for(const [name,x] of [['clear',1.8],['part',.65],['full',0]]) {
  const result=JSON.parse(execFileSync(process.execPath,args(name,plan.commands.replace('0.65',String(x))),{encoding:'utf8'}));
  const reports=[explainVisibility(result.dir+'/frame-4',rule.node),explainVisibility(result.dir,rule.node)];
  if(name==='full') {
    assert.throws(()=>explainVisibility(result.dir,rule.node,.99,true),
      e=>e.code==='VISUAL_REGRESSION' && e.details.firstFailure.frame===4 &&
        e.details.timeline.every(row=>row.comparison.iou===null));
  } else {
    const sequence=explainVisibility(result.dir,rule.node,.99,true);
    assert.deepEqual(sequence.timeline.map(row=>row.frame),[4,5]);
  }
  for(const backend of ['gl','webgpu']) for(const frame of [4,5]) {
    const capture=name+(frame===5?'':'/frame-4');
    const audit=(region=rule)=>auditPlan({version:1,frames:[{frame,capture,backend}],regions:[region]},dir);
    let row;
    if(name==='clear') row=audit().frames[0].regions[0];
    else {
      assert.throws(()=>audit(),e=>{
        if(e.code!=='VISUAL_REGRESSION') return false;
        row=e.details.frames[0].regions[0];
        const issue=e.details.issues[0];
        assert.equal(issue.issue,'camera obstruction');
        const [command,path,u,v]=issue.probe;
        assert.equal(command,'probe');
        const sample=probe(path,+u,+v).backends[backend];
        assert.equal(sample.object.path,rule.occluder);
        assert.equal(sample.revealed.path,rule.node);
        return true;
      });
    }
    const {total,blocked,fraction}=row.obstruction;
    console.log(name,backend,frame,blocked,total);
    assert.equal(total,row.pixels+blocked);
    assert.ok(total>48000 && total<51000);
    if(name==='part') assert.ok(fraction>.45 && fraction<.5);
    else assert.equal(fraction,name==='clear'?0:1);
    const report=reports[frame-4].backends[backend];
    assert.equal(report.state,name==='full'?'obstructed':'visible');
    assert.deepEqual(report.obstruction,row.obstruction);
    assert.equal(report.silhouette.pixels,row.pixels);
    if(name==='full') assert.equal(report.silhouette.p10LumaGap,null);
    if(name==='full') assert.equal(report.silhouette.meanLumaGap,null);
    if(name==='part' && frame===5) {
      const region={name:'ball',node:rule.node,minEdgeGap:20,minEdgeGapP10:12};
      assert.throws(()=>audit(region),e=>e.details?.issues[0]?.issue==='weak outline detail');
    }
    if(name==='part') {
      const {meanLumaGap,controls}=report.silhouette;
      assert(meanLumaGap>0 && meanLumaGap<255);
      assert.deepEqual(controls.map(c=>c.view),['light_off','shadow_off','ssgi_off']);
      for(const c of controls) assert(Math.abs(c.meanLumaGap-meanLumaGap-c.gapChangeWhenDisabled)<1e-10);
      assert.equal(audit({...rule,maxObstruction:1,minEdgeGap:meanLumaGap}).frames[0].regions[0].silhouette.meanLumaGap,meanLumaGap);
    }
    if(frame===5 && name==='clear') {
      assert.throws(()=>audit({...rule,node:rule.occluder}),{code:'INVALID_REGION'});
      assert.throws(()=>audit({...rule,occluder:'/root/Room/Plinth'}),{code:'INVALID_CAPTURE'});
      assert.throws(()=>audit({...rule,node:'/root/Room/Missing'}),{code:'INVALID_CAPTURE'});
    }
  }
  const manifest=result.dir+'/capture.json';
  const original=readFileSync(manifest);
  const data=JSON.parse(original);
  data.images.find(i=>i.backend==='gl' && i.view==='occluder_off').trace+='stale';
  writeFileSync(manifest,JSON.stringify(data));
  assert.throws(()=>auditPlan({version:1,frames:[{capture:name,frame:5,backend:'gl'}],regions:[rule]},dir),
    {code:'INVALID_CAPTURE'});
  assert.throws(()=>probe(result.dir,20,20),{code:'INVALID_CAPTURE'});
  writeFileSync(manifest,original);
}
const missing=spawnSync(process.execPath,args('hidden','quality ultra;@2 set Room/Gold visible false'),{encoding:'utf8'});
assert.equal(missing.status,1);
assert.match(missing.stdout,/visible occluder/);

// A hidden parent suppresses its mesh even when the camera is clear.
// The visibility diagnosis must come from the ordinary object pass.
const hidden=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',
  'tests/playtests/hidden-mesh.json','--gpu','both','--post','Room/Post','--views','object_id',
  '--out',dir+'/disabled'],{encoding:'utf8'}));
const disabled=explainVisibility(hidden.dir,rule.occluder);
for(const backend of ['gl','webgpu']) {
  const row=disabled.backends[backend];
  assert.equal(row.state,'hidden');
  assert.equal(row.meshes.indexed,1);
  assert.equal(row.meshes.hidden,1);
  assert.equal(row.meshes.examples[0].source,'ancestor');
  assert.equal(row.silhouette.pixels,0);
  assert.equal(row.probe,null);
}
console.log('ok   hidden parent distinguished from camera obstruction on GL and WebGPU');
