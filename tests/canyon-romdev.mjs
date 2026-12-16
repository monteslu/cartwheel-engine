// Render the native planner's replay using romdev's keyboard transition format.
// Run via node tests/canyon-playtest.mjs --romdev on a GPU test lane.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROMDEV_URL } from '../tools/lib/romdev-url.mjs';
import { snapshots } from '../tools/state-trace.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const fields = ['nearby','cleared','floating','touches','push','flow_bend','bend','fragment',
  'eye','underwater','terrain','tick','hash','depth','speed','laps'].map(key => 'canyon.' + key);

export async function checkReplays(root, out) {
  const cli = process.env.ROMDEV_CLI || resolve(root, '../romdev/packages/romdevtools/src/mcp/server.js');
  const cart = resolve(root, 'build/cart-wgpu/carts/river_canyon.wasc');
  console.log('River Canyon replay reports in ' + out);

  function compare(name, frames, input, selectors, assertions, negative = false) {
    const file = resolve(out, name + '-plan.json'), dir = resolve(out, name);
    const plan = { cart, frames, input, allowUnseeded: true, jobs: 1,
      trace: { fields: ['cw.tick', ...selectors], assertions } };
    writeFileSync(file, JSON.stringify(plan, null, 2) + '\n');
    const result = spawnSync(process.execPath, [cli, 'replay', 'compare', file, dir],
      { cwd: root, stdio: 'inherit', env: { ...process.env, ROMDEV_URL } });
    if (result.error) throw result.error;
    assert.equal(result.status, negative ? 1 : 0, name + ' replay exit');
    const summary = read(resolve(dir, 'summary.json'));
    assert.equal(summary.passed, !negative);
    assert.equal(summary.difference, null);
    if (negative) {
      for (const run of [summary, summary.gl, summary.webgpu]) {
        assert.equal(run.passed, false);
        const { frame, field, expected, actual } = run.failure;
        assert.deepEqual({ frame, field, expected, actual },
          { frame: 85, field: 'canyon.cleared', expected: 7, actual: 1 });
      }
    }
    return dir;
  }

  async function verify(name, frames, input, selected, assertions) {
    const script = typeof input === 'string' ? resolve(out, input) : resolve(out, name + '-input.json');
    if (Array.isArray(input)) writeFileSync(script, JSON.stringify(input));
    const trace = resolve(out, name + '-native.jsonl');
    const result = spawnSync(process.execPath, [resolve(root, 'tools/run-cart.mjs'), '--host', 'native',
      '--simulate', '--app', 'river_canyon', '--frames', String(frames), '--input', script],
      { cwd: root, stdio: 'inherit', env: { ...process.env, CW_WORKERS: '0',
        CW_STATE_TRACE: trace, CW_TRACE_FIELDS: selected.join(' ') } });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, name + ' native simulation');
    const dir = compare(name, frames, input, selected === fields ? ['canyon.*'] : selected, assertions);
    for (const gpu of ['gl', 'webgpu']) {
      const report = read(resolve(dir, gpu, 'report.json'));
      assert.equal(report.backend, gpu);
      assert.equal(report.passed, true);
      assert.ok(!report.cleanupError);
      const history = report.trace.history;
      assert.equal(history.length, frames + 1);
      assert.deepEqual(history[0].fields, {});
      const state = {};
      let count = 0;
      for await (const { frame, tick, state: native } of snapshots(trace)) {
        const row = history[frame];
        assert.equal(row.frame, frame);
        Object.assign(state, row.fields);
        assert.equal(state['cw.tick'], tick);
        for (const key of selected) {
          assert.ok(Object.hasOwn(native, key), 'missing native ' + key);
          assert.deepEqual(state[key], native[key], name + ' ' + gpu + ' tick ' + tick + ' ' + key);
        }
        count++;
      }
      assert.equal(count, frames);
    }
  }

  // A held dive from tick one distinguishes a deferred load from a neutral first update.
  await verify('first', 4, [{ frame: 1, keys: ['space'] }, { frame: 4, keys: [] }],
    ['canyon.depth'], [{ frame: 1, field: 'canyon.depth', atLeast: -1.15 },
      { frame: 3, field: 'canyon.depth', atLeast: -.70 }, { frame: 4, field: 'canyon.depth', atMost: -.73 }]);
  const cleared = (frame, equals) => ({ frame, field: 'canyon.cleared', equals });
  await verify('lap', 2100, 'replay.json', fields, [cleared(1, 0), cleared(85, 1), cleared(652, 3),
    cleared(1348, 7), { frame: 2100, field: 'canyon.laps', equals: 1 }]);
  compare('control', 85, read(resolve(out, 'replay.json')).filter(e => e.frame <= 85),
    ['canyon.cleared'], [cleared(85, 7)], true);
  console.log('River Canyon matched native simulation on GL and WebGPU and caught the bad assertion.');
}
