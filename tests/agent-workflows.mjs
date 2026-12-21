import { build } from '../tools/lib/playtest.mjs';
import * as links from './navigation-links-fixture.mjs';
import { compareRoutes } from '../tools/lib/search-comparison.mjs';
import { controlFixture } from './agent-control-fixture.mjs';
import { createHash } from "node:crypto";
// CPU-only controls with real game input and synthetic benchmark receipts.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { rewardFailure, rewardFields, rewardStateLimit } from '../tools/lib/progress.mjs';
import { limitFields, limitViolation } from '../tools/lib/limits.mjs';
import { raceCapture } from '../tools/lib/agent-controls.mjs';
import { pickupResults } from '../tools/lib/agent-oracle.mjs';
import './placement-routes.mjs';
import { placementFailure, placementFields } from '../tools/lib/placements.mjs';
import { actionCycles } from '../tools/lib/search-coverage.mjs';
import { recover, separatingWidth } from '../tools/lib/recovery.mjs';
import { searchGoal } from '../tools/lib/search-goal.mjs';
import { pairedEdits } from '../tools/lib/paired-trials.mjs';

// Alternating order must not invert the timing ratio. There is no
// uncertainty when every pair has the same relative timing.
const editPair = n => [
  {engine:'cartwheel',ms:2*n,exitMs:3*n,observed:[1,n,599,0]},
  {engine:'godot',ms:n,exitMs:6*n,observed:[1,n,599,0]}
];
const edits = [editPair(1),editPair(2).reverse(),editPair(3),editPair(4).reverse()];
const editReport = pairedEdits(edits);
const threeEdits=edits.map(round=>round.map(r=>r.engine==='godot'?{...r,engine:'three'}:r));
assert.deepEqual(pairedEdits(threeEdits,'three'),editReport);
const bevyEdits=edits.map(round=>round.map(r=>r.engine==='godot'?{...r,engine:'bevy'}:r));
assert.deepEqual(pairedEdits(bevyEdits,'bevy'),editReport);
assert.throws(()=>pairedEdits(bevyEdits,'three'),/matched/);
assert.throws(()=>pairedEdits(threeEdits),/matched/);
assert.throws(()=>pairedEdits(edits,'three'),/matched/);
assert.throws(()=>pairedEdits(edits,'cartwheel'),/Unknown peer/);
assert.equal(editReport.repeats,10000);
assert.deepEqual(editReport.ratios.firstTick.interval95,[2,2]);
assert.deepEqual(editReport.ratios.throughExit.interval95,[0.5,0.5]);
assert.equal(pairedEdits(edits.slice(0,3)).ratios.firstTick.interval95,null);
assert.throws(()=>pairedEdits([...edits,[editPair(1)[0],editPair(2)[1]]]),/matched/);
assert.throws(()=>pairedEdits([...edits,[editPair(1)[0]]]),/matched/);

mkdirSync('out', { recursive: true });
const out = mkdtempSync(resolve('out/workflows-'));
function run(status, ...args) {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, status, result.stderr);
  return result;
}
// Source-tree exploration uses the existing binary, but standalone
// verification rebuilds it. Refresh before recording either identity.
if (process.platform==='linux')
  await build({app:'platformer3d',build:resolve('build/native')},out);
const plan = { app: 'platformer3d', start: 40, budget: 12, depth: 3,
  goal: { field: 'player.jumps', atLeast: 1 }, rewards: { 'level.ticks': .01 },
  actions: [{ buttons: ['start'], frames: 50, hold: 4 }, { buttons: ['south'], frames: 50, hold: 4 }] };
function search(name, options, status, ...flags) {
  const config = out + '/' + name + '.json';
  writeFileSync(config, JSON.stringify({ ...plan, ...options }));
  run(status, 'tools/explore.mjs', config, out + '/' + name, ...flags);
  return JSON.parse(readFileSync(out + '/' + name + '/report.json'));
}
for (const off of [false,true]) {
  const config=out+'/mesh-'+off+'.json';
  writeFileSync(config,JSON.stringify({version:1,app:'nav_links',frames:15,
    commands:links.commands.join(';'),fields:links.fields,env:off?{NAV_LINKS_OFF:'1'}:{}}));
  links.checkLinks(JSON.parse(run(0,'tools/cw.mjs','run',config).stdout).last.state,off);
}
// A missing path is -1 and must never satisfy a positive arrival radius.
const meshLanding={app:'nav_links',start:5,budget:1,depth:1,rewards:{},actions:[{frames:240}],
  goal:{reach:{region:'Level/Nav',body:'Level/Agents/Agent',target:[8,1.2,-8],within:4},
    frames:4,all:[{field:'links.connected',atLeast:0}]}};
const meshArrived=search('land',meshLanding,0);
assert(meshArrived.success.frame>8 && meshArrived.success.state['cw.nav_distance[0]']<=4);
const cut=search('no-link',{...meshLanding,env:{NAV_LINKS_OFF:'1'}},1);
assert(!cut.success);
assert.equal(cut.partial.progress.distance,-1);
assert.equal(cut.partial.progress.unmet[0].op,'atLeast');
run(0,'tools/cw.mjs','replay',out+'/no-link/partial');
const door=JSON.parse(readFileSync('tests/explore/door.json'));
const crossing=search('door',{...door,rewards:{}},0);
assert.equal(crossing.success.state['room.east'],1);
assert.equal(crossing.attempts[4].route[0],3);
assert.ok(crossing.attempts[3].distance<crossing.attempts[0].distance);
run(0,'tools/cw.mjs','replay',out+'/door/replay');
const unguided=search('door-control',{...door,rewards:{},navigation:undefined},1);
assert(!unguided.success);
assert.equal(unguided.attempts.length,door.budget);
if (process.platform==='linux') {
  // The destination itself becomes a wall midway through a hold.
  // Do not count an unavailable path as a distance inside the radius.
  const hold={app:'tiles2d',env:door.env,rewards:{},budget:1,depth:1,actions:[{frames:40}],
    goal:{reach:{region:'Room/Map/Nav',body:'Room/Hero',target:[232,56],within:300},frames:40}};
  assert.equal(search('open',{...hold,start:250},0,'--timeline').success.frame,289);
  const closed=search('closing',{...hold,start:280},1,'--timeline');
  assert.equal(closed.attempts[0].distance,-1);
  assert.equal(closed.partial.streak,23);
  assert.equal(closed.partial.frame,302);
  run(0,'tools/cw.mjs','replay',out+'/closing/partial');
  const fast=search('door-fast',{...door,rewards:{}},0,'--timeline');
  assert.deepEqual(fast.attempts,crossing.attempts);
  assert.deepEqual(fast.success,crossing.success);
  // No custom game distance fields or hand-picked actions in this plan.
  const watch=JSON.parse(readFileSync('tests/explore/watch.json'));
  const live=search('watch',{...watch,actions:undefined,rewards:{}},0,'--timeline');
  assert.equal(live.success.frame,507);
  assert.equal(live.success.state['room.east'],1);
  assert.equal(live.attempts[0].distanceField,'cw.nav_distance[0]');
  const replay=JSON.parse(run(0,'tools/cw.mjs','replay',out+'/watch/replay').stdout);
  assert.equal(replay.comparison.match,true);
  const without=search('watch-control',{...watch,actions:undefined,rewards:{},navigation:undefined},1,'--timeline');
  assert(!without.success);
  assert.equal(without.attempts.length,watch.budget);
  // The second patrol post is behind the player. Keeping the east-post
  // heuristic after the turn spends the remaining budget in the east.
  const tour=JSON.parse(readFileSync('tests/explore/round-trip.json'));
  const arrival=JSON.parse(readFileSync('tests/explore/reach.json'));
  // Use the same controls as the manual patrol plan for a quick CI comparison.
  const patrol=search('arrival',{...tour,goal:arrival.goal,rewards:{}},0,'--timeline');
  const [east,westFrame]=patrol.success.milestones;
  assert(westFrame>east);
  const replayPlan=JSON.parse(readFileSync(out+'/arrival/replay/plan.json'));
  assert.deepEqual(replayPlan.assertions,[east,westFrame].flatMap((through,i)=>
    [{atLeast:0},{atMost:50}].map(bound=>({field:'cw.nav_distance['+i+']',frame:through-2,through,...bound}))));
  run(0,'tools/cw.mjs','replay',out+'/arrival/replay');
  const trip=search('tour',{...tour,rewards:{}},0,'--timeline');
  assert.equal(trip.success.milestones.length,2);
  assert(trip.success.milestones[0]<trip.success.milestones[1]);
  assert(trip.success.trials<=trip.success.events+1);
  assert(trip.success.events+1<trip.success.originalEvents);
  for (const a of trip.attempts) {
    if (a.hit) continue;
    const key=a.milestones?.length?'nav.west_distance':'nav.post_distance';
    assert.equal(a.distanceField,key);
    assert.equal(a.distance,a.state[key]);
  }
  run(0,'tools/cw.mjs','replay',out+'/tour/replay');
  delete tour.goal.sequence[1].distance;
  const missed=search('tour-fixed',{...tour,rewards:{},navigation:{distance:'nav.post_distance'}},1,'--timeline');
  const {progress,frame,milestones}=missed.partial;
  assert.equal(milestones.length,1);
  assert(milestones[0]<frame);
  assert.equal(progress.distanceField,'nav.post_distance');
  assert(progress.distance>=0 && progress.distance<Math.min(...missed.attempts.filter(a=>a.milestones).map(a=>a.distance)));
  assert.equal(progress.matched,1);
  const [west]=progress.unmet;
  assert.deepEqual(west,{field:'nav.west_distance',op:'atMost',actual:west.actual,expected:50,gap:west.actual-50});
  const saved=JSON.parse(readFileSync(out+'/tour-fixed/partial/plan.json'));
  assert(saved.assertions.some(a=>a.frame===frame && a.field===progress.distanceField && a.equals===progress.distance));
  run(0,'tools/cw.mjs','replay',out+'/tour-fixed/partial');
}
// Start swaps out the room and marks its path unavailable. Rank a real
// path first, then still try the missing path when no other branch remains.
const swap=search('door-swap',{...door,rewards:{},depth:2,budget:6,actions:[
  {buttons:['start'],frames:5,hold:1},{frames:5}
]},1);
assert.equal(swap.attempts[0].distance,-1);
assert.deepEqual(swap.attempts.map(a=>a.route),[[0],[1],[1,0],[1,1],[0,0],[0,1]]);
const pickups=JSON.parse(readFileSync('tests/explore/pickups.json'));
function layoutStudy(name,patch,code,...flags) {
  const file=out+'/'+name+'.json';
  writeFileSync(file,JSON.stringify({...pickups,...patch}));
  const result=JSON.parse(run(code?1:0,'tools/cw.mjs','explore',file,'--out',out+'/'+name,...flags).stdout);
  assert.equal(result.code,code);
  if (flags.includes('--diagnose')) {
    assert.equal(result.review.seed,result.generation?.firstInvalid?.seed??result.firstFailure.seed);
    assert.equal(result.review.kind,result.generation?.firstInvalid?'generation':result.firstFailure.recording);
    assert.equal(result.review.route.frame,result.review.diagnosis.observation.frame);
    if (result.review.kind==='nearest') {
      const goal=result.review.goal;
      assert.deepEqual(goal.condition,patch.goal??pickups.goal);
      assert.equal(goal.gap,Math.abs(goal.observed-goal.required));
    }
  }
  if (result.generation?.firstInvalid) {
    assert.deepEqual(JSON.parse(run(0,'tools/cw.mjs',...result.next.argv).stdout).failure,
      result.generation.firstInvalid.failure);
  }
  if (result.firstFailure?.status==='missed' && result.firstFailure.recording && code==='SEED_SEARCH_FAILED') {
    assert.equal(result.next.argv[0],'inspect');
    assert.equal(JSON.parse(run(0,'tools/cw.mjs',...result.next.argv).stdout).frame,result.firstFailure.frame);
  }
  if (result.report) return JSON.parse(readFileSync(result.report));
}
const layouts=layoutStudy('layouts',{},undefined,'--jobs','2');
assert.equal(layouts.reached,4);
assert.equal(layouts.generation.distinct,4);
assert.deepEqual(layouts.generation.duplicates,[]);
assert.deepEqual(layouts.generation.unstable,[]);
// Placement validity is independent of diversity and route success.
{
  const study={...JSON.parse(readFileSync('tests/explore/placements.json')),navigation:undefined};
  const valid=layoutStudy('spacing',study,undefined,'--jobs','3');
  assert.deepEqual(valid.generation.invalid,[]);
  assert.equal(valid.reached,7);
  if (process.platform==='linux')
    layoutStudy('spacing-fast',study,undefined,'--timeline','--against',valid.report);
  const rule=study.generation.placements[0];
  rule.minSpacing=32;
  const invalid=layoutStudy('overlap',study,'GENERATION_FAILED','--jobs','3','--diagnose');
  assert.deepEqual(invalid.generation.invalid,study.seeds);
  assert.equal(invalid.reached,7);
  const issue=invalid.generation.firstInvalid;
  assert.equal(issue.seed,2);
  assert.equal(issue.failure.reason,'spacing');
  const runPath=out+'/overlap/seed-2/layout';
  assert.deepEqual(JSON.parse(run(0,'tools/cw.mjs','diagnose',runPath,'--offline').stdout).failure,issue.failure);
  const check=out+'/spacing-check.json';
  writeFileSync(check,JSON.stringify({placements:[{...rule,frame:181}]}));
  assert.deepEqual(JSON.parse(run(1,'tools/cw.mjs','check',out+'/spacing/seed-2/layout',check).stdout).failure,issue.failure);
  layoutStudy('wrong-placement-scope',{...study,placements:[rule]},'INVALID_PLAN');
  layoutStudy('shape-error',{...study,generation:{...study.generation,fields:['coins.xz']}},'INVALID_PLAN');
  const xyz={field:'points',frame:2,through:3,dimensions:3,inactive:[99,99,99],minSpacing:2,
    min:[-2,-2,-2],max:[2,2,2],clearance:[{field:'walls',minDistance:1}]};
  assert.deepEqual(placementFields([xyz],3),['points','walls']);
  const test=(points,walls=[0,0,4],frame=2)=>placementFailure({frame,tick:frame,state:{points,walls}},[xyz]);
  assert.equal(test([0,0,0,0,0,2]),undefined);
  assert.equal(test([0,0,0,0,0,0],undefined,1),undefined);
  assert.equal(test([0,0,0,0,0,0],undefined,4),undefined);
  assert.equal(test([0,0,0,99,99,99,0,0,1]).otherSlot,2);
  assert.equal(test([0,0,3]).reason,'bounds');
  assert.equal(test([0,0,1],[0,0,1.5],3).otherField,'walls');
  assert.equal(test([0,0,1],[0,0,2]),undefined);
  assert.throws(()=>test([0,0]),/packed/);
  for (const patch of [{min:[1,2]},{dimensions:1},{through:4},{maxCount:-1},{minSpacing:0},
      {clearance:[]},{clearance:[{field:'walls',point:[1,2,3],minDistance:1}]}])
    assert.throws(()=>placementFields([{...xyz,...patch}],3),/Invalid placement/);
}
// Static clearance cannot detect a blocked corridor or an overlong detour.
{
  const routes={...JSON.parse(readFileSync('tests/explore/arena-routes.json')),navigation:undefined};
  const valid=layoutStudy('arena-routes',routes,undefined,'--jobs','3');
  assert.deepEqual(valid.generation.invalid,[]);
  routes.generation.placements[0].route.maxSteps=140;
  const over=layoutStudy('detour',routes,'GENERATION_FAILED','--jobs','3','--diagnose');
  assert.deepEqual(over.generation.invalid,[30]);
  const {failure}=over.generation.firstInvalid;
  assert.deepEqual([failure.reason,failure.slot,failure.actual],['routeLength',2,150]);
  const path=out+'/arena-routes/seed-30/layout';
  const rule=out+'/shorter.json';
  writeFileSync(rule,JSON.stringify({placements:[{...routes.generation.placements[0],frame:181}]}));
  assert.deepEqual(JSON.parse(run(1,'tools/cw.mjs','check',path,rule).stdout).failure,failure);

  const door=JSON.parse(readFileSync('tests/playtests/door-route.json'));
  const room=out+'/grid-room';
  run(0,'tools/cw.mjs','run','tests/playtests/door-route.json','--out',room);
  door.placements[0].route.maxSteps=30;
  writeFileSync(rule,JSON.stringify({placements:door.placements}));
  const bad=JSON.parse(run(1,'tools/cw.mjs','check',room,rule).stdout).failure;
  assert.deepEqual([bad.frame,bad.slot,bad.actual,bad.expected,bad.reachableCells],[303,1,38,30,368]);
  const tight=out+'/tight.json';
  writeFileSync(tight,JSON.stringify(door));
  const closed=JSON.parse(run(1,'tools/cw.mjs','run',tight).stdout);
  assert.deepEqual(closed.failure,bad);
  assert(JSON.parse(run(1,'tools/cw.mjs','replay',closed.dir).stdout).comparison.match);
  writeFileSync(tight,JSON.stringify({...door,env:{...door.env,TILES2D_NO_PAINT:'1'}}));
  run(0,'tools/cw.mjs','run',tight);
  console.log('ok   arena route lengths and a live grid detour after closing the upper doorway');
}
const aliases=layoutStudy('aliases',{seeds:[0,1]},'GENERATION_FAILED','--jobs','2');
assert.equal(aliases.reached,2);
assert.equal(aliases.generation.distinct,1);
assert.deepEqual(aliases.generation.duplicates,[[0,1]]);
assert.equal(aliases.generation.passed,false);
const gen=pickups.generation;
for (const [index,patch] of [{frame:2},{frame:0},{fields:[]},{fields:['score','score']},
  {minDistinct:0},{minDistinct:5},{typo:0}].entries())
  layoutStudy('invalid-generation-'+index,{generation:{...gen,...patch}},'INVALID_PLAN');
