// Hardware-only smoke test. Requires native timer queries or timestamps.
// Use an impossible time budget so the result is independent of GPU speed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {enterGpuSandbox} from '../tools/lib/gpu-sandbox.mjs';
import {wgpuPin} from '../tools/lib/wgpu-pin.mjs';

await enterGpuSandbox();
const exe = resolve('build/native/samples/post_stack');
for (const gpu of ['gl', 'webgpu']) {
  const env = {...process.env, CW_GPU:gpu, CW_PLAYER_TIMING:'1', POST_DYNAMIC:'1',
    CW_FRAMES:'605', CW_ASSETS:exe+'.assets', SDL_AUDIODRIVER:'dummy',
    ...(gpu === 'webgpu' ? wgpuPin().env : {})};
  const run = spawnSync(exe, [], {env, encoding:'utf8', timeout:120000});
  const log = run.stdout + run.stderr;
  assert.equal(run.status, 0, log.slice(-1200));
  assert.doesNotMatch(log, /\[error\]/);
  const result = log.match(/dynamic: prediction ([\d.]+) scale ([\d.]+) size (\d+)x(\d+)/);
  assert.ok(result, log.slice(-1200));
  console.log(gpu, result[0]);
  assert.ok(Number(result[1]) > 0);
  assert.equal(Number(result[2]), 0.75);
}
