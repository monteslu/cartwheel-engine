// Offline check of the published timing series. Images are graded on the GPU host.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pairedGains} from '../../tools/lib/agent-optimize.mjs';

const read=name=>readFileSync(new URL(name+'.json',import.meta.url));
const input=createHash('sha256').update(read('input')).digest('hex');
const states=[{tick:1,distance:1,lateral:0},{tick:150,distance:150,lateral:-60},{tick:300,distance:300,lateral:0}];
const builds=new Map();
for(const api of ['gl','webgpu']) {
  let device;
  for(const pair of ['separate-manual','separate-auto','auto-manual']) {
    const name=api+'-'+pair,data=JSON.parse(read(name)),[a,b]=data.runs;
    device??=a.device;
    assert.equal(device,a.device);
    assert(device.startsWith(api+' '));
    const result=pairedGains(data,{build:b.build,'optimize/baseline':a.build,'optimize/input.json':input},data.runs.at(-1).ms);
    const [baseline,candidate]=pair.split('-');
    for(const run of data.runs) {
      const method=run.variant==='baseline'?baseline:candidate;
      assert.deepEqual(run.states,states);
      assert.deepEqual(run.calls,method==='separate'?[8834,5944,3194]:[168,168,168]);
      // The two unbatched baselines were built separately with their respective candidates.
      const id=method==='separate'?pair:method;
      assert.match(run.build,/^[0-9a-f]{64}$/);
      if(!builds.has(id)) builds.set(id,run.build);
      assert.equal(run.build,builds.get(id));
    }
    console.log(name,result.improvement.toFixed(2)+'% median reduction',result.gains.map(n=>n.toFixed(2)));
  }
}

// The four independent controls shared one GPU and one replay. Their
// renderers have different timing boundaries and shader implementations.
const middle=values=>values.sort((a,b)=>a-b)[2];
const sha=file=>createHash('sha256').update(readFileSync(new URL('../../tests/'+file,import.meta.url))).digest('hex');
for(const engine of ['cartwheel','three','bevy','godot']) {
  const data=JSON.parse(read('control-'+engine)),[a,b]=data.runs;
  const result=pairedGains(data,{build:b.build,'optimize/baseline':a.build,'optimize/input.json':input},data.runs.at(-1).ms);
  assert.match(result.device,/Radeon RX 7600M XT/);
  for(const run of data.runs) {
    assert.deepEqual(run.states,states);
    assert.match(run.build,/^[0-9a-f]{64}$/);
  }
  if(engine==='godot') {
    assert.equal(a.build,sha('agent-forest/godot/game.gd'));
    assert.equal(b.build,sha('agent-forest/godot/control.gd'));
  } else if(engine==='three') assert.equal(a.build,sha('agent-three/forest.mjs'));
  else if(engine==='cartwheel') {
    assert.equal(a.build,builds.get('separate-manual'));
    assert.equal(b.build,builds.get('manual'));
  }
  const times=['baseline','candidate'].map(v=>middle(result.medians.filter((_,i)=>data.runs[i].variant===v)));
  console.log(engine,...times.map(ms=>ms.toFixed(3)+' ms'),result.improvement.toFixed(2)+'% median reduction');
}
