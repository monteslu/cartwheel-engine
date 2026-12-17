// A plate lifted slightly above an otherwise flat, unshadowed surface.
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
const host=process.argv.includes('--cart')?'romdev':'native';
function capture(name,extra={}) {
  const file=resolve('out/gate/contact-'+host+'-'+gpu+'-'+name);
  const env={GI_NO_CEILING:'1',GI_SSGI:'0',GI_SSR:'0',GI_AA:'0',
    GI_BLOCKER_HEIGHT:'0.12',GI_SUN_INTENSITY:'0',GI_GRID:'0',...extra};
  execFileSync(process.execPath,['tools/run-cart.mjs','--host',host,'--gpu',gpu,'--app','gi_room',
    '--frames','10','--shot',file+'.png','--state',file+'.json','--env',JSON.stringify(env)],{timeout:90000,env:{...process.env,CW_WORKERS:'0'}});
  const state=JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'],0);
  assert.equal(state['cw.three.missing'],0);
  return readImage(file+'.png');
}
const gpu=process.argv.includes('--gpu')?process.argv[process.argv.indexOf('--gpu')+1]:'gl';
// Keep radeonsi from switching to an asynchronously optimized shader
// mid-capture. Different variants can round the same pixel differently.
if (gpu === 'gl') process.env.AMD_DEBUG = [process.env.AMD_DEBUG, 'nooptvariant'].filter(Boolean).join(',');

function difference(a,b,x0=0,x1=a.w) {
  let dark=0,bright=0,top=a.h,left=a.w,right=0,bottom=0;
  for(let y=0;y<a.h;y++) for(let x=x0;x<x1;x++){
    const i=(y*a.w+x)*4;
    const diff=a.rgba[i]-b.rgba[i];
    if(diff>3) { dark++;top=Math.min(y,top);bottom=Math.max(y,bottom);left=Math.min(x,left);right=Math.max(x,right); }
    if(diff < -3) bright++;
  }
  return {dark,bright,top,bottom,left,right};
}
const original=capture('off',{}), near=capture('near',{GI_CONTACT:'0.5'}),short=capture('short',{GI_CONTACT:'0.02'});
const hit=difference(original,near);
console.log(host,gpu,original.w,original.h,hit,difference(original,short));
assert.ok(hit.dark>original.w*original.h*0.0001 && hit.bright===0,'shadow beneath the plate');
assert.ok(hit.top>original.h*0.55 && hit.bottom<original.h*0.76 && hit.left>original.w*0.34 && hit.right<original.w*0.66,'no darkening on the empty floor or sky');
assert.equal(difference(original,short).dark,0,'a ray shorter than the gap must miss');
const wrong=capture('wrong',{GI_CONTACT:'0.5',GI_CONTACT_PATH:'../Floor'});
assert.equal(difference(original,wrong).dark,0,'a mesh is not a light');
const lifted=capture('lifted',{GI_BLOCKER_HEIGHT:'1.6'}), far=capture('far',{GI_BLOCKER_HEIGHT:'1.6',GI_CONTACT:'0.5'});
assert.equal(difference(lifted,far).dark,0,'a remote caster cannot shadow the floor');
const pair=capture('two',{GI_CONTACT:'0.5',GI_SPLIT:'1'}), turned=capture('turn',{GI_CONTACT:'0.5',GI_SPLIT:'2'});
const l=difference(pair,turned,0,pair.w/2),r=difference(pair,turned,pair.w/2);
console.log(host,gpu,'left',l,'right',r);
assert.equal(l.dark+l.bright,0,'changing the second view must leave the first unchanged');
assert.ok(r.dark+r.bright>100,'control camera must move');
const splitOff=capture('two-off',{GI_SPLIT:'1'});
for(const x of [0,pair.w/2]) assert.ok(difference(splitOff,pair,x,x+pair.w/2).dark>10,'each view has its own shadow');
