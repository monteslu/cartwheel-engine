import { captureTimeout } from './lib/native-run-timeout.mjs';
// Replay the same flight with no margin between loading and activation.
// Give one run 120 ticks of lookahead. Only preparation timing may change.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdirSync} from 'node:fs';
import {enterGpuSandbox} from '../tools/lib/gpu-sandbox.mjs';
import {testEnv} from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
testEnv(process.env);
mkdirSync('out/gate',{recursive:true});
const gpu=process.argv.includes('--gpu')?process.argv[process.argv.indexOf('--gpu')+1]:'gl';
const host=process.argv.includes('--cart')?'romdev':'native';
function flight(ticks) {
  const state='out/gate/flight-'+host+'-'+gpu+'-'+ticks+'.json';
  execFileSync(process.execPath,['tools/run-cart.mjs','--host',host,'--gpu',gpu,'--app','open_world',
    '--frames','1200','--start-cmds','ow fly;ow radius 600;ow predict '+ticks,'--state',state],{timeout:captureTimeout(host,240000)});
  const s=JSON.parse(readFileSync(state));
  console.log(host,gpu,ticks,Object.fromEntries(Object.entries(s).filter(([k])=>k.startsWith('stream.'))));
  assert.equal(s['cw.gpu.errors'],0);
  return s;
}
const now=flight(0),ahead=flight(120);
for(const field of ['world.tick','stream.hash','stream.active','stream.rebases','origin.x','origin.z'])
  assert.equal(ahead[field],now[field],field);
assert.equal(now['stream.prefetched'],0);
assert.ok(ahead['stream.ready_hits']>0);
assert.ok(ahead['stream.stalls']<now['stream.stalls']);
assert.ok(ahead['stream.ahead']<=8);
assert.equal(ahead['stream.prefetched'],ahead['stream.hits']+ahead['stream.dropped']+ahead['stream.ahead']);
