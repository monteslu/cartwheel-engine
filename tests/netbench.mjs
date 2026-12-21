import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

const cwd=mkdtempSync(join(tmpdir(),'cw-netbench-'));
const file=name=>join(cwd,name);
function run(code,...args){
  const r=spawnSync(process.execPath,[resolve('tools/cw.mjs'),...args],{cwd,encoding:'utf8',timeout:25000});
  if(r.error) throw r.error;
  const out=JSON.parse(r.stdout);
  assert.equal(r.status,code?1:0,r.stdout+r.stderr);
  assert.equal(out.code,code,r.stdout);
  assert.equal(out.ok,!code);
  return out;
}
const write=(value,name='netbench.json')=>writeFileSync(file(name),JSON.stringify(value));
try{
  const mesh={version:1,workload:'rollback',players:8,rounds:720};
  for(const delay of [0,4]){
    const dir=resolve('benchmarks/rollback/eight-delay-'+delay);
    const stored=run(undefined,'netbench',join(dir,'plan.json'),'--against',dir,'--offline');
    assert.equal(stored.trials.length,3);
    assert.equal(stored.median.resimTicks,delay?10871:37890);
    assert.equal(stored.median.localApplyP99Ms,delay?83.3333333:0);
    for(const row of stored.trials) {
      assert.equal(row.counts.inputs,(row.counts.commonTicks-delay)*8);
      assert(row.counts.verified>=8*row.counts.commonTicks);
      assert.equal(row.metrics.stalls,0);
    }
  }
  for(const options of [{maxPredictionTicks:7},{maxPredictionTicks:49},{latencyMs:-1},{jitterMs:201},{duplicatePercent:101},{networkSeed:0},{networkSeed:2147483641},{players:9},{transport:'tcp'},{limits:{wallConfirmationP99Ms:50}},{rounds:719},{rounds:3601},{delayTicks:5},{lossPercent:21},{limits:{relayCores:1}}]){
    write({...mesh,...options});
    run('INVALID_PLAN','netbench','--dry-run');
  }
  write(mesh);
  const measured=run(undefined,'netbench','--out','eight');
  assert.deepEqual(measured.argv,['tools/bench-rollback.mjs','8','720','10','0']);
  assert(measured.median.outputMBps>0 && measured.median.advanceP99Ms>0);
  assert(measured.trials[0].counts.corrections>0 && measured.trials[0].counts.dropped>0);
  write({...mesh,limits:{confirmationP99Ms:1,resimTicks:0}});
  const storedArgs=['netbench','--offline','--against','eight'];
  const lag=run('NETWORK_BUDGET',...storedArgs);
  assert.deepEqual(lag.violations.map(v=>v.key),['confirmationP99Ms','resimTicks']);
  write({...mesh,delayTicks:4});
  run('TARGET_MISMATCH',...storedArgs);
  const delayed=run(undefined,'netbench','--out','delayed');
  assert(delayed.median.localApplyP99Ms>=66 && delayed.median.localApplyP99Ms<=delayed.median.confirmationP99Ms);
  const clean={...mesh,delayTicks:4,latencyMs:0,jitterMs:0,duplicatePercent:0,lossPercent:0};
  write(clean);
  const clear=run(undefined,'netbench','--out','clean').trials[0].counts;
  assert.deepEqual([clear.duplicated,clear.dropped,clear.corrections],[0,0,0]);
  const noisy={...mesh,lossPercent:15,latencyMs:25,jitterMs:100,duplicatePercent:100,networkSeed:42,trials:2};
  write(noisy);
  const [a,b]=run(undefined,'netbench','--out','noisy').trials;
  assert.deepEqual(a.counts,b.counts);
  assert.equal(a.counts.duplicated,a.counts.packets-a.counts.dropped);
  write({...noisy,networkSeed:43});
  run('TARGET_MISMATCH','netbench','--offline','--against','noisy');
  const changed=run(undefined,'netbench','--out','changed').trials[0];
  assert.notEqual(changed.counts.dropped,a.counts.dropped);
  write({...noisy,trials:1,latencyMs:200,jitterMs:200,lossPercent:20});
  const stalledPeer=run('NETBENCH_FAILED','netbench','--out','slow').failure;
  assert(stalledPeer.verified<stalledPeer.minimum && stalledPeer.stalls>0);
  const tuning={...mesh,latencyMs:200,jitterMs:200,lossPercent:1,duplicatePercent:10,
    networkSeed:2147483640,limits:{stalls:0}};
  write(tuning);
  for(const pair of ['1/7','0/49','5/16','2/8,2/8','../8','0/24,','0/08'])
    run('USAGE','netbench','--tune',pair,'--dry-run');
  const sweep=['netbench','--tune','4/24,0/32,0/16,0/24,0/20'];
  const preview=run(undefined,...sweep,'--dry-run');
  assert.equal(preview.totalTrials,5);
  const tuned=run(undefined,...sweep,'--out','tuned');
  assert.equal(tuned.candidates[2].failures[0].minimum,540);
  assert.equal(tuned.candidates[4].violations[0].key,'stalls');
  assert.equal(tuned.recommendation.delayTicks,0);
  assert.equal(tuned.recommendation.maxPredictionTicks,24);
  write({...tuning,limits:{stalls:500}});
  const offlineTune=['--against','tuned','--offline'];
  const relaxed=run(undefined,...sweep,...offlineTune);
  assert.equal(relaxed.recommendation.plan.maxPredictionTicks,20);
  assert.equal(relaxed.recommendation.plan.limits.stalls,500);
  write({...tuning,limits:{resimTicks:0}});
  assert.equal(run('NETWORK_BUDGET',...sweep,...offlineTune).recommendation,null);
  write({...tuning,networkSeed:4});
  run('TARGET_MISMATCH',...sweep,...offlineTune);
  write(tuning);
  appendFileSync(file('tuned/delay-0-window-16/trial-0.json'),' ');
  run('ARTIFACT_CHANGED',...sweep,...offlineTune);
  write(mesh);
  const manifest=JSON.parse(readFileSync(file('eight/netbench.json')));
  const raw=readFileSync(file('eight/trial-0.json'));
  for(const change of [r=>delete r.maxPredictionTicks,r=>r.maxPredictionTicks++,r=>delete r.conditions,r=>r.conditions.latencyMs++,r=>r.conditions.networkSeed++,
    r=>delete r.peers[0].duplicated,r=>r.peers[0].duplicated=r.peers[0].packets+1,r=>r.peers.pop(),r=>r.peers[0].verified=0,r=>r.peers[0].desyncs++,
    r=>r.confirmationMs.samples--,r=>r.localApplyMs.max=1,r=>r.advanceMs.p95=-1,r=>r.lossPercent=0]) {
    const altered=JSON.parse(raw);
    change(altered);
    write(altered,'eight/trial-0.json');
    manifest.hashes[0]=createHash('sha256').update(readFileSync(file('eight/trial-0.json'))).digest('hex');
    write(manifest,'eight/netbench.json');
    run('INVALID_REPORT',...storedArgs);
  }
  const udp={...mesh,transport:'udp',maxPredictionTicks:24,latencyMs:35,jitterMs:15,duplicatePercent:20,networkSeed:93};
  write(udp);
  run('TARGET_MISMATCH',...storedArgs);
  const sockets=run(undefined,'netbench','--out','sockets');
  assert(sockets.trials[0].counts.duplicated>0);
  assert(sockets.trials[0].counts.receivedPackets>0 && sockets.median.wallConfirmationP99Ms>0);
  write({...udp,limits:{wallConfirmationP99Ms:0}});
  const fromSockets=['netbench','--offline','--against','sockets'];
  assert.equal(run('NETWORK_BUDGET',...fromSockets).violations[0].key,'wallConfirmationP99Ms');
  const record=JSON.parse(readFileSync(file('sockets/netbench.json')));
  const trial=readFileSync(file('sockets/trial-0.json'));
  for(const change of [r=>r.peers[1].receivedByPeer[0]=0,r=>r.wallConfirmationMs.samples--,
    r=>r.conditions.duplicatePercent++,r=>r.startLagMs.samples--,r=>r.ms=1,r=>delete r.transport]) {
    const altered=JSON.parse(trial);
    change(altered);
    write(altered,'sockets/trial-0.json');
    record.hashes[0]=createHash('sha256').update(readFileSync(file('sockets/trial-0.json'))).digest('hex');
    write(record,'sockets/netbench.json');
    run('INVALID_REPORT',...fromSockets);
  }
  // The disabled correction control must actually diverge from the reference.
  process.env.CW_MESH_CONTROL='1';
  try {
    write(mesh);
    const divergent=run('NETBENCH_FAILED','netbench','--tune','0/16,4/24','--out','broken-sweep');
    assert(divergent.failure.expected!==divergent.failure.actual);
    for(const test of [mesh,udp]) {
      write(test);
      const broken=run('NETBENCH_FAILED','netbench','--out','broken-'+(test.transport??'loopback'));
      assert.equal(broken.failure.peer,0);
      assert(broken.failure.tick>0 && broken.failure.expected!==broken.failure.actual);
      assert.match(readFileSync(broken.log,'utf8'),/Reference mismatch at peer 0 tick/);
    }
  } finally {delete process.env.CW_MESH_CONTROL;}
  console.log('ok   mesh reference, confirmation, input delay, offline budgets and disabled rollback');
  const dense=resolve('benchmarks/authority/paced-512');
  write({...JSON.parse(readFileSync(join(dense,'plan.json'))),limits:{ageP99Ms:54,superseded:0,relayCores:0.5}});
  const tail=run('NETWORK_BUDGET','netbench','--offline','--against',dense);
  assert.equal(tail.median.ageP99Ms,52.985855);
  assert.deepEqual(tail.violations,[{trial:0,key:'ageP99Ms',value:54.493183,limit:54}]);
  for(const trial of tail.trials) {
    assert.equal(trial.counts.consumed,61440);
    assert.equal(trial.counts.forwarded,31395840);
  }
  const recorded=resolve('benchmarks/authority/world-5000');
  const example=run(undefined,'netbench',join(recorded,'plan.json'),'--offline','--against',recorded);
  assert.equal(example.connections,5000);
  assert.equal(example.trials[0].counts.resumed,1250);
  assert.equal(example.trials[0].counts.forwarded,391540);
  const repeated=join(recorded,'repeated');
  const series=run(undefined,'netbench',join(repeated,'plan.json'),'--offline','--against',repeated);
  assert.equal(series.trials.length,3);
  assert.equal(series.median.lastRecipientP99Ms,1.433);
  assert.equal(series.median.relayCores.toFixed(3),'0.222');
  assert(series.trials.every(t=>t.counts.resumed===1250 && t.counts.forwarded===391540));
  const spec=run(undefined,'capabilities','netbench');
  assert.equal(spec.details.schema.oneOf.length,4);
  assert.equal(spec.options.offline,'boolean');
  const base={version:1,workload:'arena',players:8,rounds:8,trials:2};
  write(base);
  write({version:1,commands:{netbench:{plan:'netbench.json','dry-run':true}}},'config.json');
  const dry=run(undefined,'netbench','--config','config.json');
  assert(dry.dryRun && !dry.dir);
  assert.deepEqual(dry.argv,['tools/bench-arena.mjs','8','8']);
  for(const options of [
    {players:1},{rounds:null},{trials:21},{unknown:true},{limits:{ageP95Ms:5}},
    {workload:'world',players:5000,spectators:1},{workload:'world',dense:true,players:513},
    {workload:'world',limits:{recoveryMs:1}},{workload:'authority',workers:9},
    {workload:'authority',limits:{ageP99Ms:1}},{workload:'authority',limits:{sendLagP99Ms:1}},
    {workload:'authority',rounds:1000,ratePerPlayer:1},{workload:'authority',limits:{ageP95Ms:1}}
  ]){
    write({...base,...options});
    assert.deepEqual(run('INVALID_PLAN','netbench','--out','bad').next.argv,['capabilities','netbench']);
    assert(!existsSync(file('bad')));
  }
  write({...base,limits:{moveP95Ms:0}});
  const bad=run('NETWORK_BUDGET','netbench','--out','before');
  assert.equal(bad.category,'budget');
  assert.equal(bad.next.field,'violations');
  assert.deepEqual(bad.violations.map(v=>v.trial),[0,1]);
  assert(bad.complete);
  run('USAGE','netbench','--offline');
  run('USAGE','netbench','--dry-run','--out','bad');
  write({...base,players:9});
  assert.equal(run('TARGET_MISMATCH','netbench','--against','before','--out','bad').observed.players,8);
  assert(!existsSync(file('bad')));
  write(base);
  const offline=run(undefined,'netbench','--against','before','--offline');
  assert(offline.offline && !offline.dir);
  assert.deepEqual(offline.median,bad.median);
  assert.equal(offline.trials[0].counts.checks,512);
  assert.equal(offline.median.moveP95Ms,offline.trials.reduce((a,b)=>a+b.metrics.moveP95Ms,0)/2);
  const keys=['ackP99Ms','ruleP99Ms','moveP99Ms','syncP99Ms','relayCores'];
  for(const key of keys) {
    assert.ok(offline.median[key]>0);
    write({...base,limits:{[key]:0}});
    const failure=run('NETWORK_BUDGET','netbench','--against','before','--offline');
    assert.deepEqual(failure.violations.map(v=>v.key),[key,key]);
  }
  const limit=offline.median.moveP95Ms;
  write({...base,limits:{moveP95Ms:limit}});
  const slow=offline.trials.filter(t=>t.metrics.moveP95Ms>limit);
  const recheck=run(slow.length?'NETWORK_BUDGET':undefined,'netbench','--against','before','--offline');
  assert.equal(recheck.violations.length,slow.length);
  write(base);
  const after=run(undefined,'netbench','--against','before','--out','after');
  assert.equal(after.comparison.moveP95Ms.change,after.median.moveP95Ms-bad.median.moveP95Ms);
  const report=JSON.parse(readFileSync(file('before/netbench.json')));
  function changeTrial(i,change) {
    const path='before/trial-'+i+'.json';
    const trial=JSON.parse(readFileSync(file(path)));
    change(trial);
    write(trial,path);
    report.hashes[i]=createHash('sha256').update(readFileSync(file(path))).digest('hex');
    write(report,'before/netbench.json');
  }
  const replay=()=>['netbench','--against','before','--offline'];
  changeTrial(0,r=>{r.moveMs.p99=r.moveMs.max+1;});
  run('INVALID_REPORT',...replay());
  changeTrial(0,r=>{delete r.moveMs.p99;});
  run('INVALID_REPORT',...replay());
  const legacy=r=>{for(const key of ['ruleStepMs','moveMs','ackMs','syncMs']) delete r[key].p99;};
  changeTrial(0,legacy);
  run('INVALID_REPORT',...replay());
  changeTrial(1,legacy);
  assert.equal(run(undefined,...replay()).median.moveP95Ms,offline.median.moveP95Ms);
  write({...base,limits:{moveP99Ms:500}});
  run('INVALID_REPORT',...replay());
  write(base);
  appendFileSync(file('before/trial-0.json'),' ');
  assert.equal(run('ARTIFACT_CHANGED','netbench','--against','before','--offline').next.field,'path');
  for(const [name,options] of Object.entries({
    world:{workload:'world',spectators:2,delta:true,recover:true},
    paced:{workload:'authority',workers:2,ratePerPlayer:60},
    rounds:{workload:'authority',encoding:'plain'}
  })){
    write({...base,...options,trials:1});
    const {median}=run(undefined,'netbench','--out',name);
    assert(median.lastRecipientP95Ms>=0 && median.outputMBps>0);
    assert(median[{world:'recoveryMs',paced:'ageP95Ms',rounds:'roundP95Ms'}[name]]>=0);
    const trial=JSON.parse(readFileSync(file(name+'/trial-0.json')));
    assert.equal(trial.players,8);
    if(name!=='world'){
      const checks={rule:trial.ruleStepMs,ack:trial.ackMs,lastRecipient:trial.lastRecipientMs};
      if(name==='paced') Object.assign(checks,{age:trial.ageMs,sendLag:trial.sendLagMs});
      assert.equal(median.relayCores,trial.relayCpuMs/trial.ms);
      for(const [key,histogram] of Object.entries(checks)) {
        const metric=key+'P99Ms';
        assert.equal(median[metric],histogram.p99);
        write({...base,...options,trials:1,limits:{[metric]:0}});
        const over=run('NETWORK_BUDGET','netbench','--against',name,'--offline');
        assert.equal(over.violations.length,1);
        assert.equal(over.median[metric],histogram.p99);
      }
    }
    if(name==='world'){
      assert.equal(median.lastRecipientP99Ms,trial.deliveryMs.lastRecipient.p99);
      assert.equal(median.relayCores,trial.relayCpuMs/trial.ms);
      for(const key of ['lastRecipientP99Ms','relayCores']){
        write({...base,...options,trials:1,limits:{[key]:0}});
        const over=run('NETWORK_BUDGET','netbench','--against',name,'--offline');
        assert.equal(over.violations.length,1);
        assert.equal(over.median[key],median[key]);
      }
    }
  }
  console.log('ok   netbench workloads, schema, config, offline budgets, report integrity and comparisons');
} finally {rmSync(cwd,{recursive:true,force:true});}
