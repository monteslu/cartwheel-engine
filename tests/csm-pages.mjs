// Capture real shadow camera movement for the offline page cost model.
// Run through a GPU lane with node tests/csm-pages.mjs --gpu gl|webgpu.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';

await enterGpuSandbox();
testEnv(process.env);
mkdirSync('out/gate',{recursive:true});
const gpu=process.argv.includes('--gpu')?process.argv[process.argv.indexOf('--gpu')+1]:'gl';
for (const [app,name,env] of [
  ['gi_room','drift',{GI_CAMERA_DRIFT:'0.00025'}],
  ['gi_room','pan',{GI_CAMERA_DRIFT:'0.04'}],
  ['gi_room','moving',{GI_FILTER_EDIT:'distant'}],
  ['street_sun','street',{NS_CASCADE_SNAP:'4'}],
  ['street_sun','street-depth',{NS_CASCADE_SNAP:'4',NS_DEPTH_SNAP:'4'}],
  ['gi_room','pan-depth',{GI_CAMERA_DRIFT:'0.04',GI_DEPTH_SNAP:'4'}]
]) {
  const file=resolve('out/gate/pages-'+gpu+'-'+name+'.jsonl');
  execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,'--app',app,
    '--frames','64','--env',JSON.stringify({GI_NO_CEILING:'1',GI_SSGI:'0',GI_SSR:'0',GI_AA:'0',
      GI_SUN_CASCADES:'3',GI_CASCADE_SNAP:'4',GI_FILTER_EDIT:'idle',CW_CSM_PAGES:'1',...env})],
    {timeout:180000,env:{...process.env,CW_STATE_TRACE:file,CW_TRACE_FIELDS:'cw.csm.grid cw.csm.rendered cw.gpu.errors cw.three.missing'}});
}
