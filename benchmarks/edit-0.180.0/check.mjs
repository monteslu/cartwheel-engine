// Verify the recorded inputs and observations, then recompute paired intervals.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pairedEdits} from '../../tools/lib/paired-trials.mjs';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
for(const run of ['paired','session','paired-clean','session-clean']) {
  const report=JSON.parse(read(run+'.json'));
  const session=run.startsWith('session');
  assert.equal(report.complete,true);
  assert.equal(report.sdk.commit,'74f438fdd7bdeb9af9f1c40fdff90baaf1bce276');
  assert.equal(report.driver,session?'session':'dev');
  assert.equal(report.rounds.length,30);
  for(const [i,round] of [report.warmup,...report.rounds].entries()) {
    const order=session?['cartwheel']:i && i%2===0?['godot','cartwheel']:['cartwheel','godot'];
    assert.deepEqual(round.map(r=>r.engine),order);
    for(const r of round) {
      const cw=r.engine==='cartwheel', op=cw?' = ':' := ';
      const source=read('../../tests/agent-repair/'+(cw?'cartwheel/src/main.c':'godot/main.gd'));
      const edit=source.replace('x'+op+'64','x'+op+(64+i));
      assert.equal(createHash('sha256').update(edit).digest('hex'),r.sourceHash);
      assert.deepEqual(r.observed,[1,68+i,599,0]);
      assert.ok(Number.isFinite(r.ms) && r.ms>0);
    }
  }
  if(!session) assert.deepEqual(pairedEdits(report.rounds),report.paired);
  for(const {engine,p50,p95} of report.summary) {
    const samples=report.rounds.flat().filter(r=>r.engine===engine).map(r=>r.ms).sort((a,b)=>a-b);
    assert.equal(samples.length,30);
    assert.equal(p50,samples[14]);
    assert.equal(p95,samples[28]);
  }
  console.log(JSON.stringify({run,medians:report.summary.map(r=>r.p50),firstTick:report.paired?.ratios.firstTick}));
}
