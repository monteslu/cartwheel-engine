import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {gradeArena} from '../tools/lib/agent-arena.mjs';
const tmp=mkdtempSync(join(tmpdir(),'cw-arena-'));
try {
  for(const broken of [false,true]) {
    const dir=join(tmp,String(broken));
    const result=spawnSync(process.execPath,['tools/agent-arena.mjs','tests/agent-arena/adapter.json',dir],
      {encoding:'utf8',timeout:70000,env:{...process.env,CW_TEST_DOUBLE:String(Number(broken))}});
    assert.equal(result.status,Number(broken),result.stderr);
    const data=JSON.parse(readFileSync(join(dir,'rounds.json')));
    const report=gradeArena(data);
    assert.deepEqual(JSON.parse(result.stdout),report);
    if(broken) {
      assert.equal(report.error,'Invalid flag award');
      assert.equal(report.round,2);
      continue;
    }
    assert(report.ok);
    for(const [round,id,change] of [[4,3,{connection:1}],[4,3,{restored:[0,0,0,0]}],[2,4,{connection:2}],[1,4,{scores:[1,0,0,0]}],
      [4,3,{scores:[0,0,0,0]}],[3,0,{ms:20}],[2,2,{claim:false}],[5,4,{sent:0}]]) {
      const invalid=structuredClone(data);
      Object.assign(invalid.rounds[round].clients[id],change);
      assert.equal(gradeArena(invalid).ok,false);
    }
  }
  for(const adapter of ['native','godot','mixed','three','trio','bevy','quartet']) {
    if(!process.argv.includes('--'+adapter)) continue;
    const manifest='tests/agent-arena/native/'+(adapter==='native'?'adapter':adapter)+'.json';
    for(const stale of [false,true]) {
      const dir=join(tmp,adapter+'-'+stale);
      const result=spawnSync(process.execPath,['tools/agent-arena.mjs',manifest,dir],
        {encoding:'utf8',timeout:70000,env:{...process.env,CW_TEST_STALE:String(Number(stale))}});
      assert.equal(result.status,Number(stale),result.stderr);
      if(stale) {
        assert.match(result.stderr,/missed round/);
        continue;
      }
      const data=JSON.parse(readFileSync(join(dir,'rounds.json')));
      assert.deepEqual(gradeArena(data),{ok:true,scores:[0,0,1,2]});
      assert.equal(data.rounds[1].clients.at(-1).connection,2);
      assert.deepEqual(data.rounds[4].clients[3].restored,[0,0,1,1]);
      data.rounds[5].clients.at(-1).connection=1;
      assert(!gradeArena(data).ok);
    }
    console.log('ok  ',adapter,'clients, relay rejected spectator input, resumed both roles and caught stale recovery');
  }
  console.log('ok   four delayed clients, spectator, reconnect and rejected duplicate awards');
} finally {rmSync(tmp,{recursive:true,force:true});}
