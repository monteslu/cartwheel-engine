// A material edit must refresh the silhouette even with frozen transforms.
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
const host=process.argv.includes("--cart")?"romdev":"native";
function run(name,extra={}) {
  const file=resolve('out/gate/shadow-mask-'+host+'-'+gpu+'-'+name);
  const env={GI_NO_CEILING:'1',GI_SSGI:'0',GI_SSR:'0',GI_AA:'0',GI_SUN_CASCADES:'3',
    GI_BLOCKER_HEIGHT:'1',GI_GRID:'0',GI_MASK:'1',GI_CASCADE_SNAP:'4',GI_FILTER_EDIT:'idle',...extra};
  execFileSync(process.execPath,['tools/run-cart.mjs','--host',host,'--gpu',gpu,'--app','gi_room',
    '--frames','16','--shot',file+'.png','--state',file+'.json','--env',JSON.stringify(env)],{timeout:90000});
  const state=JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'],0);
  assert.equal(state['cw.three.missing'],0);
  const atlas=env.GI_MASK_ATLAS!==undefined;
  const draws=state[atlas?'gi.atlas_draws':'cw.csm.total_rendered'];
  console.log(gpu,name,draws);
  return {draws,last:atlas?6-state['gi.atlas_kept']:state['cw.csm.rendered'],image:Buffer.from(readImage(file+'.png').rgba)};
}

for (const atlas of [false,true]) {
  const prefix=atlas?'lamp-':'sun-';
  const cached=atlas?{GI_MASK_ATLAS:'1'}:{};
  const forced=atlas?{GI_MASK_ATLAS:'0'}:{CW_TEST_CSM_FORCE_REDRAW:'1'};
  const idle=run(prefix+'idle',cached);
  const dithered=run(prefix+"fractional",{GI_MASK_DITHER:"1",...cached});
  assert.equal(dithered.last,0);
  assert.ok(idle.draws>0 && idle.last===0);
  // Only the second map's red channel changes. With white red texels
  // its shadow must match a fresh redraw exactly.
  const dual={GI_MASK_DITHER:'1',GI_MASK_SECOND:'1',...cached};
  const masked=run(prefix+'dual',dual);
  const white=run(prefix+'dual-white',{...dual,GI_FILTER_EDIT:'mask-red'});
  assert.ok(white.draws>masked.draws && white.last===0,prefix+'alpha map edit must refresh and settle');
  const redraw=run(prefix+'dual-full',{...dual,...forced,GI_FILTER_EDIT:'mask-red'});
  assert.ok(white.image.equals(redraw.image),prefix+'stale second map after cache refresh');
  // Different shaders can round the last 8-bit step differently.
  let changed=0;
  for(let i=0;i<white.image.length;i++) {
    if(Math.abs(masked.image[i]-dithered.image[i])>1) changed++;
    if(Math.abs(white.image[i]-dithered.image[i])>1) assert.fail(prefix+'white mask changed channel '+i);
  }
  assert.ok(changed>100,prefix+'second map must affect coverage');
  for (const edit of ['cutoff','uv','pixels','opacity','dither','dither-uv']) {
    const fractional=['opacity','dither','dither-uv'].includes(edit);
    const opts=fractional?{GI_MASK_DITHER:'1'}:{};
    const before=fractional?dithered:idle;
    const change={...opts,GI_FILTER_EDIT:edit.replace('dither-','')};
    const name=prefix+edit;
    const updated=run(name,{...change,...cached});
    const full=run(name+'-full',{...change,...forced});
    assert.ok(updated.draws>before.draws && updated.draws<full.draws,name+' must invalidate');
    assert.equal(updated.last,0,name+' must settle');
    assert.ok(!updated.image.equals(before.image),name+' must change coverage');
    assert.ok(updated.image.equals(full.image),name+' left stale shadow pixels');
  }
}