const layoutBaseline=out+'/layouts/report.json';
layoutStudy('wrong-seeds',{seeds:[2,4]},'INCOMPATIBLE_BASELINE','--against',layoutBaseline);
layoutStudy('wrong-generation',{generation:undefined},'INCOMPATIBLE_BASELINE','--against',layoutBaseline);
run(0,'tools/cw.mjs','replay',out+'/layouts/seed-2/layout');
assert.equal(layouts.workers,2);
assert.deepEqual(layouts.results.map(r=>r.seed),pickups.seeds);
assert.equal(layouts.attempts,layouts.results.reduce((n,r)=>n+r.attempts,0));
const inputs=new Set();
for (const r of layouts.results) {
  const record=out+'/layouts/seed-'+r.seed+'/'+r.recording;
  const plan=JSON.parse(readFileSync(record+'/plan.json'));
  assert.equal(plan.seed,r.seed);
  inputs.add(JSON.stringify(plan.input));
  run(0,'tools/cw.mjs','replay',record);
}
assert.equal(inputs.size,4);
if (process.platform==='linux') {
  const fast=layoutStudy('layouts-fast',{},undefined,'--jobs','3','--timeline','--against',layoutBaseline);
  assert.deepEqual(fast.generation.changed,[]);
  assert.deepEqual(fast.comparison.changes,[]);
  assert.equal(fast.generation.baseline,layouts.binary);
  for (const [i,r] of fast.results.entries()) {
    const saved=JSON.parse(readFileSync(r.report));
    const cold=JSON.parse(readFileSync(layouts.results[i].report));
    for (const key of ['plan','binary','attempts','success']) assert.deepEqual(saved[key],cold[key]);
  }
}
{
  const row=(seed,status,frame=12)=>({seed,status,frame});
  const before=[row(1,'missed'),row(2,'reached'),row(3,'reached'),row(4,'reached')];
  const after=[row(1,'reached'),row(2,'violation'),row(3,'reached',13),row(4,'reached')];
  const diff=compareRoutes({results:before},after,(_,seed)=>seed!==4);
  assert.deepEqual(diff.gained,[1]);
  assert.deepEqual(diff.lost,[2]);
  assert.deepEqual(diff.changes.map(r=>r.seed),[1,2,3,4]);
  assert.equal(diff.changes[2].previousFrame,12);
  assert.equal(diff.changes[3].inputChanged,true);
  const spec={generation:undefined,seeds:[4],budget:40};
  const won=layoutStudy('routes',spec);
  const same=layoutStudy('routes-repeat',spec,undefined,'--against',won.report);
  assert.deepEqual(same.comparison,{baseline:won.binary,lost:[],gained:[],changes:[]});
  const replayed=layoutStudy('routes-checked',spec,undefined,'--against',won.report,'--replay-baseline');
  assert.deepEqual(replayed.comparison.replays,{checked:1,skipped:[],lost:[],diverged:[]});
  assert.equal(replayed.results[0].baselineReplay.status,'reached');
  assert.equal(replayed.results[0].baselineReplay.comparison.match,true);
  layoutStudy('routes-budget',{...spec,budget:41},'INCOMPATIBLE_BASELINE','--against',won.report);
  const trace=out+'/routes/seed-4/replay/trace.jsonl';
  writeFileSync(trace,readFileSync(trace)+'\n');
  layoutStudy('routes-edited',spec,'ARTIFACT_CHANGED','--against',won.report);
}
const repeated=out+'/layouts/seed-2/layout-repeat/trace.jsonl';
writeFileSync(repeated,readFileSync(repeated)+'\n');
layoutStudy('bad-evidence',{},'ARTIFACT_CHANGED','--against',layoutBaseline);
{
  const stages=JSON.parse(readFileSync('tests/explore/two-pickups.json'));
  const study={generation:undefined,...stages};
  const runStages=(label,jobs)=>layoutStudy(label,study,'SEED_SEARCH_FAILED','--timeline','--workers',jobs);
  const parallel=runStages('stage-parallel','4'),serial=runStages('stage-serial','1');
  const summary=parallel.stageProgress;
  assert.equal(summary.eligible,8);
  assert.equal(summary.excluded,0);
  assert.deepEqual(summary.bottleneck,{stage:2,missed:2});
  assert.deepEqual(summary.stages.map(s=>[s.entered,s.reached,s.missed,s.retention,s.medianFrame]),
    [[8,8,0,1,81.5],[8,6,2,.75,131]]);
  assert.equal(summary.stages[1].conditions[0].unmet,2);
  const miss=summary.stages[1].firstMiss;
  assert.equal(miss.seed,6);
  assert.equal(JSON.parse(run(0,'tools/cw.mjs',...miss.inspect).stdout).state.score,1);
  const portable=r=>JSON.stringify(r.stageProgress,(k,v)=>k==='inspect'?undefined:v);
  assert.equal(portable(serial),portable(parallel));
  assert.deepEqual(serial.results.map(r=>r.milestones),parallel.results.map(r=>r.milestones));
  const unsafe=layoutStudy('stage-unsafe',{...study,seeds:[2,3],budget:1,limits:[{field:'cw.tick',max:3}]},
    'SEED_SEARCH_FAILED','--jobs','2');
  assert.equal(unsafe.stageProgress.excluded,2);
  assert.equal(unsafe.stageProgress.eligible,0);
  assert.equal(unsafe.stageProgress.stages[0].retention,null);
  assert.equal(unsafe.stageProgress.bottleneck,undefined);
}
const mixedLayouts=layoutStudy('mixed-layouts',{seeds:[5,4,2],budget:40},'SEED_SEARCH_FAILED','--jobs','3','--diagnose');
assert.deepEqual(mixedLayouts.results.map(r=>r.status),['missed','reached','missed']);
assert.equal(mixedLayouts.firstFailure.seed,5);
assert.equal(mixedLayouts.firstFailure.recording,'nearest');
const missedSequence=layoutStudy('missed-sequence',{seeds:[5,4],budget:2,goal:{
  sequence:[{all:[{field:'score',atLeast:30}]}]}},'SEED_SEARCH_FAILED','--jobs','2');
assert.equal(missedSequence.firstFailure.recording,'partial');
assert.equal(missedSequence.firstFailure.progress.distanceField,'nearest_coin_sq');
assert.equal(missedSequence.firstFailure.progress.unmet[0].field,'score');
assert.equal(missedSequence.firstFailure.progress.unmet[0].expected,30);
const unsafe=layoutStudy('unsafe-layouts',{seeds:[2,3],budget:1,limits:[{field:'cw.tick',max:3}]},
  'SEED_SEARCH_FAILED','--jobs','2');
assert.equal(unsafe.violation,2);
assert.equal(unsafe.firstFailure.frame,4);
for (const [i,seeds] of [[],[1,1],[-1],[2**32],[null],Array.from({length:257},(_,i)=>i)].entries())
  layoutStudy('bad-layouts-'+i,{seeds},'INVALID_PLAN');
layoutStudy('bad-layout-seed',{seed:2},'INVALID_PLAN');
layoutStudy('bad-layout-jobs',{},'USAGE','--jobs','33');
layoutStudy('unseeded-generation',{seeds:undefined},'INVALID_PLAN','--jobs','2');
// Preserve the fixed menu input, including redundant releases, when
// reducing the planned route. The layout sample sees only earlier inputs.
const setup=[{frame:40,buttons:['start']},{frame:43},{frame:46}];
const setupPlan={start:90,seeds:[3],setup,goal:plan.goal,rewards:{},
  generation:{fields:['game.state'],frame:44,minDistinct:1},actions:[{buttons:['south'],frames:20}]};
const menuStart=layoutStudy('menu-start',{...setupPlan,app:plan.app,navigation:undefined},undefined);
const menuDir=out+'/menu-start/seed-3/';
assert.deepEqual(JSON.parse(readFileSync(menuDir+'layout/input.json')),setup.slice(0,2));
const planned=JSON.parse(readFileSync(menuDir+'replay/input.json'));
assert.deepEqual(planned.slice(0,3),setup);
assert.equal(planned[3].frame,90);
if (process.platform==='linux') {
  layoutStudy('menu-fast',{...setupPlan,app:plan.app,navigation:undefined},undefined,'--timeline','--against',menuStart.report);
  assert.deepEqual(JSON.parse(readFileSync(out+'/menu-fast/seed-3/replay/input.json')),planned);
}
for (const [i,setup] of [[{frame:90}],[{frame:2},{frame:1}],null,'input.json'].entries())
  layoutStudy('bad-setup-'+i,{start:90,setup},'INVALID_PLAN');
const nearPlan={goal:{field:'cw.tick',equals:61.5},depth:1,budget:2};
const near=search('near',nearPlan,1);
assert(!near.success);
assert.deepEqual(near.nearest,{recording:'nearest',field:'cw.tick',frame:61,value:61,target:61.5,distance:0.5});
run(0,'tools/cw.mjs','replay',out+'/near/nearest');
if (process.platform==='linux') {
  const fast=search('near-fast',nearPlan,1,'--timeline');
  assert.deepEqual(fast.nearest,near.nearest);
}
const ok = search('jump', {}, 0);
assert.equal(ok.success.state['player.jumps'], 1);
assert.ok(ok.success.events <= 2 && ok.success.trials > 0);
run(0,'tools/cw.mjs','actions','tests/playtests/jump.json','--out',out+'/catalogue');
const named=search('named',{controls:'catalogue/actions.json',actions:[
  {action:'start',binding:'pad:start',frames:50,hold:4},
  {action:'jump',binding:'pad:south',frames:50,hold:4}
]},0);
assert.deepEqual(named.attempts,ok.attempts);
assert.deepEqual(named.success,ok.success);
const discoverPlan={controls:'catalogue/actions.json',actions:undefined,depth:2,budget:56,discover:{frames:50,hold:4}};
const found=search('discover',discoverPlan,0);
assert.equal(found.success.frame,90);
assert.deepEqual(JSON.parse(readFileSync(out+'/discover/replay/plan.json')).input,
  [{keys:['return'],frame:40},{keys:['k'],frame:90}]);
run(0,'tools/cw.mjs','replay',out+'/discover/replay');
if (process.platform==='linux')
  assert.deepEqual(search('discover-fast',discoverPlan,0,'--timeline').attempts,found.attempts);
