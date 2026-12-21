import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {instanceModel} from './lib/instance-model.mjs';
import { checkOrbit, compareOrbit, orbitSamples } from '../tools/lib/turntable.mjs';
import { readImage } from '../tools/lib/png.mjs';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Late results are matched to the draw that issued the query. Ignore
// warmup, an empty slot, and results for the collection frames.
{
  const rows=Array.from({length:125},(_,i)=>({frame:i+1,state:{
    'preview.view':i%12,'preview.render_frame':i+101,'cw.gpu.errors':0,
    'preview.sources[0]':i<2?0:i+99,'preview.times[0]':i===13?100:i===121?0:1,
    'preview.sources[1]':0,'preview.sources[2]':0,'preview.sources[3]':0
  }}));
  rows[15].state['preview.sources[0]']=0;
  rows[16].state['preview.sources[0]']=0;
  rows[17].state['preview.sources[1]']=115;
  rows[17].state['preview.times[1]']=0.25;
  const samples=orbitSamples(rows);
  assert.deepEqual(samples[2][0],{renderFrame:115,gpuMs:0.25});
  rows[16].state['preview.sources[0]']=115;
  assert.throws(()=>orbitSamples(rows),{code:'RENDER_FAILED'});
  rows[16].state['preview.sources[0]']=0;
  assert.equal(samples[0].length,9);
  assert.equal(samples[1].length,8);
  assert.equal(samples[1][0].renderFrame,126);
  assert.deepEqual(samples[11].at(-1),{renderFrame:220,gpuMs:0});
  assert(samples.flat().every(t=>t.gpuMs<100 && t.renderFrame>=113 && t.renderFrame<=220));
  assert.throws(()=>orbitSamples(rows.slice(1)),{code:'RENDER_FAILED'});
  const orbit={model:'hero.glb',load:{resourceBytes:100,textureBytes:64,geometryBytes:36},timerSupported:true,views:samples.map((group,i)=>({
    calls:1,triangles:i+1,degrees:i*30,file:i+'.png',samples:group,visible:i,clipped:i===1,gpuMs:i===4?1.5:0
  }))};
  const limits={previewCalls:1,previewTriangles:11,previewGpuMs:1.25,previewClippedViews:0,previewBlankViews:0};
  function audit() {
    const result={violations:[],repairs:[]};
    checkOrbit(orbit,limits,result);
    assert.equal(result.violations.length,result.repairs.length);
    return result.violations;
  }
  assert.deepEqual(audit().map(v=>[v.field,v.views[0].degrees]),[
    ['previewTriangles',330],['previewClippedViews',30],['previewBlankViews',0],['previewGpuMs',120]]);
  limits.previewGpuMs=1.5;
  assert.equal(audit().length,3);
  orbit.views[3].samples.length=2;
  assert.equal(audit().at(-1).reason,'insufficientSamples');
  assert.equal(orbit.costs.previewGpuMs,null);
}
const dir = mkdtempSync(join(tmpdir(),'cw-assets-'));
const save = (name,value) => writeFileSync(join(dir,name),value);
let step = 0;
function run(ok,limits={},source=join(dir,'roots.txt'),extra=[]) {
  save('limits.json',JSON.stringify(limits));
  const r = spawnSync(process.execPath,['tools/cw.mjs','assets',source,...extra,'--limits',join(dir,'limits.json'),
    '--out',join(dir,'pack'+step++)],{encoding:'utf8',timeout:60000});
  assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
  const data = JSON.parse(r.stdout);
  assert.equal(data.ok,ok);
  return data;
}
// Reconstruct every triangle corner from the packed indices and streams.
// Check values as well as counts, allowing triangle reordering.
function corners(result) {
  const b = readFileSync(join(result.dir,'assets/quad.gltf'));
  const end = 20 + b.readUInt32LE(12);
  const gltf = JSON.parse(b.toString('utf8',20,end));
  const p = gltf.meshes[0].primitives[0];
  function slice(index, vertex) {
    const a = gltf.accessors[index], v = gltf.bufferViews[a.bufferView];
    const size = {SCALAR:2,VEC2:8,VEC3:12}[a.type];
    const start = end+8+(v.byteOffset??0)+(a.byteOffset??0)+vertex*(v.byteStride??size);
    return b.subarray(start,start+size);
  }
  const triangles=[];
  for(let i=0;i<6;i+=3) {
    const triangle=[];
    for(let j=i;j<i+3;j++) {
      const index = p.indices===undefined ? j : slice(p.indices,j).readUInt16LE();
      triangle.push([p.attributes.POSITION,p.attributes.NORMAL,p.attributes.TEXCOORD_0,p.targets[0].POSITION]
        .map(k=>slice(k,index).toString('hex')).join('/'));
    }
    triangles.push(triangle.join(','));
  }
  return triangles.sort();
}
try {
  {
    const {sha}=await import('../tools/lib/playtest.mjs');
    const {modelContent}=await import('../tools/lib/pack-optimization.mjs');
    const source=join(dir,'profiles.txt');
    const roots='set pack.compress none\nhero.glb\n';
    copyFileSync('deps/three.c/test/assets/CesiumMan.glb',join(dir,'hero.glb'));
    save('profiles.txt',roots);
    const original=sha(join(dir,'hero.glb'));
    const result=run(true,{},source,['--optimize']);
    const {optimization:o}=result;
    assert.deepEqual(o.trials.map(t=>t.profile),['baseline','mesh','archive','combined']);
    assert(o.trials.every(t=>t.equivalent));
    assert.equal(result.totals.packBytes,Math.min(...o.trials.filter(t=>t.assetBytes<=o.trials[0].assetBytes).map(t=>t.packBytes)));
    assert(o.packBytesSaved>0 && o.assetBytesSaved>=0);
    assert.equal(sha(join(result.dir,'game.cwpak')),o.sha256);
    assert.equal(readFileSync(source,'utf8'),roots);
    assert.equal(sha(join(dir,'hero.glb')),original);
    save('profiles.txt',roots+o.manifestLines.join('\n')+'\n');
    assert.equal(sha(join(run(true,{},source).dir,'game.cwpak')),o.sha256);
    save('profiles.txt',roots);
    const hero=r=>readFileSync(join(r.dir,'assets/hero.glb'));
    const rig=['--ragdoll','hero.glb'];
    const baseFit=run(true,{},source,rig);
    const plain=hero(baseFit);
    save('profiles.txt',roots+'set mesh.compress true\nset mesh.exact_indices true\n');
    const encodedFit=run(true,{},source,rig);
    assert.deepEqual(encodedFit.ragdoll,baseFit.ragdoll);
    for(const file of ['ragdoll.h','ragdoll.png'])
      assert.equal(sha(join(encodedFit.dir,file)),sha(join(baseFit.dir,file)));
    const exact=hero(encodedFit);
    const doc=b=>JSON.parse(b.toString('utf8',20,20+b.readUInt32LE(12)));
    const modes=doc(exact).bufferViews.map(v=>v.extensions?.EXT_meshopt_compression?.mode);
    assert(modes.filter(m=>m==='INDICES').length>1 && !modes.includes('TRIANGLES'));
    const digest=await modelContent(exact);
    assert.equal(await modelContent(plain),digest);
    const g=doc(plain);
    const indices=g.accessors[g.meshes[0].primitives[0].indices];
    plain[28+plain.readUInt32LE(12)+(g.bufferViews[indices.bufferView].byteOffset??0)+(indices.byteOffset??0)]^=1;
    assert.notEqual(await modelContent(plain),digest);
    save('profiles.txt',roots+'set mesh.compress true\n');
    const legacy=run(true,{},source,['--optimize']).optimization;
    assert.deepEqual(legacy.trials.map(t=>t.equivalent),[true,false,true,false]);
    assert.equal(legacy.profile,'archive');
    assert.equal(legacy.trials[1].changed,'hero.glb');
    const sample='samples/anim_retarget/project/roots.txt';
    const limited=run(true,{assetBytes:1000000},sample,['--optimize']);
    assert(limited.totals.assetBytes<=1000000);
    assert.equal(limited.optimization.trials[0].withinBudget,false);
    assert.equal(run(false,{packBytes:1},sample,['--optimize']).code,'ASSET_BUDGET');
    console.log('ok   exact base and LOD indices, reproducible smaller archive, rejected corner changes');
  }
  {
    const {sha}=await import('../tools/lib/playtest.mjs');
    const {writePng}=await import('../tools/lib/png.mjs');
    function orbit(folder,change) {
      mkdirSync(join(dir,folder));
      const views=Array.from({length:12},(_,i)=>{
        const file=i+'.png',path=join(dir,folder,file);
        const pixels=Buffer.alloc(16*12*4,128);
        if(change && i===7) {
          pixels[(4*16+3)*4]=0;
          pixels[(9*16+11)*4+3]=129;
        }
        writePng(path,16,12,pixels);
        return {file,degrees:i*30,sha256:sha(path)};
      });
      return {version:1,totals:{packBytes:change?70:100},
        turntable:{views,model:'fixture.glb',adapter:'test',gpu:'gl',load:{resourceBytes:change?60:80}}};
    }
    const baseline=orbit('prior',false),candidate=orbit('current',true);
    const path=join(dir,'prior'),cur=join(dir,'current');
    const record=()=>save('prior/assets.json',JSON.stringify(baseline));
    record();
    assert.equal(compareOrbit(baseline,path,path).changedPixels,0);
    const result=compareOrbit(candidate,cur,path);
    assert.equal(result.packBytesSaved,30);
    assert.equal(result.resourceBytesSaved,20);
    assert.equal(result.changedPixels,2);
    assert.deepEqual(result.changes,[{degrees:210,actual:join(cur,'7.png'),reference:join(path,'7.png'),
      changed:2,peak:128,hotspot:[3,4],box:[3,4,9,6]}]);
    assert.equal(run(false,{previewCallsGrowth:0}).code,'USAGE');
    for(const report of [baseline,candidate]) {
      report.turntable.timerSupported=true;
      for(const [i,v] of report.turntable.views.entries()) {
        // The most expensive angle is unchanged. A cheaper view got slower.
        v.calls=i===1?50:2;
        v.triangles=15;
        v.samples=[1,1,10].map((gpuMs,k)=>({renderFrame:12*k+i+1,gpuMs:i===1?20:gpuMs}));
      }
    }
    record();
    const view=candidate.turntable.views[3];
    view.calls++;
    view.samples[0].gpuMs+=0.25;
    const compare=(previewGpuMsGrowth,previewCallsGrowth)=>{
      candidate.violations=[]; candidate.repairs=[];
      return compareOrbit(candidate,cur,path,{previewGpuMsGrowth,previewCallsGrowth,previewResourceBytesGrowth:0,previewTrianglesGrowth:0});
    };
    const growth=compare(0.25,1).growth;
    assert.equal(growth.previewResourceBytesGrowth.actual,-20);
    assert.equal(growth.previewGpuMsGrowth.actual,0.25);
    assert.deepEqual(candidate.violations,[]);
    candidate.turntable.load.accounting='gltf-owners-v1';
    const legacy=compareOrbit(candidate,cur,path,{previewResourceBytesGrowth:0,previewTextureBytesGrowth:0});
    assert.equal(legacy.resourceBytesSaved,null);
    assert.equal(legacy.growth.previewResourceBytesGrowth.actual,null);
    assert.equal(candidate.violations.length,2);
    baseline.turntable.load.accounting=candidate.turntable.load.accounting;
    assert.equal(candidate.violations[0].reason,'incompleteComparison');
    Object.assign(baseline.turntable.load,{textureBytes:20,geometryBytes:60});
    Object.assign(candidate.turntable.load,{textureBytes:40,geometryBytes:20});
    record();
    candidate.violations=[];
    const split=compareOrbit(candidate,cur,path,{previewTextureBytesGrowth:0,previewGeometryBytesGrowth:0});
    assert.equal(split.growth.previewGeometryBytesGrowth.actual,-40);
    assert.deepEqual(candidate.violations.map(v=>[v.field,v.actual]),[['previewTextureBytesGrowth',20]]);
    compare(0.2,0);
    assert.deepEqual(candidate.violations.map(v=>[v.field,v.actual,v.views.map(r=>r.degrees)]),
      [['previewCallsGrowth',1,[90]],['previewGpuMsGrowth',0.25,[90]]]);
    view.samples.push(view.samples[0]);
    compare(100,1);
    assert.equal(candidate.violations[0].actual,null);
    view.samples.length=2;
    compare(100,1);
    assert.equal(candidate.violations[0].reason,'incompleteComparison');
    assert.equal(candidate.violations[0].actual,null);
    assert.equal(candidate.violations[0].views[0].degrees,90);
    baseline.turntable.gpu='webgpu';
    record();
    assert.throws(()=>compareOrbit(candidate,cur,path),{code:'INVALID_REFERENCE'});
    baseline.turntable.gpu='gl';
    record();
    save('prior/0.png','modified');
    assert.throws(()=>compareOrbit(candidate,cur,path),{code:'ARTIFACT_CHANGED'});
    assert.equal(run(false,{},'roots.txt',['--against',path]).code,'USAGE');
    console.log('ok   asset orbit byte savings, changed pixels, mismatched backend and damaged reference');
  }
  // One mesh on two nodes with the same palette. The fifth joint is the
  // strongest influence, and joint zero is split across both sets.
  {
    const skin=({badJoint=false,singular=false,missing=false}={})=>{
      const data=[],accessors=[],bufferViews=[];
      let byteLength=0;
      function stream(type,componentType,values,normalized=false) {
        const bytes=Buffer.from(values.buffer);
        const id=accessors.length;
        accessors.push({type,componentType,count:type==='MAT4'?5:3,bufferView:id,normalized});
        bufferViews.push({buffer:0,byteOffset:byteLength,byteLength:bytes.length});
        byteLength+=bytes.length;
        data.push(bytes);
        return id;
      }
      const attributes={
        POSITION:stream('VEC3',5126,new Float32Array([0,0,0,1,0,0,0,1,0])),
        JOINTS_0:stream('VEC4',5121,new Uint8Array([0,1,2,3, 1,0,0,0, 2,0,0,0])),
        WEIGHTS_0:stream('VEC4',5126,new Float32Array([.1,.2,.1,.05, 1,0,0,0, .5,0,0,0])),
        JOINTS_1:stream('VEC4',5123,new Uint16Array([badJoint?5:4,0,0,0, 0,0,0,0, 0,0,0,0])),
        WEIGHTS_1:stream('VEC4',5121,new Uint8Array([102,38,0,0, 0,0,0,0, 0,0,0,0]),true)
      };
      if(missing) delete attributes.WEIGHTS_1;
      const matrices=Float32Array.from({length:80},(_,i)=>i%16%5===0?1:0);
      if(singular) matrices[16]=0;
      const inverseBindMatrices=stream('MAT4',5126,matrices);
      const g={asset:{version:'2.0'},nodes:[{mesh:0,skin:0},{mesh:0,skin:0},{children:[3,4,5,6]},{},{},{},{}],
        scenes:[{nodes:[0,1,2]}],scene:0,skins:[{joints:[2,3,4,5,6],skeleton:2,inverseBindMatrices}],
        meshes:[{primitives:[{attributes}]}],buffers:[{uri:'skin.bin',byteLength}],bufferViews,accessors};
      save('skin.bin',Buffer.concat(data));
      save('skin.gltf',JSON.stringify(g));
      return g;
    };
    save('roots.txt','skin.gltf\n');
    skin();
    const limits=JSON.parse(readFileSync('tests/fixtures/skin-limits.json'));
    const failed=run(false,limits);
    assert.equal(failed.code,'ASSET_BUDGET');
    for(const key of Object.keys(limits)) {
      assert.equal(failed.totals[key],1);
      assert.equal(failed.repairs.find(r=>r.field===key).contributors[0].path,'skin.gltf');
    }
    const report=JSON.parse(readFileSync(join(failed.dir,'assets.json')));
    const [binding]=report.inventory.find(i=>i.geometry).geometry.skinBindings;
    assert.deepEqual(binding.nodes,[0,1]);
    assert.equal(binding.first.invalidSkinWeights.vertex,2);
    assert.equal(binding.first.duplicateSkinJoints.joint,0);
    assert.equal(binding.maxInfluences,6);
    assert(Math.abs(binding.maxDiscardedWeight-140/255)<1e-6);
    for(const [key,pattern] of [['badJoint',/references joint/],['singular',/matrix/],['missing',/WEIGHTS_1/]]) {
      skin({[key]:true});
      const issue=run(false);
      assert.equal(issue.code,'ASSET_INVALID');
      assert.match(issue.errors.find(e=>e.code==='SKIN_DATA').detail,pattern);
    }
    const shared=skin();
    shared.nodes[1].skin=1;
    shared.skins.push({joints:[2,3,4,5]});
    save('skin.gltf',JSON.stringify(shared));
    assert.equal(run(false).errors.find(e=>e.code==='SKIN_DATA').skin,1);
    const cycle=skin();
    cycle.nodes[6].children=[2];
    save('skin.gltf',JSON.stringify(cycle));
    assert.match(run(false).errors.find(e=>e.code==='SKIN_DATA').detail,/cycle/);
    // Inspect the emitted data, including normalization after discarding
    // joint 3. The biggest weight came from set 1.
    const {meshAccessors}=await import('../tools/lib/mesh-audit.mjs');
    const alias=skin();
    const sharedAttrs=alias.meshes[0].primitives[0].attributes;
    sharedAttrs.COLOR_0=sharedAttrs.WEIGHTS_0;
    save('skin.gltf',JSON.stringify(alias));
    for(const compress of [false,true]) {
      save('roots.txt','set mesh.reduce_skin true\nset mesh.compress '+compress+'\nskin.gltf\n');
      const fixed=run(true,limits);
      const bytes=readFileSync(join(fixed.dir,'assets/skin.gltf'));
      const g=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
      const attrs=g.meshes[0].primitives[0].attributes;
      assert.equal(attrs.JOINTS_1,undefined);
      assert.equal(attrs.WEIGHTS_1,undefined);
      const read=await meshAccessors(g,bytes);
      assert.equal(read(attrs.COLOR_0,'VEC4',3)(2,0),.5);
      const j=read(attrs.JOINTS_0,'VEC4',3),w=read(attrs.WEIGHTS_0,'VEC4',3);
      assert.deepEqual([0,1,2,3].map(k=>j(0,k)),[4,0,1,2]);
      const kept=[.4,.1+38/255,.2,.1];
      for(const [lane,weight] of kept.entries())
        assert(Math.abs(w(0,lane)-weight/kept.reduce((a,b)=>a+b))<1e-6);
      assert.equal(w(2,0),1);
      assert.equal(j(2,0),2);
    }
    // Two skins share a mesh. Slot 256 is weighted only by set 1.
    // The animated skeleton root has no direct weight and stays in the graph.
    const large=skin(),prim=large.meshes[0].primitives[0];
    const bin=readFileSync(join(dir,'skin.bin'));
    const extra=(type,count,values)=>{
      const block=Buffer.from(values.buffer),id=large.accessors.length;
      large.accessors.push({type,count,componentType:5126,bufferView:large.bufferViews.length});
      large.bufferViews.push({buffer:0,byteOffset:large.buffers[0].byteLength,byteLength:block.length});
      large.buffers[0].byteLength+=block.length;
      blocks.push(block);
      return id;
    };
    const blocks=[bin];
    const palette=Array.from({length:257},(_,i)=>i+2);
    while(large.nodes.length<259) large.nodes.push({});
    large.nodes[2].children=palette.slice(1);
    const matrix=Float32Array.from({length:257*16},(_,i)=>i%16===12?Math.floor(i/16):i%16%5===0?1:0);
    const inverseBindMatrices=extra('MAT4',257,matrix);
    large.skins=[{joints:palette,skeleton:2,inverseBindMatrices},
      {joints:[...palette].reverse(),skeleton:2,inverseBindMatrices},
      {joints:palette,skeleton:2,inverseBindMatrices}]; // unbound, still owns the original matrices
    large.nodes[1].skin=1;
    large.animations=[{samplers:[{input:extra('SCALAR',2,new Float32Array([0,1])),
      output:extra('VEC3',2,new Float32Array([0,0,0,1,2,3]))}],channels:[{sampler:0,target:{node:2,path:'translation'}}]}];
    const at=key=>large.bufferViews[large.accessors[prim.attributes[key]].bufferView].byteOffset;
    bin.set([1,2,3,4, 2,0,0,0, 3,0,0,0],at('JOINTS_0'));
    bin.writeUInt16LE(256,at('JOINTS_1'));
    bin.writeUInt16LE(1,at('JOINTS_1')+2);
    save('skin.bin',Buffer.concat(blocks));
    save('skin.gltf',JSON.stringify(large));
    save('roots.txt','skin.gltf\n');
    const rejected=run(false);
    assert.equal(rejected.code,'ASSET_INVALID');
    assert.deepEqual(rejected.errors.map(e=>[e.code,e.joints,e.weighted]),[['SKIN_PALETTE',257,5],['SKIN_PALETTE',257,5]]);
    assert.match(rejected.repairs[0].action,/mesh.compact_skin/);
    for(const reduce of [false,true]) for(const compress of [false,true]){
      save('roots.txt','set mesh.compact_skin true\nset mesh.reduce_skin '+reduce+'\nset mesh.compress '+compress+'\nskin.gltf\n');
      const fixed=run(true,{unusedSkinJoints:0});
      const bytes=readFileSync(join(fixed.dir,'assets/skin.gltf'));
      const packed=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
      const read=await meshAccessors(packed,bytes);
      assert.deepEqual(packed.nodes,large.nodes);
      assert.equal(packed.animations[0].channels[0].target.node,2);
      assert.equal(read(packed.skins[2].inverseBindMatrices,'MAT4',257)(255,12),255);
      const slots=reduce?[1,2,3,256]:[1,2,3,4,256];
      for(const s of [0,1]){
        const sk=packed.skins[s];
        assert.deepEqual(sk.joints,slots.map(i=>large.skins[s].joints[i]));
        const mat=read(sk.inverseBindMatrices,'MAT4',slots.length);
        assert.deepEqual(slots.map((_,i)=>mat(i,12)),slots);
      }
      const attrs=packed.meshes[0].primitives[0].attributes;
      const j=read(attrs.JOINTS_0,'VEC4',3);
      assert.deepEqual([0,1,2,3].map(i=>j(0,i)),reduce?[3,0,1,2]:[0,1,2,3]);
      if(!reduce) assert.equal(read(attrs.JOINTS_1,'VEC4',3)(0,0),4);
    }
    skin({badJoint:true});
    assert.equal(run(false).code,'PACK_FAILED');
    skin();
    const bad=readFileSync(join(dir,'skin.bin'));
    for(const weight of [0,-.5,NaN]) {
      bad.writeFloatLE(weight,36+12+32);
      save('skin.bin',bad);
      assert.equal(run(false).code,'PACK_FAILED');
    }
    console.log('ok   influence loss, weights, shared palettes, inverse bind matrices and joint cycles');
  }
  // Retarget before compaction so unweighted helper joints still receive
  // tracks. Check the target nodes, key times and decoded clip values.
  {
    const {meshAccessors}=await import('../tools/lib/mesh-audit.mjs');
    const model='models/tidecaller.glb',folder=join(dir,'robe');
    for(const sub of ['models','anim']) mkdirSync(join(folder,sub),{recursive:true});
    for(const file of [model,model+'.cwimport','anim/ual.glb'])
      copyFileSync(join('samples/anim_robe/project',file),join(folder,file));
    async function clips(compact){
      save('robe/roots.txt','set mesh.compact_skin '+compact+'\n'+model+'\n');
      const result=run(true,{},join(folder,'roots.txt'));
      assert.equal(result.totals.unusedSkinJoints,compact?0:13);
      const bytes=readFileSync(join(result.dir,'assets',model));
      const g=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
      const read=await meshAccessors(g,bytes);
      assert.equal(g.animations.length,3);
      const digest=createHash('sha256');
      for(const clip of g.animations) {
        digest.update(JSON.stringify([clip.name,clip.channels]));
        for(const {input,output,interpolation} of clip.samplers){
          digest.update(interpolation??'LINEAR');
          for(const id of [input,output]){
            const {type,count}=g.accessors[id],get=read(id,type,count,{indices:false});
            const lanes={SCALAR:1,VEC3:3,VEC4:4}[type];
            assert(lanes && count>0);
            const values=Float32Array.from({length:count*lanes},(_,i)=>get(Math.floor(i/lanes),i%lanes));
            digest.update(values);
          }
        }
      }
      return digest.digest('hex');
    }
    assert.equal(await clips(false),await clips(true));
    console.log('ok   compact palettes retain all three retargeted Tidecaller clips');
  }
  // A non-indexed quad. The second triangle repeats two full vertices.
  const model = {asset:{version:'2.0'},nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0,
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1,TEXCOORD_0:2},targets:[{POSITION:3}],material:0}]}],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0}}}],
    images:[{uri:'checker.png'}],textures:[{source:0}],accessors:[],bufferViews:[]};
  copyFileSync('tests/unit/res_project/textures/checker.png',join(dir,'checker.png'));
  function fixture(seam=false,morph=false,tangents) {
    const attrs=model.meshes[0].primitives[0].attributes;
    if(tangents) attrs.TANGENT=4;
    else delete attrs.TANGENT;
    const parts=[];
    model.accessors=[];
    model.bufferViews=[];
    let byteLength=0;
    for (const [i,a] of [
      [0,0,0,1,0,0,1,1,0,0,0,0,1,1,0,0,1,0],
      Array(6).fill([0,0,1]).flat(),
      [0,0,1,0,1,1,seam?0.5:0,0,1,1,0,1],
      Array.from({length:18},(_,k)=>Number(morph&&k===14)),
      ...(tangents?[tangents]:[])
    ].entries()) {
      const b = Buffer.from(new Float32Array(a).buffer);
      model.bufferViews.push({buffer:0,byteOffset:byteLength,byteLength:b.length});
      model.accessors.push({bufferView:i,count:6,componentType:5126,type:i===2?'VEC2':i===4?'VEC4':'VEC3'});
      parts.push(b);
      byteLength+=b.length;
    }
    model.buffers=[{uri:'quad.bin',byteLength}];
    save('quad.bin',Buffer.concat(parts));
    save('quad.gltf',JSON.stringify(model));
  }
  fixture();
  save('roots.txt','quad.gltf\n');
  {
    const g=structuredClone(model);
    const base=readFileSync(join(dir,'quad.bin'));
    function add(type,count,values) {
      const data=Buffer.from(new Float32Array(values).buffer);
      const i=g.accessors.length;
      g.bufferViews.push({buffer:0,byteOffset:g.buffers[0].byteLength,byteLength:data.length});
      g.buffers[0].byteLength+=data.length;
      parts.push(data);
      g.accessors.push({bufferView:i,type,count,componentType:5126});
      return i;
    }
    const parts=[base];
    const input=add('SCALAR',2,[0,2]);
    Object.assign(g.accessors[input],{min:[0],max:[2]});
    const rotation=add('VEC4',6,[0,0,0,0, 0,0,0,1, 2,0,0,0, 3,0,0,0, 0,1,0,0, 0,0,0,0]);
    const weights=add('SCALAR',2,[0,1]);
    const translation=add('VEC3',2,[0,0,0,1,2,3]);
    const channels=['rotation','weights','translation'].map((path,sampler)=>({sampler,target:{node:0,path}}));
    g.animations=[{name:'reach',channels,samplers:[
      {input,output:rotation,interpolation:'CUBICSPLINE'},
      {input,output:weights,interpolation:'STEP'},{input,output:translation}]}];
    function write() {
      save('quad.gltf',JSON.stringify(g));
      save('quad.bin',Buffer.concat(parts));
    }
    write();
    const bytes=104+16+32;
    const clean=run(true,{invalidRotations:0,animationBytes:bytes});
    const clip=r=>JSON.parse(readFileSync(join(r.dir,'assets.json'))).inventory.find(i=>i.geometry).geometry.clips[0];
    assert.equal(clean.totals.animationBytes,bytes);
    assert.deepEqual(clip(clean).channels.map(c=>c.interpolation),['CUBICSPLINE','STEP','LINEAR']);
    assert.equal(clip(clean).end,2);
    parts[2].writeFloatLE(.5,17*4);
    write();
    const over=run(false,{invalidRotations:0,animationBytes:bytes-1});
    assert.deepEqual(clip(over).channels[0].firstInvalidRotation,{key:1,length:.5});
    assert.equal(over.violations.length,2);
    for(const [edit,detail] of [
      [()=>parts[1].writeFloatLE(0,4),'time at key 1'],
      [()=>parts[1].writeFloatLE(-1,0),'time at key 0'],
      [()=>parts[2].writeFloatLE(NaN,0),'Non-finite'],
      [()=>channels.push(channels[0]),'Duplicate channel'],
      [()=>g.accessors[rotation].count=5,'VEC4']
    ]) {
      parts[1].writeFloatLE(0,0);
      parts[1].writeFloatLE(2,4);
      parts[2].writeFloatLE(0,0);
      channels.length=3;
      edit();
      write();
      const bad=run(false);
      assert.equal(bad.code,'ASSET_INVALID');
      assert(bad.errors.some(e=>e.code==='ANIMATION_DATA'&&e.detail.includes(detail)),JSON.stringify(bad.errors));
    }
    // Nonuniform times, alternating quaternion signs and a full revolution.
    const times=[0,.125,.25,.375,.5,.75,1,1.5,2];
    const clock=add('SCALAR',times.length,times);
    Object.assign(g.accessors[clock],{min:[0],max:[2]});
    const turn=add('VEC4',times.length,times.flatMap(()=>[0,0,0,1]));
    const spin={input:clock,output:turn};
    g.animations=[{channels:[channels[0]],samplers:[spin]}];
    function rotate(speed,tolerance,ok=true) {
      for(const [i,t] of times.entries()) {
        const sign=i%2?-1:1, angle=t*speed*Math.PI/360;
        parts.at(-1).writeFloatLE(sign*Math.sin(angle),16*i+8);
        parts.at(-1).writeFloatLE(sign*Math.cos(angle),16*i+12);
      }
      write();
      save('roots.txt','set animation.rotation_error_degrees '+tolerance+'\nquad.gltf\n');
      return run(ok);
    }
    assert.equal(clip(rotate(45,.01)).channels[0].keys,2);
    assert.equal(clip(rotate(0,0)).channels[0].keys,2);
    const full=rotate(180,.01);
    const packedSpin=readFileSync(join(full.dir,'assets/quad.gltf'));
    const spinDoc=JSON.parse(packedSpin.toString('utf8',20,20+packedSpin.readUInt32LE(12)));
    const sampler=spinDoc.animations[0].samplers[0];
    const {meshAccessors}=await import('../tools/lib/mesh-audit.mjs');
    const spinRead=await meshAccessors(spinDoc,packedSpin);
    const spinTimes=spinRead(sampler.input,'SCALAR',5,{indices:false});
    const spinValues=spinRead(sampler.output,'VEC4',5);
    for(let i=0;i<5;i++) {
      assert.equal(spinTimes(i,0),i*.5);
      assert(Math.abs(Math.abs(spinValues(i,2)*Math.sin(i*Math.PI/4)+spinValues(i,3)*Math.cos(i*Math.PI/4))-1)<1e-6);
    }
    spin.interpolation='STEP';
    assert.equal(clip(rotate(45,1)).channels[0].keys,times.length);
    delete spin.interpolation;
    for(const bad of [-1,181,'nan']) assert.equal(rotate(45,bad,false).code,'PACK_FAILED');
    rotate(45,.01);
    parts.at(-1).fill(0,32,48);
    write();
    const invalid=run(false,{invalidRotations:0});
    assert.equal(clip(invalid).channels[0].keys,times.length);
    assert.equal(invalid.totals.invalidRotations,1);
    console.log('ok   rotation signs, nonuniform times, full spin, invalid quaternions and stepped tracks');
    copyFileSync('deps/three.c/test/assets/AnimatedMorphCube.glb',join(dir,'cube.glb'));
    save('roots.txt','set mesh.compress true\ncube.glb\n');
    const cube=clip(run(true));
    assert.equal(cube.channels[0].width,2);
    assert.equal(cube.channels[0].keys,127);
    assert.equal(cube.animationBytes,1524);
    save('roots.txt','quad.gltf\n');
    fixture();
    console.log('ok   shared key times, cubic rotation derivatives, morph weights, duplicate channels and clip budgets');
  }
  const original = run(true);
  {
    const g=structuredClone(model);
    const mat=(alphaMode,a,alphaCutoff)=>({alphaMode,alphaCutoff,pbrMetallicRoughness:{baseColorFactor:[1,1,1,a]}});
    g.materials=[mat('OPAQUE',0),mat('MASK',0.49),mat('MASK',0.5),mat('MASK',0,0),
      mat('BLEND',0),mat('BLEND',0.01),mat('MASK',0.499999999),mat('MASK',0.75,0.8),mat('BLEND',0)];
    const source=g.meshes[0].primitives[0];
    g.meshes=[{primitives:[0,1,2,3,4,5,6].map(material=>({...source,material}))},
      {primitives:[{...source,material:7}]}];
    g.nodes.push({mesh:1},{mesh:0});
    g.scenes[0].nodes.push(1,2);
    save('quad.gltf',JSON.stringify(g));
    const risk=run(false,{maskedOutPrimitives:0,zeroOpacityPrimitives:0});
    assert.equal(risk.code,'ASSET_BUDGET');
    assert.equal(risk.totals.maskedOutPrimitives,2);
    assert.equal(risk.totals.zeroOpacityPrimitives,1);
    const first=field=>risk.repairs.find(r=>r.field===field).contributors[0].first;
    assert.deepEqual(first('maskedOutPrimitives'),{mesh:0,primitive:1,field:'maskedOutPrimitives',
      material:1,mode:'MASK',alpha:Math.fround(0.49),cutoff:0.5});
    assert.equal(first('zeroOpacityPrimitives').primitive,4);
    const geom=JSON.parse(readFileSync(join(risk.dir,'assets.json'))).inventory.find(i=>i.geometry).geometry;
    assert.equal(geom.primitives.at(-1).alphaRisk.cutoff,Math.fround(0.8));
    run(true,{maskedOutPrimitives:2,zeroOpacityPrimitives:1});
    fixture();
    console.log('ok   packed material alpha, default and explicit cutoffs, float rounding and shared placements');
  }
  {
    // Two scenes share a definition. Only the selected scene contributes,
    // and its three placements share the same decoded vertex streams.
    const g=structuredClone(model);
    g.nodes=[{mesh:0},{children:[2,3]},{mesh:0,children:[4]},{mesh:0},{mesh:0}];
    g.scenes=[{nodes:[0]},{nodes:[1]}];
    g.scene=1;
    save('quad.gltf',JSON.stringify(g));
    const placed=run(true,{sceneTriangles:6,scenePrimitives:3});
    assert.equal(placed.totals.triangles,2);
    assert.equal(placed.totals.meshBytes,original.totals.meshBytes);
    const geometry=JSON.parse(readFileSync(join(placed.dir,'assets.json'))).inventory.find(i=>i.geometry).geometry;
    assert.deepEqual(geometry.scene,{index:1,meshes:[
      {mesh:0,firstNode:2,placements:3,primitives:1,triangles:2,sceneTriangles:6,scenePrimitives:3}
    ]});
    const limited=run(false,{sceneTriangles:5,scenePrimitives:2});
    assert.equal(limited.code,'ASSET_BUDGET');
    assert.deepEqual(limited.repairs.map(r=>[r.field,r.contributors[0].path,r.contributors[0].amount]),
      [['sceneTriangles','quad.gltf',6],['scenePrimitives','quad.gltf',3]]);
    assert.deepEqual(limited.repairs.map(r=>r.contributors[0].largestMesh),
      [6,3].map(amount=>({mesh:0,firstNode:2,placements:3,amount})));
    delete g.scene;
    save('quad.gltf',JSON.stringify(g));
    assert.equal(run(true).totals.sceneTriangles,2);
    g.nodes[0].extensions={EXT_mesh_gpu_instancing:{attributes:{TRANSLATION:0}}};
    g.extensionsUsed=['EXT_mesh_gpu_instancing'];
    save('quad.gltf',JSON.stringify(g));
    const unsupported=run(false,{unsupportedInstanceNodes:0});
    assert.equal(unsupported.totals.sceneTriangles,2);
    assert.equal(unsupported.totals.unsupportedInstanceNodes,1);
    assert.match(unsupported.repairs[0].action,/EXT_mesh_gpu_instancing/);
    assert.equal(unsupported.repairs[0].contributors[0].firstNode,0);
    delete g.scenes;
    save('quad.gltf',JSON.stringify(g));
    assert.equal(run(true).totals.sceneTriangles,0);
    const {sceneCost}=await import('../tools/lib/scene-cost.mjs');
    const errors=[];
    sceneCost({nodes:[{children:[0]}],scenes:[{nodes:[0]}]},[],'loop',errors);
    assert.equal(errors[0].code,'SCENE_DATA');
    const modes=[0,1,2,3,4,5,6].map(mode=>({mesh:0,mode,triangles:mode<4?0:2}));
    const count=sceneCost(model,modes,'modes',errors);
    assert.equal(count.scenePrimitives,3);
    assert.equal(count.sceneTriangles,6);
    assert.equal(errors.length,1);
    fixture();
    console.log('ok   default scene placement budgets, shared streams, missing scenes and unsupported instancing');
  }
  assert.equal(original.turntable,undefined);
  assert.equal(run(false,{previewCalls:1}).code,'USAGE');
  for(const limits of [{previewGpuMs:-1},{previewGpuMs:"2"},{previewTriangles:1.25}])
    assert.equal(run(false,limits,undefined,['--turntable','quad.gltf']).code,'INVALID_PLAN');
  assert.equal(run(false,{},undefined,['--turntable','../quad.gltf']).code,'PREVIEW_INVALID');
  assert.equal(run(false,{},undefined,['--turntable','quad.gltf','--gpu','both']).code,'USAGE');
  assert.equal(run(false,{triangles:0},undefined,['--turntable','quad.gltf']).code,'ASSET_BUDGET');
  {
    const g=structuredClone(model);
    const a={name:'glass',pbrMetallicRoughness:{roughnessFactor:0.2,metallicFactor:0}};
    const b={pbrMetallicRoughness:{metallicFactor:0,roughnessFactor:0.2},name:'glass'};
    g.materials=[a,b,{...a,name:'window'},b,{...a,extras:{paint:1}},a];
    const primitive=g.meshes[0].primitives[0];
    primitive.material=5;
    const mappings=[1,2,3,4].map((material,index)=>({material,variants:[index]}));
    primitive.extensions={KHR_materials_variants:{mappings}};
    g.extensionsUsed=['KHR_materials_variants','KHR_animation_pointer'];
    g.extensions={KHR_materials_variants:{variants:mappings.map((_,i)=>({name:'v'+i}))}};
    const pointer='/pbrMetallicRoughness/roughnessFactor';
    const target={path:'pointer',extensions:{KHR_animation_pointer:{pointer:'/materials/3'+pointer}}};
    const time=g.accessors.length;
    for(const offset of [0,4]) g.accessors.push({bufferView:0,byteOffset:offset,count:1,
      componentType:5126,type:'SCALAR',min:[0],max:[0]});
    g.animations=[{samplers:[{input:time,output:time+1}],channels:[{sampler:0,target}]}];
    save('quad.gltf',JSON.stringify(g));
    assert.equal(run(false,{materials:4}).totals.materials,6);
    save('roots.txt','set mesh.merge_materials true\nquad.gltf\n');
    const merged=run(true,{materials:4});
    assert.equal(merged.totals.materials,4);
    assert.equal(merged.totals.unsupportedChannels,1);
    assert.equal(run(false,{unsupportedChannels:0}).code,'ASSET_BUDGET');
    const packed=readFileSync(join(merged.dir,'assets/quad.gltf'));
    const doc=JSON.parse(packed.toString('utf8',20,20+packed.readUInt32LE(12)));
    assert.deepEqual(doc.materials,[a,g.materials[2],b,g.materials[4]]);
    const p=doc.meshes[0].primitives[0];
    assert.equal(p.material,0);
    assert.deepEqual(p.extensions.KHR_materials_variants.mappings.map(m=>m.material),[0,1,2,3]);
    assert.equal(doc.animations[0].channels[0].target.extensions.KHR_animation_pointer.pointer,'/materials/2'+pointer);
    mappings[1].material=60;
    save('quad.gltf',JSON.stringify(g));
    run(false);
    mappings[1].material=2;
    target.extensions.KHR_animation_pointer.pointer='/materials/99'+pointer;
    save('quad.gltf',JSON.stringify(g));
    run(false);
    fixture();
    console.log('ok   material budgets, names, metadata, variants and independent animated materials');
  }
  {
    const g=structuredClone(model), prim=g.meshes[0].primitives[0];
    const names=['dead.png','fallback.png','coat.png','anim.png','alt.png'];
    const pixels=readFileSync(join(dir,'checker.png'));
    for(const path of names) save(path,pixels);
    g.images=names.map(uri=>({uri}));
    const buffer=readFileSync(join(dir,'quad.bin'));
    g.images.push({bufferView:g.bufferViews.length,mimeType:'image/png'});
    g.bufferViews.push({buffer:0,byteOffset:buffer.length,byteLength:pixels.length});
    g.buffers[0].byteLength+=pixels.length;
    save('quad.bin',Buffer.concat([buffer,pixels]));
    g.samplers=[{wrapS:33071},{wrapT:33648}];
    g.textures=[{source:0,sampler:0},{source:1,sampler:1,extensions:{EXT_texture_webp:{source:4}}},
      {source:5},{source:2,sampler:1},{source:3}];
    const painted={pbrMetallicRoughness:{baseColorTexture:{index:1}},extras:{customTexture:{index:888}}};
    g.materials=[painted,{normalTexture:{index:0}},
      {extensions:{KHR_materials_clearcoat:{clearcoatTexture:{index:3}}}},
      {emissiveTexture:{index:4},emissiveFactor:[1,1,1]}];
    prim.extensions={KHR_materials_variants:{mappings:[{material:2,variants:[0]}]}};
    g.extensions={KHR_materials_variants:{variants:[{name:'coated'}]}};
    g.extensionsUsed=['KHR_animation_pointer','KHR_materials_variants','EXT_texture_webp','KHR_materials_clearcoat'];
    const input=g.accessors.length;
    g.accessors.push({bufferView:0,count:1,componentType:5126,type:'SCALAR',min:[0],max:[0]},
      {bufferView:0,count:1,componentType:5126,type:'VEC3'});
    const pointer={pointer:'/materials/3/emissiveFactor'};
    g.animations=[{channels:[{sampler:0,target:{path:'pointer',extensions:{KHR_animation_pointer:pointer}}}],
      samplers:[{input,output:input+1}]}];
    const write=()=>save('quad.gltf',JSON.stringify(g));
    const setting='set mesh.prune_unused true\n';
    write();
    save('roots.txt','quad.gltf\n');
    const before=run(true);
    assert.equal(before.pruned,undefined);
    save('roots.txt',setting+'quad.gltf\n');
    const after=run(true,{materials:3});
    assert(after.totals.packBytes<before.totals.packBytes);
    assert.deepEqual(after.pruned,[{path:'quad.gltf',materials:1,textures:2,images:2,samplers:1}]);
    const packed=r=>readFileSync(join(r.dir,'assets/quad.gltf'));
    const doc=r=>JSON.parse(packed(r).toString('utf8',20,20+packed(r).readUInt32LE(12)));
    const out=doc(after);
    assert(packed(after).length+pixels.length<=packed(before).length);
    assert.deepEqual(out.images,names.slice(1).map(uri=>({uri})));
    assert.deepEqual(out.samplers,[g.samplers[1]]);
    assert.deepEqual(out.textures,[{source:0,sampler:0,extensions:{EXT_texture_webp:{source:3}}},{source:1,sampler:0},{source:2}]);
    assert.equal(out.materials[0].pbrMetallicRoughness.baseColorTexture.index,0);
    assert.deepEqual(out.materials[0].extras,painted.extras);
    assert.equal(out.materials[1].extensions.KHR_materials_clearcoat.clearcoatTexture.index,1);
    assert.equal(out.materials[2].emissiveTexture.index,2);
    assert.equal(out.animations[0].channels[0].target.extensions.KHR_animation_pointer.pointer,'/materials/2/emissiveFactor');
    assert.equal(out.meshes[0].primitives[0].extensions.KHR_materials_variants.mappings[0].material,1);
    const files=r=>JSON.parse(readFileSync(join(r.dir,'manifest.json'))).files;
    assert(!files(after).includes('dead.png'));
    assert(names.slice(1).every(n=>files(after).includes(n)));
    const warm=run(true);
    assert(JSON.parse(readFileSync(join(warm.dir,'imports.json'))).cached.includes('quad.gltf'));
    assert.deepEqual(after.pruned,warm.pruned);
    assert.deepEqual(packed(after),packed(warm));
    save('roots.txt',setting+'quad.gltf\ndead.png\n');
    assert(files(run(true)).includes('dead.png'));
    const scene=slot=>{
      let uid=0xcbf29ce484222325n;
      for(const b of Buffer.from('quad.gltf#'+slot)) uid=BigInt.asUintN(64,(uid^BigInt(b))*0x100000001b3n);
      save('ref.cwscene','[scene format=1]\n[node name="Test" type="MeshInstance3D"]\nmaterial = res(0x'+uid.toString(16)+')\n');
    };
    scene('material/0');
    save('roots.txt',setting+'quad.gltf\nref.cwscene\n');
    run(true);
    scene('material/2');
    assert.equal(run(false).code,'PACK_FAILED');
    scene('texture/1');
    save('roots.txt',setting+'ref.cwscene\nquad.gltf\n');
    assert.equal(run(false).code,'PACK_FAILED');
    save('roots.txt',setting+'quad.gltf\n');
    const coat=g.materials[2];
    g.materials[2]=painted;
    write();
    save('roots.txt',setting+'set mesh.merge_materials true\nquad.gltf\n');
    const combined=doc(run(true));
    assert.equal(combined.materials.length,2);
    assert.equal(combined.animations[0].channels[0].target.extensions.KHR_animation_pointer.pointer,'/materials/1/emissiveFactor');
    scene('material/2');
    save('roots.txt','set mesh.merge_materials true\nref.cwscene\nquad.gltf\n');
    assert.equal(run(false).code,'PACK_FAILED');
    g.materials[2]=coat;
    save('roots.txt',setting+'quad.gltf\n');
    g.images[0].uri='never-existed.png';
    write();
    run(true);
    g.textures[1].source=99;
    write();
    assert.equal(run(false).code,'PACK_FAILED');
    g.textures[1].source=1;
    g.extensions.VENDOR_custom={material:1};
    write();
    assert.equal(run(false).code,'PACK_FAILED');
    delete g.extensions;
    delete prim.extensions;
    delete prim.material;
    delete g.animations;
    delete g.extensionsUsed;
    write();
    const empty=doc(run(true));
    for(const key of ['materials','images','textures','samplers']) assert.equal(empty[key],undefined);
    save('roots.txt','quad.gltf\n');
    fixture();
    console.log('ok   unused glTF resources, embedded bytes, variants, pointers, cached images and scene UIDs',
      before.totals.packBytes,'->',after.totals.packBytes);
  }
  {
    // A closed cube needs vertex splits. The morph and colors encode the
    // source vertex so a misplaced seam copy is observable.
    const g=structuredClone(model);
    const prim=g.meshes[0].primitives[0];
    prim.attributes={POSITION:0,COLOR_0:1};
    prim.targets=[{POSITION:2}];
    prim.indices=3;
    const xyz=[-1,-1,-1,1,-1,-1,1,1,-1,-1,1,-1,-1,-1,1,1,-1,1,1,1,1,-1,1,1];
    const ix=[0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,3,7,6,3,6,2,0,4,7,0,7,3,1,2,6,1,6,5];
    const bytes=Buffer.concat([new Float32Array(xyz),new Float32Array(xyz.map(v=>(v+1)/2)),
      new Float32Array(xyz.map(v=>v/4)),new Uint16Array(ix)].map(v=>Buffer.from(v.buffer)));
    g.accessors=[0,1,2].map(bufferView=>({bufferView,type:'VEC3',componentType:5126,count:8}));
    g.accessors.push({bufferView:3,type:'SCALAR',componentType:5123,count:36});
    g.bufferViews=[0,1,2,3].map(i=>({buffer:0,byteOffset:i*96,byteLength:i===3?72:96}));
    g.buffers[0].byteLength=bytes.length;
    save('quad.bin',bytes);
    save('quad.gltf',JSON.stringify(g));
    save('roots.txt','set mesh.generate_uvs true\nset mesh.lods 0.5\nquad.gltf\n');
    const generated=run(true,{collapsedUvTriangles:0,unmeasuredPrimitives:0});
    assert.equal(generated.totals.triangles,12);
    assert(generated.totals.vertices>8);
    const packed=readFileSync(join(generated.dir,'assets/quad.gltf'));
    const cold=join(dir,'atlas-cold');
    const repack=spawnSync('build/native/tools/cwpack/cwpack',['--manifest',join(dir,'roots.txt'),
      '--engine-root',process.cwd(),'--out',cold,'--cache',join(dir,'cold-cache')],{encoding:'utf8'});
    assert.equal(repack.status,0,repack.stderr);
    assert.deepEqual(readFileSync(join(cold,'assets/quad.gltf')),packed);
    const end=20+packed.readUInt32LE(12);
    const doc=JSON.parse(packed.toString('utf8',20,end));
    const p=doc.meshes[0].primitives[0];
    function get(id,i) {
      const a=doc.accessors[id],view=doc.bufferViews[a.bufferView];
      const offset=end+8+(view.byteOffset??0)+(a.byteOffset??0);
      if(a.type==='SCALAR') return packed.readUInt16LE(offset+2*i);
      const n=a.type==='VEC2'?2:3;
      return Array.from({length:n},(_,k)=>packed.readFloatLE(offset+4*(n*i+k)));
    }
    const triangles=[];
    for(let i=0;i<36;i+=3) {
      const ids=[];
      for(let k=i;k<i+3;k++) {
        const v=get(p.indices,k),pos=get(p.attributes.POSITION,v);
        const id=Array.from({length:8},(_,j)=>j).find(j=>pos.every((x,c)=>x===xyz[j*3+c]));
        assert.notEqual(id,undefined);
        ids.push(id);
        assert.deepEqual(get(p.attributes.COLOR_0,v),pos.map(x=>(x+1)/2));
        assert.deepEqual(get(p.targets[0].POSITION,v),pos.map(x=>x/4));
        assert(get(p.attributes.TEXCOORD_0,v).every(x=>x>0 && x<1));
      }
      triangles.push(ids.join(','));
    }
    assert.deepEqual(triangles.sort(),Array.from({length:12},(_,i)=>ix.slice(i*3,i*3+3).join(',')).sort());
    save('roots.txt','set mesh.generate_uvs true\nset mesh.compress true\nquad.gltf\n');
    g.meshes[0].primitives.push(structuredClone(prim));
    save('quad.gltf',JSON.stringify(g));
    assert.equal(run(true,{collapsedUvTriangles:0}).totals.triangles,24);
    fixture();
    save('roots.txt','set mesh.generate_uvs true\nquad.gltf\n');
    assert.deepEqual(corners(run(true)),corners(original));
    const flat=structuredClone(model);
    delete flat.meshes[0].primitives[0].attributes.TEXCOORD_0;
    save('quad.gltf',JSON.stringify(flat));
    assert.equal(run(true,{collapsedUvTriangles:0}).totals.triangles,2);
    save('quad.bin',Buffer.alloc(flat.buffers[0].byteLength));
    run(false);
    fixture();
    console.log('ok   UV unwrapping, seams, vertex colors, morphs, shared streams, compression and authored UVs');
  }
  assert.equal(original.totals.vertices,6);
  save('roots.txt','set mesh.deduplicate true\nquad.gltf\n');
  const welded = run(true);
  assert.equal(welded.totals.vertices,4);
  // Position + normal + UV + morph, and six uint16 indices.
  assert.equal(welded.totals.meshBytes,4*(12+12+8+12)+12);
  assert.deepEqual(JSON.parse(readFileSync(join(welded.dir,'assets.json'))).inventory
    .find(i=>i.geometry).geometry.meshPayload,{attributes:128,morphs:48,indices:12,lodIndices:0});
  const over=run(false,{meshBytes:187});
  assert.deepEqual(over.repairs[0].contributors,[{path:'quad.gltf',amount:188}]);
  assert.deepEqual(over.violations,[{field:'meshBytes',limit:187,actual:188}]);
  assert.equal(welded.totals.triangles,2);
  assert.deepEqual(corners(welded),corners(original));
  const cached = run(true);
  assert.deepEqual(readFileSync(join(cached.dir,'game.cwpak')),readFileSync(join(welded.dir,'game.cwpak')));
  assert.deepEqual(JSON.parse(readFileSync(join(cached.dir,'imports.json'))).cached.sort(),['checker.png','quad.gltf']);
  for (const key of ['collapsedUvTriangles','degenerateTriangles','invalidNormals','unmeasuredPrimitives'])
    assert.equal(welded.totals[key],0);
  // Preserve real geometry while collapsing just one texture triangle.
  for(const compress of [false,true]) {
    save('roots.txt','set mesh.compress '+compress+'\nquad.gltf\n');
    fixture();
    const data=readFileSync(join(dir,'quad.bin'));
    data.writeFloatLE(0,model.bufferViews[2].byteOffset+5*4);
    data.writeFloatLE(0,model.bufferViews[1].byteOffset+2*4);
    save('quad.bin',data);
    const result=run(false,{collapsedUvTriangles:0,invalidNormals:0});
    assert.equal(result.code,'ASSET_BUDGET');
    assert.equal(result.totals.collapsedUvTriangles,1);
    assert.equal(result.totals.invalidNormals,1);
    assert.equal(result.totals.degenerateTriangles,0);
    const report=JSON.parse(readFileSync(join(result.dir,'assets.json')));
    const quality=report.inventory.find(i=>i.geometry).geometry.primitives[0].quality;
    assert.equal(quality.first.collapsedUv.attribute,'TEXCOORD_0');
    assert(Number.isInteger(quality.first.collapsedUv.triangle));
    assert(Number.isInteger(quality.first.invalidNormal));
    data.writeFloatLE(0,model.bufferViews[0].byteOffset+7*4);
    save('quad.bin',data);
    const flat=run(false,{degenerateTriangles:0});
    assert.equal(flat.code,'ASSET_BUDGET');
    assert.equal(flat.totals.degenerateTriangles,1);
    assert.equal(flat.totals.collapsedUvTriangles,0);
  }
  save('roots.txt','set mesh.deduplicate true\nquad.gltf\n');
  fixture(true);
  assert.equal(run(true).totals.vertices,5);
  fixture(true,true);
  assert.equal(run(true).totals.vertices,6);
  const budget = run(false,{missingNotices:0,triangles:1,packBytes:1});
  assert.equal(budget.code,'ASSET_BUDGET');
  assert.deepEqual(budget.next,{action:'inspect',field:'repairs'});
  assert.equal(budget.violations.length,3);
  save('quad.LICENSE.md','Example notice');
  save('same.txt','Example notice');
  save('roots.txt','quad.gltf\nquad.LICENSE.md\nsame.txt\n');
  const dup = run(false,{duplicateBytes:0,missingNotices:0});
  assert.deepEqual(dup.violations,[{field:'duplicateBytes',limit:0,actual:14}]);
  // Identical payloads under two names still need independent provenance.
  const provenance=JSON.parse(readFileSync(join(dup.dir,dup.provenance.template)));
  const audit=(ok,doc)=>{
    save('sources.json',JSON.stringify(doc));
    return run(ok,{},undefined,['--provenance',join(dir,'sources.json')]);
  };
  assert.equal(dup.provenance.checked,false);
  assert.equal(audit(false,provenance).code,'INVALID_PROVENANCE');
  for(const row of provenance.files) Object.assign(row.sources[0],{source:'fixture/'+row.path,license:'MIT'});
  const quad=provenance.files.find(r=>r.path==='quad.gltf');
  assert.equal(quad.sources[0].notice,'quad.LICENSE.md');
  quad.sources.push({source:'paint',license:'CC0-1.0',attribution:'test artist'});
  const reviewed=audit(true,provenance);
  assert.equal(reviewed.provenance.records,reviewed.files);
  assert(reviewed.provenance.checked);
  const pinned=run(true,{},undefined,["--provenance",join(dir,"sources.json"),"--optimize"]);
  assert.deepEqual(pinned.optimization.trials.map(t=>t.profile),["baseline","archive"]);
  const report=JSON.parse(readFileSync(join(reviewed.dir,'assets.json')));
  assert.deepEqual(report.inventory.find(r=>r.path===quad.path).sources,quad.sources);
  assert.equal(audit(false,{...provenance,files:[...provenance.files,quad]}).code,'INVALID_PROVENANCE');
  const stale=structuredClone(provenance);
  stale.files.find(r=>r.path==='same.txt').path='old.txt';
  const failed=audit(false,stale);
  assert.equal(failed.code,'ASSET_INVALID');
  assert.deepEqual(failed.errors.map(e=>e.code),['PROVENANCE_UNUSED','PROVENANCE_MISSING']);
  assert.equal(failed.repairs.length,2);
  quad.sources[0].notice='../sources.json';
  assert.equal(audit(false,provenance).errors[0].code,'NOTICE_MISSING');
  const metadata=provenance.files.find(r=>r.path==='same.txt').sources[0];
  metadata.notice='quad.gltf';
  quad.sources[0].notice='quad.LICENSE.md';
  assert.equal(audit(false,provenance).errors[0].code,'NOTICE_MISSING');
  delete metadata.notice;
  save('quad.LICENSE.md','Changed attribution');
  assert.deepEqual(audit(false,provenance).errors.map(e=>e.code),['INPUT_CHANGED','PROVENANCE_CHANGED']);
  save('quad.LICENSE.md','Example notice');
  const originalRoots=readFileSync(join(dir,'roots.txt'),'utf8');
  save('roots.txt',originalRoots+'# changed import history\n');
  assert.deepEqual(audit(false,provenance).errors.map(e=>e.code),['INPUT_CHANGED']);
  save('roots.txt',originalRoots);
  assert(provenance.inputs.some(i=>i.path==='quad.bin'));
  console.log('ok   packed source records, embedded dependencies, duplicate paths and notice integrity');
  model.materials[0].pbrMetallicRoughness.baseColorTexture.texCoord=1;
  fixture();
  const invalid = run(false);
  assert.equal(invalid.code,'ASSET_INVALID');
  assert.equal(invalid.errors[0].code,'MISSING_UV');
  assert.match(invalid.repairs[0].action,/TEXCOORD_1/);
  assert.doesNotMatch(invalid.repairs[0].action,/generate_uvs/);
  assert.equal(run(false,{typo:1}).code,'INVALID_PLAN');
  model.materials[0].pbrMetallicRoughness.baseColorTexture.texCoord=0;
  model.materials[0].normalTexture={index:0};
  fixture();
  assert.equal(run(false,{missingTangentFrames:0}).totals.missingTangentFrames,1);
  for(const compress of [false,true]) {
    save('roots.txt','set mesh.compress '+compress+'\nquad.gltf\n');
    // Opposite signs on different triangles are valid at a split UV seam.
    const tangents=Array.from({length:6},(_,i)=>[1,0,0,i<3?1:-1]).flat();
    fixture(false,false,tangents);
    const limits={missingTangentFrames:0,invalidTangents:0,mixedTangentTriangles:0};
    run(true,limits);
    tangents.splice(0,12, 0,0,1,1, 2,0,0,1, 1,0,0,-1);
    tangents[15]=0;
    fixture(false,false,tangents);
    const bad=run(false,limits);
    assert.equal(bad.code,'ASSET_BUDGET');
    assert.equal(bad.totals.invalidTangents,3);
    assert.equal(bad.totals.mixedTangentTriangles,1);
    const audit=JSON.parse(readFileSync(join(bad.dir,'assets.json')));
    const first=audit.inventory.find(i=>i.geometry).geometry.primitives[0].quality.first;
    assert(Number.isInteger(first.invalidTangent.vertex));
    assert.deepEqual(first.mixedTangent.handedness.slice().sort(),[-1,1,1]);
    save('roots.txt','set mesh.orthogonalize_tangents true\nset mesh.compress '+compress+'\nquad.gltf\n');
    const partial=run(false,limits);
    // Projecting fixes length but cannot recover a parallel vector or a missing sign.
    assert.equal(partial.totals.invalidTangents,2);
    assert.equal(partial.totals.mixedTangentTriangles,1);
    const tilted=Array.from({length:6},(_,i)=>[2,0,1,i<3?1:-1]).flat();
    fixture(false,false,tilted);
    const corrected=run(true,limits);
    if(!compress) {
      const bytes=readFileSync(join(corrected.dir,'assets/quad.gltf'));
      const end=20+bytes.readUInt32LE(12);
      const g=JSON.parse(bytes.toString('utf8',20,end));
      const a=g.accessors[g.meshes[0].primitives[0].attributes.TANGENT];
      const offset=end+8+(g.bufferViews[a.bufferView].byteOffset??0)+(a.byteOffset??0);
      const vectors=Array.from({length:6},(_,i)=>Array.from({length:4},(_,j)=>bytes.readFloatLE(offset+i*16+j*4)));
      assert.deepEqual(vectors.sort(),Array.from({length:6},(_,i)=>[1,0,0,i<3?-1:1]));
    }
    save('roots.txt','set mesh.orthogonalize_tangents true\nset mesh.optimize false\nquad.gltf\n');
    assert.equal(run(false,limits).totals.invalidTangents,6);
  }
  save('roots.txt','quad.gltf\nquad.LICENSE.md\nsame.txt\n');
  fixture();
  const mixed=run(false,{textureTransferConflicts:0,textureEdge:63,textureRgbaBytes:16383});
  assert.equal(mixed.code,'ASSET_BUDGET');
  assert.equal(mixed.violations.length,3);
  assert.equal(mixed.totals.textureRgbaBytes,64*64*4);
  const textures=r=>JSON.parse(readFileSync(join(r.dir,'assets.json'))).textures;
  const [map]=textures(mixed);
  assert.deepEqual(mixed.repairs.map(r=>r.contributors[0]),[
    {path:'checker.png',amount:1},{path:'checker.png',amount:64},{path:'checker.png',amount:16384}]);
  assert(map.transferConflict);
  assert.deepEqual(map.uses.map(u=>u.transfer).sort(),['linear','srgb']);
  assert.equal(map.width,64);
  assert.equal(map.height,64);
  assert.equal(map.format,'png');
  assert.equal(map.webgpu.bc7Format,'rgba8');
  assert.equal(mixed.totals.webgpuRgbaBytes,21844);
  assert.equal(mixed.totals.webgpuBc7Bytes,21844);
  assert.equal(mixed.totals.bc7Fallbacks,0);
  // Linear transfer alone cannot catch a normal map wired to an ORM slot.
  model.materials=[{occlusionTexture:{index:0},pbrMetallicRoughness:{metallicRoughnessTexture:{index:0}}}];
  fixture();
  assert.equal(run(true,{normalChannelConflicts:0}).totals.normalChannelConflicts,0);
  model.materials.push({normalTexture:{index:0}},{normalTexture:{index:0}});
  fixture();
  const overlap=run(false,{normalChannelConflicts:0});
  assert.equal(overlap.totals.normalChannelConflicts,1);
  assert.equal(overlap.totals.textureTransferConflicts,0);
  assert.deepEqual(overlap.repairs[0].contributors,[{path:'checker.png',amount:1}]);
  assert.deepEqual(textures(overlap)[0].normalChannelOverlap,['r','g','b']);
  const transform={offset:[.2,.5],scale:[-1,1],rotation:.35,texCoord:0};
  const transformed={index:0,texCoord:2,extensions:{KHR_texture_transform:transform}};
  model.materials=[{pbrMetallicRoughness:{baseColorTexture:{index:0}},emissiveTexture:transformed,
    extensions:{KHR_materials_sheen:{sheenRoughnessTexture:{index:0}}}},
    {emissiveTexture:transformed}];
  model.extensionsUsed=['KHR_texture_transform','KHR_materials_sheen'];
  fixture();
  const views=run(false,{extraTextureViews:0,extraTextureRgbaBytes:16383,unsupportedTextureSlots:0,
    unsupportedUvSets:0,textureTransferConflicts:0});
  assert.equal(views.violations.length,3);
  assert.equal(views.totals.extraTextureViews,1);
  assert.equal(views.totals.extraTextureRgbaBytes,16384);
  assert.equal(views.totals.unsupportedTextureSlots,1);
  assert.equal(views.totals.unsupportedUvSets,0);
  assert.equal(views.totals.textureTransferConflicts,0);
  const [atlas]=textures(views);
  assert.equal(atlas.uses.find(u=>u.ignored).slot,'sheenRoughnessTexture');
  const glow=atlas.uses.find(u=>u.slot==='emissiveTexture');
  assert.deepEqual(glow.scale,[-1,1]);
  assert.equal(glow.texCoord,0);
  assert.equal(views.totals.collapsedTextureTransforms,0); // Mirrored UVs still span both axes.
  transform.scale=[0,-1];
  fixture();
  const collapsed=run(false,{collapsedTextureTransforms:0});
  assert.equal(collapsed.totals.collapsedTextureTransforms,2);
  assert.deepEqual(collapsed.repairs[0].contributors,[{path:'checker.png',amount:2}]);
  assert.deepEqual(textures(collapsed)[0].uses.filter(u=>u.collapsedAxes).map(u=>[u.material,u.slot,u.collapsedAxes]),
    [[0,'emissiveTexture',['u']],[1,'emissiveTexture',['u']]]);
  transform.scale=[0,0];
  fixture();
  const constant=run(true,{collapsedTextureTransforms:2});
  assert.deepEqual(textures(constant)[0].uses.find(u=>u.collapsedAxes).collapsedAxes,['u','v']);
  transform.scale=[-1,1];
  transform.texCoord=2;
  fixture();
  assert.equal(run(false,{unsupportedUvSets:0}).totals.unsupportedUvSets,2);
  // Embedded clearcoat normals must remain linear even when all other
  // images default to sRGB. Exercise the real KTX2 encoder and mip chain.
  model.materials=[{extensions:{KHR_materials_clearcoat:{clearcoatNormalTexture:{index:0}}}}];
  model.extensionsUsed=['KHR_materials_clearcoat'];
  fixture();
  const bin=readFileSync(join(dir,'quad.bin')),image=readFileSync(join(dir,'checker.png'));
  model.images=[{bufferView:model.bufferViews.length,mimeType:'image/png'}];
  model.bufferViews.push({buffer:0,byteOffset:bin.length,byteLength:image.length});
  model.buffers[0].byteLength+=image.length;
  save('quad.bin',Buffer.concat([bin,image]));
  save('quad.gltf',JSON.stringify(model));
  save('roots.txt','set texture.format ktx2\nset texture.mips true\nquad.gltf\n');
  const coat=run(true,{textureTransferConflicts:0,unknownTextures:0});
  assert.equal(coat.totals.missingTangentFrames,1);
  const [normal]=textures(coat);
  assert.equal(normal.transfer,'linear');
  assert.equal(normal.uses[0].slot,'clearcoatNormalTexture');
  assert.equal(normal.levels,7);
  assert.equal(coat.totals.textureRgbaBytes,21844);
  assert.equal(coat.totals.webgpuBc7Bytes,5488);
  assert.equal(normal.webgpu.bc7Format,'bc7');
  assert.equal(normal.webgpu.bc7Levels,7);
  assert.equal(coat.totals.normalChannelConflicts,0);
  model.materials[0].occlusionTexture={index:0};
  save('quad.gltf',JSON.stringify(model));
  const embeddedConflict=run(false,{normalChannelConflicts:0});
  assert.deepEqual(textures(embeddedConflict)[0].normalChannelOverlap,['r']);
  // A planar grid with a distinctive UV at the center. An unweighted
  // simplifier can remove it without changing any position on the plane.
  for(const integer of [false,true]) {
    const pos=[],uv=[],indices=[];
    for(let y=0;y<6;y++) for(let x=0;x<6;x++) {
      const i=y*6+x;
      pos.push(x,y,0);
      uv.push(i===14?1:x/5,y/5);
      if(x<5&&y<5) indices.push(i,i+1,i+7,i,i+7,i+6);
    }
    const streams=[new Float32Array(pos),integer?new Uint16Array(uv.map(x=>x*65535)):new Float32Array(uv),new Uint16Array(indices)];
    let byteLength=0;
    const bufferViews=streams.map(s=>{
      const v={buffer:0,byteLength:s.byteLength,byteOffset:byteLength};
      byteLength+=s.byteLength;
      return v;
    });
    const grid={asset:{version:'2.0'},nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0,
      meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},indices:2}]}],
      buffers:[{uri:'grid.bin',byteLength}],bufferViews,accessors:[
        {bufferView:0,type:'VEC3',componentType:5126,count:36},
        {bufferView:1,type:'VEC2',componentType:integer?5123:5126,normalized:integer,count:36},
        {bufferView:2,type:'SCALAR',componentType:5123,count:indices.length}]};
    save('grid.gltf',JSON.stringify(grid));
    save('grid.bin',Buffer.concat(streams.map(s=>Buffer.from(s.buffer))));
    for(const optimize of [false,true]) for(const weight of [0,1]) {
      save('roots.txt',`set mesh.lods 0.08\nset mesh.optimize ${optimize}\nset mesh.lod_uv_weight ${weight}\ngrid.gltf\n`);
      const result=run(true);
      const bytes=readFileSync(join(result.dir,'assets/grid.gltf'));
      const end=20+bytes.readUInt32LE(12);
      const g=JSON.parse(bytes.toString('utf8',20,end));
      const [lod]=g.meshes[0].primitives[0].extras.cw_lods;
      const a=g.accessors[lod.indices],p=g.accessors[0];
      assert.equal(result.totals.meshBytes,p.count*(integer?16:20)+2*(indices.length+a.count));
      const start=end+8+(g.bufferViews[a.bufferView].byteOffset??0);
      const base=end+8+(g.bufferViews[p.bufferView].byteOffset??0);
      let kept=false;
      for(let j=0;j<a.count;j++) {
        const offset=base+12*bytes.readUInt16LE(start+2*j);
        if(bytes.readFloatLE(offset)===2 && bytes.readFloatLE(offset+4)===2) kept=true;
      }
      assert.equal(kept,weight>0,JSON.stringify({integer,optimize,weight,kept}));
    }
  }
  // Same KTX2 rule as unit_resource. One unaligned chain and one aligned
  // image with no mips both require RGBA8 on a BC7-capable adapter.
  copyFileSync('tests/unit/res_project/textures/strip.png',join(dir,'strip.png'));
  copyFileSync('tests/unit/res_project/textures/strip.png.cwimport',join(dir,'strip.png.cwimport'));
  save('roots.txt','set texture.format ktx2\nset texture.mips false\nstrip.png\nchecker.png\n');
  const uploadBudget=run(false,{webgpuBc7Bytes:22000,webgpuRgbaBytes:22000,bc7Fallbacks:0,unmeasuredUploads:0});
  assert.equal(uploadBudget.totals.bc7Fallbacks,2);
  assert.equal(uploadBudget.totals.webgpuBc7Bytes,21844+264);
  assert.equal(uploadBudget.totals.webgpuRgbaBytes,21844+264);
  assert.equal(uploadBudget.violations.length,3);
  assert.deepEqual(uploadBudget.repairs[0].contributors,[{path:'checker.png',amount:21844},{path:'strip.png',amount:264}]);
  const reasons=uploadBudget.repairs.find(r=>r.field==='bc7Fallbacks').contributors;
  assert.deepEqual(reasons.map(r=>r.reasons),[['singleLevel'],['unaligned']]);
  // Unsupported formats must be visible when enforcing a memory uploadBudget.
  save('unknown.webp','unknown');
  save('roots.txt','unknown.webp\n');
  const unknown=run(false,{unknownTextures:0});
  assert.equal(unknown.totals.unmeasuredUploads,1);
  assert.deepEqual(unknown.violations,[{field:'unknownTextures',limit:0,actual:1}]);
  save('bad.ies','invalid photometric data');
  save('roots.txt','bad.ies\n');
  const malformed=run(false);
  assert.equal(malformed.code,'PACK_FAILED');
  assert.match(malformed.message,/not an IES/);
  const scene = run(true,{missingNotices:0,missingLods:0},'samples/gltf_scene/project/roots.txt');
  assert(scene.totals.triangles>9000);
  assert.equal(scene.totals.unmeasuredPrimitives,0);
  assert.equal(scene.totals.degenerateTriangles,0);
  assert.equal(scene.totals.invalidNormals,0);
  assert.equal(scene.totals.collapsedUvTriangles,80);
  const packed=JSON.parse(readFileSync(join(scene.dir,'assets.json')));
  const lods=packed.inventory.flatMap(i=>i.geometry?.primitives.flatMap(p=>p.lods)??[]);
  assert(lods.length>=4 && lods.every(l=>l.quality.unmeasuredPrimitives===0));
  assert.equal(scene.totals.collapsedLodUvTriangles,lods.reduce((sum,l)=>sum+l.quality.collapsedUvTriangles,0));
  assert(scene.totals.collapsedLodUvTriangles>0);
  assert.equal(scene.totals.mixedTangentTriangles,80);
  assert.equal(scene.totals.invalidTangents,34);
  assert.equal(scene.totals.mixedLodTangentTriangles,lods.reduce((sum,l)=>sum+l.quality.mixedTangentTriangles,0));
  assert(scene.totals.mixedLodTangentTriangles>0);
  const rejected=run(false,{mixedLodTangentTriangles:0},'samples/gltf_scene/project/roots.txt');
  assert.equal(rejected.code,'ASSET_BUDGET');
  assert.equal(rejected.violations[0].actual,scene.totals.mixedLodTangentTriangles);
  copyFileSync('deps/three.c/test/assets/WaterBottle.glb',join(dir,'bottle.glb'));
  save('roots.txt','set mesh.orthogonalize_tangents true\nset mesh.compress true\nset mesh.lods 0.5 0.2\nbottle.glb\n');
  const repaired=run(true,{invalidTangents:0});
  assert.equal(repaired.totals.mixedTangentTriangles,80);
  assert.equal(repaired.totals.mixedLodTangentTriangles,scene.totals.mixedLodTangentTriangles);
  console.log('ok   packed tangent length, orthogonality, handedness, normal maps and LOD seams');
  assert.equal(scene.totals.unknownTextures,0);
  assert.equal(scene.totals.textureTransferConflicts,0);
  assert.equal(scene.totals.textureEdge,2048);
  const maps=textures(scene);
  assert.equal(maps.find(t=>t.path==='textures/ground.png').format,'ktx2');
  assert(maps.some(t=>t.format==='jpeg' && t.width===1024));
  assert(maps.some(t=>t.transfer==='linear' && t.uses.length===2));
  const bake=(path,lod=0)=>['--collision',path,'--lod',String(lod)];
  {
    const inst='instances.gltf',roots=join(dir,'instance-roots.txt');
    const manifest=options=>writeFileSync(roots,options+inst+'\n');
    const baked=()=>run(true,{unsupportedInstanceNodes:0},roots,bake(inst));
    const expanded='set mesh.expand_instances true\n';
    manifest('');
    instanceModel(dir,{ordinary:true});
    const baseline=baked();
    assert.deepEqual(baseline.collision.min,[0.5,1,0.5]);
    assert.deepEqual(baseline.collision.max,[5.5,4.25,2.5]);
    instanceModel(dir);
    const problem=run(false,{unsupportedInstanceNodes:0},roots);
    assert.match(problem.repairs[0].action,/mesh.expand_instances/);
    manifest(expanded);
    for(const rotation of [5120,5122,5126]) {
      instanceModel(dir,{rotation});
      const converted=baked();
      assert.equal(converted.totals.sceneTriangles,48);
      assert.equal(converted.totals.triangles,12);
      assert.equal(converted.totals.meshBytes,baseline.totals.meshBytes);
      assert.equal(converted.collision.sha256,baseline.collision.sha256);
      const bytes=readFileSync(join(converted.dir,'assets',inst));
      const doc=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
      assert.equal(doc.nodes.length,5);
      assert.deepEqual(doc.nodes[0],{name:'Stand',translation:[3,2,1],children:[1,2,3,4]});
      for(const key of ['extensionsRequired','extensionsUsed'])
        assert(!doc[key]?.includes('EXT_mesh_gpu_instancing'));
    }
    manifest(expanded+'set mesh.height 6.5\nset mesh.ground true\nset mesh.compress true\n');
    const fitted=baked();
    assert.deepEqual(fitted.collision.min,[1,0,1]);
    assert.deepEqual(fitted.collision.max,[11,6.5,5]);
    manifest(expanded);
    instanceModel(dir,{modify(g,a){delete a.ROTATION; delete a.SCALE;}});
    assert.equal(baked().totals.sceneTriangles,48);
    for(const modify of [
      (g,a)=>a._COLOR=0,
      (g,a)=>a.SCALE=-1,
      (g,a)=>g.accessors[a.SCALE].count=2,
      (g,a)=>g.accessors[a.ROTATION].normalized=false,
      (g,a,b)=>b.writeFloatLE(NaN,0),
      (g,a,b)=>b.fill(0,24,32),
      g=>g.nodes[0].weights=[1],
      g=>g.nodes[0].skin=0,
      g=>g.animations=[{channels:[{target:{node:0,path:'weights'}}]}]
    ]) {
      instanceModel(dir,{modify});
      const bad=run(false,{},roots);
      assert.equal(bad.code,'PACK_FAILED');
      assert.match(bad.message,/mesh.expand_instances.*node 0/);
    }
    instanceModel(dir,{modify(g,a,b){b.fill(0,64,72);}});
    assert.match(run(false,{},roots).message,/ROTATION quaternion at node 0 row 1/);
    instanceModel(dir,{modify(g,a){g.accessors[a.SCALE].count=2;}});
    assert.match(run(false,{},roots).message,/SCALE at node 0 has 2 rows, expected 3/);
    console.log('ok   expanded GPU instances, interleaved transforms, packed rotations, collision, scale and rejected data');
  }
  const manifest='samples/gltf_scene/project/roots.txt';
  const character=['--ragdoll','models/CesiumMan.glb'];
  const reduced=run(true,{},manifest,[...character,'--parts','8']);
  {
    assert.equal(reduced.totals.animationBytes,47424);
    assert.equal(reduced.totals.invalidRotations,0);
    // Move every CesiumMan weight into the set that the renderer ignores.
    // The native fitter must still recover the character after packing.
    const source=readFileSync('deps/three.c/test/assets/CesiumMan.glb');
    const end=20+source.readUInt32LE(12);
    const g=JSON.parse(source.toString('utf8',20,end));
    const attrs=g.meshes[0].primitives[0].attributes;
    const old=g.accessors[attrs.WEIGHTS_0];
    const pad=Buffer.alloc(old.count*4);
    attrs.WEIGHTS_1=attrs.WEIGHTS_0;
    attrs.JOINTS_1=attrs.JOINTS_0;
    attrs.WEIGHTS_0=g.accessors.length;
    g.accessors.push({componentType:5121,normalized:true,type:'VEC4',count:old.count,bufferView:g.bufferViews.length});
    g.bufferViews.push({buffer:0,byteOffset:g.buffers[0].byteLength,byteLength:pad.length});
    g.buffers[0].byteLength+=pad.length;
    const json=JSON.stringify(g);
    const meta=Buffer.from(json.padEnd(Math.ceil(json.length/4)*4));
    const file=Buffer.concat([source.subarray(0,20),meta,source.subarray(end),pad]);
    file.writeUInt32LE(file.length,8);
    file.writeUInt32LE(meta.length,12);
    file.writeUInt32LE(g.buffers[0].byteLength,20+meta.length);
    save('shifted.glb',file);
    save('roots.txt','set mesh.compress true\nshifted.glb\n');
    const before=run(false,{discardedSkinWeights:0});
    assert.equal(before.totals.discardedSkinWeights,3273);
    save('roots.txt','set mesh.reduce_skin true\nset mesh.compress true\nshifted.glb\n');
    const after=run(true,{discardedSkinWeights:0,invalidSkinWeights:0,duplicateSkinJoints:0},
      undefined,['--ragdoll','shifted.glb','--parts','8']);
    assert.deepEqual(after.ragdoll.parts.map(p=>p.bone),reduced.ragdoll.parts.map(p=>p.bone));
    assert.deepEqual(readFileSync(join(dir,'shifted.glb')),file);
    save('clean.glb',source);
    save('roots.txt','set mesh.compress true\nclean.glb\n');
    const clean=run(true);
    save('roots.txt','set mesh.reduce_skin true\nset mesh.compress true\nclean.glb\n');
    const same=run(true);
    assert.deepEqual(readFileSync(join(clean.dir,'assets/clean.glb')),readFileSync(join(same.dir,'assets/clean.glb')));
    const {meshAccessors}=await import('../tools/lib/mesh-audit.mjs');
    async function tracks(r) {
      const b=readFileSync(join(r.dir,'assets/clean.glb'));
      const doc=JSON.parse(b.toString('utf8',20,20+b.readUInt32LE(12)));
      const read=await meshAccessors(doc,b),a=doc.animations[0];
      return a.channels.map(ch=>{
        const {input,output}=a.samplers[ch.sampler],n=doc.accessors[input].count;
        const width=ch.target.path==='rotation'?4:3;
        const time=read(input,'SCALAR',n,{indices:false}),value=read(output,'VEC'+width,n);
        return {path:ch.target.path,times:Array.from({length:n},(_,i)=>time(i,0)),
          values:Array.from({length:n},(_,i)=>Array.from({length:width},(_,c)=>value(i,c)))};
      });
    }
    const original=await tracks(clean);
    function simplify(error) {
      save('roots.txt','set mesh.compress true\nset animation.scale_error '+error+
        '\nset animation.translation_error '+error+'\nclean.glb\n');
      return run(typeof error==='number');
    }
    const exact=simplify(0);
    const tolerance=.0001,smaller=simplify(tolerance);
    assert(smaller.totals.animationBytes<exact.totals.animationBytes);
    assert(smaller.totals.animationBytes<clean.totals.animationBytes/2);
    assert.deepEqual(simplify(0).totals,exact.totals);
    assert.equal(simplify('bad').code,'PACK_FAILED');
    let worst=0,checked=0;
    for(const [i,track] of (await tracks(smaller)).entries()) {
      const before=original[i];
      if(track.path==='rotation') {
        assert.deepEqual(track,before);
        continue;
      }
      assert.equal(track.times[0],before.times[0]);
      assert.equal(track.times.at(-1),before.times.at(-1));
      let j=1;
      for(const [k,t] of before.times.entries()) {
        while(track.times[j]<t) j++;
        const u=(t-track.times[j-1])/(track.times[j]-track.times[j-1]);
        for(let c=0;c<3;c++) {
          const v=track.values[j-1][c]*(1-u)+track.values[j][c]*u;
          worst=Math.max(worst,Math.abs(v-before.values[k][c]));
          checked++;
        }
      }
    }
    assert(worst<=tolerance&&checked>5000);
    // Independent shortest-arc reference over all source intervals.
    function normalized(q) {
      const length=Math.hypot(...q);
      return q.map(v=>v/length);
    }
    function sampleRotation(track,t) {
      const {times,values}=track;
      let i=1;
      while(times[i]<t) i++;
      const u=(t-times[i-1])/(times[i]-times[i-1]);
      const a=normalized(values[i-1]),b=normalized(values[i]);
      const dot=a.reduce((sum,v,j)=>sum+v*b[j],0);
      const angle=Math.acos(Math.min(1,Math.abs(dot)));
      const weight=x=>angle<1e-8?x:Math.sin(x*angle)/Math.sin(angle);
      return normalized(a.map((v,j)=>v*weight(1-u)+Math.sign(dot||1)*b[j]*weight(u)));
    }
    const degrees=.1;
    save('roots.txt','set mesh.compress true\nset animation.scale_error 0.0001\n'+
      'set animation.translation_error 0.0001\nset animation.rotation_error_degrees '+degrees+'\nclean.glb\n');
    const compact=run(true,{invalidRotations:0});
    assert(compact.totals.animationBytes<smaller.totals.animationBytes);
    let angular=0,samples=0;
    for(const [i,track] of (await tracks(compact)).entries()) {
      if(track.path!=='rotation') continue;
      const before=original[i];
      assert.deepEqual(track.values[0],before.values[0]);
      assert.deepEqual(track.values.at(-1),before.values.at(-1));
      for(let k=1;k<before.times.length;k++) for(let j=0;j<8;j++) {
        const t=before.times[k-1]+(before.times[k]-before.times[k-1])*j/8;
        const a=sampleRotation(before,t),b=sampleRotation(track,t);
        const dot=a.reduce((sum,v,c)=>sum+v*b[c],0);
        angular=Math.max(angular,360/Math.PI*Math.acos(Math.min(1,Math.abs(dot))));
        samples++;
      }
    }
    assert(samples>5000&&angular>0&&angular<=degrees);
    console.log('ok   rotation samples',samples,'peak local degrees',angular,'bytes',compact.totals.animationBytes);
    console.log('ok   linear tracks',checked,'components, peak local error',worst,'bytes',smaller.totals.animationBytes);
    console.log('ok   native fit after moving all CesiumMan weights into set one and byte-identical clean packing');
  }
  const fitted=run(true,{},manifest,character);
  assert.equal(fitted.ragdoll.count,19);
  assert.equal(reduced.ragdoll.count,8);
  const byBone=new Map(reduced.ragdoll.parts.map(p=>[p.bone,p]));
  for(const name of ['leg_joint_L_1','leg_joint_R_1','Skeleton_arm_joint_L__4_','Skeleton_arm_joint_R']) {
    const part=byBone.get(name);
    assert(part && part.radius<0.15 && Math.hypot(...part.tipOffset)>0.45 && Math.hypot(...part.tipOffset)<0.7,name);
  }
  assert(reduced.ragdoll.parts.every(p=>p.radius>0 && p.radius<0.2));
  assert.deepEqual(reduced.ragdoll.roots,['Skeleton_torso_joint_1']);
  copyFileSync('samples/anim_ik/assets/RobotExpressive.glb',join(dir,'robot.glb'));
  save('roots.txt','robot.glb\n');
  const robot=run(true,{},undefined,['--ragdoll','robot.glb','--parts','16']).ragdoll;
  assert.deepEqual(robot.roots,['FootL','Body','FootR']);
  for(const bone of ['Head','UpperLegL','UpperLegR','LowerArmL','LowerArmR'])
    assert(robot.parts.some(p=>p.bone===bone && p.parent),bone);
  const header=join(reduced.dir,reduced.ragdoll.header);
  const compile=spawnSync('cc',['-std=c11','-fsyntax-only','-x','c','-Iinclude','-Ideps/three.c/include',
    '-Ideps/box2d/include','-Ideps/box3d/include','-include',header,'-'],
    {input:'_Static_assert(sizeof fitted_parts / sizeof fitted_parts[0] == 8, "parts");',encoding:'utf8'});
  assert.equal(compile.status,0,compile.stderr);
  assert.equal(readImage(join(reduced.dir,reduced.ragdoll.preview)).w,512);
  assert.equal(run(false,{},manifest,['--ragdoll','models/BoxTextured.glb']).code,'RIG_INVALID');
  assert.equal(run(false,{},manifest,[...character,'--parts','33']).code,'USAGE');
  console.log('ok   compressed skin, independent arm and leg capsules, C header, part limits and static control');
  const bottle=run(true,{},manifest,bake('models/WaterBottle.glb',2)).collision;
  const full=run(true,{},manifest,bake('models/WaterBottle.glb')).collision;
  assert(bottle.triangles>0 && bottle.triangles<full.triangles);
  assert.equal(bottle.parts[0].level,2);
  assert.equal(run(false,{},manifest,bake('models/CesiumMan.glb')).code,'COLLISION_INVALID');
  assert.equal(run(false,{},manifest,bake('../any.glb')).code,'COLLISION_INVALID');
  fixture();
  save('roots.txt','set mesh.compress true\nquad.gltf\n');
  assert.equal(run(false,{},undefined,bake('quad.gltf')).code,'COLLISION_INVALID');
  delete model.meshes[0].primitives[0].targets;
  model.nodes=[
    {translation:[4,3,0],children:[1,2]},
    {mesh:0,rotation:[-Math.SQRT1_2,0,0,Math.SQRT1_2],scale:[2,1,1]},
    {mesh:0,matrix:[-2,0,0,0, 0,0,-1,0, 0,1,0,0, 8,0,0,1]}
  ];
  save('quad.gltf',JSON.stringify(model));
  const floor=run(true,{},undefined,bake('quad.gltf',3));
  const preview=readImage(join(floor.dir,floor.collision.preview));
  assert.equal(preview.w,512);
  assert.equal(preview.h,512);
  let front=0,back=0;
  for(let i=0;i<preview.rgba.length;i+=4) {
    if(preview.rgba[i+2]>100) front++;
    if(preview.rgba[i]>100) back++;
  }
  assert(front>1000 && !back,'Mirrored faces must still point up');
  assert.equal(floor.collision.vertices,8);
  assert.equal(floor.collision.triangles,4);
  assert.deepEqual(floor.collision.parts.map(p=>p.level),[0,0]);
  assert.deepEqual(floor.collision.min,[4,3,-1]);
  assert.deepEqual(floor.collision.max,[12,3,0]);
  assert.equal(floor.collision.sha256,run(true,{},undefined,bake('quad.gltf')).collision.sha256);
  {
    // Two nested instances, including a reflected matrix. Only the second
    // instance is raised. Scaling must affect horizontal axes and offsets too.
    model.nodes[2].matrix[13]=4;
    save('quad.gltf',JSON.stringify(model));
    save('roots.txt','set mesh.height 2\nset mesh.ground true\nset mesh.compress true\nquad.gltf\n');
    const fitted=run(true,{},undefined,bake('quad.gltf'));
    assert.deepEqual(fitted.collision.min.map(v=>Math.abs(v)<1e-6?0:v),[2,0,-0.5]);
    assert.deepEqual(fitted.collision.max,[6,2,0]);
    const glb=readFileSync(join(fitted.dir,'assets/quad.gltf'));
    const output=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)));
    assert.deepEqual(output.nodes.slice(0,3),model.nodes);
    assert.deepEqual(output.scenes[0].nodes,[3]);
    assert.deepEqual(output.nodes[3].children,[0]);
    for(const bad of ['2cm','0','-1','nan']) {
      save('roots.txt','set mesh.height '+bad+'\nquad.gltf\n');
      run(false);
    }
    save('roots.txt','set mesh.ground true\nquad.gltf\n');
    assert.deepEqual(run(true,{},undefined,bake('quad.gltf')).collision.max,[12,4,0]);
    // A spare vertex hundreds of units away must not affect the fit.
    model.nodes=[{mesh:0,translation:[0,-3,0]}];
    const raw=readFileSync(join(dir,'quad.bin'));
    raw.writeFloatLE(500,5*12+4);
    model.meshes[0].primitives[0].indices=model.accessors.length;
    model.accessors.push({bufferView:model.bufferViews.length,count:3,type:'SCALAR',componentType:5123});
    model.bufferViews.push({buffer:0,byteOffset:raw.length,byteLength:6});
    model.buffers[0].byteLength+=6;
    save('quad.bin',Buffer.concat([raw,Buffer.from([0,0,1,0,2,0])]));
    save('quad.gltf',JSON.stringify(model));
    save('roots.txt','set mesh.height 5\nset mesh.ground true\nquad.gltf\n');
    assert.deepEqual(run(true,{},undefined,bake('quad.gltf')).collision.max,[5,5,0]);
    model.nodes[0].scale=[1,0,1];
    save('quad.gltf',JSON.stringify(model));
    run(false);
    console.log('ok   static glTF scale, ground alignment and packed collision bounds');
  }
  copyFileSync(join(floor.dir,'collision.cwm'),join(dir,'floor.cwm'));
  save('roots.txt','collision.cwm = floor.cwm\n');
  const shipped=run(true);
  assert.deepEqual(readFileSync(join(shipped.dir,'assets/collision.cwm')),readFileSync(join(floor.dir,'collision.cwm')));
  const dump=join(dir,'physics.json');
  const sim=spawnSync('build/native/tests/unit/unit_physics',[],{encoding:'utf8',timeout:20000,
    env:{...process.env,CW_SIMULATE:'1',CW_FRAMES:'3',CW_WORKERS:'0',CW_DEBUG_DUMP:dump,
      CW_TEST_COLLISION:'1',CW_ASSETS:join(dir,'empty'),CW_PAK:join(shipped.dir,'game.cwpak'),SDL_VIDEODRIVER:'invalid',SDL_AUDIODRIVER:'invalid'}});
  assert.equal(sim.status,0,sim.stderr);
  assert.equal(JSON.parse(readFileSync(dump))['unit.failed'],0,sim.stderr);
  console.log('ok   static collision bake, packed LODs, reflected instances, runtime raycasts and unsupported poses');
  console.log('ok   packed models, vertex welding, seams, morphs, caching, UVs, texture budgets, colour space, notices and malformed IES');
} finally { rmSync(dir,{recursive:true,force:true}); }

