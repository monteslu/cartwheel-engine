// The first empty shader slice must not build River Canyon's water. Force
// eager water as a control and compare the first playable scene at one tick.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

const gpu=process.argv.includes('--gpu')?process.argv[process.argv.indexOf('--gpu')+1]:'gl';
mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/warm-water-');
function capture(name,limit,control=false) {
  const path=join(dir,name);
  const result=spawnSync(process.execPath,['tools/run-cart.mjs','--app','river_canyon','--host','chromium',
    '--gpu',gpu,'--frames',String(limit),'--until-tick','24','--warmup-spread',
    '--input','tests/canyon-startup.json','--startup-field','canyon.speed','--profile-calls',
    '--state',path+'.json','--shot',path+'.png',...(control?['--env','{"CW_TEST_WARM_EAGER_WATER":"1"}']:[])],
    {encoding:'utf8',timeout:120000,maxBuffer:8<<20});
  if(limit<24) {
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/Missed tick 24 at frame 4/);
    return;
  }
  assert.equal(result.status,0,result.stderr);
  const {tick,frames,startup:{samples}}=JSON.parse(result.stdout);
  const state=JSON.parse(readFileSync(path+'.json'));
  assert.equal(tick,24);
  assert.equal(state['cw.tick'],24);
  assert.equal(state['cw.three.missing'],0);
  assert.equal(samples.length,frames);
  assert.ok(frames>tick && frames<limit);
  assert.ok(state['canyon.speed']>0);
  if(gpu==='gl') {
    const shader=samples.findIndex(s=>s.loading[2]===4 && s.calls.some(c=>c.method==='compileShader'));
    const water=samples.findIndex(s=>s.calls.some(c=>c.blocks?.includes('waterFrame')));
    assert.ok(shader>=0 && water>=shader && !samples[water].tick);
    assert.equal(water===shader,control,'water must compile after the first shader slice except in the eager control');
    console.log(name,'first shader frame',shader+1,'water frame',water+1);
  }
  return {state:Object.fromEntries(Object.entries(state).filter(([k])=>k.startsWith('canyon.'))),png:readFileSync(path+'.png')};
}
const split=capture('split',90), eager=capture('eager',90,true);
assert.deepEqual(split.state,eager.state);
assert.ok(split.png.equals(eager.png),'tick 24 pixels changed in '+dir);
capture('short',4);
console.log('ok   warm-water',gpu,'tick 24 matched, short run rejected',dir);

// During a spread load the first set request arrives before the tree.
// Both the position and the rotation must survive that delay.
function shore(name,commands,conflict=false) {
  const path=join(dir,name);
  const r=spawnSync(process.execPath,['tools/run-cart.mjs','--host','chromium','--gpu',gpu,'--app','water_shore',
    '--warmup-spread','--start-cmds',commands,'--until-tick','12','--frames','90',
    '--state',path+'.json','--shot',path+'.png'],{encoding:'utf8',timeout:120000});
  if(conflict) {
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/mailbox busy at frame 3/);
    return;
  }
  assert.equal(r.status,0,r.stderr);
  const s=JSON.parse(readFileSync(path+'.json'));
  assert.equal(s['water.under'],1);
  assert.equal(s['cw.three.missing'],0);
  assert.equal(s['dbg.cmd_seq'],s['dbg.reply_seq']);
  const reply=JSON.parse(Buffer.from(s['dbg.reply'],'hex').subarray(0,s['dbg.reply_len']).toString());
  assert.match(reply.value,/vec3\(0\.12/);
  return readFileSync(path+'.png');
}
const position='set Root/Camera position vec3(0, -1.2, 10)', rotation='set Root/Camera rotation vec3(0.12, 0, 0)';
const early=shore('early',position+';'+rotation);
const late=shore('late','@4 '+position+';@5 '+rotation);
assert.ok(early.equals(late),'queued camera commands changed the underwater view');
shore('conflict',position+';@3 '+rotation,true);
console.log('ok   warm-water',gpu,'early camera edits match delayed commands, blocked timed request rejected');
