// Run against the external glTF game configured by scripts/sdk-host-check.sh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const [install, work, target] = process.argv.slice(2);
const sdk = resolve(install), cwd = resolve(work);
function call(...args) {
  const r = spawnSync(process.execPath, [join(sdk, 'tools/cw.mjs'), ...args],
    { cwd, encoding: 'utf8', timeout: 90000 });
  assert.equal(r.status, 0, r.error?.message || r.stderr || r.stdout);
  const result = JSON.parse(r.stdout);
  assert.equal(result.ok, true);
  if (result.dir) assert.equal(dirname(result.dir), join(cwd, 'out/playtests'));
  return result;
}
const caps = call('capabilities');
assert.equal(caps.sdk.target, target);
assert.ok(caps.configured && caps.sdk.version && caps.sdk.commit);
assert.ok(!('new' in caps.commands) && !caps.plan.optional.includes('project'));
assert.equal(call('docs', 'cw_node_new').items[0].name, 'cw_node_new');
assert.ok(call('assets', 'game/roots.txt').totals.triangles > 0);
if (process.env.CW_HOST_CHECK_RUN !== '0') {
  const plan = { version: 1, app: 'hostcheck', frames: 30, input: [{ frame: 2, keys: ['f8'] }],
    assertions: [{ frame: 30, field: 'cw.tick', equals: 30 }] };
  writeFileSync(join(cwd, 'sdk-check.json'), JSON.stringify(plan));
  const run = call('test', 'sdk-check.json');
  assert.equal(run.last.tick, 30);
  call('replay', run.dir);
}
assert.ok(!existsSync(join(sdk, 'out')));
console.log('SDK command checks passed on', target);
