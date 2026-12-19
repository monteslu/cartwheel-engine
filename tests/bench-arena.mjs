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
function run(){
  const result=spawnSync(process.execPath,['bench-arena.mjs','32','16'],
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
  assert.equal(r.inputBytes,32*16*12);
  assert.equal(r.moveMs.samples,16);
  assert.equal(r.syncMs.samples,16);
  assert.equal(r.forwarded,r.snapshots+r.departures+r.deltas);
  assert(r.awards && r.snapshots && r.departures && r.deltas && r.payloadBytes);
  assert(r.ruleStepMs.samples>=32 && r.relayCpuMs>0 && r.clientCpuMs>0);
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
  console.log('ok   pickup race checks every view and rejects wrong scores and stale neighbors');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
