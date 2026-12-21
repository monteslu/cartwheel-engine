// Hardware-only smoke test. Requires native timer queries or timestamps.
// Use an impossible time budget so the result is independent of GPU speed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {enterGpuSandbox} from '../tools/lib/gpu-sandbox.mjs';
import {wgpuPin} from '../tools/lib/wgpu-pin.mjs';

await enterGpuSandbox();
mkdirSync('out/gate',{recursive:true});
const exe = resolve('build/native/samples/post_stack');
for (const gpu of ['gl', 'webgpu']) {
  const trace=resolve('out/gate/dynamic-'+gpu+'.json');
  const env = {...process.env, CW_GPU:gpu, CW_PLAYER_TIMING:'1', POST_DYNAMIC:'1',
    CW_PROFILE_TRACE:trace, CW_PROFILE_TRACE_FRAMES:'605', CW_FRAMES:'605', CW_ASSETS:exe+'.assets', SDL_AUDIODRIVER:'dummy',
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
  function inspect(selector) {
    const r=spawnSync(process.execPath,['tools/cw.mjs','timing',trace,String(selector)],{encoding:'utf8'});
    assert.equal(r.status,0,r.stdout+r.stderr);
    return JSON.parse(r.stdout).resolution;
  }
  const summary=inspect('stalls');
  assert(summary && summary.predictions>0 && summary.changes>=1);
  assert.equal(summary.omitted,0);
  if(gpu==='gl') {
    // With the old one-total-per-readback policy the second step took
    // 481 frames. Allow for late or incomplete hardware queries.
    assert(summary.observations>=300);
    assert(summary.steps.at(-1).frame<180);
  }
  assert.equal(summary.steps.at(-1).nextScale,0.75);
  for(const {frame, ...step} of summary.steps) {
    assert.equal(step.action,'lower');
    assert.equal(step.over,12);
    assert.deepEqual(inspect(frame),step);
  }
  assert.equal(inspect(summary.worst.frame).errorMs,summary.worst.errorMs);
  console.log(gpu,summary.observations,'samples',summary.steps.map(s=>[s.frame,s.nextScale]),summary.p95AbsoluteErrorMs,'ms p95 error');
}
