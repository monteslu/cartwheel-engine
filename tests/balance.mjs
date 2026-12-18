// Native CPU only. Check matched seeds, both seats and replay artifacts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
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
// Both seeds finish. Only one collects a coin and sustains the next
// condition. Check that the denominator changes after a dropout.
{
  const study=read('tests/playtests/stages.json'), v=study.variants[0];
  const base=run(null,'balance','tests/playtests/stages.json','--traces','--jobs','2');
  const report=read(base.report), results=report.groups[0].results;
  assert.deepEqual(results.map(r=>r.stageFrames),[[1],[1,147,150]]);
  const {completion,stages}=base.variants[0];
  assert.equal(completion,1);
  assert.deepEqual(stages.map(s=>[s.entered,s.reached,s.dropped,s.reach,s.retention,s.medianFrames]),
    [[2,2,0,1,1,1],[2,1,1,0.5,0.5,146],[1,1,0,0.5,1,3]]);
  const {miss}=stages[1];
  assert.deepEqual(miss.observed,{score:0});
  assert.equal(miss.seed,2);
  assert.equal(run(null,'inspect',miss.recording,miss.frame).state.score,0);
  assert(run(null,'replay',miss.recording,'--decisions').comparison.match);
  assert.equal(run(null,'run',miss.plan).last.state.score,0);
  const compare=run(null,'balance','tests/playtests/stages.json','--against',base.report,'--strict');
  assert.deepEqual(compare.variants[0].stages.map(s=>s.lost),[[],[],[]]);
  const idle={...v,name:'wait',plan:{...v.plan,input:[]},stages:v.stages.map(({name,all,frames})=>({name,all,frames}))};
  save({...study,variants:[idle,v]});
  const pair=run(null,'balance',file,'--jobs','2').variants[1].stages;
  assert.deepEqual(pair[0].vsFirst,{gained:0,lost:0,both:2,medianFrameDelta:0});
  assert.deepEqual(pair[1].vsFirst,{gained:1,lost:0,both:0,medianFrameDelta:null});
  // Moving a threshold is allowed. Changing stage semantics is not.
  v.stages[2].minReach=0.75;
  save(study);
  const limited=run('BALANCE_REGRESSION','balance',file,'--against',base.report);
  assert.deepEqual(limited.violations.map(x=>x.stage),['keep']);
  delete v.stages[2].minReach;
  v.stages[2].frames=4;
  save(study);
  run('INCOMPATIBLE_BASELINE','balance',file,'--against',base.report);
  v.stages[2].frames=3;
  // Negative control for a seed swap with identical overall rates.
  [results[0].stageFrames,results[1].stageFrames]=[results[1].stageFrames,results[0].stageFrames];
  const swapped=join(out,'swapped.json');
  writeFileSync(swapped,JSON.stringify({...report,traces:undefined}));
  save(study);
  const drift=run('BALANCE_REGRESSION','balance',file,'--against',swapped);
  assert.deepEqual(drift.variants[0].stages[1].lost,[2]);
  assert.deepEqual(drift.variants[0].stages[1].gained,[3]);
  writeFileSync(base.report,JSON.stringify(report));
  run('ARTIFACT_CHANGED','balance',file,'--against',base.report);
  // A finish at 146 excludes the later pickup, while 147 includes it.
  v.finish={field:'cw.tick',atLeast:146};
  save(study);
  const cutoff=run('BALANCE_REGRESSION','balance',file,'--jobs','2').variants[0];
  assert.equal(cutoff.stages[1].reached,0);
  assert.equal(cutoff.stages[2].retention,null);
  assert.equal(cutoff.stages[2].medianFrames,null);
  v.finish.atLeast=147;
  save(study);
  const boundary=run('BALANCE_REGRESSION','balance',file).variants[0];
  assert.equal(boundary.stages[1].reached,1);
  assert.equal(boundary.stages[2].reached,0);
  const first=v.stages[0];
  for (const stages of [[],[first,first],[{...first,minReach:-1}],[{...first,frames:0}],
      [{...first,all:[]}],[{...first,minRetention:1.1}],[{...first,typo:1}]]) {
    save({...study,variants:[{...v,stages}]});
    run('INVALID_PLAN','balance',file);
  }
}
// Legal payments can trip a separate farming rule. Confirm the exact
// trips survive parallel seed runs and a standalone replay.
const rewardStudy={version:1,seeds:[3,7],variants:[{
  name:'landings',win:{field:'score',atLeast:90},
  plan:{version:1,app:'platformer3d',frames:300,input:read('tests/platformer3d-input.json').filter(e=>e.frame<=300),
    rewardLoops:read('tests/explore/reward-loop.json').rewardLoops,
    limits:[{field:'score',flows:{coins:10,gems:50}}],
    progress:[{field:'cw.tick',within:2,delta:1}],
    assertions:[{frame:1,through:300,field:'coins',equalsField:'gems',tolerance:100,maxMismatchFrames:2}]}
}]};
save(rewardStudy);
const profits=run('ASSERTION_FAILED','balance',file,'--jobs','2','--traces');
assert.equal(profits.failed,2);
const loopReplay=run('ASSERTION_FAILED','run',join(profits.dir,'failure.json'));
for (const trial of read(profits.report).groups[0].results) {
  assert.deepEqual(trial.failure,loopReplay.failure);
  assert.equal(trial.failure.op,'rewardLoop');
  assert.deepEqual(trial.failure.trips.map(t=>t.gain),[10,50]);
}
// Reject a stale host before starting any game process.
const stale=join(out,'stale');
writeFileSync(stale,'stale host',{mode:0o755});
save({...pickup,variants:pickup.variants.map(v=>({...v,plan:{...v.plan,exe:stale}}))});
run('UNSUPPORTED','balance',file);
save({app:'stale',exe:stale,goal:{field:'x',equals:1},actions:[{frames:1}]});
run('UNSUPPORTED','explore',file);
save(pickup);
const one=run(null,'balance',file);
const many=run(null,'balance',file,'--jobs','3','--against',one.report);
assert.equal(many.count,4);
assert.deepEqual(many.variants.map(v=>v.wins),[0,1]);
assert.deepEqual(many.variants[1].vsFirst,{gained:1,lost:0});
assert.deepEqual(read(many.report).groups,read(one.report).groups);
run('USAGE','balance',file,'--strict');
run('USAGE','test',file,'--traces');
run('INCOMPATIBLE_BASELINE','balance',file,'--strict','--against',one.report);
const archived=run(null,'balance',file,'--traces','--jobs','3');
assert.equal(archived.traces,'jsonl.gz');
const moved=join(out,'moved');
renameSync(archived.dir,moved);
const tick=spawnSync(process.execPath,['tools/state-trace.mjs',join(moved,'traces','0-2.jsonl.gz'),'--tick','4'],{encoding:'utf8'});
assert.equal(tick.status,0,tick.stderr);
assert.equal(JSON.parse(tick.stdout).frame,4);
const compareArchive=code=>run(code,'balance',file,'--strict','--against',join(moved,'balance.json'),'--jobs','2');
const unchanged=compareArchive(null);
assert(unchanged.variants.every(v=>!v.regression.first && !v.regression.changedTraces));
const receipt=read(join(moved,'balance.json'));
// Model a baseline with a paused tick followed by a short payout error.
// Recompute each receipt from its trace, keeping the final outcome intact.
assert.deepEqual(unchanged.variants[0].regression.byField,[]);
for(const [i,seed] of pickup.seeds.entries()) {
  const path=join(moved,'traces','0-'+seed+'.jsonl.gz');
  const rows=gunzipSync(readFileSync(path)).toString().trim().split('\n').map(s=>JSON.parse(s));
  rows[2].tick--;
  for(const f of i?[10,11,12,15]:[8,9]) rows[f-1].state.score++;
  const digest=createHash('sha256');
  for(const row of rows) digest.update(JSON.stringify([row.frame,row.tick,row.state])+'\n');
  receipt.groups[0].results[i].hash=digest.digest('hex');
  writeFileSync(path,gzipSync(rows.map(row=>JSON.stringify(row)).join('\n')+'\n'));
}
writeFileSync(join(moved,'balance.json'),JSON.stringify(receipt));
const {first,byField}=compareArchive('BALANCE_REGRESSION').variants[0].regression;
assert.equal(first.frame,3);
assert.deepEqual(first.tick,[2,3]);
assert.deepEqual(byField.map(r=>[r.field,r.affectedSeeds,r.changedFrames,r.episodes]),
  [['score',2,6,3],['cw.tick',2,2,2]]);
