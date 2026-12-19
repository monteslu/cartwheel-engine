import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureApp, gpu, host } from './lib/render-capture.mjs';
import { diffImages, readImage } from '../tools/lib/png.mjs';

const plan=JSON.parse(readFileSync('tests/playtests/meshlet-canyon.json'));
const readback=host==='native' && gpu==='webgpu';
const root=readback && mkdtempSync('out/gate/cull-');

// Read only sampled frames. Comparing kept counts isolates the effect
// of hierarchical depth from ordinary frustum and back-face rejection.
function capture(stop,mode,frames) {
  const env={...plan.env,PL_HIZ:String(mode),...(stop?{PL_STOP:String(stop)}:{})};
  if(!readback) {
    const image=captureApp('procedural_lod','meshlet',stop+'-'+mode,env,frames);
    return [{frame:frames,image,state:image.state}];
  }
  const dir=join(root,stop+'-'+mode),file=dir+'.json';
  writeFileSync(file,JSON.stringify({...plan,frames,env}));
  const result=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',file,
    '--culling','--gpu','webgpu','--at',stop?'12':'12,24,36,48,72,96','--out',dir],{encoding:'utf8'}));
  return [...result.samples,{frame:frames,path:'.'}].map(({frame,path})=>{
    const base=join(dir,path);
    const [color]=JSON.parse(readFileSync(join(base,'capture.json'))).images;
    assert.equal(color.frames,frame);
    return {frame,image:readImage(join(base,color.shot)),state:JSON.parse(readFileSync(join(base,'webgpu-color.json'))),
      stats:color.culling,trace:color.trace};
  });
}

for(const stop of [5,0]) {
  const frames=stop?24:readback?plan.frames:48;
  const before=capture(stop,0,frames),after=capture(stop,1,frames);
  assert.equal(before.length,after.length);
  let saved=0;
  for(const [i,on] of after.entries()) {
    const off=before[i],diff=diffImages(off.image,on.image);
    assert.equal(off.frame,on.frame);
    assert.equal(off.state['render.meshlets_hiz'],0);
    assert.ok(diff.comparable && diff.colorsA>10 && diff.any===0);
    if(gpu==='webgpu') {
      assert.ok(on.state['render.meshlets_hiz']>0);
      assert.ok(on.state['render.meshlets_hiz']<=on.state['render.meshlets_tested']);
    } else assert.equal(on.state['render.meshlets_hiz'],0);
    if(readback) {
      assert.equal(off.trace,on.trace);
      assert(off.stats.active && on.stats.active);
      assert.equal(off.stats.tested,on.stats.tested);
      assert.equal(on.stats.kept+on.stats.rejected,on.stats.tested);
      assert.equal(off.stats.depthTested,0);
      assert(on.stats.depthTested>0);
      assert(on.stats.kept<=off.stats.kept);
      saved+=off.stats.kept-on.stats.kept;
    }
    console.log(host,gpu,stop,on.frame,'changed pixels',diff.any,...(on.stats?['kept',off.stats.kept,on.stats.kept]:[]));
  }
  if(readback) {
    assert(saved>0,'Depth tests must reject additional triangles');
    const comparison=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','budget',join(root,stop+'-1'),
      '--against',join(root,stop+'-0'),'--culling'],{encoding:'utf8'}));
    assert.equal(comparison.culling.saved,saved);
    assert.deepEqual(comparison.culling.samples.map(s=>s.frame),after.map(s=>s.frame));
  }
}
