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
      ...(!against?[]:['--jobs','2','--against',against.report,'--replay-baseline']));
  }
  writeFileSync(main,source.replace('G.ticks++;','G.ticks += 2;'));
  // The first stop moves from frame 2 to 4 but the second still finishes
  // on frame 6. The winning input and the total time are identical.
  const timed=join(project,'timed.json');
  writeFileSync(timed,JSON.stringify({app,project:'.',seeds:[7,3],depth:1,budget:1,
    actions:[{frames:8}],goal:{sequence:[
      {all:[{field:'game.ticks',atLeast:4}]},
      {all:[{field:'cw.tick',atLeast:6}]}
    ]}}));
  const early=run(undefined,'explore',timed);
  assert.deepEqual(early.stageProgress.stages.map(s=>[s.entered,s.reached,s.medianFrame,s.retention]),
    [[2,2,2,1],[2,2,6,1]]);
  const summary=JSON.parse(readFileSync(early.report));
  const earlyBytes=readFileSync(early.report);
  summary.results[0].milestones[0]++;
  writeFileSync(early.report,JSON.stringify(summary));
  run('ARTIFACT_CHANGED','explore',timed,'--against',early.report);
  writeFileSync(early.report,earlyBytes);
  const fast=plans.map(name=>study(name,'fast'));
  assert.equal(fast[0].stageProgress,undefined);
  const stopped=fast[1].stageProgress;
  assert.deepEqual(stopped.bottleneck,{stage:2,missed:2});
  assert.equal(stopped.stages[1].hold,2);
  assert.equal(stopped.stages[1].conditions[0].unmet,0);
  assert.equal(run(undefined,...stopped.stages[1].firstMiss.inspect).frame,5);
  writeFileSync(main,source);
  const later=run(undefined,'explore',timed,'--against',early.report,'--replay-baseline');
  assert.equal(later.comparison.changes.length,2);
  for (const change of later.comparison.changes) {
    assert.equal(change.inputChanged,false);
    assert.equal(change.frame,change.previousFrame);
    assert.deepEqual(change.stageChanges,[{stage:1,previousFrame:2,frame:4}]);
  }
  for(const item of JSON.parse(readFileSync(later.report)).results) {
    assert.deepEqual(item.baselineReplay.stageChanges,later.comparison.changes[0].stageChanges);
    assert(!item.baselineReplay.firstMissing);
  }
  const guard=['explore',timed,'--against',early.report,'--replay-baseline','--max-stage-delay'];
  for(const value of ['-1','1.5','2147483648']) run('USAGE',...guard.slice(0,-1),'--max-stage-delay='+value);
  run('USAGE','explore',timed,'--max-stage-delay','1');
  run('USAGE','explore',join(project,'nearest.json'),'--against',fast[0].report,'--replay-baseline','--max-stage-delay','1');
  run('INCOMPATIBLE_BASELINE','explore',join(project,'partial.json'),'--against',fast[1].report,'--replay-baseline','--max-stage-delay','1');
  const allowed=run(undefined,...guard,'2');
  const stages=[
    {stage:1,early:0,onTime:0,late:2,overBudget:0,faster:0,unchanged:0,slower:2,worstSlowdown:{seed:7,frames:2}},
    {stage:2,early:0,onTime:2,late:0,overBudget:0,faster:2,unchanged:0,slower:0}
  ];
  assert.deepEqual(allowed.comparison.replays.timing,{maxStageDelay:2,checked:2,delayed:[],stages});
  for(const n of [0,1]) {
    const result=run('BASELINE_STAGE_DELAYED',...guard,String(n),'--diagnose','--jobs','2');
    const {delayed,firstDelay}=result.comparison.replays.timing;
    assert.equal(result.category,'gameplay');
    assert.equal(result.reached,2);
    assert.deepEqual(delayed,[7,3]);
    assert.deepEqual(result.comparison.replays.timing.stages,[{...stages[0],overBudget:2},stages[1]]);
    assert.equal(firstDelay.seed,7);
    assert.equal(firstDelay.stage,1);
    assert.equal(firstDelay.previousFrame,2);
    assert.equal(firstDelay.completedFrame,4);
    assert.equal(firstDelay.delay,2);
    assert.equal(firstDelay.frame,2+n);
    assert.equal(firstDelay.unmet[0].actual,2+n);
    assert.equal(result.review.route.frame,2+n);
    assert.equal(result.review.goal.stage,1);
    assert.equal(run(undefined,...result.next.argv).state['game.ticks'],2+n);
  }
  // Reverse the edit. Stage one now finishes two frames earlier. The
  // second still ends at six but takes four frames instead of two.
  writeFileSync(main,source.replace('G.ticks++;','G.ticks += 2;'));
  const segment=['explore',timed,'--against',later.report,'--replay-baseline','--max-segment-delay'];
  run('USAGE',...segment.slice(0,-1),'--max-segment-delay=-1');
  run('USAGE','explore',timed,'--max-segment-delay','0');
  const exact=run(undefined,...segment,'2','--max-stage-delay','0');
  assert.deepEqual(exact.comparison.replays.timing.delayed,[]);
  for(const extra of [[],['--max-stage-delay','0','--jobs','2']]) {
    const failed=run('BASELINE_STAGE_DELAYED',...segment,'1','--diagnose',...extra);
    const {firstDelay,stages,delayed}=failed.comparison.replays.timing;
    assert.deepEqual(delayed,[7,3]);
    assert.equal(firstDelay.kind,'segment');
    assert.equal(firstDelay.stage,2);
    assert.equal(firstDelay.start,2);
    assert.equal(firstDelay.previousDuration,2);
    assert.equal(firstDelay.completedFrame,6);
    assert.equal(firstDelay.delay,2);
    assert.equal(firstDelay.frame,5);
    assert.equal(stages[1].segmentOverBudget,2);
    assert.equal(stages[1].overBudget,0);
    assert.equal(failed.review.route.frame,5);
    assert.equal(run(undefined,...failed.next.argv).state['cw.tick'],5);
  }
  writeFileSync(main,source);
  const earlyFile=join(early.dir,'seed-7','report.json');
  const altered=JSON.parse(readFileSync(earlyFile));
  altered.success.milestones[0]++;
  writeFileSync(earlyFile,JSON.stringify(altered));
  run('ARTIFACT_CHANGED','explore',timed,'--against',early.report);
  const runs=[];
  for(const [i,name] of plans.entries()) {
    const slow=study(name,'slow',fast[i]);
    runs.push(slow);
    if(name==='absent') {
      assert.equal(slow.stageProgress.stages[0].unobserved,2);
      assert.equal(slow.stageProgress.stages[0].firstMiss.inspect,undefined);
    }
    assert.notEqual(slow.binary,fast[i].binary);
    assert.equal(slow.comparison.replays.checked,2);
    assert.deepEqual(slow.comparison.replays.diverged,[7,3]);
    assert.deepEqual(slow.comparison.replays.lost,[]);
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
    if(name==='absent') {
      assert.equal(reverse.comparison.replays.checked,0);
      assert.deepEqual(reverse.comparison.replays.skipped,[7,3]);
    }
    const expected=['closer','closer','changed','observed'][i];
    assert.deepEqual(reverse.comparison.changes.map(c=>c.progress.direction),[expected,expected]);
  }
  console.log('ok   same-frame numeric and ordered misses across two standalone builds');
  // A fresh search can still succeed through a keyboard binding while
  // the controller route from the previous build no longer works.
  const settings=join(project,'project.cwproj');
  const bindings=readFileSync(settings,'utf8');
  const inputPlan=join(project,'bindings.json');
  writeFileSync(inputPlan,JSON.stringify({app,project:'.',seeds:[3,7],budget:8,depth:1,
    actions:[{frames:4,buttons:['south']},{frames:4,keys:['space']}],
    goal:{sequence:[{all:[{field:'game.ticks',atLeast:1}]},
      {all:[{field:'game.presses',atLeast:1}],frames:2}]},rewards:{'game.ticks':1}}));
  run('USAGE','explore',inputPlan,'--replay-baseline');
  const original=run(undefined,'explore',inputPlan);
  const args=['explore',inputPlan,'--jobs','2','--against',original.report,'--replay-baseline'];
  writeFileSync(main,source);
  const kept=run(undefined,...args);
  assert.equal(kept.runs,original.runs+2);
  assert.equal(kept.ticks,original.ticks+6);
  assert.deepEqual(kept.comparison.replays,{checked:2,skipped:[],lost:[],diverged:[3,7]});
  writeFileSync(settings,bindings.replace(', pad:south',''));
  const changed=run('BASELINE_ROUTE_LOST',...args,'--diagnose');
  assert.equal(changed.review.kind,'baseline');
  assert.equal(changed.review.seed,3);
  assert.equal(changed.review.route.frame,3);
  assert.equal(changed.review.goal.stage,2);
  assert.equal(changed.review.goal.remainingFrames,2);
  assert.equal(changed.review.goal.unmet[0].field,'game.presses');
  assert.equal(changed.review.goal.unmet[0].actual,0);
  assert.equal(changed.next.argv.at(-1),'3');
  assert.equal(changed.reached,2);
  assert.deepEqual(changed.comparison.lost,[]);
  assert.deepEqual(changed.comparison.replays.lost,[3,7]);
  const lost=run('BASELINE_ROUTE_LOST',...args,'--max-stage-delay','0');
  assert.equal(lost.comparison.replays.timing.checked,0);
  const loss=changed.comparison.replays.firstLoss;
  assert.equal(loss.status,'missed');
  assert.deepEqual(loss.stageChanges,[{stage:2,previousFrame:3,frame:null}]);
  assert.deepEqual(loss.firstMissing,changed.review.goal);
  assert.equal(loss.comparison.frame,1);
  assert.deepEqual(loss.comparison.fields['game.presses'],[1,0]);
  assert.equal(run(undefined,...changed.next.argv).state['game.presses'],0);
  assert.equal(JSON.parse(readFileSync(changed.report)).results[1].baselineReplay.seed,7);
  // Reject a forged winning state even if the hashed inputs are intact.
  const seedFile=join(original.dir,'seed-3','report.json');
  const seed=JSON.parse(readFileSync(seedFile));
  seed.success.state['game.presses']=42;
  writeFileSync(seedFile,JSON.stringify(seed));
  run('ARTIFACT_CHANGED',...args);
  console.log('ok   previous winning input regressed despite fresh wins on every seed');
} finally {
  rmSync(root,{recursive:true,force:true});
}