// Swimming with the current alone misses the speed target. Diving and
// swimming at once can match both fields within a single action window.
run(0,'tools/cw.mjs','actions','tests/playtests/canyon.json','--out',out+'/river-controls');
const swim={app:'river_canyon',controls:'river-controls/actions.json',actions:undefined,rewards:undefined,
  start:2,depth:1,budget:36,discover:{frames:24},goal:{sequence:[{all:[
    {field:'canyon.speed',atLeast:7},{field:'canyon.depth',atLeast:1}]}]}};
const riverMode=process.platform==='linux'?['--timeline']:[];
const singles=search('river-singles',swim,1,...riverMode);
assert.equal(singles.attempts.length,8);
assert(!singles.success);
const both={...swim,discover:{frames:24,pairs:true}};
const submerged=search('river-pairs',both,0,...riverMode);
assert.equal(submerged.success.frame,21);
assert.deepEqual(JSON.parse(readFileSync(out+'/river-pairs/replay/plan.json')).input,
  [{keys:['w','space'],frame:2}]);
run(0,'tools/cw.mjs','replay',out+'/river-pairs/replay');
// Replay the discovered pair in a fresh process without a catalogue.
const chosen=submerged.plan.actions[submerged.attempts.at(-1).route[0]];
const direct=search('river-direct',{...both,discover:undefined,controls:undefined,actions:[chosen]},0);
assert.deepEqual(direct.success,submerged.success);
function liveSearch(name,options,status,...flags) {
  const dir=out+'/'+name;
  writeFileSync(dir+'.json',JSON.stringify({...plan,...options}));
  run(status,'tools/cw.mjs','explore',dir+'.json','--out',dir,...flags);
  return JSON.parse(readFileSync(dir+'/report.json'));
}
const liveSwim=liveSearch('river-live',{...both,controls:undefined},0,
  ...(process.platform==='linux'?['--timeline','--jobs','2']:[]));
assert.deepEqual(liveSwim.attempts,submerged.attempts);
assert.equal(liveSwim.discovery.count,36);
assert.deepEqual(liveSwim.resolvedActions,submerged.plan.actions);
assert.equal(liveSwim.runs,submerged.runs+1);
assert.equal(liveSwim.ticks,submerged.ticks+1);
console.log('ok   discovered simultaneous swim and dive after all single controls missed');
const readyPlayer={start:90,depth:1,budget:10,actions:undefined,setup:[{frame:40,buttons:['start']},{frame:44}],
  discover:{frames:20,hold:3}};
const second=liveSearch('second-seat',{...readyPlayer,discover:{...readyPlayer.discover,seat:1}},1);
assert(second.resolvedActions.every(a=>a.pad2));
assert.equal(second.discovery.seat,1);
const seededLive=liveSearch('live-seeds',{...readyPlayer,seeds:[2,3]},0,'--jobs','2');
assert.equal(seededLive.reached,2);
for(const row of seededLive.results) {
  assert.equal(row.discovery.frames,89);
  const probe=JSON.parse(readFileSync(out+'/live-seeds/seed-'+row.seed+'/controls/plan.json'));
  assert.equal(probe.seed,row.seed);
  assert.deepEqual(probe.input,readyPlayer.setup);
}
const repeatLive=liveSearch('live-repeat',{...readyPlayer,seeds:[2,3]},0,'--against',out+'/live-seeds/report.json','--replay-baseline');
assert.deepEqual(repeatLive.comparison.replays,{checked:2,skipped:[],lost:[],diverged:[]});
console.log('ok   live controls after setup, second seat, two seeds and baseline replay');
// Only simultaneous matches count. A missed frame breaks the streak and
// restoring a checkpoint must not carry a sibling's stage completion.
const high={field:'x',atLeast:1},low={field:'x',atMost:1},ready={field:'ready',differs:0};
const stage={all:[high,low,ready],frames:2};
for (const goal of [{sequence:[]},{sequence:[{}]},{sequence:[{all:[]}]},
  {sequence:[{...stage,distance:3}]},{sequence:[{...stage,distance:'not a field'}]},
  {sequence:[{...stage,frames:0}]},{sequence:[{...stage,frame:2}]},
  {field:'x',equalsField:'x'},{field:'x',equalsField:'y',tolerance:-1},
  {field:'x',equalsField:'y',equals:0},{field:'x',equalsField:5},
  {sequence:[stage],...high},{...high,equals:1},{field:'x',atMost:'3'}])
  assert.throws(()=>searchGoal(goal,1));
const seek=searchGoal({sequence:[{distance:'path',all:[{field:'key',equals:1}]}]},2);
const journey={};
for (const [i,path] of [0,-1,8,2,7,2,-1].entries()) seek.observe(journey,{frame:i+1,state:{path,key:0}});
assert.equal(journey.partial.row.frame,4);
assert.deepEqual(seek.describe(journey.partial),{matched:0,unmet:[{field:'key',op:'equals',actual:0,expected:1,gap:1}],
  remainingFrames:1,distanceField:'path',distance:2});
const threshold=searchGoal({sequence:[{all:[{field:'speed',atLeast:12}]}]},1);
const coast={};
for (const [i,speed] of [5,10.25,9,10.25].entries()) threshold.observe(coast,{frame:i+1,state:{speed}});
assert.equal(coast.partial.row.frame,2);
assert.equal(threshold.describe(coast.partial).unmet[0].gap,1.75);
// Numeric distances only compare compatible units. Holding a condition
// beyond its threshold should never count as moving away from it.
assert.equal(threshold.gap(0,{speed:19}),0);
const bounds=[{field:'x',atLeast:3},{field:'x',atMost:7}];
const range=all=>searchGoal({sequence:[{all}]},1);
assert.deepEqual([1,3,5,7,10].map(x=>range(bounds).gap(0,{x})),[2,0,0,0,3]);
assert.equal(range([{field:'x',equals:3}]).gap(0,{x:5}),2);
for (const extra of [{field:'x',atMost:1},{field:'x',differs:4},{field:'y',atLeast:5}])
  assert.equal(range([...bounds,extra]).gap(0,{x:2,y:1}),undefined);

const flag={field:'state',equals:41};
const withFlag=range([...bounds,flag]);
assert.deepEqual(withFlag.gaps(0,{x:10,state:42}),{x:3,state:1});
assert.deepEqual(withFlag.gaps(0,{x:10,state:-7}),{x:3,state:1});
assert.deepEqual(withFlag.gaps(0,{x:4,state:41}),{x:0,state:0});
for (const all of [[flag,{field:'x',equals:9}],[flag,...bounds,{field:'x',atMost:1}],
  [...bounds,{field:'state',differs:9}]])
  assert.equal(range(all).gaps(0,{x:2,state:3}),undefined);

const objective=searchGoal({sequence:[stage,{all:[high]}]},2);
const before={};
const step=(r,frame,x=1,ready=1)=>objective.observe(r,{frame,state:{x,ready}});
step(before,1);
step(before,2);
const branch={...before};
step(branch,3);
assert.deepEqual(branch.milestones,[3]);
assert(!branch.hit);
step(branch,4);
assert.deepEqual(branch.milestones,[3,4]);
step(before,3,1,0);
step(before,4,2);
step(before,5);
step(before,6);
assert.deepEqual(before.milestones,[6]);
// With only four trials the initial idle route cannot consume the
// second expansion. A deliberate negative reward reverses this decision.
const jumps={rewards:{},...JSON.parse(readFileSync('tests/explore/two-jumps.json'))};
const twice=search('two-jumps',jumps,0);
assert.deepEqual(twice.attempts.map(a=>a.route),[[0],[1],[1,0],[1,1]]);
assert.deepEqual(twice.attempts.map(a=>a.goalGap),[2,1,1,undefined]);
assert.deepEqual(twice.success.milestones,[140]);
run(0,'tools/cw.mjs','replay',out+'/two-jumps/replay');
const miss=search('penalize-jump',{...jumps,rewards:{'player.jumps':-1}},1);
assert.deepEqual(miss.attempts.map(a=>a.route),[[0],[1],[0,0],[0,1]]);
assert.equal(miss.partial.frame,90);
assert.equal(miss.partial.progress.unmet[0].gap,1);
if (process.platform==='linux')
  assert.deepEqual(search('two-jumps-fast',jumps,0,'--timeline').attempts,twice.attempts);
const combo={rewards:{},...JSON.parse(readFileSync('tests/explore/land-twice.json'))};
const grounded=search('land-twice',combo,0);
assert.deepEqual(grounded.attempts.map(a=>a.route),[[0],[1],[1,0],[1,1]]);
assert.deepEqual(grounded.attempts.map(a=>a.goalGaps),[
  {'player.jumps':2,'player.floor':0},{'player.jumps':1,'player.floor':0},
  {'player.jumps':1,'player.floor':0},undefined]);
assert.deepEqual(grounded.success.milestones,[164]);
run(0,'tools/cw.mjs','replay',out+'/land-twice/replay');
const halfway=search('halfway',{...combo,budget:2},1);
assert.equal(halfway.partial.frame,114);
assert.equal(halfway.partial.progress.unmet[0].gap,1);
run(0,'tools/cw.mjs','replay',out+'/halfway/partial');
// With a shorter action the player is still airborne. The better jump
// count and worse floor flag are incomparable. Keep both alternatives.
const trade=search('trade',{...combo,budget:6,actions:combo.actions.map(a=>({...a,frames:15}))},1);
assert.deepEqual(trade.attempts[1].goalGaps,{'player.jumps':1,'player.floor':1});
assert.deepEqual(trade.attempts.map(a=>a.route),[[0],[1],[0,0],[0,1],[1,0],[1,1]]);
const reverse=search('reverse',{...combo,actions:combo.actions.slice().reverse(),budget:3},0);
assert.deepEqual(reverse.success.milestones,[164]);
if (process.platform==='linux')
  assert.deepEqual(search('land-twice-fast',combo,0,'--timeline').attempts,grounded.attempts);
