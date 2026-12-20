// Optional CPU campaign using the human rider, starting on each course's grid.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { root } from '../../tools/lib/playtest.mjs';

if(process.platform!=='linux' || process.argv.length!==3)
  throw Error('On Linux run node tests/explore/jetski.mjs NEW_DIRECTORY');
const out=resolve(process.argv[2]);
mkdirSync(out);
const read=file=>JSON.parse(readFileSync(file));
function run(status,...args) {
  const r=spawnSync(process.execPath,[join(root,'tools/cw.mjs'),...args],
    {cwd:root,encoding:'utf8',timeout:180000});
  assert.equal(r.status,status,r.error?.message || r.stdout+r.stderr);
  return JSON.parse(r.stdout);
}
for(let course=0;course<5;course++) {
  const dir=join(out,String(course));
  mkdirSync(dir);
  const plan=read(join(root,'tests/explore/jetski.json'));
  plan.commands='course '+course+';race';
  plan.goal.sequence[1].all.find(c=>c.field==='race.level').equals=course;
  const file=join(dir,'search.json');
  writeFileSync(file,JSON.stringify(plan));
  const parallel=run(0,'explore',file,'--workers','3','--out',join(dir,'parallel'));
  assert.equal(parallel.workers,3);
  const fresh=run(0,'explore',file,'--out',join(dir,'fresh'));
  const report=read(parallel.report);
  assert.deepEqual(report.attempts,read(fresh.report).attempts);
  assert.deepEqual(parallel.success,fresh.success);
  const replay=join(dir,'parallel','replay');
  const recording=read(join(replay,'plan.json'));
  assert.deepEqual(recording.input,read(join(dir,'fresh','replay','input.json')));
  const trace=read(join(replay,'report.json')).hashes['trace.jsonl'];
  assert.equal(trace,read(join(dir,'fresh','replay','report.json')).hashes['trace.jsonl']);
  assert.ok(run(0,'replay',replay,'--out',join(dir,'repeat')).comparison.match);
  assert.deepEqual(recording.input,[{frame:195,buttons:['south']}]);
  const win=parallel.success;
  assert.equal(win.state['race.level'],course);
  assert.equal(win.state['race.rocket'],1);
  assert.ok(win.state['p0.speed']>=12);
  const speeds=[];
  // The current can move the rider even on the grid. Compare at the same
  // race tick and require the actual boost flag, not just forward motion.
  for(const [name,input,bog] of [['idle',[],0],['early',[{frame:plan.start,buttons:['south']}],1]]) {
    const control=join(dir,name+'.json');
    writeFileSync(control,JSON.stringify({...recording,input}));
    const result=run(1,'run',control,'--out',join(dir,name));
    assert.equal(result.code,'ASSERTION_FAILED');
    assert.equal(result.failure.field,'race.rocket');
    assert.equal(result.failure.actual,0);
    assert.equal(result.failure.frame,win.frame-11);
    assert.equal(result.last.frame,win.frame);
    assert.equal(result.last.state['race.level'],course);
    assert.equal(result.last.state['race.bog'],bog);
    assert.ok(result.last.state['p0.speed']<win.state['p0.speed']);
    speeds.push(result.last.state['p0.speed']);
  }
  console.log('ok',course,parallel.attempts,win.frame,[win.state['p0.speed'],...speeds].map(v=>v.toFixed(2)));
}
