// Hierarchical reflection rays must hit the same samples as a full march.
// Mode 6 deliberately reduces the wrong depth. Mode 7 denies the second grid.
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
function run(name, extra) {
  const file = resolve('out/gate/hierarchy-' + host + '-' + gpu + '-' + name);
  const env = { GI_AA:'0', GI_SSR_QUALITY:'1', GI_SSGI:'0', ...extra };
  execFileSync(process.execPath, ['tools/run-cart.mjs', '--host', host, '--gpu', gpu, '--app', 'gi_room',
    '--frames', '24', '--shot', file+'.png', '--state', file+'.json', '--env', JSON.stringify(env)], { timeout:90000 });
  const state = JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'], 0);
  assert.equal(state['cw.three.missing'], 0);
  return Buffer.from(readImage(file+'.png').rgba);
}
for (const [name, env] of [['direct',{}], ['copy',{GI_SSGI:'1'}], ['ao',{GI_SSAO:'1'}], ['split',{GI_SPLIT:'2'}]]) {
  const ref = run(name+'-full', {...env, CW_TEST_SSR_NEAR:'0'});
  const active = {...env, GI_HIZ:'1'};
  assert.ok(ref.equals(run(name,active)),name+' differs from a full march');
  if (name === 'direct') {
    assert.ok(ref.equals(run('fallback',{...active,CW_TEST_SSR_NEAR:'7'})), 'missing coarse target changed SSR');
    assert.ok(!ref.equals(run('wrong-depth',{...active,CW_TEST_SSR_NEAR:'6'})), 'control did not affect reflections');
  }
  console.log(host,gpu,name,'matched full march');
}
