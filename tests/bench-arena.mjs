// Exercise the exact SDK module set. Bad rules and a wider interest radius
// must fail even when the wire format and delivery counts are consistent.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const dir=mkdtempSync(join(tmpdir(),'cw-race-'));
function install(name,edit=s=>s){
  const file=name+'.mjs';
  writeFileSync(join(dir,file),edit(readFileSync('tools/'+file,'utf8')));
}
function run(...args){
  const result=spawnSync(process.execPath,['bench-arena.mjs','32','16',...args],
    {cwd:dir,encoding:'utf8',timeout:20000});
  if(result.error) throw result.error;
  return result;
}
try {
  for(const name of ['bench-arena','cwrelay','spatial-world','world-authority','matchmaker','arena-rules'])
    install(name);
  const check=run();
  assert.equal(check.status,0,check.stderr);
  const r=JSON.parse(check.stdout);
  assert(r.ok && r.players===32 && r.rounds===16);
  assert.equal(r.checks,32*32*16);
  assert.equal(r.ackMs.samples,32*16);
  for(const metric of [r.ackMs,r.ruleStepMs,r.moveMs,r.syncMs]) {
    assert(metric.p95<=metric.p99 && metric.p99<=metric.max);
    if(metric.samples<100) assert.equal(metric.p99,metric.max);
  }
  assert.equal(r.inputBytes,32*16*12);
  assert.equal(r.moveMs.samples,16);
  assert.equal(r.syncMs.samples,16);
  assert.equal(r.forwarded,r.snapshots+r.departures+r.deltas);
  assert(r.awards && r.snapshots && r.departures && r.deltas && r.payloadBytes);
  assert(r.ruleStepMs.samples>=32 && r.relayCpuMs>0 && r.clientCpuMs>0);
  assert.deepEqual(r.violations,[]);
  const over=run('--max-move-ms','1e-9','--max-rule-ms','1e-9','--max-relay-mib','1');
  assert.equal(over.status,1,over.stderr);
  const missed=JSON.parse(over.stdout);
  assert.equal(missed.ok,false);
  assert.equal(missed.checks,r.checks);
  assert.deepEqual(missed.violations,[
    {key:'moveMs.p95',value:missed.moveMs.p95,limit:1e-9},
    {key:'ruleStepMs.p95',value:missed.ruleStepMs.p95,limit:1e-9},
    {key:'relayRssMiB',value:missed.relayRssBytes/2**20,limit:1}
  ]);
  const invalid=run('--max-move-ms','Infinity');
  assert.equal(invalid.status,1);
  assert.match(invalid.stderr,/positive limit for --max-move-ms/);
  install('arena-rules',s=>s.replace('winner.data[0] + 1','winner.data[0] + 2'));
  const inflated=run();
  assert.equal(inflated.status,1);
  assert.match(inflated.stderr,/Incorrect view at move 2,/);
  install('arena-rules');
  install('spatial-world',s=>s.replaceAll('cx - 1','cx - 2').replaceAll('cx + 1','cx + 2')
    .replaceAll('Math.abs(x-otherX) <= 1','Math.abs(x-otherX) <= 2'));
  const stale=run();
  assert.equal(stale.status,1);
  assert.match(stale.stderr,/Incorrect view at move 1,/);
  install('spatial-world',s=>s.replace('  return packet;', '  packet[9]^=1; return packet;'));
  const corrupt=run();
  assert.equal(corrupt.status,1);
  assert.match(corrupt.stderr,/Incorrect view at move 2,/);
  console.log('ok   pickup race enforces budgets and rejects wrong scores, stale neighbors and corrupted deltas');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
