// Run on a GPU lane with the original executable and its assets.
import { readFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { openRun } from './lib/playtest.mjs';
import { compare } from './state-trace.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const runner = fileURLToPath(new URL('./run-cart.mjs', import.meta.url));
const dirs = process.argv.slice(2);
if (!dirs.length) throw Error('Expected one or more trusted exploration directories');
for (const dir of dirs) {
  const { plan, success, failure, binary, executable } = read(resolve(dir, 'report.json'));
  if (!binary || !success || failure || !(plan.exe || executable)) throw Error('Expected a passing plan with a known executable');
  const { app, exe = executable, env = {}, seed = 1, commands } = plan;
  assert.equal(createHash('sha256').update(readFileSync(exe)).digest('hex'), binary, 'Executable changed');
  const cpu=openRun(resolve(dir,success.recording));
  assert.equal(cpu.report.binary,binary,'Recording binary changed');
  assert.equal(cpu.report.failure,undefined,'Expected a successful recording');
  assert.equal(cpu.plan.frames,success.frame);
  assert.deepEqual(read(resolve(dir,'replay.json')),cpu.plan.input,'Replay input changed');
  const out = resolve(dir, 'rendered');
  mkdirSync(out);
  for (const gpu of ['gl', 'webgpu']) {
    const dump = resolve(out, gpu + '.json');
    const trace=resolve(out,gpu+'.jsonl');
    execFileSync(process.execPath, [runner, '--host', 'native', '--gpu', gpu, '--app', app, '--exe', exe,
      '--frames', String(success.frame), '--input', resolve(dir, 'replay.json'), '--env', JSON.stringify(env),
      ...(commands ? ['--start-cmds', commands] : []), '--state', dump, '--shot', resolve(out, gpu + '.png')],
    { stdio: 'inherit', env: { ...process.env, CW_WORKERS: '0', CW_SEED: String(seed),
        CW_SAVE_FILE:resolve(out,gpu+'.save'), CW_TRACE_EVENTS:'1',
        CW_STATE_TRACE:trace, CW_TRACE_FIELDS:cpu.plan.fields.join(' ') } });
    const result=await compare(cpu.trace,trace);
    writeFileSync(resolve(out,gpu+'.comparison.json'),JSON.stringify(result,null,2)+'\n');
    assert(result.match,app+' '+gpu+' gameplay diverged: '+JSON.stringify(result));
    assert.equal(result.frames,success.frame);
    const s = read(dump);
    assert.equal(s['cw.tick'], success.tick);
    assert.equal(s['cw.gpu.errors'], 0);
    assert.equal(s['cw.simulation'], 0);
    assert.ok(statSync(resolve(out, gpu + '.png')).size > 0);
    // Only Render3D registers the skipped-draw counter.
    if (Object.hasOwn(s, 'render.skipped')) assert.equal(s['render.skipped'], 0);
    for (const [key, value] of Object.entries(success.state))
      assert.deepEqual(s[key], value, app + ' ' + gpu + ' ' + key + ' frame ' + success.frame);
  }
}
