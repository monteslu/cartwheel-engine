// Linux CPU integration with the four optional sibling game repositories.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { root } from '../../tools/lib/playtest.mjs';

if (process.platform !== 'linux' || process.argv.length !== 3)
  throw Error('On Linux run node tests/explore/verify.mjs NEW_DIRECTORY');
const dir=resolve(process.argv[2]);
mkdirSync(dir);
const run=(...args)=>invoke(0,...args);
function invoke(status,...args) {
  const r=spawnSync(process.execPath, [join(root,'tools/cw.mjs'),...args],
    {cwd:root,encoding:'utf8',timeout:180000});
  assert.equal(r.status,status,r.error?.message || r.stdout+r.stderr);
  return JSON.parse(r.stdout);
}
for (const game of ['dive','tuxracer','jewels','jewels-menu','lampline','spout','cruise','sprint','jewels-combo']) {
  const reports=[];
  for (const mode of ['timeline','fresh']) {
    const out=join(dir,game+'-'+mode);
    const r=run('explore','tests/explore/'+game+'.json','--out',out,...(mode==='timeline'?['--timeline']:[]));
    const {attempts,success,coverage,binary}=JSON.parse(readFileSync(r.report));
    if (game==='jewels-menu') {
      const exit=attempts.findIndex(a=>a.quit===60);
      assert(exit>=0 && exit<attempts.length-1,'Expected another branch after Quit');
    }
    if (game==='cruise') {
      assert.deepEqual(success.milestones,[10,161]);
      assert.deepEqual(attempts.map(a=>a.route),[[0],[1],[1,0]]);
      assert.equal(attempts[0].goalGap,12);
      assert.equal(attempts[1].goalGap,12-attempts[1].state['tux.speed']);
      assert(attempts[1].goalGap>0 && attempts[1].goalGap<1);
      assert.equal(attempts[2].goalGap,undefined);
    }
    if (game==='sprint') {
      assert.deepEqual(success.milestones,[10,161]);
      assert.deepEqual(attempts.map(a=>a.route),[[0],[1],[1,0]]);
      assert.deepEqual(attempts[0].goalGaps,{'race.time':0,'tux.speed':12});
      assert.deepEqual(attempts[1].goalGaps,{'race.time':0,'tux.speed':12-attempts[1].state['tux.speed']});
      assert(success.state['race.time']<=3 && attempts[2].state['race.time']>3);
    }
    if (game==='jewels-combo') assert.deepEqual(success.milestones,[21,236]);
    const recording=join(out,success.recording);
    const replay=run('replay',recording);
    assert.equal(replay.comparison.match,true);
    assert.equal(replay.binary,binary);
    assert.deepEqual(replay.last.state,success.state);
    const input=JSON.parse(readFileSync(join(recording,'input.json')));
    reports.push({attempts,success,coverage,binary,input,trace:replay.hashes['trace.jsonl']});
  }
  const moduleOut=join(dir,game+'-module-search');
  const hot=run('explore','tests/explore/'+game+'.json','--out',moduleOut,'--dev','--timeline');
  assert.equal(hot.mode,'module');
  assert.deepEqual(hot.success,reports[0].success);
  assert.deepEqual(JSON.parse(readFileSync(hot.report)).attempts,reports[0].attempts);
  const route=run('replay',join(moduleOut,hot.success.recording));
  assert.equal(route.hashes['trace.jsonl'],reports[0].trace);
  assert.deepEqual(reports[0],reports[1],game+' diverged across search modes');
  // Replay the same route in the standalone game and the module. Keep a
  // passing control and force one failure at the end to exercise retesting.
  const {success}=reports[0];
  const plan=join(dir,game+'-fresh',success.recording,'plan.json');
  const cases=join(dir,game+'-cases.json');
  writeFileSync(cases,JSON.stringify([{},{
    assertions:[{frame:success.frame,field:'cw.tick',equals:-1}]
  }]));
  const native=invoke(1,'test',plan,'--cases',cases,'--jobs','2','--out',join(dir,game+'-native'));
  assert.equal(native.code,'ASSERTION_FAILED');
  assert.equal(native.first.index,1);
  assert.equal(native.first.failure.frame,success.frame);
  assert.equal(native.results[0].hashes['trace.jsonl'],reports[0].trace);
  const trial=invoke(1,'retest',native.dir,'--dev','--jobs','2','--out',join(dir,game+'-module'));
  assert.equal(trial.code,'ASSERTION_FAILED');
  assert.equal(trial.failed,1);
  assert.equal(trial.first.index,1);
  assert.deepEqual(trial.first.failure,native.first.failure);
  assert.deepEqual(trial.first.repair.previousFailure,native.first.failure);
  assert(trial.results.every(r=>r.mode==='module' && r.comparison.match));
  console.log('ok',game,'frame',reports[0].success.frame,'events',reports[0].input.length);
}