assert.equal(byField[0].longest.seed,3);
assert.equal(byField[0].longest.through,12);
assert.equal(byField[1].longest.seed,2);
for(const {field,longest} of byField) {
  const {failure}=run('ASSERTION_FAILED','run',longest.plan);
  assert.equal(failure.field,field);
  assert.equal(failure.frame,longest.from);
  assert.equal(failure.actual,longest.actual);
}
receipt.groups[1].results[0].won=true;
writeFileSync(join(moved,'balance.json'),JSON.stringify(receipt));
assert.equal(compareArchive('ARTIFACT_CHANGED').seed,2);
receipt.groups[1].results[0].won=false;
writeFileSync(join(moved,'balance.json'),JSON.stringify(receipt));
const trace=join(moved,'traces','1-2.jsonl.gz');
renameSync(trace,trace+'.original');
assert.equal(compareArchive('ARTIFACT_CHANGED').baseline,trace);
writeFileSync(trace,'invalid archive');
assert.equal(compareArchive('ARTIFACT_CHANGED').baseline,trace);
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
const tournament=read('tests/playtests/bots.json');
for (const v of tournament.variants)
  v.stages=[1,18,37].map(n=>({name:'stone '+n,all:[{field:'game.placed',atLeast:n}]}));
save(tournament);
const bots=run(null,'balance',file,'--jobs','2');
const seatResults=read(bots.report).groups;
for (const [i,stage] of bots.variants[1].stages.entries()) {
  const deltas=seatResults[1].results.map((r,j)=>r.stageFrames[i]-seatResults[0].results[j].stageFrames[i]).sort((a,b)=>a-b);
  assert.equal(stage.vsFirst.both,8);
  assert.equal(stage.vsFirst.medianFrameDelta,(deltas[3]+deltas[4])/2);
}
for(const v of bots.variants) {
  assert.equal(v.completion,1);
  assert(v.distinctTraces>1);
  assert(v.medianFinish<1800);
}
for(const group of read(bots.report).groups) for(const r of group.results) {
  assert.equal(r.state['game.placed'],37);
  assert.equal(r.won,group.win.equals===r.state['game.winner']);
}
// The slow CPU waits 18 ticks, moves up to nine offset steps and
// waits ten ticks between presses. Seed 9 takes all 109 frames.
const longest=read('tests/playtests/bots.json').variants[0].plan;
longest.env={HEX_BOARD_SEATS:'0,1',HEX_BOARD_SEED:'9'};
longest.seed=9;
longest.frames=820;
save(longest);
assert.equal(run(null,'run',file).last.state['game.placed'],25);
longest.progress[0].within=100;
save(longest);
const early=run('ASSERTION_FAILED','run',file);
assert.equal(early.failure.from,711);
assert.equal(early.failure.frame,811);
assert.equal(early.failure.actual,24);
assert.equal(early.last.state['game.placed'],25);
// A human seat deliberately supplies no moves while the clock keeps
// advancing. Require the same first missed deadline on the saved seed.
const idle=read('tests/playtests/bots.json');
idle.seeds=[1,2];
idle.variants.length=1;
idle.variants[0].plan.env.HEX_BOARD_SEATS='2,-1';
idle.variants[0].plan.fields.push('game.ticks');
save(idle);
const stalled=run('ASSERTION_FAILED','balance',file,'--jobs','2');
assert.equal(stalled.failed,2);
const stallReplay=run('ASSERTION_FAILED','run',join(stalled.dir,'failure.json'));
assert.deepEqual(stallReplay.failure,read(stalled.report).groups[0].results[0].failure);
assert.equal(stallReplay.failure.op,'progress');
assert.equal(stallReplay.failure.frame-stallReplay.failure.from,109);
assert.equal(stallReplay.failure.actual,1);
assert(stallReplay.last.state['game.ticks']>stallReplay.failure.frame);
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
