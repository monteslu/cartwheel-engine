// Compare a fixed lighting setup with only the sun's filter or strength changed.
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
function shot(gpu,mode,name,extra={}) {
  const file=resolve('out/gate/filter-'+gpu+'-'+mode+'-'+name);
  const env={GI_NO_CEILING:'1',GI_SSGI:'0',GI_SSR:'0',GI_AA:'0',
    ...(mode==='cascades'?{GI_SUN_CASCADES:'3'}:{GI_SUN_FIT:'1'}),...extra};
  execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,'--app','gi_room',
    '--frames','10','--shot',file+'.png','--state',file+'.json','--env',JSON.stringify(env)],{timeout:90000,env:{...process.env,CW_WORKERS:'0'}});
  const state=JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'],0);
  assert.equal(state['cw.three.missing'],0);
  if (extra.GI_FILTER_EDIT) return state['cw.csm.rendered'];
  return readImage(file+'.png').rgba;
}
const gpu=process.argv.includes('--gpu')?process.argv[process.argv.indexOf('--gpu')+1]:'gl';
// Keep radeonsi from switching to an asynchronously optimized shader
// mid-capture. Different variants can round the same pixel differently.
if (gpu === 'gl') process.env.AMD_DEBUG = [process.env.AMD_DEBUG, 'nooptvariant'].filter(Boolean).join(',');
for(const mode of ['cascades','map']) {
  const original=shot(gpu,mode,'default');
  const explicit=shot(gpu,mode,'unit',{GI_SUN_RADIUS:'1',GI_SUN_INTENSITY:'1'});
  const wide=shot(gpu,mode,'wide',{GI_SUN_RADIUS:'4'});
  const half=shot(gpu,mode,'half',{GI_SUN_INTENSITY:'0.5'});
  const off=shot(gpu,mode,'off',{GI_SUN_INTENSITY:'0'});
  assert.deepEqual(original,explicit,'default and explicit unit filters must match');
  let filtered=0,brighter=0,between=0;
  for(let i=0;i<original.length;i+=4) {
    const light=a=>a[i]+a[i+1]+a[i+2];
    const a=light(original),b=light(half),c=light(off);
    if (Math.abs(a-light(wide))>12) filtered++;
    if (c-a>30) {
      brighter++;
      if (b>a && b<c) between++;
    }
  }
  console.log(gpu,mode,{filtered,brighter,between});
  assert.ok(filtered>50);
  assert.ok(brighter>100 && between>brighter*0.95);
}

const redraws=['idle','intensity','radius','normal'].map(edit=>
  shot(gpu,'cascades','edit-'+edit,{GI_FILTER_EDIT:edit}));
console.log(gpu,'cascade redraws after idle, intensity, radius and normal bias',redraws);
assert.deepEqual(redraws,[0,0,3,3]);
