// Two real deployment processes, plus an unlabelled relay for compatibility.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {startRelay} from '../tools/cwrelay.mjs';
import {selectRelay} from '../tools/relay-select.mjs';

const children=[];
const root=mkdtempSync(join(tmpdir(),'cw-regions-'));
const deployment='race-v7';
async function launch(region) {
  const child=spawn(process.execPath,['tools/cwrelay.mjs','--port','0','--region',region,
    '--deployment',deployment,'--match','2'],{stdio:['ignore','pipe','inherit']});
  children.push(child);
  const lines=createInterface({input:child.stdout});
  const [ready]=await once(lines,'line',{signal:AbortSignal.timeout(5000)});
  lines.close();
  return {region,url:ready.match(/ws:\/\/127\.0\.0\.1:\d+/)[0]};
}
function choose(plan,status) {
  const file=join(root,'regions.json');
  writeFileSync(file,JSON.stringify(plan));
  const run=spawnSync(process.execPath,['tools/relay-select.mjs',file],{encoding:'utf8',timeout:10000});
  assert.equal(run.status,status,run.stdout+run.stderr);
  return JSON.parse(run.stdout);
}
async function drain(child,entry) {
  child.kill('SIGUSR2');
  for(let i=0;i<50;i++) {
    const response=await fetch(entry.url.replace('ws:','http:')+'/.well-known/cartwheel-relay');
    const info=await response.json();
    if(response.status===503 && info.draining && !info.ready) return;
    await sleep(10);
  }
  assert.fail('Relay did not drain');
}

assert.throws(()=>startRelay({region:'west'}),TypeError);
const legacy=await startRelay({port:0});
const world=await startRelay({port:0,region:'north',deployment,world:true,slots:8});
try {
  const regions=[await launch('west'),await launch('east')];
  const manifest={deployment,room:'race-42',players:2,mode:'match',regions};
  const selected=choose(manifest,0);
  assert(selected.ok && selected.results.every(r=>r.samplesMs.length===3));
  assert.equal(selected.medianMs,Math.min(...selected.results.map(r=>r.medianMs)));
  assert.equal(selected.url,regions.find(r=>r.region===selected.region).url+'/race-42');
  for(const patch of [{deployment:'old'}, {mode:'world'}, {players:3}, {maxRttMs:0.000001}]) {
    const result=choose({...manifest,...patch},1);
    assert.equal(result.code,'NO_RELAY');
    assert(result.results.every(r=>r.reason===(patch.players?'CAPACITY':patch.maxRttMs?'LATENCY':'INCOMPATIBLE')));
  }
  for(const patch of [{room:'../other'}, {regions:[regions[0],regions[0]]},
    {regions:[{region:'west',url:regions[0].url+'/path'}]}, {timeoutMs:0}])
    assert.equal(choose({...manifest,...patch},1).code,'INVALID_MANIFEST');
  const local={...manifest,mode:'world',players:8,regions:[
    {region:'legacy',url:'ws://127.0.0.1:'+legacy.port},
    {region:'north',url:'ws://127.0.0.1:'+world.port}
  ]};
  const result=await selectRelay(local);
  assert.equal(result.region,'north');
  assert.equal(result.results[0].reason,'UNSUPPORTED');
  const stalled=createServer(()=>{});
  try {
    stalled.listen(0,'127.0.0.1');
    await once(stalled,'listening');
    const region={region:'slow',url:'ws://127.0.0.1:'+stalled.address().port};
    const timeout=await selectRelay({...manifest,timeoutMs:50,regions:[region]});
    assert.equal(timeout.results[0].reason,'TIMEOUT');
  } finally {
    stalled.closeAllConnections();
    stalled.close();
  }
  world.drain();
  assert.equal((await selectRelay(local)).results[1].reason,'NOT_READY');
  if(process.platform!=='win32') {
    await drain(children[0],regions[0]);
    const moved=choose(manifest,0);
    assert.equal(moved.region,'east');
    assert.equal(moved.results[0].reason,'NOT_READY');
    await drain(children[1],regions[1]);
    assert.equal(choose(manifest,1).code,'NO_RELAY');
  }
  console.log('ok   regional selection, incompatible deployments, limits, drain and fallback');
} finally {
  await Promise.all(children.map(async child=>{
    if(child.exitCode===null && child.signalCode===null) {
      const closed=once(child,'exit');
      child.kill();
      await closed;
    }
  }));
  await Promise.all([world.close(),legacy.close()]);
  rmSync(root,{recursive:true,force:true});
}
