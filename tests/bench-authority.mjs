// Real loopback sockets. Scheduling varies across machines, so only
// require accounting identities and a deliberately impossible budget.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

function run(status,...args) {
  const result=spawnSync(process.execPath,['tools/bench-authority.mjs',...args],{
    encoding:'utf8',timeout:30000
  });
  if(result.error) throw result.error;
  assert.equal(result.status,status,result.stderr+result.stdout);
  const report=JSON.parse(result.stdout);
  assert.equal(report.ok,status===0);
  assert.equal(report.submitted,report.players*report.rounds);
  assert.equal(report.consumed+report.superseded,report.submitted);
  assert.equal(report.forwarded,report.consumed*(report.players-1));
  assert.equal(report.acknowledgements,report.consumed);
  assert.equal(report.ackMs.samples,report.consumed);
  assert.equal(report.lastRecipientMs.samples,report.consumed);
  assert(report.clientRssBytes>0 && report.relayRssBytes>0);
  if (report.rate) {
    assert.equal(report.ageMs.samples,report.submitted);
    assert.equal(report.sendLagMs.samples,report.rounds);
  } else {
    assert.equal(report.consumed,report.submitted);
    assert(report.p95RoundMs>0 && !report.ageMs && !report.sendLagMs);
  }
  assert(report.ruleStepMs.samples>0 && report.consumed>=report.players);
  assert(report.inputBytes===report.submitted*(report.rate?9:6) && report.payloadBytes>0);
  assert(report.lastRecipientMs.p95>=report.ackMs.p95);
  return report;
}

const paced=run(0,'32','16','--rate','60','--compact','--max-superseded','512');
assert(paced.compact && paced.batch);
assert.deepEqual(paced.violations,[]);
assert.equal(paced.workers,1);
const uneven=run(0,'17','6','--workers','3','--compact');
assert.equal(uneven.workers,3);
assert.equal(uneven.forwarded,17*16*6);
const parallel=run(0,'13','12','--workers','4','--batch','--rate','120');
assert.equal(parallel.workers,4);
assert(parallel.batch && !parallel.compact);
const invalid=spawnSync(process.execPath,['tools/bench-authority.mjs','3','2','--workers','4'],{encoding:'utf8',timeout:5000});
assert.equal(invalid.status,1);
assert.match(invalid.stderr,/at least one player per worker/);
const over=run(1,'8','4','--workers','2','--rate','120','--max-age-ms','0.0000001');
assert.deepEqual(over.violations,[{key:'ageMs.p95',value:over.ageMs.p95,limit:1e-7}]);
console.log('ok   paced authoritative delivery accounts for every input and enforces state age');

// Lose one receiver's delivery record after decoding. The other groups
// and the relay still agree, so only the cross-group check can catch it.
const temp=mkdtempSync(join(tmpdir(),'cw-authority-'));
try {
  const source=readFileSync('tools/bench-authority.mjs','utf8')
    .replace("'./cwrelay.mjs'",JSON.stringify(pathToFileURL('tools/cwrelay.mjs').href))
    .replace('++deliveries[slot]', '(id===1 && i===0 && size===3 && sequence===1 ? 0 : ++deliveries[slot])');
  const script=join(temp,'lost.mjs');
  writeFileSync(script,source);
  const lost=spawnSync(process.execPath,[script,'5','3','--workers','2'],{encoding:'utf8',timeout:10000});
  assert.equal(lost.status,1,lost.stderr);
  assert.match(lost.stderr,/missing group delivery or acknowledgement/);
  console.log('ok   a missing delivery in one client group fails the run');
} finally {
  rmSync(temp,{recursive:true,force:true});
}
