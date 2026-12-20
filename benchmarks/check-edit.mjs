// Check recorded source edits and results without executing game code.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pairedEdits} from '../tools/lib/paired-trials.mjs';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const source={
  cartwheel:read('../tests/agent-repair/cartwheel/src/main.c'),
  bevy:read('../tests/agent-bevy/regression.rs'),
  three:read('../tests/agent-three/regression.mjs'),
  godot:read('../tests/agent-repair/godot/main.gd')
};
const quantile=(values,q)=>[...values].sort((a,b)=>a-b)[Math.ceil(q*values.length)-1];
export function checkEdit(name,url,peer,sdk,commit,revision) {
  const report=JSON.parse(readFileSync(url,'utf8'));
  const session=name==='session',three=peer==='three';
  const engines=session?['cartwheel']:['cartwheel',peer];
  assert.equal(report.complete,true);
  assert.equal(report.failure,undefined);
  assert.equal(report.trackedChanges,false);
  assert.equal(report.revision,revision);
  if(sdk===null) {
    assert.equal(commit,null);
    assert.equal(report.sdk,undefined);
  } else {
    assert.equal(report.sdk.version,sdk);
    assert.equal(report.sdk.target,'linux-x64');
    assert.equal(report.sdk.commit,commit);
  }
  assert.equal(report.driver,session?'session':'dev');
  assert.equal(report.runs,60);
  assert.equal(report.rounds.length,60);
  assert.equal(report.timedCompilerCache,false);
  assert.equal(report.tcc,'tcc version 0.9.27 (x86_64 Linux)');
  if(peer==='bevy') assert.deepEqual(report.bevy,{
    version:'0.20.1',profile:'dev',incremental:true,
    cargo:'cargo 1.100.0 (3acc79c0c 2026-11-05)',rustc:'rustc 1.100.0 (0ef1bc386 2026-11-09)',
    lockHash:createHash('sha256').update(read('../tests/agent-bevy/Cargo.lock')).digest('hex')
  });
  else if(three) assert.equal(report.three,'0.187.0');
  else if(!session) assert.equal(report.godot,name==='paired44'?'4.4.stable.official.4c311cbee':'4.8.stable.official.6b1d9928d');
  for(const [i,round] of [report.warmup,...report.rounds].entries()) {
    assert.deepEqual(round.map(r=>r.engine),i && !(i%2)?[...engines].reverse():engines);
    for(const r of round) {
      const prefix=r.engine==='cartwheel'?'x = ':three?'0x27ecd5,':peer==='bevy'?'x: ':'x := ';
      const edited=source[r.engine].replace(prefix+'64',prefix+(64+i));
      assert.equal(createHash('sha256').update(edited).digest('hex'),r.sourceHash);
      assert.deepEqual(r.observed,[1,68+i,599,0]);
      assert(Number.isFinite(r.ms) && r.ms>0);
      if(r.engine==='cartwheel') assert(r.buildMs>0 && Number.isFinite(r.buildMs) && r.buildMs<=r.ms);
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
  const under100ms=report.rounds.flat().filter(r=>r.engine==='cartwheel' && r.ms<100).length;
  console.log(JSON.stringify({name,sdk,under100ms,summary:report.summary,firstTick:report.paired?.ratios.firstTick}));
}
