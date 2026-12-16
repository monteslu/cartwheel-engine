import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROMDEV_URL } from '../../tools/lib/romdev-url.mjs';
import { snapshots } from '../../tools/state-trace.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
// Mirror the same keyboard input and host seed on native and both cart renderers.
export function replayChecks(root, out, app, { rendered = true, allowUnseeded = false } = {}) {
  const cli = process.env.ROMDEV_CLI || resolve(root, '../romdev/packages/romdevtools/src/mcp/server.js');
  const cart = resolve(root, 'build/cart-wgpu/carts', app + '.wasc');
  console.log(app + ' replay reports in ' + out);

  function compare(name, frames, input, selectors, assertions, { seed = 1, failure } = {}) {
    const file = resolve(out, name + '-plan.json'), dir = resolve(out, name);
    const plan = { cart, frames, input, allowUnseeded, seed, jobs: 1,
      trace: { fields: ['cw.tick', ...selectors], assertions } };
    writeFileSync(file, JSON.stringify(plan, null, 2) + '\n');
    const result = spawnSync(process.execPath, [cli, 'replay', 'compare', file, dir],
      { cwd: root, stdio: 'inherit', env: { ...process.env, ROMDEV_URL } });
    if (result.error) throw result.error;
    assert.equal(result.status, failure ? 1 : 0, name + ' replay exit');
    const summary = read(resolve(dir, 'summary.json'));
    assert.equal(summary.passed, !failure);
    assert.equal(summary.difference, null);
    if (failure) {
      for (const run of [summary, summary.gl, summary.webgpu]) {
        assert.equal(run.passed, false);
        const { frame, field, expected, actual } = run.failure;
        assert.deepEqual({ frame, field, expected, actual }, failure);
      }
    }
    return dir;
  }

  async function verify(name, frames, input, selected, assertions, { seed = 1, selectors = selected } = {}) {
    const script = typeof input === 'string' ? resolve(out, input) : resolve(out, name + '-input.json');
    if (Array.isArray(input)) writeFileSync(script, JSON.stringify(input));
    const trace = resolve(out, name + '-native.jsonl');
    const result = spawnSync(process.execPath, [resolve(root, 'tools/run-cart.mjs'), '--host', 'native',
      '--simulate', '--app', app, '--seed', String(seed), '--frames', String(frames), '--input', script],
      { cwd: root, stdio: 'inherit', env: { ...process.env, CW_WORKERS: '0',
        CW_STATE_TRACE: trace, CW_TRACE_FIELDS: selected.join(' ') } });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, name + ' native simulation');
    if (!rendered) return trace;
    const dir = compare(name, frames, input, selectors, assertions, { seed });
    for (const gpu of ['gl', 'webgpu']) {
      const report = read(resolve(dir, gpu, 'report.json'));
      assert.equal(report.backend, gpu);
      if (!allowUnseeded) assert.equal(report.seeded, true);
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
    return trace;
  }

  return { compare, verify };
}
