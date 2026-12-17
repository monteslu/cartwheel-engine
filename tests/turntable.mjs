// GPU test. Pass a new output directory under out/gate.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readImage } from '../tools/lib/png.mjs';

const dir=process.argv[2];
mkdirSync(dir);
for(const name of ['WaterBottle','CesiumMan','BoxTextured']) {
  const results=[];
  for(const gpu of ['gl','webgpu']) {
    const output=join(dir,name+'-'+gpu);
    const r=spawnSync(process.execPath,[process.argv[3]??'tools/cw.mjs','assets','samples/gltf_scene/project/roots.txt',
      '--gpu',gpu,'--turntable','models/'+name+'.glb','--out',output],{encoding:'utf8',timeout:180000});
    assert.equal(r.status,0,r.stderr+r.stdout);
    const result=JSON.parse(r.stdout).turntable;
    assert.deepEqual(result,JSON.parse(readFileSync(join(output,'assets.json'))).turntable);
    assert.equal(result.views.length,12);
    const sheet=readImage(join(output,result.preview));
    assert.equal(sheet.w,1440);
    assert.equal(sheet.h,1080);
    for(const [i,v] of result.views.entries()) {
      assert.equal(v.degrees,i*30);
      assert(v.visible>10000 && !v.clipped && v.calls>0 && v.triangles>0,JSON.stringify(v));
      assert(v.gpuMs===null || v.gpuMs>=0);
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