const landing={rewards:{},...JSON.parse(readFileSync('tests/explore/landing.json'))};
const landed=search('landing',landing,0);
assert.deepEqual(landed.success.milestones,[90,121]);
const landingPlan=JSON.parse(readFileSync(out+'/landing/replay/plan.json'));
assert.deepEqual(landingPlan.assertions,[
  ...landing.goal.sequence[0].all.map(c=>({...c,frame:90,through:90})),
  ...landing.goal.sequence[1].all.map(c=>({...c,frame:114,through:121}))
]);
run(0,'tools/cw.mjs','replay',out+'/landing/replay');
landingPlan.assertions[2].frame--;
writeFileSync(out+'/early-land.json',JSON.stringify(landingPlan));
const early=JSON.parse(run(1,'tools/cw.mjs','run',out+'/early-land.json','--out',out+'/early-land').stdout);
assert.equal(early.failure.frame,113);
assert.equal(early.failure.field,'player.floor');
if (process.platform==='linux') {
  const fast=search('landing-fast',landing,0,'--timeline');
  assert.deepEqual(fast.attempts,landed.attempts);
  assert.deepEqual(fast.success,landed.success);
  for (const [label,options,status] of [
    ['early',landing,0],
    ['sweep',{...landing,sweep:true,budget:8,coverage:{'player.floor':1,'player.jumps':1}},0],
    ['partial',{...landing,budget:4},1],
    ['limit',JSON.parse(readFileSync('tests/explore/jump-limit.json')),1],
  ]) {
    const path=out+'/siblings-'+label;
    const serial=search('serial-'+label,options,status,'--timeline');
    run(status,'tools/cw.mjs','explore',out+'/serial-'+label+'.json','--timeline','--jobs','8','--out',path);
    const parallel=JSON.parse(readFileSync(path+'/report.json'));
    assert.equal(parallel.workers,options.actions.length);
    assert.equal(parallel.discarded,label==='early'?1:0);
    for (const key of ['attempts','success','failure','partial','nearest','coverage'])
      assert.deepEqual(parallel[key],serial[key],label+' '+key);
    assert.equal(parallel.runs,serial.runs+parallel.discarded);
    assert.ok(parallel.attempts.length+parallel.discarded<=options.budget);
    if (parallel.success) run(0,'tools/cw.mjs','replay',path+'/replay');
  }
  const camera='tests/explore/camera-track.json';
  const follow=JSON.parse(readFileSync(camera));
  const tracking=(path,name,status,...args)=>JSON.parse(run(status,'tools/cw.mjs','explore',path,
    '--out',out+'/'+name,'--minimize',...args).stdout);
  const parallelFollow=tracking(camera,'camera',0,'--workers','3');
  const serialFollow=tracking(camera,'camera-one',0,'--timeline');
  assert.deepEqual(parallelFollow.success,serialFollow.success);
  const {frame:aligned,state:pose}=serialFollow.success;
  assert(Math.abs(pose['cam.pos[0]']-pose['player.pos[0]'])<=0.1);
  assert(pose['player.pos[0]']>=1.5 && pose['player.floor']===1);
  const witness=JSON.parse(readFileSync(serialFollow.dir+'/replay/plan.json'));
  const held=witness.assertions.find(a=>a.equalsField==='player.pos[0]');
  assert.equal(held.tolerance,0.1);
  assert.equal(held.frame,aligned-5);
  assert.equal(held.through,aligned);
  assert(JSON.parse(run(0,'tools/cw.mjs','replay',serialFollow.dir+'/replay').stdout).comparison.match);
  const missPlan=out+'/camera-miss.json';
  writeFileSync(missPlan,JSON.stringify({...follow,budget:6,seeds:[3,7]}));
  const missed=tracking(missPlan,'camera-miss',1,'--workers','2');
  const blocked=missed.stageProgress.stages[1];
  assert.equal(blocked.conditions[0].unmet,2);
  const issue=blocked.firstMiss.progress.unmet.find(c=>c.op==='equalsField');
  assert.equal(issue.expectedField,'player.pos[0]');
  assert.equal(issue.gap,Math.abs(issue.actual-issue.expected)-0.1);
  const missWitness=JSON.parse(readFileSync(missed.dir+'/seed-3/partial/plan.json'));
  for(const field of ['cam.pos[0]','player.pos[0]'])
    assert(missWitness.assertions.some(a=>a.field===field && a.frame===missWitness.frames && 'equals' in a));
  writeFileSync(missPlan,JSON.stringify({...follow,goal:{field:'timer',equalsField:'cw.tick',tolerance:0.25},
    depth:1,budget:1}));
  const scalar=tracking(missPlan,'clock-miss',1);
  assert.equal(scalar.nearest.targetField,'cw.tick');
  assert.equal(scalar.nearest.distance,Math.abs(scalar.nearest.value-scalar.nearest.target)-0.25);
  const clocks=JSON.parse(readFileSync(scalar.dir+'/nearest/plan.json'));
  assert.deepEqual(clocks.assertions.map(a=>a.field),['timer','cw.tick']);
  const seededClocks={...JSON.parse(readFileSync(missPlan)),seeds:[3,7]};
  writeFileSync(missPlan,JSON.stringify(seededClocks));
  const base=tracking(missPlan,'clock-base',1);
  const repeat=tracking(missPlan,'clock-repeat',1,'--against',base.report);
  assert.deepEqual(repeat.comparison.changes,[]);
  const receipt=base.dir+'/seed-3/report.json';
  const edited=JSON.parse(readFileSync(receipt));
  edited.nearest.targetField='wrong';
  writeFileSync(receipt,JSON.stringify(edited));
  assert.equal(tracking(missPlan,'clock-edited',1,'--against',base.report).code,'ARTIFACT_CHANGED');
  console.log('ok   track a moving player, reproduce six aligned frames and retain live targets on misses');
  // A jump in place or a brief contact with a crate must not count as
  // reaching Meadow. Serial and parallel search should keep the same win.
  const project=out+'/platformer3d';
  mkdirSync(project);
  copyFileSync('tests/explore/meadow.json',project+'/explore.json');
  const meadow=(workers,budget,exit)=>JSON.parse(run(exit,'tools/cw.mjs',
    ...(workers===1?['explore','tests/explore/meadow.json']:['test',project]),
    '--objective','reach the second platform','--attempts',String(budget),...(workers===1?['--timeline']:[]),'--workers',String(workers),
    '--diagnose','--minimize','--out',out+'/meadow-'+workers+'-'+budget).stdout);
  const crossed=meadow(8,100,0),singleCrossing=meadow(1,100,0);
  assert.equal(crossed.command,'test');
  assert.equal(crossed.mode,'objective');
  assert.equal(crossed.workers,8);
  for(const flags of [['--workers','2'],['--attempts','1'],['--objective','missing'],
    ['--objective','reach the second platform','--cases','cases.json'],
    ['--objective','reach the second platform','--repair-input']]) {
    const path=out+'/invalid-objective';
    const invalid=JSON.parse(run(1,'tools/cw.mjs','test','--plan',project,...flags,'--out',path).stdout);
    assert.equal(invalid.code,'USAGE');
    assert.ok(!existsSync(path));
  }
  assert.equal(crossed.attempts,singleCrossing.attempts);
  assert.deepEqual(crossed.success,singleCrossing.success);
  assert.equal(crossed.success.state.deaths,0);
  assert.equal(crossed.success.state['player.floor'],1);
  assert.ok(crossed.success.state['player.pos[2]']<=-13.1);
  assert.ok(crossed.success.complete && crossed.success.events<=crossed.success.originalEvents);
  for (const win of [crossed,singleCrossing])
    assert.ok(JSON.parse(run(0,'tools/cw.mjs','replay',win.dir+'/replay').stdout).comparison.match);
  const short=meadow(8,8,1);
  assert.equal(short.code,'GOAL_NOT_REACHED');
  assert.equal(short.review.kind,'partial');
  const gap=short.partial.progress.unmet.find(u=>u.field==='player.pos[2]');
  assert.ok(gap.gap>0);
  const seen=JSON.parse(run(0,'tools/cw.mjs',...short.next.argv).stdout);
  assert.equal(seen.frame,short.partial.frame);
  assert.equal(seen.state[gap.field],gap.actual);
  const named=['tools/cw.mjs','explore','tests/explore/jump-objectives.json'];
  for(const args of [[],['--objective','constructor'],['--objective','land']]) {
    const unknown=JSON.parse(run(1,...named,'--validate',...args).stdout);
    assert.equal(unknown.code,'USAGE');
    assert.deepEqual(unknown.objectives,['jump','land a jump']);
    assert.deepEqual(unknown.next,{action:'inspect',field:'objectives'});
  }
  const takeoff=JSON.parse(run(0,...named,'--objective','jump','--validate').stdout);
  assert.equal(takeoff.requiredFrames,1);
  assert(!takeoff.fields.includes('player.floor'));
  const selected=[...named,'--objective','land a jump','--timeline','--workers','3'];
  assert.equal(JSON.parse(run(1,...selected,'--jobs','2','--validate').stdout).code,'USAGE');
  const namedConfig=out+'/objective-landing-config.json';
  writeFileSync(namedConfig,JSON.stringify({version:1,commands:{explore:{jobs:'2',objective:'jump'}}}));
  const retry=out+'/objective-landing';
  const typo=JSON.parse(run(1,...named,'--objective','land a jmp','--out',retry).stdout);
  assert.equal(typo.code,'USAGE');
  assert.equal(typo.dir,undefined);
  assert.equal(typo.suggestions[0].name,'land a jump');
  const hint=typo.suggestions[0].next.argv;
  assert.deepEqual(hint,['explore',resolve(named[2]),'--objective=land a jump','--validate']);
  assert.equal(JSON.parse(run(0,'tools/cw.mjs',...hint).stdout).objective,'land a jump');
  assert.equal(existsSync(retry),false);
  const namedRoute=JSON.parse(run(0,...selected,'--config',namedConfig,'--out',out+'/objective-landing').stdout);
  assert.equal(namedRoute.workers,3);
  assert.equal(namedRoute.objective,'land a jump');
  const saved=JSON.parse(readFileSync(namedRoute.report));
  assert.deepEqual(saved.plan.goal,landing.goal);
  assert.equal(saved.plan.objectives,undefined);
  assert.equal(saved.objective,namedRoute.objective);
  assert.deepEqual(namedRoute.success,landed.success);
  run(0,'tools/cw.mjs','replay',out+'/objective-landing/replay');
  const capped=JSON.parse(run(1,'tools/cw.mjs','explore','tests/explore/landing.json',
    '--timeline','--jobs','8','--attempts','4','--out',out+'/capped').stdout);
  assert.equal(capped.attempts,4);
  assert.equal(capped.workers,3);
  assert.equal(JSON.parse(readFileSync(capped.report)).plan.budget,4);
  for (const args of [['explore','tests/explore/landing.json','--attempts','0'],['capabilities','--attempts','3']])
    assert.equal(JSON.parse(run(1,'tools/cw.mjs',...args).stdout).code,'USAGE');
  const route=out+'/landing-module';
  const found=JSON.parse(run(0,'tools/cw.mjs','explore','tests/explore/landing.json',
    '--dev','--timeline','--jobs','2','--out',route).stdout);
  assert.equal(found.mode,'module');
  assert.deepEqual(found.success,landed.success);
  assert.deepEqual(JSON.parse(readFileSync(found.report)).attempts,landed.attempts);
  assert.match(run(1,'tools/verify-exploration.mjs','--check',route).stderr,/Run cw verify/);
  assert(!existsSync(route+'/rendered'));
  run(0,'tools/cw.mjs','verify',route+'/replay','--out',route+'/standalone');
  assert.deepEqual(readFileSync(route+'/standalone/trace.jsonl'),readFileSync(route+'/replay/trace.jsonl'));
  const checked=JSON.parse(run(0,'tools/verify-exploration.mjs','--check',route).stdout);
  assert.equal(checked.frames,found.success.frame);
  assert.equal(checked.binary,landed.binary);
  const originalReport=readFileSync(found.report);
  const altered=JSON.parse(originalReport);
  altered.success.state['player.jumps']++;
  writeFileSync(found.report,JSON.stringify(altered));
  assert.match(run(1,'tools/verify-exploration.mjs','--check',route).stderr,/Search state changed/);
  writeFileSync(found.report,originalReport);
  writeFileSync(route+'/standalone/trace.jsonl','tampered');
  assert.match(run(1,'tools/verify-exploration.mjs','--check',route).stderr,/Recorded run changed/);
  assert(!existsSync(route+'/rendered'));
}
// The jump leaves the floor for 24 frames. A 50-frame requirement
// must preserve that evidence even after the player returns to ground.
const airborne={...landing.goal.sequence[0],frames:50};
const partialPlan={...landing,budget:5,goal:{sequence:[airborne]}};
const partial=search('airborne',partialPlan,1);
assert(!partial.success);
assert.deepEqual(partial.partial,{recording:'partial',frame:113,milestones:[],streak:24,next:airborne,progress:{matched:2,unmet:[],remainingFrames:26}});
assert.equal(partial.attempts.at(-1).streak,0);
run(0,'tools/cw.mjs','replay',out+'/airborne/partial');
if (process.platform==='linux') {
  const fast=search('airborne-fast',partialPlan,1,'--timeline');
  assert.deepEqual(fast.partial,partial.partial);
  const incompleteModule=JSON.parse(run(1,'tools/cw.mjs','explore',out+'/airborne.json',
    '--dev','--out',out+'/partial-module').stdout);
  assert.equal(incompleteModule.code,'GOAL_NOT_REACHED');
  assert.deepEqual(incompleteModule.partial,partial.partial);
  assert.equal(incompleteModule.next.argv[0],'inspect');
  assert.equal(JSON.parse(run(0,'tools/cw.mjs',...incompleteModule.next.argv).stdout).frame,partial.partial.frame);
  const recorded=JSON.parse(run(0,'tools/cw.mjs','replay',out+'/partial-module/partial').stdout);
  assert.equal(recorded.mode,'module');
  assert(recorded.comparison.match);
  const long={...landing.goal.sequence[1],frames:50};
  const incomplete=search('short-landing',{...partialPlan,goal:{sequence:[landing.goal.sequence[0],long]}},1,'--timeline');
  assert.deepEqual(incomplete.partial,{recording:'partial',frame:139,milestones:[90],streak:26,next:long,progress:{matched:2,unmet:[],remainingFrames:24}});
  const plan=JSON.parse(readFileSync(out+'/short-landing/partial/plan.json'));
  assert.deepEqual(plan.assertions.map(a=>[a.frame,a.through]),[[90,90],[90,90],[114,139],[114,139]]);
}
// A failed search can still prove how far a short input sequence gets.
// Preserve setup, the first jump and the incomplete second-stage streak.
{
  const short=JSON.parse(readFileSync('tests/explore/short-jump.json'));
  const combined=JSON.parse(run(1,'tools/cw.mjs','explore','tests/explore/short-jump.json',
    '--diagnose','--minimize','--attempts','1','--trials','8','--by-control','--out',out+'/combined-jump').stdout);
  assert.equal(combined.code,'GOAL_NOT_REACHED');
  assert.equal(combined.review.route.frame,139);
  assert.equal(combined.review.goal.remainingFrames,11);
  assert.equal(combined.review.goal.stage,2);
  assert.equal(combined.partial.complete,true);
  assert.equal(combined.partial.controls.removed[0].control,'buttons.r');
  assert(JSON.parse(run(0,'tools/cw.mjs',...combined.review.replay).stdout).comparison.match);
  const violation=JSON.parse(run(1,'tools/cw.mjs','explore','tests/explore/jump-limit.json',
    '--diagnose','--minimize','--trials','1','--out',out+'/combined-limit').stdout);
  assert.equal(violation.code,'LIMIT_VIOLATION');
  assert.equal(violation.failure.trials,1);
  assert.equal(violation.review.diagnosis.failure.field,'player.jumps');
  assert.equal(violation.review.route.frame,violation.failure.frame);
  const events=JSON.parse(run(1,'tools/cw.mjs','explore','tests/explore/short-jump.json',
    '--minimize','--trials','8','--out',out+'/events-only').stdout);
  assert.equal(events.partial.complete,true);
  assert.equal(events.partial.events,3);
  assert.deepEqual(JSON.parse(readFileSync(events.dir+'/partial/input.json')).at(-1).buttons,['south','r']);
  const limited=out+'/limited-miss';
  writeFileSync(limited+'.json',JSON.stringify({...short,budget:1,seeds:[4,9,3]}));
  const batch=JSON.parse(run(1,'tools/cw.mjs','explore',limited+'.json','--by-control',
    '--jobs','2','--out',limited).stdout);
  assert.equal(batch.code,'SEED_SEARCH_FAILED');
  assert.equal(batch.missed,3);
  for(const seed of [4,9,3]) {
    const {partial}=JSON.parse(readFileSync(limited+'/seed-'+seed+'/report.json'));
    assert.equal(partial.trials,1);
    assert.equal(partial.streak,49);
    assert.equal(partial.controls.complete,false);
  }
  for(const key of ['partial','nearest']) {
    const config=key==='partial'?short:{...short,goal:{field:'player.jumps',atLeast:2}};
    const path=out+'/short-'+key;
    writeFileSync(path+'.json',JSON.stringify(config));
    let fresh;
    for(const fast of process.platform==='linux'?[false,true]:[false]) {
      const dest=path+(fast?'-fast':'');
      const report=JSON.parse(run(1,'tools/cw.mjs','explore',path+'.json','--by-control',
        '--out',dest,...(fast?['--timeline']:[])).stdout);
      assert.equal(report.code,'GOAL_NOT_REACHED');
      const point=report[key];
      assert.deepEqual(point.controls,{complete:true,removed:[{frame:90,control:'buttons.r'}]});
      assert(point.trials>0 && point.trials<=config.budget);
      assert.equal(point.frame,key==='partial'?139:90);
      if(key==='partial') {
        assert.deepEqual(point.milestones,[90]);
        assert.equal(point.streak,49);
        assert.equal(point.progress.remainingFrames,11);
      } else assert.equal(point.distance,1);
      const record=dest+'/'+point.recording;
      assert.deepEqual(JSON.parse(readFileSync(record+'/input.json')),
        [...short.setup,{frame:90,buttons:['south']}]);
      assert(JSON.parse(run(0,'tools/cw.mjs','replay',record).stdout).comparison.match);
      if(fast) assert.deepEqual(point,fresh);
      else fresh=point;
    }
  }
}
// Keep setup inputs verbatim while simplifying both sides of a jump.
for(const violation of [false,true]) {
  const setup=[{frame:1,keys:['b']}];
  const config={...plan,budget:32,setup,avoid:violation?plan.goal:undefined,
    actions:plan.actions.map((action,i)=>({...action,buttons:[...action.buttons,i?'r':'l']}))};
  const path=out+'/shoulders-'+violation;
  writeFileSync(path+'.json',JSON.stringify(config));
  let fresh;
  for(const fast of process.platform==='linux'?[false,true]:[false]) {
    const dest=path+(fast?'-fast':'');
    run(+violation,'tools/cw.mjs','explore',path+'.json','--by-control','--out',dest,...(fast?['--timeline']:[]));
    const summary=JSON.parse(readFileSync(dest+'/report.json'));
    const selected=violation?summary.failure:summary.success;
    assert.equal(selected.frame,90);
    assert.deepEqual(selected.controls,{complete:true,removed:[
      {frame:40,control:'buttons.l'},{frame:90,control:'buttons.r'}]});
    assert.deepEqual(JSON.parse(readFileSync(dest+'/'+selected.recording+'.json')),
      [...setup,{frame:40,buttons:['start']},{frame:90,buttons:['south']}]);
    if(fast) assert.deepEqual(selected,fresh);
    else fresh=selected;
    const replay=JSON.parse(run(+violation,'tools/cw.mjs','replay',dest+'/'+selected.recording).stdout);
    assert(replay.comparison.match);
    if(violation) assert.equal(replay.code,'ASSERTION_FAILED');
  }
}
const blocked = search('forbidden', { avoid: plan.goal }, 1);
assert.equal(blocked.failure.frame, ok.success.frame);
assert.equal(blocked.success, undefined);
assert.ok(JSON.parse(readFileSync(out + '/forbidden/failure.json')).length);
if (process.platform === 'linux') {
  for (const [name, opts, code, original] of [['jump-fast', {}, 0, ok], ['blocked-fast', {avoid:plan.goal}, 1, blocked]]) {
    const fast = search(name, opts, code, '--timeline');
    for (const key of ['attempts','success','failure']) assert.deepEqual(fast[key], original[key]);
    assert(fast.reusedFrames > 0);
  }
}
// A wallet can gain and spend in the same tick. An extra payout still
// violates conservation even when it falls below the ordinary gain cap.
const wallet=[{field:'gold',maxGain:100,flows:{quests:10,spent:-1}}];
assert.deepEqual(limitFields(wallet),['gold','quests','spent']);
const initial={gold:70,quests:4,spent:3};
const transfer={frame:2,state:{gold:73,quests:5,spent:10}};
assert.equal(limitViolation(wallet,{frame:1,state:initial}),undefined);
assert.equal(limitViolation(wallet,transfer,initial),undefined);
const duplicate=limitViolation(wallet,{frame:2,state:{...transfer.state,gold:83}},initial);
assert.equal(duplicate.limit,73);
assert.deepEqual(duplicate.changes.map(c=>c.amount),[10,-7]);
assert.throws(()=>limitViolation(wallet,{frame:1,state:{gold:0}}),/quests/);
assert.throws(()=>limitViolation(wallet,{frame:2,state:{...initial,quests:Number.MAX_SAFE_INTEGER}},initial),/safe integer/);
for (const flows of [{},{gold:1},{x:0},{x:1.2},null,[]]) assert.throws(()=>limitFields([{field:'gold',flows}]));
const scored=JSON.parse(run(0,'tools/cw.mjs','run','tests/playtests/score.json','--out',out+'/score').stdout);
assert.deepEqual(scored.last.state,{score:350,coins:20,gems:3});
// Deliberately price coins at five points. Find the first overpayment
// through fresh search, checkpoint search and the reduced replay.
const payment={seed:3,goal:{field:'coins',atLeast:1},rewards:{},depth:2,
  actions:[{buttons:['start'],frames:20,hold:6},{axes:{ly:-1},frames:60}],
  limits:[{field:'score',flows:{coins:5,gems:50}}]};
