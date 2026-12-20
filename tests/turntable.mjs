// GPU test. Pass a new output directory under out/gate.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readImage } from '../tools/lib/png.mjs';

const dir=process.argv[2];
mkdirSync(dir);
const passing=join(dir,"passing.json");
writeFileSync(passing,JSON.stringify({previewResourceBytes:1073741824,previewCalls:500,previewTriangles:1000000,previewBlankViews:0,previewClippedViews:0}));
for(const name of ['WaterBottle','CesiumMan','BoxTextured']) {
  const results=[];
  for(const gpu of ['gl','webgpu']) {
    const output=join(dir,name+'-'+gpu);
    const r=spawnSync(process.execPath,[process.argv[3]??'tools/cw.mjs','assets','samples/gltf_scene/project/roots.txt',
      '--limits',passing,'--gpu',gpu,'--turntable','models/'+name+'.glb','--out',output],{encoding:'utf8',timeout:180000});
    assert.equal(r.status,0,r.stderr+r.stdout);
    const result=JSON.parse(r.stdout).turntable;
    assert.deepEqual(result,JSON.parse(readFileSync(join(output,'assets.json'))).turntable);
    assert.equal(result.views.length,12);
    assert(result.load.resourceBytes>0 && result.load.fileBytes>0);
    assert.equal(result.costs.previewResourceBytes,result.load.resourceBytes);
    assert(result.load.geometryBytes>0 && result.load.textureBytes>0);
    assert.equal(result.costs.previewTextureBytes,result.load.textureBytes);
    assert.equal(result.costs.previewGeometryBytes,result.load.geometryBytes);
    const {textures}=JSON.parse(readFileSync(join(output,'assets.json')));
    const modelTextures=textures.filter(t=>t.uses.some(u=>u.model===result.model));
    if(gpu==='webgpu') {
      const key=result.ktx2Target==='bc7'?'bc7Bytes':'rgbaBytes';
      assert.equal(result.load.textureBytes,modelTextures.reduce((n,t)=>n+t.webgpu[key],0));
    }
    assert.equal(result.load.resourceBytes,result.load.textureBytes+result.load.geometryBytes);
    assert(result.adapter);
    assert(result.ktx2Target);
    assert.equal(result.passes,9);
    assert.equal(result.warmupFrames,12);
    assert.equal(result.costs.previewCalls,Math.max(...result.views.map(v=>v.calls)));
    assert.equal(result.costs.previewTriangles,Math.max(...result.views.map(v=>v.triangles)));
    assert.equal(result.costs.previewBlankViews,0);
    assert.equal(result.costs.previewClippedViews,0);
    if(result.views.every(v=>v.samples.length>=3)) {
      assert.equal(result.costs.previewGpuMs,Math.max(...result.views.map(v=>v.gpuMs)));
    } else assert.equal(result.costs.previewGpuMs,null);
    const ids=new Set();
    const sheet=readImage(join(output,result.preview));
    assert.equal(sheet.w,1440);
    assert.equal(sheet.h,1080);
    for(const [i,v] of result.views.entries()) {
      assert.equal(v.degrees,i*30);
      assert(v.visible>10000 && !v.clipped && v.calls>0 && v.triangles>0,JSON.stringify(v));
      assert(v.gpuMs===null || v.gpuMs>=0);
      for(const {renderFrame} of v.samples) {
        assert(renderFrame>12 && renderFrame<=120 && (renderFrame-1)%12===i);
        assert(!ids.has(renderFrame));
        ids.add(renderFrame);
      }
      const sorted=v.samples.map(s=>s.gpuMs).sort((a,b)=>a-b);
      const n=sorted.length;
      assert.equal(v.gpuMs,n?(sorted[Math.floor(n/2)]+sorted[Math.floor((n-1)/2)])/2:null);
      const shot=readImage(join(output,v.file));
      assert.equal(shot.w,1080);
      assert.equal(shot.h,1080);
    }
    assert.equal(new Set(result.views.map(v=>v.renderFrame)).size,12);
    assert.equal(result.timedViews,result.views.filter(v=>v.gpuMs!==null).length);
    if(result.timerSupported) assert(result.timedViews>0 && Number.isFinite(result.medianGpuMs));
    else assert(result.timedViews===0 && result.medianGpuMs===null);
    if(process.env.CW_WGPU_TIMESTAMPS==='0' && gpu==='webgpu') assert.equal(result.timerSupported,false);
    console.log(name,gpu,result.timedViews,'timed views, median GPU ms',result.medianGpuMs);
    results.push(result.views);
  }
  for(const [i,a] of results[0].entries()) {
    const b=results[1][i];
    assert.equal(a.triangles,b.triangles);
    assert(Math.abs(a.visible-b.visible)/a.visible<0.03,JSON.stringify({a,b}));
  }
}

for(const gpu of ['gl','webgpu']) {
  const output=join(dir,'limit-'+gpu),limits=join(dir,'limits-'+gpu+'.json');
  writeFileSync(limits,JSON.stringify({previewResourceBytes:1,previewGeometryBytes:1,previewTextureBytes:1,previewCalls:0,previewGpuMs:100.5,previewBlankViews:0,previewClippedViews:0}));
  const r=spawnSync(process.execPath,[process.argv[3]??'tools/cw.mjs','assets','samples/gltf_scene/project/roots.txt',
    '--gpu',gpu,'--turntable','models/BoxTextured.glb','--limits',limits,'--out',output],{
    env:{...process.env,...(gpu==='webgpu'?{CW_WGPU_TIMESTAMPS:'0'}:{})},encoding:'utf8',timeout:180000});
  assert.equal(r.status,1,r.stdout+r.stderr);
  const result=JSON.parse(r.stdout);
  assert.equal(result.code,'ASSET_BUDGET',r.stdout);
  assert.deepEqual(result.violations,JSON.parse(readFileSync(join(output,'assets.json'))).violations);
  const [memory,texture,geometry,calls,time]=result.violations;
  assert.equal(texture.field,'previewTextureBytes');
  assert.equal(geometry.field,'previewGeometryBytes');
  assert.equal(texture.actual,result.turntable.load.textureBytes);
  assert.equal(geometry.actual,result.turntable.load.geometryBytes);
  assert.equal(memory.field,'previewResourceBytes');
  assert.equal(memory.actual,result.turntable.load.resourceBytes);
  assert.equal(calls.field,'previewCalls');
  assert(calls.actual>0 && calls.views.length>0);
  if(gpu==='webgpu') {
    assert.equal(time.reason,'timerUnavailable');
    assert.equal(time.actual,null);
    assert.equal(time.views.length,12);
  }
  console.log('ok  ',gpu,'preview limits',result.violations.map(v=>v.field));
}
