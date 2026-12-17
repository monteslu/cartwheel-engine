// Full redraws are the reference for a slowly moving camera, a jump across
// grid cells and a caster moving independently of the camera.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync,readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readImage } from '../tools/lib/png.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';

await enterGpuSandbox();
testEnv(process.env);
mkdirSync('out/gate',{recursive:true});
const gpu=process.argv.includes('--gpu')?process.argv[process.argv.indexOf('--gpu')+1]:'gl';
if (gpu==='gl') process.env.AMD_DEBUG=[process.env.AMD_DEBUG,'nooptvariant'].filter(Boolean).join(',');
function run(name,extra={}) {
  const file=resolve('out/gate/stable-'+gpu+'-'+name);
  const env={GI_NO_CEILING:'1',GI_SSGI:'0',GI_SSR:'0',GI_AA:'0',GI_SUN_CASCADES:'3',
    GI_CASCADE_SNAP:'4', GI_FILTER_EDIT:'idle', GI_CAMERA_DRIFT:'0.00025',...extra};
  execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,'--app','gi_room',
    '--frames','32','--shot',file+'.png','--state',file+'.json','--env',JSON.stringify(env)],{timeout:90000});
  const state=JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'],0);
  assert.equal(state['cw.three.missing'],0);
  const draws=state['cw.csm.total_rendered'];
  console.log(gpu,name,draws);
  return {draws,image:readImage(file+'.png').rgba};
}
const base=run('stock',{GI_CASCADE_SNAP:'0'});
const slow=run('slow');
assert.ok(slow.draws>0 && slow.draws<base.draws/2, 'sub-texel motion must reuse most shadow maps');
let fast;

for (const [name,env] of [['slow',{}],['fast',{GI_CAMERA_DRIFT:'0.04'}],['depth',{GI_CAMERA_DRIFT:'0.04',GI_DEPTH_SNAP:'4'}],['caster',{GI_FILTER_EDIT:'caster'}],['distant',{GI_FILTER_EDIT:'distant'}]]) {
  const actual=name==='slow'?slow:run(name,env);
  const reference=run(name+'-full',{...env,CW_TEST_CSM_FORCE_REDRAW:'1'});
  assert.ok(reference.draws>=90,'forced redraw must render all three maps');
  assert.ok(Buffer.from(actual.image).equals(Buffer.from(reference.image)),name+' differs from a full redraw');
  if(name==='fast') {
    fast=actual.draws;
    assert.ok(fast>slow.draws,'the camera must cross cells');
  }
  if(name==='depth') assert.ok(actual.draws<fast,'depth stabilization must save redraws');
  if(name==='distant') assert.ok(actual.draws>slow.draws && actual.draws<reference.draws,'a distant caster should invalidate only some maps');
  if(name==='caster') assert.ok(actual.image.some((v,i)=>v!==slow.image[i]));
}
