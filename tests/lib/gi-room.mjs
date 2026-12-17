import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readImage } from '../../tools/lib/png.mjs';
import { enterGpuSandbox } from '../../tools/lib/gpu-sandbox.mjs';
import { testEnv } from '../../tools/lib/wgpu-pin.mjs';

await enterGpuSandbox();
testEnv(process.env);
mkdirSync('out/gate', { recursive: true });
export const gpu = process.argv.includes('--gpu') ? process.argv[process.argv.indexOf('--gpu') + 1] : 'gl';
export const host = process.argv.includes('--cart') ? 'romdev' : 'native';
if (gpu === 'gl') process.env.AMD_DEBUG = [process.env.AMD_DEBUG,'nooptvariant'].filter(Boolean).join(',');
export function capture(prefix, name, env, frame=25) {
  const file = resolve('out/gate/' + prefix + '-' + host + '-' + gpu + '-' + name);
  execFileSync(process.execPath, ['tools/run-cart.mjs', '--host', host, '--gpu', gpu, '--app', 'gi_room',
    '--frames', String(frame), '--shot', file+'.png', '--state', file+'.json', '--env', JSON.stringify(env)], { timeout:90000 });
  const state = JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'], 0);
  assert.equal(state['cw.three.missing'], 0);
  return { ...readImage(file+'.png'), state };
}