const overpaid=search('overpaid',payment,1);
// A jump at frame 90 should still be airborne at 92. Deliberately demand
// an impossibly fast landing to exercise search, reduction and the saved run.
{
  const spec=JSON.parse(readFileSync('tests/explore/jump-response.json'));
  const found=search('jump-response',spec,1);
  assert.equal(found.failure.violation.trigger,90);
  assert.equal(found.failure.frame,92);
  assert.equal(found.failure.violation.rule,1);
  assert.equal(found.failure.recordedRule,0);
  const dir=out+'/jump-response/failure';
  const recorded=JSON.parse(readFileSync(dir+'/plan.json'));
  assert.deepEqual(recorded.temporal,[{...spec.temporal[1],from:40}]);
  assert(recorded.fields.includes('player.floor'));
  const checked=JSON.parse(run(1,'tools/cw.mjs','check',dir,saveTemporal(recorded.temporal)).stdout);
  assert.equal(checked.failure.trigger,90);
  assert.equal(checked.failure.frame,92);
  const open=search('open-timing',{...spec,temporal:[
    {...spec.temporal[0],steps:[{field:'player.jumps',equals:2}]},
    {...spec.temporal[1],within:50}
  ]},0);
  assert.deepEqual(open.success.pendingTemporal,[
    {rule:0,op:'sequence',step:0,by:189},{rule:1,op:'response',trigger:90,by:140}
  ]);
  const saved=JSON.parse(readFileSync(out+'/open-timing/replay/report.json'));
  assert.deepEqual(saved.pendingTemporal,[{rule:0,op:'response',trigger:90,by:140}]);
  function saveTemporal(temporal) {
    const file=out+'/rules-temporal.json';
    writeFileSync(file,JSON.stringify({temporal}));
    return file;
  }
  const jumped={field:'player.jumps',equals:1};
  const checks=[
    [{op:'sequence',steps:[jumped],by:89},89],
    [{op:'transitions',field:jumped.field,allow:[]},90],
    [{op:'dwell',when:{...jumped,equals:0},min:1,max:50},90],
    [{op:'cooldown',when:jumped,spacing:60},undefined]
  ];
  for(const [rule,frame] of checks) {
    const result=search('timing-'+rule.op,{...spec,temporal:[rule]},frame?1:0);
    assert.equal(result.failure?.frame,frame);
    if(!frame) assert.equal(result.success.frame,90);
  }
  if(process.platform==='linux') {
    const branched=search('jump-response-fast',spec,1,'--timeline');
    assert.deepEqual(branched.failure,found.failure);
    assert(branched.reusedFrames>0);
  }
}
assert.equal(overpaid.failure.frame,83);
assert.deepEqual(overpaid.failure.violation,{field:'score',reason:'balance',before:0,actual:10,limit:5,
  changes:[{field:'coins',before:0,actual:1,rate:5,amount:5}]});
if (process.platform==='linux') {
  const fast=search('overpaid-fast',payment,1,'--timeline');
  assert.deepEqual(fast.failure,overpaid.failure);
}
// Track departures and returns, including branch-local resets. A payment
// while waiting at home or a spend/refund round trip cannot extend a chain.
const loop={field:'gold',returnTo:{room:1,key:0},minGain:5,cycles:2};
assert.deepEqual(rewardFields([loop]),['gold','room','key']);
for (const patch of [{cycles:1},{cycles:257},{returnTo:{}},{returnTo:{gold:0}},
  {minGain:0},{minGain:1.5},{from:0},{from:null},{typo:true}])
  assert.throws(()=>rewardFields([{...loop,...patch}]),/Invalid reward/);
function trip(windows,frame,room,gold,rule=loop) {
  return rewardFailure({frame,tick:frame,state:{room,key:0,gold}},[rule],windows);
}
// A high-water mark prevents spending and restoring a balance from
// manufacturing another payout. Idle frames keep the streak alive.
const stay={...loop,mode:'stay',within:4};
for(const patch of [{mode:null},{mode:'wait'},{within:0},{within:-1},{within:1.5},{within:null}])
  assert.throws(()=>rewardFields([{...stay,...patch}]),/Invalid reward/);
const quietFrames=[];
for(const [i,n] of [0,5,0,5,5].entries()) assert(!trip(quietFrames,i+1,1,n,stay));
const alternate=quietFrames.slice();
assert.deepEqual(trip(quietFrames,6,1,10,stay).trips.map(t=>t.through),[2,6]);
assert(!trip(alternate,6,0,10,stay));
assert(!trip(alternate,7,1,15,stay));
assert(!trip(alternate,8,1,20,stay));
assert.equal(trip(alternate,9,1,25,stay).from,7);
const lateStay=[];
for(const [i,n] of [0,5,5,5,5,5,10].entries()) assert(!trip(lateStay,i+1,1,n,stay));
assert.deepEqual(trip(lateStay,8,1,15,stay).trips.map(t=>t.through),[7,8]);
const timedTrips=[];
for(const [i,n] of [0,0,5,5,5,5,5,5,10,10].entries())
  assert(!trip(timedTrips,i+1,i%2?0:1,n,{...stay,mode:'return'}));
assert.deepEqual(trip(timedTrips,11,1,15,{...stay,mode:'return'}).trips.map(t=>t.through),[9,11]);
const changedRoom=[],stayRoom={field:'gold',returnFields:['room'],mode:'stay',minGain:5,cycles:2};
for(const [i,room] of [1,1,2,1,1].entries()) assert(!trip(changedRoom,i+1,room,i*5,stayRoom));
assert.equal(trip(changedRoom,6,1,25,stayRoom).frame,6);
const held=[];
for(const [i,n] of [0,4,8,12,16,20].entries()) assert(!trip(held,i+1,1,n,stay));
assert(!trip(held,7,1,25,stay));
assert(!trip(held,9,1,30,stay)); // missing observation starts a new visit
assert(!trip(held,10,1,35,stay));
assert.equal(trip(held,11,1,40,stay).frame,11);
const income={...loop,flows:{'items[0]':10,fees:-2}};
assert.deepEqual(rewardFields([income]),['gold','room','key','items[0]','fees']);
for(const flows of [{},null,{gold:1},{fees:0},{fees:.5},{'items[-1]':1}])
  assert.throws(()=>rewardFields([{...loop,flows}]),/Invalid reward/);
const paid=[];
function payout(frame,gold,items,fees) {
  return rewardFailure({frame,tick:frame,state:{room:1,key:0,gold,'items[0]':items,fees}},[income],paid);
}
assert(!payout(1,100,5,0));
assert(!payout(3,113,6,1)); // +8 earned and +5 unexplained
assert(!payout(4,108,6,1)); // spend 5 at home
assert(!payout(6,121,7,2)); // refund and legitimate earnings only
assert(!payout(8,134,8,3));
const exploit=payout(10,147,9,4);
assert.deepEqual(exploit.trips.map(t=>[t.before,t.baseline,t.actual,t.gain,t.net]),
  [[121,129,134,5,60],[134,142,147,5,65]]);
assert.throws(()=>payout(11,0,Number.MAX_SAFE_INTEGER,0),/safe integer/);
const collected=[];
for (const [i,[room,gold]] of [[1,0],[1,10],[0,10],[1,15],[1,10],[0,10]].entries())
  assert(!trip(collected,i+1,room,gold));
const refund=collected.slice();
assert(!trip(refund,7,1,15));
assert(!trip(refund,8,0,15));
assert(!trip(refund,9,1,20));
assert.deepEqual(trip(collected,7,1,20).trips.map(t=>t.gain),[5,5]);
assert.throws(()=>trip([],1,1,1.2),/integer balance/);
const overflow=[];
trip(overflow,1,1,-Number.MAX_SAFE_INTEGER);
assert.throws(()=>trip(overflow,3,1,2),/Unsafe loop gain/);
const late=[];
for (let frame=1;frame<=5;frame++)
  assert(!trip(late,frame,frame%2,frame*10,{...loop,from:2}));

// Discovery should agree with an independent named rule for every
// possible room, including interleaved trips and spending between visits.
const discover={field:'gold',returnFields:['room'],returnTo:{key:0},minGain:5,cycles:2};
assert.deepEqual(rewardFields([discover]),['gold','key','room']);
for (const returnFields of [[],null,'room',['room','room'],['gold'],['key'],[''],[12]])
  assert.throws(()=>rewardFields([{...discover,returnFields}]),/Invalid reward/);
const auto=[],namedRooms=Array.from({length:4},()=>[]);
let detected=0;
for (let frame=1;frame<=4000;frame++) {
  const room=Math.floor(frame/3)%4;
  const gold=24*Math.floor(frame/16)+(frame*13)%29;
  const expected=trip(namedRooms[room],frame,room,gold,{...loop,returnTo:{room,key:0}});
  const found=trip(auto,frame,room,gold,discover);
  assert.deepEqual(found,expected);
  if (found) { detected++; auto.length=0; for (const w of namedRooms) w.length=0; }
}
assert(detected>0);
// Fractional movement within a cell is stationary. Crossing either
// boundary starts a trip, including on the negative side of zero.
const spatial={field:'gold',returnBuckets:{'pos[0]':2,'pos[1]':0.5},cycles:2,minGain:5};
assert.deepEqual(rewardFields([spatial]),['gold','pos[0]','pos[1]']);
for(const returnBuckets of [null,[],{},'x',{x:0},{x:-1},{x:Infinity},{x:'1'},{room:2},{key:3},{gold:1},{'pos[-1]':1}])
  assert.throws(()=>rewardFields([{...discover,returnBuckets}]),/Invalid reward/);
