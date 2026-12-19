// Exercise the real C edit runner with deliberate failures from a stub
// peer process. No timings produced by this test are benchmark evidence.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.platform!=='linux') process.exit(0);
const dir=mkdtempSync(join(tmpdir(),'edit-controls-'));
try {
  const stub=join(dir,'stub');
  writeFileSync(stub,`#!/bin/sh
if [ "$1" = "--version" ]; then echo "test control"; exit 0; fi
case "$FAULT" in
  exit-after-tick) echo 'TRACE [1,68,599,0]'; exit 7;;
  wrong-tick) echo 'TRACE [1,65,599,0]';;
  invalid-response) echo 'TRACE [';;
  engine-error) echo 'TRACE [1,68,599,0]'; echo 'ERROR: shutdown' >&2;;
esac
`,{mode:0o755});
  for (const reason of ['exit-after-tick','wrong-tick','invalid-response','engine-error']) {
    const out=join(dir,reason);
    const r=spawnSync(process.execPath,['tools/agent-edit.mjs',out,'2','--dev'],
      {env:{...process.env,GODOT_BIN:stub,FAULT:reason},encoding:'utf8',timeout:600000});
    assert.equal(r.status,1,r.stderr);
    const {failure,complete,summary,paired}=JSON.parse(readFileSync(join(out,'report.json')));
    assert.equal(complete,false);
    assert.equal(summary,undefined);
    assert.equal(paired,undefined);
    assert.equal(failure.engine,'godot');
    assert.equal(failure.round,0);
    assert.equal(failure.reason,reason);
    assert.ok(readFileSync(join(out,failure.log)).length);
    if (reason==='exit-after-tick') {
      assert.equal(failure.code,7);
      assert.deepEqual(failure.observed,failure.expected);
      assert.ok(failure.ms>0 && failure.exitMs>=failure.ms);
    }
  }
  for (const flag of ['--three','--session']) {
    const r=spawnSync(process.execPath,['tools/agent-edit.mjs',join(dir,'conflict'),'2','--bevy',flag],{encoding:'utf8'});
    assert.equal(r.status,1);
    assert.match(r.stderr,/Usage:/);
  }
  // A stale Cargo artifact can return a valid warmup trace after the first edit.
  // The paired run must fail even though both processes exit successfully.
  writeFileSync(join(dir,'rustc'),'#!/bin/sh\necho rustc-control\n',{mode:0o755});
  writeFileSync(join(dir,'cargo'),`#!/bin/sh
if [ "$1" = "--version" ]; then echo cargo-control; exit 0; fi
test "$1 $2 $3 $4 $5" = "run --quiet --locked --offline --" || exit 2
test -f "$6" && test -f Cargo.lock && test -f src/game.rs || exit 3
test "$CARGO_TARGET_DIR" = "$PWD/target" && test "$CARGO_INCREMENTAL" = 1 || exit 4
grep -E 'x: 6[45],' src/game.rs >&2 || exit 5
echo 'TRACE [1,68,599,0]'
`,{mode:0o755});
  const out=join(dir,'stale');
  const stale=spawnSync(process.execPath,['tools/agent-edit.mjs',out,'2','--bevy','--dev'],
    {env:{...process.env,PATH:dir+':'+process.env.PATH},encoding:'utf8',timeout:600000});
  assert.equal(stale.status,1,stale.stderr);
  const report=JSON.parse(readFileSync(join(out,'report.json')));
  assert.equal(report.complete,false);
  assert.equal(report.paired,undefined);
  assert.equal(report.failure.engine,'bevy');
  assert.equal(report.failure.round,1);
  assert.equal(report.failure.reason,'wrong-tick');
  assert.deepEqual(report.failure.expected,[1,69,599,0]);
  assert.match(readFileSync(join(out,report.failure.log),'utf8'),/x: 65,/);
  console.log('ok   edit runner separates incorrect ticks, invalid output, engine errors and failed exits');
} finally { rmSync(dir,{recursive:true,force:true}); }
