// Recalculate the published loopback summaries from every complete run.
import {fileURLToPath} from 'node:url';
import {prepare,measure} from '../../tools/lib/netbench.mjs';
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

// First twelve reports use the previous relay, followed by the cell walk.
const arena=readFileSync(new URL('arena.jsonl',import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
assert.equal(arena.length,24);
for(const [offset,relay] of [[0,'3acefbc1'],[12,'cell walk']]){
  const series=arena.slice(offset,offset+12);
  for(const players of [32,128,512,1024]){
    const group=series.filter(r=>r.players===players);
    assert.equal(group.length,3);
    summarizeRace(group,relay,players);
  }
}

const order=['baseline','client','relay','both'];
function compare(path) {
  const rows=readFileSync(path,'utf8').trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(rows.length,16);
  for(let i=0;i<rows.length;i+=4)
    assert.deepEqual(new Set(rows.slice(i,i+4).map(r=>r.configuration)),new Set(order));
  for(const configuration of order){
    const positions=rows.flatMap((r,i)=>r.configuration===configuration?[i%4]:[]);
    assert.equal(new Set(positions).size,4);
  }
  return rows;
}

const paths=process.argv.length>2?process.argv.slice(2):
  ['storage.jsonl','repeat.jsonl'].map(name=>new URL(name,import.meta.url));
const comparisons=paths.flatMap(compare);
for(const configuration of order)
  summarizeRace(comparisons.filter(r=>r.configuration===configuration),configuration,1024);

function summarizeRace(group,configuration,players){
  for(const r of group){
    assert.equal(r.players,players);
    assert(r.clientCpuMs>0 && r.relayCpuMs>0 && r.clientRssBytes>0 && r.relayRssBytes>0);
    assert(r.ok && r.hz===30 && r.rounds===24 && r.awards>0);
    assert(r.snapshots>0 && r.departures>0 && r.deltas>0);
    assert.equal(r.forwarded,r.snapshots+r.departures+r.deltas);
    assert.equal(r.inputBytes,players*r.rounds*12);
    assert.equal(r.checks,players*players*r.rounds);
    assert.equal(r.ackMs.samples,players*r.rounds);
    assert.equal(r.moveMs.samples,r.rounds);
    assert.equal(r.syncMs.samples,r.rounds);
    assert(r.ruleStepMs.samples>=2*r.rounds);
  }
  const mid=f=>+median(group.map(f)).toFixed(3);
  console.log({configuration,players,awards:group.map(r=>r.awards),clientMiB:mid(r=>r.clientRssBytes/2**20),
    clientCpuMs:mid(r=>r.clientCpuMs),relayCpuMs:mid(r=>r.relayCpuMs),
    cpuMsPerMillion:mid(r=>1e6*r.relayCpuMs/r.forwarded),relayMiB:mid(r=>r.relayRssBytes/2**20),
    stepP95:mid(r=>r.ruleStepMs.p95),ackP95:mid(r=>r.ackMs.p95),moveP95:mid(r=>r.moveMs.p95),
    syncP95:mid(r=>r.syncMs.p95),inputKBps:mid(r=>r.inputBytes/r.ms),outputMBps:mid(r=>r.payloadBytes/r.ms/1000)});
}

// The arena series stores raw trials. Re-read each hash, budget and
// percentile with the CLI's offline path before checking the summary.
for(const players of [32,128,512,1024]){
  const dir=new URL('arena-'+players+'/',import.meta.url);
  const path=fileURLToPath(dir);
  const saved=JSON.parse(readFileSync(new URL('netbench.json',dir),'utf8'));
  const plan=prepare(fileURLToPath(new URL('plan.json',dir)),{offline:true,against:path});
  const result=measure(plan);
  assert.deepEqual(result.settings,{version:1,workload:'arena',players,rounds:120,trials:3});
  assert.deepEqual(result.trials,saved.trials);
  assert.deepEqual(result.median,saved.median);
  for(const [i,row] of result.trials.entries()){
    const r=JSON.parse(readFileSync(new URL('trial-'+i+'.json',dir),'utf8'));
    assert.equal(r.hz,30);
    assert.equal(r.inputBytes,players*120*12);
    assert.equal(row.counts.checks,players*players*120);
    assert.equal(row.metrics.relayCores,r.relayCpuMs/r.ms);
    for(const metric of ['ack','sync','rule','move']){
      const h=r[metric==='rule'?'ruleStepMs':metric+'Ms'];
      assert.equal(row.metrics[metric+'P99Ms'],h.p99);
      assert(h.p50<=h.p95 && h.p95<=h.p99 && h.p99<=h.max);
    }
  }
  console.log({players,...result.median});
}