const zones=[];
function visit(frame,x,y,gold) {
  return rewardFailure({frame,tick:frame,state:{'pos[0]':x,'pos[1]':y,gold}},[spatial],zones);
}
assert(!visit(1,-1,0,0));
assert(!visit(2,-2,0.25,10));
assert(!visit(3,0,0.25,10));
assert(!visit(4,-0.25,0.4,15));
assert(!visit(5,-1,0.5,15));
const zoneFinding=visit(6,-1.75,0,20);
assert.deepEqual(zoneFinding.returnBuckets,{'pos[0]':{width:2,index:-1},'pos[1]':{width:0.5,index:0}});
assert.deepEqual(zoneFinding.trips.map(t=>[t.from,t.through,t.gain]),[[2,4,5],[4,6,5]]);
assert.deepEqual(zoneFinding.trips[0].departure,{'pos[0]':-2,'pos[1]':0.25});
assert.deepEqual(zoneFinding.trips[1].arrival,{'pos[0]':-1.75,'pos[1]':0});
assert.throws(()=>visit(7,Number.MAX_VALUE,0,20),/safe integer/);
assert.throws(()=>visit(7,1,NaN,20),/numeric progress field/);

const manyStates=[];
for (let room=0;room<rewardStateLimit;room++) trip(manyStates,room+1,room,1,discover);
assert.throws(()=>trip(manyStates,rewardStateLimit+1,-1,1,discover),/exceeded .* states/);

const farming=JSON.parse(readFileSync('tests/explore/reward-loop.json'));
const stationary=JSON.parse(readFileSync('tests/playtests/reward-stay.json'));
const localPayouts={...farming,...stationary,rewards:{}};
const streak=search('stay',localPayouts,1);
assert.equal(streak.failure.frame,120);
assert.deepEqual(streak.failure.violation.trips.map(t=>t.through),[83,101,120]);
const stayRun=out+'/stay/failure';
const stayCheck=JSON.parse(run(1,'tools/cw.mjs','check',stayRun,'tests/playtests/reward-stay.json').stdout);
assert.deepEqual({...stayCheck.failure,reason:'rewardLoop'},streak.failure.violation);
assert.equal(JSON.parse(run(1,'tools/cw.mjs','replay',stayRun).stdout).comparison.match,true);
const shortCredit={...stationary.rewardLoops[0],minGain:1,flows:{coins:9,gems:50}};
writeFileSync(out+'/stay-check.json',JSON.stringify({rewardLoops:[shortCredit]}));
const surplus=JSON.parse(run(1,'tools/cw.mjs','check',stayRun,out+'/stay-check.json').stdout);
assert.deepEqual(surplus.failure.trips.map(t=>t.gain),[1,1,1]);
for(const patch of [{within:36},{flows:{coins:10,gems:50}},{returnBuckets:{'player.pos[2]':4}}]){
  writeFileSync(out+'/stay-check.json',JSON.stringify({rewardLoops:[{...stationary.rewardLoops[0],...patch}]}));
  run(0,'tools/cw.mjs','check',stayRun,out+'/stay-check.json');
}
if(process.platform==='linux')
  assert.deepEqual(search('stay-fast',localPayouts,1,'--timeline').failure,streak.failure);
const flagged=search('farming',{...farming,rewards:{}},1);
assert.equal(flagged.failure.frame,254);
assert.deepEqual(flagged.failure.violation.trips.map(t=>[t.from,t.through,t.gain]),[[167,206,10],[222,254,50]]);
assert.ok(flagged.failure.events<flagged.failure.originalEvents);
const discovery={...farming,rewards:{},rewardLoops:[{field:'score',
  returnFields:['player.floor','checkpoint'],minGain:10,cycles:2}]};
const discovered=search('auto-rewards',discovery,1);
assert.deepEqual(discovered.failure,flagged.failure);
// The two landings share a 20-unit zone but cross an 8-unit boundary.
const wide={...discovery,rewardLoops:[{...discovery.rewardLoops[0],returnBuckets:{'player.pos[2]':20}}]};
const region=search('wide',wide,1);
assert.equal(region.failure.frame,254);
assert.deepEqual(region.failure.violation.returnBuckets,{'player.pos[2]':{width:20,index:-1}});
const savedZone=out+'/wide/failure';
const wideReport=JSON.parse(run(0,'tools/cw.mjs','diagnose',savedZone,'--offline').stdout);
assert.deepEqual(wideReport.failure.trips,region.failure.violation.trips);
run(0,'tools/cw.mjs','check',savedZone,'tests/playtests/reward-zones.json');
assert.equal(JSON.parse(run(1,'tools/cw.mjs','replay',savedZone).stdout).comparison.match,true);
if(process.platform==='linux')
  assert.deepEqual(search('wide-fast',wide,1,'--timeline').failure,region.failure);
const discoveredRun=out+'/auto-rewards/failure';
const finding=JSON.parse(run(0,'tools/cw.mjs','diagnose',discoveredRun,'--offline').stdout);
assert.deepEqual(finding.failure.returnTo,{'player.floor':1,checkpoint:0});
const detailed=JSON.parse(readFileSync(discoveredRun+'/plan.json'));
const rulePath=out+'/recheck.json';
writeFileSync(rulePath,JSON.stringify({rewardLoops:detailed.rewardLoops}));
assert.deepEqual(JSON.parse(run(1,'tools/cw.mjs','check',discoveredRun,rulePath).stdout).failure,finding.failure);
// Recheck the exact same route with declared pickup prices. Underpaying
// both pickups by one point should expose just that unaccounted surplus.
const rules=JSON.parse(readFileSync('tests/explore/pickup-payments.json'));
run(0,'tools/cw.mjs','check',out+'/farming/failure','tests/explore/pickup-payments.json');
const priced={...detailed.rewardLoops[0],flows:rules.rewardLoops[0].flows,minGain:1};
writeFileSync(rulePath,JSON.stringify({rewardLoops:[priced]}));
run(0,'tools/cw.mjs','check',discoveredRun,rulePath);
priced.flows={coins:9,gems:49};
writeFileSync(rulePath,JSON.stringify({rewardLoops:[priced]}));
const residual=JSON.parse(run(1,'tools/cw.mjs','check',discoveredRun,rulePath).stdout);
assert.deepEqual(residual.failure.trips.map(t=>t.gain),[1,1]);
if(process.platform==='linux') {
  const counterfactual=search('unearned',{...farming,rewards:{},rewardLoops:[{...farming.rewardLoops[0],
    flows:priced.flows,minGain:1}]},1,'--timeline');
  assert.deepEqual(counterfactual.failure.violation.trips,residual.failure.trips);
  run(0,'tools/cw.mjs','check',out+'/unearned/failure','tests/explore/pickup-payments.json');
}
detailed.rewardLoops[0].returnFields.push('gems');
writeFileSync(rulePath,JSON.stringify({rewardLoops:detailed.rewardLoops}));
run(0,'tools/cw.mjs','check',discoveredRun,rulePath);
writeFileSync(out+'/auto-inventory.json',JSON.stringify(detailed));
run(0,'tools/cw.mjs','test',out+'/auto-inventory.json');
if (process.platform==='linux')
  assert.deepEqual(search('auto-fast',discovery,1,'--timeline').failure,discovered.failure);
const observed=JSON.parse(readFileSync(out+'/farming/failure/plan.json'));
assert.equal(observed.rewardLoops[0].from,40);
const offline=JSON.parse(run(0,'tools/cw.mjs','diagnose',out+'/farming/failure','--offline').stdout);
assert.deepEqual(offline.failure.trips,flagged.failure.violation.trips);
// Include the collected gems in the state. The second trip spent a finite
// pickup, so the player has not returned to that same state.
observed.rewardLoops[0].returnTo.gems=0;
writeFileSync(out+'/finite.json',JSON.stringify(observed));
run(0,'tools/cw.mjs','test',out+'/finite.json');
if (process.platform==='linux') {
  const fast=search('farming-fast',{...farming,rewards:{}},1,'--timeline');
  assert.deepEqual(fast.failure,flagged.failure);
  assert.deepEqual(fast.attempts,flagged.attempts);
}
const sweep = { sweep:true,coverage:{'player.jumps':1},limits:[{field:'player.jumps',maxGain:0}] };
const coverage = search('coverage', sweep, 1);
assert.equal(coverage.failure.frame,ok.success.frame);
assert.deepEqual(coverage.failure.violation,{field:'player.jumps',reason:'maxGain',limit:0,before:0,actual:1});
assert(coverage.coverage.states.length>=2 && coverage.coverage.transitions>=1);
assert.equal(coverage.coverage.stalledRoutes.length,0);
const idle=search('idle',{...sweep,actions:[{frames:5},{buttons:['left'],frames:5}],depth:2},1);
assert.deepEqual(idle.coverage.stalledRoutes,[[0],[1]]);
if (process.platform==='linux') {
  const fast=search('coverage-fast',sweep,1,'--timeline');
  for(const key of ['attempts','coverage','failure']) assert.deepEqual(fast[key],coverage[key]);
  const beyond=search('sweep-fast',{...sweep,limits:[]},0,'--timeline');
  assert(beyond.success && beyond.attempts.length===plan.budget);
}
// The checkbox changes on every step. A two-state projection alone cannot
// tell whether the hidden toggle count still advances toward the goal.
const cycle={...JSON.parse(readFileSync('tests/explore/cycle.json')),rewards:{}};
const escaped=search('cycle',cycle,0);
assert.deepEqual(escaped.coverage.stalledRoutes,[]);
assert.deepEqual(escaped.coverage.cycles,[[{bucket:[1],prefix:[0],edges:[{to:1,attempt:1}]},{bucket:[0],prefix:[0,0],edges:[{to:0,attempt:2}]}]]);
assert.equal(escaped.recovery.summary.recovered,2);
for (const route of escaped.recovery.routes) {
  assert.equal(route.cycle,0);
  assert.equal(route.escape.frame,10);
  run(0,'tools/cw.mjs','replay',out+'/cycle/'+route.escape.recording,'--decisions');
}
const locked=search('cycle-locked',{...cycle,goal:{field:'pressed',atLeast:1},
  recovery:{...cycle.recovery,budget:4}},1);
assert.equal(locked.recovery.summary.exhausted,2);
assert.equal(locked.recovery.summary.incomplete,0);
const shortCycle=search('cycle-short',{...cycle,budget:2},1);
assert.deepEqual(shortCycle.coverage.cycles,[]);
const visibleProgress=search('cycle-counter',{...cycle,coverage:{check_on:1,toggled:1}},1);
assert.deepEqual(visibleProgress.coverage.cycles,[]);
const unprobed=search('cycle-report',{...cycle,recovery:undefined},1);
assert.deepEqual(unprobed.coverage.cycles,escaped.coverage.cycles);
if (process.platform==='linux') {
  const fast=search('cycle-fast',cycle,0,'--timeline');
  for (const key of ['coverage','recovery','success']) assert.deepEqual(fast[key],escaped[key]);
}
// A partial expansion may disprove closure even when the same bucket
// already has a fully expanded representative.
{
  const a=(path,x,extra)=>({route:[...path].map(Number),state:{x},changed:true,...extra});
  const graph=[a('0',0),a('1',1),a('00',1),a('01',0),a('10',0),a('11',1)];
  const groups=edges=>actionCycles(edges,{x:1},2);
  assert.equal(groups(graph).length,1);
  assert.deepEqual(groups(graph.slice(0,-1)),[]);
  for (const exit of [a('000',2),a('000',1,{hit:9}),a('000',1,{failure:9}),a('000',1,{quit:9})])
    assert.deepEqual(groups([...graph,exit]),[]);
  assert.equal(groups([a('0',0),a('00',0),a('01',0)]).length,1);
}
// Cross-check every four-bucket, two-action graph against transitive
// closure. The first two actions select the starting bucket via bucket 4.
{
  const ids=[0,1,2,3];
  const attempt=(route,x)=>({route,state:{x},changed:true});
  for (let mask=0;mask<65536;mask++) {
    const roots=ids.map(i=>attempt([i>>1,i%2],i));
    const list=[attempt([0],4),attempt([1],4),...roots];
    const reach=ids.map(i=>1<<i);
    for (const i of ids) for (let j=0;j<2;j++) {
      const dest=(mask>>(4*i+2*j))&3;
      reach[i]|=1<<dest;
      list.push(attempt([...roots[i].route,j],dest));
    }
    for (const k of ids) for (const i of ids) if (reach[i]&(1<<k)) reach[i]|=reach[k];
    // All members of a closed component reach exactly the same set.
    const closed=reach.filter(set=>ids.every(i=>!(set&(1<<i)) || reach[i]===set));
    const actual=actionCycles(list,{x:1},2).map(nodes=>nodes.reduce((set,n)=>set|(1<<n.bucket[0]),0));
    assert.deepEqual(actual.sort(),[...new Set(closed)].sort(),String(mask));
  }
}
console.log('ok   closed action cycles, observed exits, recovery and projected progress');