// Exercise mixed packed layouts directly, including inputs cwpack would
// normally rebuild into tightly packed lists before the final GLB audit.
{
  const {meshReader}=await import('../tools/lib/mesh-audit.mjs');
  const positions=Buffer.from(new Float32Array([0,0,0,1,0,0,1,1,0,0,1,0]).buffer);
  const uv=Buffer.from([0,0,0,0,255,0,0,0,255,255,0,0,255,255,0,0]);
  const buffers=[positions,uv,Buffer.from([3]),Buffer.from([0,255]),Buffer.from([0,1,2,3])];
  let length=0;
  const bufferViews=buffers.map((b,i)=>{
    const view={buffer:0,byteOffset:length,byteLength:b.length,byteStride:i===1?4:undefined};
    length+=b.length;
    return view;
  });
  const accessors=[
    {bufferView:0,type:'VEC3',componentType:5126,count:4},
    {bufferView:1,type:'VEC2',componentType:5121,count:4,normalized:true,
      sparse:{count:1,indices:{bufferView:2,componentType:5121},values:{bufferView:3}}},
    {bufferView:4,type:'SCALAR',componentType:5121,count:4}
  ];
  const reader=()=>meshReader({bufferViews,accessors},Buffer.concat([Buffer.alloc(28),...buffers]));
  const measure=await reader(), sets=new Set(['TEXCOORD_1']);
  const p={attributes:{POSITION:0,TEXCOORD_1:1},indices:2,mode:6};
  assert.equal(measure(p,sets,4,4,2).collapsedUvTriangles,0);
  assert.equal(measure({...p,mode:5},sets,4,4,2).degenerateTriangles,0);
  // Signed normalized tangents, with a malformed third sign in one triangle.
  const signs=Buffer.from([127,0,0,127, 127,0,0,0, 127,0,0,-127, 127,0,0,-128]);
  buffers.push(signs);
  bufferViews.push({buffer:0,byteOffset:length,byteLength:signs.length});
  accessors.push({bufferView:5,type:'VEC4',componentType:5120,count:4,normalized:true});
  const signed=(await reader())({...p,attributes:{...p.attributes,TANGENT:3}},sets,4,4,2);
  assert.equal(signed.invalidTangents,1);
  assert.equal(signed.mixedTangentTriangles,2);
  assert.deepEqual(signed.first.mixedTangent.handedness,[1,0,-1]);
  delete accessors[1].sparse;
  assert.equal((await reader())(p,sets,4,4,2).collapsedUvTriangles,1);
  buffers[4][3]=4;
  const broken=await reader();
  assert.throws(()=>broken(p,sets,4,4,2),/missing vertex 4/);
  positions.writeFloatLE(NaN,0);
  const invalid=await reader();
  assert.throws(()=>invalid(p,sets,4,4,2),/Non-finite/);
  console.log('ok   normalized interleaved UVs, sparse overrides, fans, strips, bad indices and non-finite positions');
}
