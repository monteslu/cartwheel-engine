// Recalculate the published loopback summaries from every complete run.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const rows=readFileSync(new URL('dense.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
const median=values=>{
  values.sort((a,b)=>a-b);
  const i=Math.floor(values.length/2);
  return values.length%2?values[i]:(values[i-1]+values[i])/2;
};
assert.equal(rows.length,23);
for(const r of rows) {
  assert(r.ok && r.compact && r.batch && r.hz===30);
  assert.deepEqual(r.violations,[]);
  assert.equal(r.submitted,r.players*r.rounds);
  assert.equal(r.consumed+r.superseded,r.submitted);
  assert.equal(r.consumed,r.acknowledgements);
  assert.equal(r.consumed,r.ackMs.samples);
  assert.equal(r.consumed,r.lastRecipientMs.samples);
  assert(r.lastRecipientMs.p95>=r.ackMs.p95);
  assert.equal(r.forwarded,r.consumed*(r.players-1));
  assert.equal(r.inputBytes,r.submitted*(r.rate?9:6));
  if(r.rate) {
    assert.equal(r.ageMs.samples,r.submitted);
    assert.equal(r.sendLagMs.samples,r.rounds);
  } else assert.equal(r.superseded,0);
}
for(const [players,workers,rounds,rate,runs] of [
  [512,1,24,0,4],[512,1,120,30,4],[512,4,24,0,4],[512,4,120,30,4],
  [1024,4,24,0,3],[1024,4,60,10,3],[1024,4,600,10,1]
]) {
  const group=rows.filter(r=>r.players===players && r.workers===workers && r.rate===rate && r.rounds===rounds);
  assert.equal(group.length,runs);
  const mid=f=>{
    const numbers=group.map(f);
    assert(numbers.every(n=>Number.isFinite(n) && n>0));
    return +median(numbers).toFixed(3);
  };
  console.log({players,workers,rounds,rate,accepted:group.map(r=>r.consumed),
    relayCpuMs:mid(r=>r.relayCpuMs),clientCpuMs:mid(r=>r.clientCpuMs),
    relayMiB:mid(r=>r.relayRssBytes/2**20),clientMiB:mid(r=>r.clientRssBytes/2**20),
    inputMBps:mid(r=>r.inputBytes/r.ms/1000),outputMBps:mid(r=>r.payloadBytes/r.ms/1000),
    stepP95:mid(r=>r.ruleStepMs.p95),...(rate?{ageP95:mid(r=>r.ageMs.p95),
      lagP95:mid(r=>r.sendLagMs.p95)}:{roundP95:mid(r=>r.p95RoundMs)})});
}
