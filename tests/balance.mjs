// Native CPU only. Check matched seeds, both seats and replay artifacts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { snapshots } from '../tools/state-trace.mjs';

mkdirSync('out',{recursive:true});
const out=mkdtempSync(resolve('out/balance-'));
const read=f=>JSON.parse(readFileSync(f));
function run(expected,...args) {
  const r=spawnSync(process.execPath,['tools/cw.mjs',...args],{encoding:'utf8',timeout:30000});
  assert.equal(r.status,expected?1:0,r.stdout+r.stderr);
  const result=JSON.parse(r.stdout);
  assert.equal(result.code,expected||undefined,r.stdout);
  return result;
}
const pickup=read('tests/playtests/pickups.json');
const file=join(out,'study.json');
const save=s=>writeFileSync(file,JSON.stringify(s));
save(pickup);
const one=run(null,'balance',file);
const many=run(null,'balance',file,'--jobs','3','--against',one.report);
assert.equal(many.count,4);
assert.deepEqual(many.variants.map(v=>v.wins),[0,1]);
assert.deepEqual(many.variants[1].vsFirst,{gained:1,lost:0});
assert.deepEqual(read(many.report).groups,read(one.report).groups);
const prior=read(one.report);
prior.groups[1].results[0].won=true;
const baseline=join(out,'negative-control.json');
writeFileSync(baseline,JSON.stringify(prior));
const regression=run('BALANCE_REGRESSION','balance',file,'--against',baseline);
assert.deepEqual(regression.variants[1].regression.lost,[2]);
const replay=run(null,'run',regression.variants[1].replay);
const hash=createHash('sha256');
for await(const row of snapshots(join(replay.dir,'trace.jsonl')))
  hash.update(JSON.stringify([row.frame,row.tick,row.state])+'\n');
assert.equal(hash.digest('hex'),prior.groups[1].results[0].hash);
save({...pickup,seeds:[2,4]});
run('INCOMPATIBLE_BASELINE','balance',file,'--against',one.report);
save({...pickup,seeds:[2,2]});
run('INVALID_PLAN','balance',file);
const bots=run(null,'balance','tests/playtests/bots.json','--jobs','2');
for(const v of bots.variants) {
  assert.equal(v.completion,1);
  assert(v.distinctTraces>1);
  assert(v.medianFinish<1800);
}
for(const group of read(bots.report).groups) for(const r of group.results) {
  assert.equal(r.state['game.placed'],37);
  assert.equal(r.won,group.win.equals===r.state['game.winner']);
}
const short=read('tests/playtests/bots.json');
short.seeds=[1];
short.variants[0].plan.frames=10;
save(short);
const timeout=run('BALANCE_REGRESSION','balance',file);
assert.equal(timeout.variants[0].unfinished,1);
assert.equal(timeout.variants[0].medianFinish,null);
pickup.variants[1].plan.assertions[0].equals=0;
save(pickup);
const bad=run('ASSERTION_FAILED','balance',file);
assert.equal(bad.failed,2);
assert.equal(run('ASSERTION_FAILED','run',join(bad.dir,'failure.json')).failure.frame,160);
console.log('ok   paired balance sweeps, CPU seats, incomplete rounds, failing seeds and replay hashes');