// At frame 24 the platformer still ignores the jump. Both one-action
// prefixes look stuck, but Start then South can jump on frame 40.
const escape=JSON.parse(readFileSync('tests/explore/recovery.json'));
const recovered=search('escape',escape,0);
assert.equal(recovered.coverage.stalledRoutes.length,2);
assert.equal(recovered.coverage.states.length,2);
assert.equal(recovered.coverage.transitions,1);
assert.equal(recovered.recovery.summary.recovered,2);
assert.equal(recovered.recovery.summary.trials,4);
for (const [i,route] of recovered.recovery.routes.entries()) {
  assert.deepEqual(route.prefix,[i]);
  assert.equal(route.escape.frame,40);
  assert.deepEqual(route.escape.suffix,[0,1]);
  const prefix=JSON.parse(readFileSync(out+'/escape/'+route.plan));
  const dir=out+'/escape/'+route.escape.recording;
  const witness=JSON.parse(readFileSync(dir+'/plan.json'));
  assert.deepEqual(witness.input.filter(e=>e.frame<=prefix.frames),prefix.input);
  assert.equal(prefix.frames,24);
  run(0,'tools/cw.mjs','replay',dir);
}
const noEscape={...escape,actions:[{frames:15},{buttons:['left'],frames:15,hold:2}]};
function recoveryCheck(name,patch,code) {
  const path=out+'/'+name+'.json';
  writeFileSync(path,JSON.stringify({...plan,...noEscape,...patch}));
  const result=JSON.parse(run(1,'tools/cw.mjs','explore',path,'--out',out+'/'+name).stdout);
  assert.equal(result.code,code);
  return result;
}
for (let budget=1;budget<=9;budget++) {
  const {routes,summary}=await recover({depth:2,budget},[[0],[1]],2,async()=>({frames:1}));
  assert.equal(summary.trials,Math.min(8,budget));
  for (const [i,route] of routes.entries()) {
    const n=Math.min(4,Math.ceil((budget-i)/2));
    assert.equal(route.remaining,String(4-n));
    assert.equal(route.status,n===4?'exhausted':'incomplete');
    assert.deepEqual(route.nextSuffix,[[0,0],[0,1],[1,0],[1,1]][n]);
  }
}
// Finish the second simulation first. Commits must stay in prefix order
// and the recovered prefix must never receive a speculative second trial.
{
  const events=[];
  let release;
  const ready=new Promise(resolve=>{release=resolve;});
  const result=await recover({depth:2,budget:3},[[0],[1]],2,async(prefix,suffix,i,lane)=>{
    if(i===0) await ready;
    else release();
    events.push('finish'+i);
    return {frames:1,escape:i===0?{frame:1}:undefined};
  },{workers:2,commit:(r,i)=>{events.push('commit'+i);return r;}});
  assert.deepEqual(events,['finish1','finish0','commit0','commit1','finish1','commit1']);
  assert.deepEqual(result.routes.map(r=>r.trials.length),[1,2]);
}
const large=await recover({depth:64,budget:1},[[]],2,async()=>({frames:1}));
assert.equal(large.routes[0].remaining,String(2n**65n-5n));
const mixed=recoveryCheck('mixed',{recovery:{depth:2,budget:7,required:true}},'RECOVERY_EXHAUSTED');
assert.equal(mixed.recovery.exhausted,1);
assert.equal(mixed.recovery.incomplete,1);
const pending=JSON.parse(readFileSync(mixed.report)).recovery.routes[1];
assert.deepEqual(pending.nextSuffix,[1,1]);
const nextPath=out+'/mixed/'+pending.nextPlan;
assert.equal(JSON.parse(readFileSync(nextPath)).frames,54);
run(0,'tools/cw.mjs','test',nextPath);
const complete=recoveryCheck('no-escape',{recovery:{depth:2,budget:8,required:true}},'RECOVERY_EXHAUSTED');
assert.equal(complete.recovery.exhausted,2);
assert.equal(complete.recovery.incomplete,0);
const incomplete=recoveryCheck('cut-short',{},'RECOVERY_INCOMPLETE');
assert.equal(incomplete.recovery.incomplete,2);
assert.deepEqual(JSON.parse(readFileSync(incomplete.report)).recovery.routes.map(r=>r.trials.length),[2,2]);
for(const seeded of [false,true]) {
  const dir=out+'/review-stall-'+seeded;
  const config=seeded?{...noEscape,seeds:[9,11],recovery:{...noEscape.recovery,budget:7}}:noEscape;
  writeFileSync(dir+'.json',JSON.stringify(config));
  const result=JSON.parse(run(1,'tools/cw.mjs','explore',dir+'.json','--out',dir,'--diagnose',
    ...(process.platform==='linux'?['--timeline','--jobs','2']:[])).stdout);
  assert.equal(result.code,seeded?'SEED_SEARCH_FAILED':'RECOVERY_INCOMPLETE');
  const {review}=result;
  assert.equal(review.kind,'recovery');
  assert.equal(review.seed,seeded?9:1);
  assert.equal(review.stall.status,seeded?'exhausted':'incomplete');
  assert.equal(review.stall.frame,24);
  assert.equal(review.stall.omittedActions,0);
  assert.deepEqual(review.stall.probes.map(p=>p.action),noEscape.actions);
  assert(review.stall.probes.every(p=>p.first===25 && p.last===39 && !p.coverageChanged));
  assert.deepEqual(review.stall.probes[1].changes,[]);
  assert.equal(review.retry,undefined);
  assert.equal(review.stall.probes[1].comparison.firstDifference,null);
  assert.deepEqual(review.stall.actions,[noEscape.actions[0]]);
  assert.equal(review.diagnosis.observation.state['player.jumps'],0);
  assert.deepEqual(result.next.argv,review.replay);
  const replay=JSON.parse(run(0,'tools/cw.mjs',...result.next.argv).stdout);
  assert(replay.comparison.match);
  if(seeded) assert.equal(review.stall.continuation,undefined);
  else {
    assert.deepEqual(review.stall.nextSuffix,[1,0]);
    assert.equal(review.stall.remaining,'2');
    const candidate=JSON.parse(run(0,'tools/cw.mjs',...review.stall.continuation).stdout);
    assert.equal(candidate.last.frame,54);
  }
}
// A ten-jump bucket hides a successful jump. Check the decision frame,
// the control release and the exact replay, even though recovery ran out.
{
  const dir=out+'/hidden-jump';
  const result=JSON.parse(run(1,'tools/cw.mjs','explore','tests/explore/hidden-jump.json',
    '--out',dir,'--diagnose','--refine-coverage').stdout);
  assert.equal(result.code,'RECOVERY_INCOMPLETE');
  const {retry,stall}=result.review;
  assert.deepEqual(stall.refinements.map(r=>[r.field,r.frame,r.proposed]),[
    ['player.jumps',55,1],['player.floor',55,1]]);
  assert.equal(retry.ok,false);
  assert.equal(retry.code,'GOAL_NOT_REACHED');
  assert.equal(retry.coverage.stalledRoutes,0);
  const original=JSON.parse(readFileSync('tests/explore/hidden-jump.json'));
  assert.deepEqual(JSON.parse(readFileSync(result.report)).plan,original);
  assert.deepEqual(JSON.parse(readFileSync(retry.config)),{...original,coverage:{'player.jumps':1,'player.floor':1}});
  const [start,jump]=result.review.stall.probes;
  assert.deepEqual(start.changes,[]);
  assert.deepEqual(jump.changes,[
    {field:'player.jumps',frame:55,before:0,after:1,end:1,withinBucket:true},
    {field:'player.floor',frame:55,before:1,after:0,end:1,withinBucket:true}
  ]);
  assert.equal(jump.coverageChanged,false);
  assert.equal(jump.comparison.through,69);
  assert.equal(jump.comparison.firstDifference,55);
  const why=JSON.parse(run(0,'tools/cw.mjs',...jump.comparison.why).stdout);
  assert.deepEqual(why.comparison.differences,{'player.jumps':[1,0],'player.floor':[0,1]});
  assert(jump.events.some(e=>e.frame===55 && e.subject==='jump' && e.detail==='ground jump'));
  assert(jump.events.some(e=>e.frame===57 && e.subject==='jump' && e.detail==='released'));
  assert.equal(jump.incomplete,false);
  const replay=JSON.parse(run(0,'tools/cw.mjs',...jump.replay).stdout);
  assert.equal(replay.comparison.frames,114);
  assert.equal(replay.last.state['player.jumps'],1);
}
{
  const dir=out+'/review-cycle';
  const loop=JSON.parse(readFileSync('tests/explore/cycle.json'));
  loop.recovery.budget=1;
  writeFileSync(dir+'.json',JSON.stringify(loop));
  const result=JSON.parse(run(1,'tools/cw.mjs','explore',dir+'.json','--out',dir,'--diagnose','--refine-coverage').stdout);
  assert.equal(result.review.stall.cycle,0);
  assert.deepEqual(result.review.stall.refinements,[]);
  assert.deepEqual(result.review.retry,{skipped:'no-separating-width'});
  const [click]=result.review.stall.probes;
  assert(click.coverageChanged);
  assert.deepEqual(click.changes[0],{field:'check_on',frame:6,before:1,after:0,end:0,withinBucket:false});
}
// A retry can pass while the original still fails. Clock changes shared
// by both actions must not affect the proposed widths.
{
  const dir=out+'/refine-seeds';
  const config=JSON.parse(readFileSync('tests/explore/hidden-jump.json'));
  config.seeds=[19,7];
  config.coverage['cw.tick']=1000;
  config.goal.atLeast=2;
  config.start=50;
  config.setup=[{frame:40,buttons:['start']},{frame:41}];
  writeFileSync(dir+'.json',JSON.stringify(config));
  const result=JSON.parse(run(1,'tools/cw.mjs','explore',dir+'.json','--diagnose','--refine-coverage',
    '--out',dir,'--jobs','2',...(process.platform==='linux'?['--timeline']:[])).stdout);
  assert.equal(result.code,'SEED_SEARCH_FAILED');
  assert.equal(result.recoveryFailed,2);
  assert.equal(result.review.seed,19);
  const {retry}=result.review;
  assert.equal(retry.ok,true);
  assert.equal(retry.reached,2);
  const refined=JSON.parse(readFileSync(retry.report));
  assert.deepEqual(refined.results.map(r=>[r.seed,r.frame]),[[19,110],[7,110]]);
  assert.deepEqual(refined.plan,{...config,coverage:{'player.jumps':1,'player.floor':1,'cw.tick':1000}});
}
assert.equal(separatingWidth(10,-2,-1),1.25);
assert.equal(separatingWidth(1,0.25,0.375),0.125);
assert.equal(separatingWidth(1,-1,0),undefined);
assert.equal(separatingWidth(5,3,3),undefined);
assert.equal(separatingWidth(4,2**53,2**53+2),2);
assert.equal(separatingWidth(8,2**54,2**54+4),4);
assert.equal(separatingWidth(1,2**52,2**52+1),undefined);
assert.equal(JSON.parse(run(1,'tools/cw.mjs','explore','unused.json','--refine-coverage').stdout).code,'USAGE');
recoveryCheck('invalid-cycles',{recovery:{depth:2,budget:2,cycles:1}},'INVALID_PLAN');
recoveryCheck('invalid-recovery',{recovery:{depth:1,budget:2}},'INVALID_PLAN');
const forbidden=search('escape-limit',{...escape,avoid:plan.goal},1);
assert.equal(forbidden.failure.frame,40);
assert.equal(forbidden.recovery.summary.recovered,0);
assert.equal(forbidden.failure.violation.reason,'below');
if (process.platform==='linux') {
  const ordered=search('escape-ordered',{...escape,goal:{sequence:[
    {all:[{field:'player.jumps',equals:0}]},
    {all:[{field:'player.jumps',atLeast:1}],frames:3}
  ]}},0,'--timeline');
  assert.equal(ordered.recovery.summary.recovered,2);
  for (const route of ordered.recovery.routes) {
    assert.deepEqual(route.escape.milestones,[10,42]);
    const witness=JSON.parse(readFileSync(out+'/escape-ordered/'+route.escape.recording+'/plan.json'));
    assert.deepEqual(witness.assertions.map(a=>[a.frame,a.through]),[[10,10],[40,42]]);
  }
  const fast=search('escape-fast',escape,0,'--timeline');
  for (const key of ['success','recovery','coverage','attempts'])
    assert.deepEqual(fast[key],recovered[key]);
  const concurrent=(name,config,status)=>{
    const dir=out+'/'+name;
    writeFileSync(dir+'.json',JSON.stringify({...plan,...config}));
    const response=JSON.parse(run(status,'tools/cw.mjs','explore',dir+'.json','--timeline','--jobs','2','--out',dir).stdout);
    const report=JSON.parse(readFileSync(response.report));
    assert.deepEqual(response.recoveryWork,report.recoveryWork);
    return report;
  };
  const parallel=concurrent('escape-parallel',escape,0);
  assert.deepEqual(parallel.recoveryWork,{workers:2,trialFrames:216,savedFrames:96,executedFrames:120,verificationFrames:80});
  assert.equal(recovered.recoveryWork.executedFrames,216);
  assert(parallel.recoveryWork.executedFrames<fast.recoveryWork.executedFrames);
  for(const [name,config,baseline,status] of [
    ['escape-parallel',escape,recovered,0],
    ['escape-parallel-limit',{...escape,avoid:plan.goal},forbidden,1],
    ['escape-parallel-ordered',ordered.plan,ordered,0],
    ['escape-parallel-mixed',{...noEscape,recovery:{depth:2,budget:7,required:true}},JSON.parse(readFileSync(mixed.report)),1],
    ['escape-parallel-cycle',cycle,escaped,0]
  ]) {
    const result=name==='escape-parallel'?parallel:concurrent(name,config,status);
    for(const key of ['success','failure','recovery','coverage','attempts','partial','nearest'])
      assert.deepEqual(result[key],baseline[key],name+' '+key);
    for(const route of result.recovery.routes) if(route.escape) {
      const playback=run(0,'tools/cw.mjs','replay',out+'/'+name+'/'+route.escape.recording);
      assert(JSON.parse(playback.stdout).comparison.match);
    }
  }
  const long={...JSON.parse(readFileSync('tests/explore/recovery-exhausted.json')),rewards:{}};
  const serial=search('escape-serial-long',long,1,'--timeline');
  const branched=concurrent('escape-parallel-long',long,1);
  assert.equal(branched.recovery.summary.trials,56);
  assert.equal(branched.recovery.summary.exhausted,2);
  assert.equal(branched.recoveryWork.trialFrames,50476);
  assert(branched.recoveryWork.executedFrames<serial.recoveryWork.executedFrames/2);
  for(const key of ['attempts','coverage','recovery','nearest']) assert.deepEqual(branched[key],serial[key]);
  const stopped={...noEscape,commands:'@45 quit',recovery:{depth:3,budget:12,required:true}};
  const early=concurrent('escape-parallel-stop',stopped,1);
  assert.deepEqual(early.recovery,search('escape-serial-stop',stopped,1).recovery);
  assert.equal(early.recoveryWork.trialFrames,12*45);
  assert(early.recovery.routes.every(r=>r.trials.every(t=>t.quit===45)));
}

