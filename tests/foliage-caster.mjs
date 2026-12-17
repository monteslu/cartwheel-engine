// Moving grass must cast the same shadow as a full redraw.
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
  const file=resolve('out/gate/fol-caster-'+host+'-'+gpu+'-'+name);
  const env={FOL_SCENE:'shadow',FOL_CAST:'1',FOL_SHROOT:'1',FOL_WIND:'0',FOL_FREQ:'1',...extra};
  execFileSync(process.execPath,['tools/run-cart.mjs','--host',host,'--gpu',gpu,'--app','foliage_field',
    '--frames','28','--shot',file+'.png','--state',file+'.json','--env',JSON.stringify(env)],{timeout:90000});
  const state=JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'],0);
  assert.equal(state['cw.three.missing'],0);
  const draws=state['cw.csm.total_rendered'];
  console.log(gpu,name,draws);
  return {draws,last:state['cw.csm.rendered'],image:Buffer.from(readImage(file+'.png').rgba)};
}
const wind={FOL_WIND:'0.35'};
const snap={FOL_SNAP:'1'};
const forced={...snap,CW_TEST_CSM_FORCE_REDRAW:'1'};
const moving=run('wind',wind);
const stale=run('stale',{...wind,CW_TEST_CSM_KEY_STALE:'1'});
assert.ok(!moving.image.equals(stale.image),'a frozen shadow must change the picture');
const stable=run('stable',{...wind,...snap});
const reference=run('full',{...wind,...forced});
assert.ok(stable.image.equals(reference.image),'wind shadows diverged from full redraw');
assert.ok(stable.draws>=50 && moving.draws>=50);
const bend={FOL_BEND:'1',FOL_MOVER:'1',FOL_RADIUS:'2',FOL_ARRIVE:'14'};
const arrival=run('arrival',{...bend,...snap});
const bent=run('bent',{...bend,...forced});
assert.ok(arrival.image.equals(bent.image),'bent shadows diverged from full redraw');
const calm=run('calm',snap);
assert.ok(arrival.draws>calm.draws && !arrival.image.equals(calm.image));
for(const sample of [calm,arrival,run('paused',{...wind,...snap,FOL_FREQ:'0'})]) {
  assert.equal(sample.last,0);
  assert.ok(sample.draws>0 && sample.draws<20,'still foliage should reuse its maps');
}
// Crossed leaf cards combine an alpha texture, instance deformation and the
// sun's shader extension. Smooth edges in the view still use a hard mask in depth.
for(const alpha of ['hard','smooth']) {
  const cards={...wind,...snap,FOL_SCENE:'cards',FOL_CSM:'2',FOL_ALPHA:alpha};
  const cast=run('cards-'+alpha,cards);
  const fresh=run('cards-full-'+alpha,{...cards,...forced});
  assert.ok(cast.draws>=50 && cast.image.equals(fresh.image),alpha+' leaf shadows diverged');
}
