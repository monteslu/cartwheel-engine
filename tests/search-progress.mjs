// Build a temporary game twice. Both versions miss on the same frame
// with the same inputs, but the second loses progress on both goals.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('tools/cw.mjs'),root=mkdtempSync(join(tmpdir(),'cw-progress-'));
function run(code,...args) {
  const result=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',timeout:180000});
  assert.equal(result.status,code?1:0,result.stderr+result.stdout);
  const data=JSON.parse(result.stdout);
  assert.equal(data.code,code,result.stdout);
  return data;
}
try {
  const {project,app}=run(undefined,'new','counter','--template','empty_2d');
  const main=join(project,'src/main.c'),source=readFileSync(main,'utf8');
  const plans=['nearest','partial','tie','absent'];
  for(const name of plans) {
    const stage={all:[{field:'game.ticks',atLeast:4}]};
    const goal={
      nearest:{field:'game.ticks',atLeast:12},
      partial:{sequence:[stage,{...stage,frames:10}]},
      tie:{field:'game.ticks',equals:7.5},
      absent:{sequence:[{all:[{field:'game.ticks',differs:5}],frames:2}]}
    }[name];
    const start=['tie','absent'].includes(name)?5:1;
    writeFileSync(join(project,name+'.json'),JSON.stringify({app,project:'.',goal,seeds:[7,3],
      start,actions:[{frames:6-start}],depth:1,budget:1}));
  }
  function study(name,label,against) {
    return run('SEED_SEARCH_FAILED','explore',join(project,name+'.json'),'--out',label+name,
      ...(!against?[]:['--jobs','2','--against',against.report]));
  }
  writeFileSync(main,source.replace('G.ticks++;','G.ticks += 2;'));
  const fast=plans.map(name=>study(name,'fast'));
  writeFileSync(main,source);
  const runs=[];
  for(const [i,name] of plans.entries()) {
    const slow=study(name,'slow',fast[i]);
    runs.push(slow);
    assert.notEqual(slow.binary,fast[i].binary);
    assert.deepEqual(slow.comparison.changes.map(c=>c.seed),[7,3]);
    for(const change of slow.comparison.changes) {
      if(name==='absent') {
        assert.equal(change.progress.direction,'unobserved');
        assert.equal(change.progress.current,null);
        assert.equal(change.progress.previous.streak,1);
        continue;
      }
      assert.equal(change.frame,5);
      assert.equal(change.previousFrame,5);
      assert.equal(change.inputChanged,false);
      const {direction,previous,current}=change.progress;
      if(name==='tie') {
        assert.equal(direction,'changed');
        assert.deepEqual([previous.value,current.value],[10,5]);
        continue;
      }
      assert.equal(direction,'farther');
      if(name==='nearest') {
        assert.deepEqual([previous.distance,current.distance],[2,7]);
      } else {
        assert.deepEqual([previous.milestones,current.milestones],[[2],[4]]);
        assert.deepEqual([previous.streak,current.streak],[3,1]);
      }
    }
    const [first]=slow.comparison.changes;
    assert.deepEqual(first.verifyPrevious,['verify',join(fast[i].dir,'seed-7',name==='tie'?'nearest':name==='absent'?'partial':name)]);
    if(name==='nearest') {
      const replay=run('DIVERGED',...first.verifyPrevious);
      assert.equal(replay.comparison.frame,1);
    }
    assert.deepEqual(study(name,'repeat',slow).comparison.changes,[]);
    if(name==='absent' || name==='tie') continue;
    const report=join(slow.dir,'seed-7','report.json');
    const original=readFileSync(report);
    const data=JSON.parse(original);
    if(name==='nearest') data.nearest.distance++;
    else data.partial.milestones[0]--;
    writeFileSync(report,JSON.stringify(data));
    run('ARTIFACT_CHANGED','explore',join(project,name+'.json'),'--against',slow.report);
    writeFileSync(report,original);
  }
  writeFileSync(main,source.replace('G.ticks++;','G.ticks += 2;'));
  for(const [i,name] of plans.entries()) {
    const reverse=study(name,'reverse',runs[i]);
    const expected=['closer','closer','changed','observed'][i];
    assert.deepEqual(reverse.comparison.changes.map(c=>c.progress.direction),[expected,expected]);
  }
  console.log('ok   same-frame numeric and ordered misses across two standalone builds');
} finally {
  rmSync(root,{recursive:true,force:true});
}
