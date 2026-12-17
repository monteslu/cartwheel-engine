import assert from 'node:assert/strict';
import { captureApp, gpu, host } from './lib/render-capture.mjs';
import { diffImages } from '../tools/lib/png.mjs';

for (const stop of [5, 0]) {
  const capture = mode => captureApp('procedural_lod', 'meshlet', stop+'-'+mode, {
    PL_CHUNKS:'0', PL_MESHLETS:'1', PL_HIZ:String(mode), ...(stop ? {PL_STOP:String(stop)} : {}),
  }, stop ? 24 : 48);
  const off = capture(0), on = capture(1);
  const diff = diffImages(off,on);
  const fields = ['render.meshlets_hiz','render.meshlets_tested','cw.occlusion.applied','render.triangle_cull_draws'];
  console.log(host,gpu,stop,diff,fields.map(k=>[k,off.state[k],on.state[k]]));
  assert.equal(off.state['render.meshlets_hiz'],0);
  assert.ok(diff.comparable && diff.colorsA>10 && diff.any===0);
  if (gpu === 'webgpu') {
    assert.ok(on.state['render.meshlets_hiz']>0);
    assert.ok(on.state['render.meshlets_hiz']<=on.state['render.meshlets_tested']);
  } else assert.equal(on.state['render.meshlets_hiz'],0);
}
