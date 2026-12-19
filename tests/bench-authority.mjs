// Real loopback sockets. Scheduling varies across machines, so only
// require accounting identities and a deliberately impossible budget.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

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
  assert.equal(report.ageMs.samples,report.submitted);
  assert.equal(report.sendLagMs.samples,report.rounds);
  assert(report.ruleStepMs.samples>0 && report.consumed>=report.players);
  assert(report.inputBytes===report.submitted*9 && report.payloadBytes>0);
  assert(report.lastRecipientMs.p95>=report.ackMs.p95);
  return report;
}

const paced=run(0,'32','16','--rate','60','--compact','--max-superseded','512');
assert(paced.compact && paced.batch);
assert.deepEqual(paced.violations,[]);
const over=run(1,'8','4','--rate','120','--max-age-ms','0.0000001');
assert.deepEqual(over.violations,[{key:'ageMs.p95',value:over.ageMs.p95,limit:1e-7}]);
console.log('ok   paced authoritative delivery accounts for every input and enforces state age');
