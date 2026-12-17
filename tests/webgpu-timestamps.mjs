// Exercise the same conversion that feeds render and compute passes.
// No adapter required. One-sided spans bridge separate command encoders.
import assert from 'node:assert/strict';
import factory from '../deps/wasmcart-wgpu/src/wgpu/emdawnwebgpu-glue.mjs';

const memory=new WebAssembly.Memory({initial:1});
const {WebGPU,HEAPU32}=await factory({
  wcGlobals:{},noInitialRun:true,
  instantiateWasm(_,receive) {
    receive({exports:{memory,__wasm_call_ctors(){}}});
    return {};
  }
});
const querySet={};
WebGPU.Internals.jsObjects[7]=querySet;
const absent=0xffffffff;
assert.equal(WebGPU.makePassTimestampWrites(0),undefined);
for(const [begin,end,fields] of [
  [0,absent,{beginningOfPassWriteIndex:0}],
  [absent,1,{endOfPassWriteIndex:1}],
  [2,3,{beginningOfPassWriteIndex:2,endOfPassWriteIndex:3}]
]) {
  HEAPU32.set([0,7,begin,end],4);
  assert.deepEqual(WebGPU.makePassTimestampWrites(16),{querySet,...fields});
}
console.log('ok   WebGPU timestamps retain index zero and omit unused pass edges');
