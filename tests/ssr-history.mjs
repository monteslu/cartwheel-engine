import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readImage } from '../tools/lib/png.mjs';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';

await enterGpuSandbox();
testEnv(process.env);
mkdirSync('out/gate', { recursive: true });
const gpu = process.argv.includes('--gpu') ? process.argv[process.argv.indexOf('--gpu') + 1] : 'gl';
const host = process.argv.includes('--cart') ? 'romdev' : 'native';
if (gpu === 'gl') process.env.AMD_DEBUG = [process.env.AMD_DEBUG,'nooptvariant'].filter(Boolean).join(',');
function run(name, extra={}, frame=25) {
  const file = resolve('out/gate/history-' + host + '-' + gpu + '-' + name);
  const env = { GI_AA:'0', GI_HISTORY:'0.8', GI_HIZ:'1', GI_CAMERA_DRIFT:'0.002', GI_FILTER_EDIT:'idle', GI_SSGI:'0', ...extra };
  execFileSync(process.execPath, ['tools/run-cart.mjs', '--host', host, '--gpu', gpu, '--app', 'gi_room',
    '--frames', String(frame), '--shot', file+'.png', '--state', file+'.json', '--env', JSON.stringify(env)], { timeout:90000 });
  const state = JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'], 0);
  assert.equal(state['cw.three.missing'], 0);
  return readImage(file+'.png');
}
// Measure temporal variation on the polished floor, excluding wall edges.
function variation(a,b) {
  let sum = 0;
  for (let y=Math.floor(a.h*0.61); y<a.h*0.925; y++)
    for (let x=Math.floor(a.w*0.19); x<a.w*0.81; x++)
      for (let i=(y*a.w+x)*4, end=i+3; i<end; i++) sum += Math.abs(a.rgba[i]-b.rgba[i]);
  return sum;
}
const off = { GI_HISTORY:'0' };
const ref = run('raw',off);
const before = variation(run('raw24',off,24),ref);
const after = variation(run('filtered24',{},24),run('filtered'));
console.log(host,gpu,'floor variation',before,'->',after);
assert.ok(after>0 && after<before*0.9,'history should stabilize reflections during a slow pan');
assert.equal(Buffer.compare(ref.rgba,run('resume',{GI_HISTORY_GAP:'1'}).rgba),0,'stale frame after gap');
const cut = { GI_HISTORY_CUT:'1' };
assert.equal(Buffer.compare(run('cut',cut).rgba,run('cut-raw',{...cut,...off}).rgba),0,'trail after cut');
const a = run('pair',{GI_SPLIT:'1'});
const b = run('turned',{GI_SPLIT:'2'});
const c = run('pair-raw',{GI_SPLIT:'1',...off});
function left(image) {
  return Buffer.concat(Array.from({length:image.h},(_,y)=>image.rgba.subarray(y*image.w*4,(y+0.5)*image.w*4)));
}
assert.ok(!left(a).equals(left(c)),'left history disabled');
assert.ok(left(a).equals(left(b)),'right camera leaked into left view');
assert.notEqual(Buffer.compare(a.rgba,b.rgba),0,'right camera unchanged');