const menu={...escape,start:1,commands:'@5 quit'};
const terminal=search('quit',menu,1);
assert.deepEqual(terminal.attempts.map(r=>r.quit),[5,5]);
assert.equal(terminal.ticks,10);
assert.equal(terminal.coverage.stalledRoutes.length,0);
if (process.platform==='linux') {
  const fast=search('quit-fast',menu,1,'--timeline');
  assert.deepEqual(fast.attempts,terminal.attempts);
}
const deadline={sweep:true,budget:6,depth:2,progress:[
  {field:'player.jumps',delta:1,within:60,when:{field:'level.ticks',atLeast:1}}
]};
const stalled=search('progress',deadline,1);
assert.equal(stalled.failure.violation.reason,'progress');
assert.equal(stalled.failure.frame-stalled.failure.violation.from,60);
assert(stalled.success);
if (process.platform==='linux') {
  const fast=search('progress-fast',deadline,1,'--timeline');
  for(const key of ['attempts','failure','success']) assert.deepEqual(fast[key],stalled[key]);
}
// The generated plan keeps the original safety rules and is independently runnable.
for (const [name,expected] of [['farming','rewardLoop'],['overpaid','balance'],['coverage','maxGain'],['forbidden','below'],['progress','progress']]) {
  const recording=out+'/'+name+'/failure';
  const replay=JSON.parse(run(1,'tools/cw.mjs','run',recording+'/plan.json').stdout);
  assert.equal(replay.code,'ASSERTION_FAILED');
  assert.equal(replay.failure.op,expected);
  const diagnosis=JSON.parse(run(0,'tools/cw.mjs','diagnose',recording).stdout);
  assert.deepEqual(replay.failure,diagnosis.failure);
}
run(0,'tools/cw.mjs','replay',out+'/jump/replay');
const delayed=search('delayed',{seed:42,commands:'@3 why recent 2',env:{TEST_GAME:'test'},
  progress:[{field:'player.jumps',within:5,delta:1}]},1);
assert.equal(delayed.failure.frame,45);
const saved=JSON.parse(readFileSync(out+'/delayed/failure/plan.json'));
assert.equal(saved.progress[0].from,40);
assert.equal(saved.seed,42);
assert.equal(saved.env.TEST_GAME,'test');
assert.equal(saved.commands,'@3 why recent 2');
assert.match(readFileSync(out+'/delayed/failure/native.log','utf8'),/start cmd: why recent 2/);
const exhausted = search('budget', { budget: 1 }, 1);
assert.equal(exhausted.attempts.length, 1);
assert.equal(exhausted.success, undefined);

for (const [name,status,code] of [['named',0],['budget',1,'GOAL_NOT_REACHED'],['coverage',1,'LIMIT_VIOLATION']]) {
  const command=run(status,'tools/cw.mjs','explore',out+'/'+name+'.json','--out',out+'/cli-'+name,
    ...(process.platform==='linux'?['--timeline']:[]));
  const response=JSON.parse(command.stdout);
  assert.equal(response.code,code);
  assert.equal(response.ok,!status);
  if (response.failure || response.nearest) {
    const point=response.failure??response.nearest;
    assert.equal(response.next.argv[0],'inspect');
    assert.equal(JSON.parse(run(0,'tools/cw.mjs',...response.next.argv).stdout).frame,point.frame);
  }
  const expected=JSON.parse(readFileSync(out+'/'+name+'/report.json'));
  const actual=JSON.parse(readFileSync(response.report));
  assert.deepEqual(actual.attempts,expected.attempts);
  assert.deepEqual(actual.coverage,expected.coverage);
}

const left = { engine: 'A', revision: 'a', model: 'fixture', task: 'jump', trial: '1',
  accepted: true, inputTokens: 4, cachedInputTokens: 1, outputTokens: 5, costUSD: .01,
  tools: 2, interventions: 0, elapsedMs: 150, limitMs: 500, evidence: 'a.log',
  protocol: 'fixture', promptHash: 'a'.repeat(64), machine: 'test' };
const right = { ...left, engine: 'B', revision:'b', evidence: 'b.log' };
function score(rows, status) {
  const file = out + '/test.jsonl';
  writeFileSync(file, rows.map(a => JSON.stringify(a)).join('\n'));
  return run(status, 'tools/agent-score.mjs', file, '--paired');
}
const result = JSON.parse(score([left, right, { ...left, trial: '2' },
  { ...right, trial: '2', accepted: false }], 0).stdout);
assert.equal(result.sides[1].accepted, 1);
assert.equal(result.sides[1].chargedMs, 650);
assert.deepEqual(result.tasks[0].tokens, [9,9]);
assert.equal(result.tasks[1].tokens, undefined);
assert.equal(result.comparison.ratios.chargedMs.estimate,150/650);
assert.equal(result.comparison.ratios.chargedMs.interval95,null);
assert(result.comparison.ratios.costUSD.undefinedSamples>0);
const fast = {...left,costUSD:.005,elapsedMs:75};
const matched = [fast,right,{...fast,trial:'2'},{...right,trial:'2'}];
const ratios = JSON.parse(score(matched,0).stdout).comparison.ratios;
assert.deepEqual(ratios.costUSD.interval95,[.5,.5]);
assert.deepEqual(ratios.chargedMs.interval95,[.5,.5]);
assert.deepEqual(ratios.tokens.interval95,[1,1]);
const noWins = matched.map(r=>({...r,accepted:false}));
assert.equal(JSON.parse(score(noWins,0).stdout).comparison.ratios.costUSD.estimate,null);
score(matched.map(r=>r.trial==='2'?{...r,machine:'different'}:r),1);
for (const change of [{ trial: '2' }, { promptHash: 'b'.repeat(64) }, { model: 'other' },
  { machine: 'other' }, { limitMs: 600 }, { protocol: '' }]) score([left, { ...right, ...change }], 1);
const suite = JSON.parse(readFileSync('tests/agent-tasks.json'));
const all = [];
for (const t of suite) for (const trial of ['1','2','3']) for (const base of [left,right])
  all.push({ ...base, engine:base===left?'cartwheel':'godot', trial, task: t.task, limitMs: 1800000, checks: t.checks.map(() => true),
    promptHash: createHash('sha256').update(t.prompt).digest('hex') });
const receipts = out + '/suite.jsonl';
function grade(status) {
  writeFileSync(receipts, all.map(a => JSON.stringify(a)).join('\n'));
  return run(status, 'tools/agent-score.mjs', receipts, '--paired', '--suite');
}
assert.equal(JSON.parse(grade(0).stdout).tasks.length, 12);
all[0].checks[0] = false;
grade(1);
all[0].accepted = false;
// Exercise a complete synthetic evidence bundle, including a timeout.
function save(a,name,value) {
  const bytes = typeof value === 'string' ? value : JSON.stringify(value);
  writeFileSync(resolve(out,a.evidence,name),bytes);
  a.sha256[name] = createHash('sha256').update(bytes).digest('hex');
}
for (const [i,a] of all.entries()) {
  a.evidence = 'trial-'+i;
  mkdirSync(resolve(out,a.evidence));
  a.sha256 = {};
  save(a,'usage.json',{...a,session:String(i)});
  if (!a.accepted) { save(a,'failure.log','timeout'); continue; }
  const report = {version:1,task:a.task,engine:a.engine,ok:true,errors:[]};
  if(a.task==='jump'||a.task==='race') {
    Object.assign(report,controlFixture(resolve(out,a.evidence),a.task,a.engine,a.sha256));
  } else if(a.task==='pickups') {
    Object.assign(report,{seeds:[0,1],input:[{frame:1,buttons:['right']},{frame:33,buttons:[]}],
      results:[{pickup:192},{pickup:448}]});
    report.results=pickupResults(report);
  } else {
    delete report.errors;
    report.mode='starter';
    report.results=pickupResults(report);
    save(a,'starter.json',report);
    report.mode='fixed';
    report.results=pickupResults(report);
  }
  save(a,'report.json',report);
  save(a,'build','fixture');
}
function audit(status) {
  writeFileSync(receipts, all.map(a => JSON.stringify(a)).join('\n'));
  return run(status,'tools/agent-score.mjs',receipts,'--paired','--suite','--verify-evidence');
}
assert.equal(JSON.parse(audit(0).stdout).evidence.verifiedAttempts,24);
// Simulate an evaluator importing client records. These are fixture
// sessions only, never actual measurements of an agent or its cost.
{
  const cli='tools/agent-suite.mjs',root=resolve(out,'pilot'),config=resolve(out,'config.json');
  writeFileSync(config,JSON.stringify({cartwheel:'a',godot:'b',machine:'test',model:'fixture',
    toolAccess:'fixture',cachePolicy:'fixture',grading:'fixture'}));
  const init=JSON.parse(run(0,cli,'init',root,config).stdout);
  assert.equal(init.pending.length,24);
  run(1,cli,'init',root,config);
  const {attempts}=JSON.parse(readFileSync(resolve(root,'schedule.json')));
  assert.equal(attempts.length,24);
  assert.deepEqual(attempts.map(a=>a.expected.engine),Array(6).fill(['cartwheel','godot','godot','cartwheel']).flat());
  for(const {evidence,expected} of attempts) {
    const dir=resolve(root,evidence);
    const a=all.find(r=>r.task===expected.task && r.engine===expected.engine && r.trial===expected.trial);
    const text=readFileSync(resolve(dir,'prompt.txt'));
    assert.equal(createHash('sha256').update(text).digest('hex'),expected.promptHash);
    assert.equal(expected.revision,a.revision);
    for(const name of Object.keys(a.sha256))
      copyFileSync(resolve(out,a.evidence,name),resolve(dir,name));
    writeFileSync(resolve(dir,'checks.json'),JSON.stringify(a.checks));
  }
  const target=resolve(root,'receipts.jsonl');
  assert.match(run(1,cli,'collect',root).stderr,/Unexpected protocol/);
  for(const {evidence} of attempts) {
    const file=resolve(root,evidence,'usage.json');
    const usage=JSON.parse(readFileSync(file));
    writeFileSync(file,JSON.stringify({...usage,protocol:init.protocol}));
  }
  const first=resolve(root,attempts[0].evidence);
  writeFileSync(resolve(first,'checks.json'),'[true]');
  assert.match(run(1,cli,'collect',root).stderr,/boolean/);
  writeFileSync(resolve(first,'checks.json'),JSON.stringify(all[0].checks));
  writeFileSync(resolve(first,'prompt.txt'),'unexpected');
  assert.match(run(1,cli,'collect',root).stderr,/Changed prompt/);
  writeFileSync(resolve(first,'prompt.txt'),attempts[0].prompt);
  assert(!existsSync(target));
  assert.equal(JSON.parse(run(0,cli,'collect',root).stdout).verifiedAttempts,24);
  const sealed=readFileSync(target,'utf8');
  const rows=sealed.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.length,24);
  assert.equal(rows[0].accepted,false);
  assert(!Object.hasOwn(rows[0],'session'));
  assert.equal(JSON.parse(run(0,cli,'status',root).stdout).sealed,true);
  run(1,cli,'collect',root);
  assert.equal(readFileSync(target,'utf8'),sealed);
  writeFileSync(resolve(first,'checks.json'),'[]');
  assert.match(run(1,'tools/agent-score.mjs',target,'--paired','--suite','--verify-evidence').stderr,/checksum mismatch/);
}
for(const task of suite) {
  const attempt=all.find(a=>a.task===task.task && a.accepted);
  const original=JSON.parse(readFileSync(resolve(out,attempt.evidence,'report.json')));
  const broken=structuredClone(original);
  if(task.task==='jump') broken.results[1].sha256='a'.repeat(64);
  if(task.task==='race') broken.results.at(-1).ticks[7]=67;
  // Change a control, then recompute both hashes. The gameplay checks
  // must still reject the evidence even with a consistent summary.
  if (['race','jump'].includes(task.task)) {
    const race=task.task==='race', row=original.results.at(-1), file=row.name+'.trace.json';
    const planName=row.name+'.json';
    const plan=JSON.parse(readFileSync(resolve(out,attempt.evidence,planName)));
    save(attempt,planName,{...plan,frames:plan.frames-1});
    assert.match(audit(1).stderr,/Control plan mismatch/);
    save(attempt,planName,plan);
    const text=readFileSync(resolve(out,attempt.evidence,file),'utf8');
    const frames=JSON.parse(text);
    if (race) frames[4][9]=1;
    else frames.at(-1)[2]=0;
    save(attempt,file,JSON.stringify(frames)+'\n');
    const tampered=structuredClone(original);
    tampered.results.at(-1).sha256=attempt.sha256[file];
    save(attempt,'report.json',tampered);
    assert.match(audit(1).stderr,/Invalid (race|jump) observations/);
    save(attempt,file,text);
    save(attempt,'report.json',original);
    if (race) {
      save(attempt,'hold-7.check.json',{status:0,stdout:'[]'});
      assert.match(audit(1).stderr,/incorrect stuck driver/);
      save(attempt,'hold-7.check.json',{status:1,stdout:'[7]'});
      const old=attempt.sha256['grid.png'],path=resolve(out,attempt.evidence,'grid.png');
      const png=readFileSync(path);
      const damaged=Buffer.from(png);
      damaged[damaged.length-1]^=1;
      assert.throws(()=>raceCapture(damaged,'broken.png'),/invalid PNG chunk/);
      assert.throws(()=>raceCapture(png.subarray(0,png.length-12),'short.png'),/missing PNG end/);
      copyFileSync(resolve(out,attempt.evidence,'rendered.png'),path);
      attempt.sha256['grid.png']=attempt.sha256['rendered.png'];
      assert.match(audit(1).stderr,/unchanged image/);
      writeFileSync(path,png);
      attempt.sha256['grid.png']=old;
    }
  }
  if(task.task==='pickups') broken.results[2].collected=null;
  if(task.task==='repair') broken.results[0].final[3]++;
  for(const report of [broken,{...original,results:[{}]}]) {
    save(attempt,'report.json',report);
    assert.match(audit(1).stderr,/Incompatible grader/);
  }
  save(attempt,'report.json',original);
}
all[1].inputTokens++;
assert.match(audit(1).stderr,/Usage mismatch inputTokens/);
all[1].inputTokens--;
save(all[1],'usage.json',{...all[1],session:'0'});
assert.match(audit(1).stderr,/reused session/);
save(all[1],'usage.json',{...all[1],session:'1'});
writeFileSync(resolve(out,all[1].evidence,'build'),'tampered');
assert.match(audit(1).stderr,/checksum mismatch/);
save(all[1],'build','fixture');
save(all[1],'report.json',{version:1,task:'race',engine:'B',ok:true,results:[{}]});
assert.match(audit(1).stderr,/Incompatible grader/);
grade(0);
all.pop();
grade(1);
console.log('ok   bounded exploration, failed objective, reduced reproduction and paired receipts');
