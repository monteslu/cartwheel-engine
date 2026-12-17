// CPU controls for the Chromium startup benchmark.
import assert from 'node:assert/strict';
import {summarizeStartup} from '../tools/lib/startup.mjs';

function sample(loadFrames,played) {
  return {
    loadMs:10,downloads:[{ms:5,bytes:5000}],inputMs:played?11:undefined,
    samples:Array.from({length:6},(_,i)=>{
      const tick=Math.max(0,i+1-loadFrames);
      return {ms:15+i*5,stepMs:i===1?4:2,loading:[i,6,4],tick,value:tick?tick+(played && tick>=2?10:0):undefined};
    })
  };
}
const trial=(a,b)=>({neutral:sample(a,false),played:sample(b,true)});
const summary=(pairs,spread=false)=>summarizeStartup(pairs,6,1,5000,spread);
const steady=summary([trial(0,0),trial(0,0)]);
assert.equal(steady.median.responseMs,20);
assert.deepEqual(steady.timings[0].peakStep,{frame:2,ms:4,done:1,total:6,stage:'shaders'});
assert.equal(steady.median.afterInputMs,9);
assert.equal(steady.timings[0].responseTick,2);
const warm=summary([trial(1,3),trial(3,2)],true);
assert.deepEqual(warm.timings.map(t=>t.responseFrame),[5,4]);
assert.equal(warm.median.responseMs,32.5);
assert.equal(warm.median.firstFrameMs,15);
for(const [change,match] of [
  [r=>r.played.samples[2].value++,/Unstable/],
  [r=>r.neutral.samples[0].value=undefined,/numeric/],
  [r=>r.played.samples[0].ms=1,/timestamp/],
  [r=>r.played.samples[2].ms=1,/monotonic/],
  [r=>r.played.downloads[0].bytes--,/download/],
  [r=>r.neutral.samples[1].stepMs=20,/timing/],
  [r=>r.neutral.samples.pop(),/Incomplete/],
  [r=>r.played.inputMs=23,/timestamp/]
]) {
  const tampered=trial(0,0);
  change(tampered);
  assert.throws(()=>summary([trial(0,0),tampered]),match);
}
const idle=trial(0,0);
idle.played.samples=idle.neutral.samples;
assert.throws(()=>summary([idle,idle]),/No gameplay response/);
const early=trial(0,0);
early.played.inputMs=22;
assert.throws(()=>summarizeStartup([early,early],6,3,5000),/before the input/);
console.log('ok   startup frame and tick alignment, no response, unstable state, clock and byte controls');

// Exercise the same serialized function that runs before Chromium loads a cart.
const {installStartupProbe}=await import('../tools/lib/startup.mjs');
const install=Function('return ('+installStartupProbe.toString()+')')();
let now=0;
const failure=new Error('test');
const result=Promise.resolve(42);
class GL {
  shaderSource() {}
  attachShader() {}
  detachShader() {}
  getProgramParameter(p) { now+=p.delay; return true; }
  getShaderParameter() { now+=2; return true; }
  compileShader(ms) { assert.ok(this instanceof GL); now+=typeof ms==='number'?ms:1; return false; }
  linkProgram() { now+=5; throw failure; }
}
class Device {
  createRenderPipelineAsync() { now+=3; return result; }
}
const realm={WebGL2RenderingContext:GL,GPUDevice:Device,performance:{now:()=>now}};
install('gl',realm);
const gl=new GL(), probe=realm.__cwStartupCalls;
gl.compileShader(20);
probe.begin();
assert.equal(gl.compileShader(1),false);
gl.compileShader(2);
assert.throws(()=>gl.linkProgram(),err=>err===failure);
new Device().createRenderPipelineAsync();
const calls=probe.end();
assert.deepEqual(calls,[
  {method:'linkProgram',ms:5,count:1,maxMs:5},
  {method:'compileShader',ms:3,count:2,maxMs:2}
]);
probe.begin();
assert.deepEqual(probe.end(),[]);
const shader={}, program={delay:7};
const source='layout(std140) uniform waterFrame { vec4 wave; }; uniform highp sampler2D u_depth; uniform vec3 u_sun;';
gl.shaderSource(shader,source);
gl.attachShader(program,shader);
probe.begin();
gl.compileShader(shader);
gl.compileShader(shader);
assert.deepEqual(probe.end()[0].blocks,['waterFrame']);
probe.begin();
gl.getProgramParameter(program,0x8b82);
gl.detachShader(program,shader);
program.delay=1;
gl.getProgramParameter(program,0x8b86);
gl.getShaderParameter(shader,0x8b81);
const desc=[{chars:source.length,blocks:['waterFrame'],uniforms:['u_depth','u_sun']}];
assert.deepEqual(probe.end().map(c=>c.slowest),[{pname:0x8b82,shaders:desc},{pname:0x8b81,shaders:desc}]);
install('webgpu',realm);
realm.__cwStartupCalls.begin();
assert.equal(new Device().createRenderPipelineAsync(),result);
assert.deepEqual(realm.__cwStartupCalls.end(),[{method:'createRenderPipelineAsync',ms:3,count:1,maxMs:3}]);
const profiled=trial(0,0);
profiled.played.samples[1].calls=calls;
assert.deepEqual(summary([profiled,profiled]).timings[0].peakStep.calls,calls);
console.log('ok   browser call timing preserves results and errors, isolates frames and ranks the peak step');
