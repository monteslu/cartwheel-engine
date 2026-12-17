// Run on a GPU lane with the original executable and its assets.
import { readFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { openRun, executable as nativeExecutable } from './lib/playtest.mjs';
import { compare, snapshots } from './state-trace.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const runner = fileURLToPath(new URL('./run-cart.mjs', import.meta.url));
const checkOnly=process.argv[2]==='--check';
const dirs=process.argv.slice(checkOnly?3:2);
if (!dirs.length) throw Error('Expected one or more trusted exploration directories');
for (const dir of dirs) {
  const { plan, success, failure, binary, executable } = read(resolve(dir, 'report.json'));
  if (!binary || !success || failure || !(plan.exe || executable)) throw Error('Expected a passing plan with a known executable');
  const cpu=openRun(resolve(dir,success.recording));
  const {app,env={},seed=1,commands}=cpu.plan;
  assert.equal(app,plan.app,'Search app changed');
  let last;
  for await (const row of snapshots(cpu.trace)) last=row;
  assert.equal(last.frame,success.frame,'Search frame changed');
  assert.equal(last.tick,success.tick,'Search tick changed');
  assert.deepEqual(last.state,success.state,'Search state changed');
  let exe=executable??plan.exe, expected=binary;
  if (cpu.report.mode==='module') {
    // A module digest covers the host, gameplay library and pack. Render
    // only the standalone executable whose CPU replay matched that search.
    assert(statSync(resolve(dir,'standalone/report.json'),{throwIfNoEntry:false})?.isFile(),
      'Run cw verify '+resolve(dir,success.recording)+' --out '+resolve(dir,'standalone')+' before rendering a module search');
    const native=openRun(resolve(dir,'standalone'));
    assert.equal(native.report.mode,undefined,'Expected a standalone recording');
    assert.equal(native.report.failure,undefined,'Standalone gameplay failure');
    assert.deepEqual(native.plan,cpu.plan,'Standalone plan changed');
    const result=await compare(cpu.trace,native.trace);
    assert(result.match && result.frames===success.frame,'Standalone gameplay diverged: '+JSON.stringify(result));
    exe=nativeExecutable(native.plan);
    expected=native.report.binary;
  }
  assert.equal(createHash('sha256').update(readFileSync(exe)).digest('hex'),expected,'Executable changed');
  assert.equal(cpu.report.binary,binary,'Recording binary changed');
  assert.equal(cpu.report.failure,undefined,'Expected a successful recording');
  assert.equal(cpu.plan.frames,success.frame);
  assert.deepEqual(read(resolve(dir,'replay.json')),cpu.plan.input,'Replay input changed');
  if (checkOnly) {
    console.log(JSON.stringify({dir,app,frames:success.frame,executable:exe,binary:expected}));
    continue;
  }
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
