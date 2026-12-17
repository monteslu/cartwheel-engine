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

const redraws=['idle','intensity','slope','radius','normal'].map(edit=>
  shot(gpu,'cascades','edit-'+edit,{GI_FILTER_EDIT:edit}));
console.log(gpu,'cascade redraws after idle, intensity, slope, radius and normal bias',redraws);
assert.deepEqual(redraws,[0,0,0,3,3]);

// Translate a single plate along the sun ray. Compare each result with
// the same scene under a hard and a maximum-width filter.
for (const h of ['0.12','1.6']) {
  const plate=(name,radius,slope)=>shot(gpu,'cascades',h+'-'+name,{
    GI_BLOCKER_HEIGHT:h,GI_SUN_RADIUS:radius,GI_SUN_SLOPE:slope,GI_GRID:'0'
  });
  const hard=plate('hard','0','0'), wide=plate('wide','8','0');
  const small=plate('small','8','0.005'), large=plate('large','8','0.05');
  function distance(a,b) {
    let sum=0;
    for(let i=0;i<a.length;i++) sum+=Math.abs(a[i]-b[i]);
    return sum;
  }
  const span=distance(hard,wide);
  assert.ok(span>10000,'the fixed wide filter must visibly change the footprint');
  const narrow=distance(hard,small)/span, broad=distance(hard,large)/span;
  console.log(gpu,'plate height',h,{narrow,broad,span});
  if (h==='0.12') {
    assert.ok(broad<0.25 && narrow<0.15,'contact must stay sharp');
  } else {
    assert.ok(broad>0.45 && broad<1.15,'the lifted plate must soften');
    assert.ok(narrow<0.35 && broad>narrow*2,'a larger light must widen the penumbra');
  }
}
