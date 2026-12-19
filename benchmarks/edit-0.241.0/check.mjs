// Check recorded source edits and results without executing game code.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pairedEdits} from '../../tools/lib/paired-trials.mjs';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const source={
  cartwheel:read('../../tests/agent-repair/cartwheel/src/main.c'),
  three:read('../../tests/agent-three/regression.mjs'),
  godot:read('../../tests/agent-repair/godot/main.gd')
};
const quantile=(values,q)=>[...values].sort((a,b)=>a-b)[Math.ceil(q*values.length)-1];
for(const name of ['paired44','paired48','pairedThree','session']) {
  const report=JSON.parse(read(name+'.json'));
  const session=name==='session',three=name==='pairedThree',peer=three?'three':'godot';
  const engines=session?['cartwheel']:['cartwheel',peer];
  assert.equal(report.complete,true);
  assert.equal(report.failure,undefined);
  assert.equal(report.trackedChanges,false);
  assert.equal(report.revision,three?'422d95d4c8d4b38756aa43752340e1162d59d35f':'d253c7797827cc4db94f02f68482b09ffea6f5d6');
  assert.equal(report.sdk.version,'0.241.0');
  assert.equal(report.sdk.target,'linux-x64');
  assert.equal(report.sdk.commit,'c48b1790a0a5a989094ac3d8281a917e9b3b79a0');
  assert.equal(report.driver,session?'session':'dev');
  assert.equal(report.runs,60);
  assert.equal(report.rounds.length,60);
  assert.equal(report.timedCompilerCache,false);
  assert.equal(report.tcc,'tcc version 0.9.27 (x86_64 Linux)');
  if(three) assert.equal(report.three,'0.187.0');
  else if(!session) assert.equal(report.godot,name==='paired44'?'4.4.stable.official.4c311cbee':'4.8.stable.official.6b1d9928d');
  for(const [i,round] of [report.warmup,...report.rounds].entries()) {
    assert.deepEqual(round.map(r=>r.engine),i && !(i%2)?[...engines].reverse():engines);
    for(const r of round) {
      const prefix=r.engine==='cartwheel'?'x = ':three?'0x27ecd5,':'x := ';
      const edited=source[r.engine].replace(prefix+'64',prefix+(64+i));
      assert.equal(createHash('sha256').update(edited).digest('hex'),r.sourceHash);
      assert.deepEqual(r.observed,[1,68+i,599,0]);
      assert(Number.isFinite(r.ms) && r.ms>0);
      if(!session) assert(Number.isFinite(r.exitMs) && r.exitMs>=r.ms);
    }
  }
  assert.deepEqual(report.summary.map(r=>r.engine),engines);
  for(const summary of report.summary) {
    const rows=report.rounds.flat().filter(r=>r.engine===summary.engine);
    const times=rows.map(r=>r.ms);
    assert.equal(summary.p50,quantile(times,.5));
    assert.equal(summary.p95,quantile(times,.95));
    assert.equal(summary.max,Math.max(...times));
    if(!session) assert.equal(summary.exitP50,quantile(rows.map(r=>r.exitMs),.5));
  }
  if(!session) assert.deepEqual(report.paired,pairedEdits(report.rounds,peer));
  console.log(JSON.stringify({name,summary:report.summary,firstTick:report.paired?.ratios.firstTick}));
}
