import { captureTimeout } from './native-run-timeout.mjs';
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
export function captureApp(app, prefix, name, env, frame=25, backend=host, commands=[]) {
  const file = resolve('out/gate/' + prefix + '-' + backend + '-' + gpu + '-' + name);
  execFileSync(process.execPath, ['tools/run-cart.mjs', '--host', backend, '--gpu', gpu, '--app', app,
    ...(backend === 'romdev' && gpu === 'gl' ? ['--dual-gl'] : []),
    ...(commands.length ? ["--start-cmds", commands.join(";")] : []),
    '--frames', String(frame), '--shot', file+'.png', '--state', file+'.json', '--env', JSON.stringify(env)], { timeout:captureTimeout(backend,90000) });
  const state = JSON.parse(readFileSync(file+'.json'));
  assert.equal(state['cw.gpu.errors'], 0);
  assert.equal(state['cw.three.missing'], 0);
  return { ...readImage(file+'.png'), state };
}
