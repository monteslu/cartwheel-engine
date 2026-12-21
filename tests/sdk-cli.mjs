// Run against the external glTF game configured by scripts/sdk-host-check.sh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { renameSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const [install, work, target] = process.argv.slice(2);
const sdk = resolve(install), cwd = resolve(work);
const load=spawnSync(process.execPath,[join(sdk,'tools/bench-world.mjs'),'16','3','--dense','--delta',
  '--compact','--recover','--spectators','4'],{cwd,encoding:'utf8',timeout:30000});
assert.equal(load.status,0,load.error?.message || load.stderr);
const world=JSON.parse(load.stdout);
assert.equal(world.forwarded,16*19*3);
assert.equal(world.deliveryMs.lastRecipient.samples,16*3);
assert.equal(world.resumed,5);
const race=spawnSync(process.execPath,[join(sdk,'tools/bench-arena.mjs'),'16','8'],
  {cwd,encoding:'utf8',timeout:30000});
assert.equal(race.status,0,race.error?.message || race.stderr);
const arena=JSON.parse(race.stdout);
assert(arena.ok && arena.awards && arena.departures && arena.deltas);
assert.equal(arena.checks,16*16*8);
const call=(...args)=>invoke(true,...args);
function invoke(ok,...args) {
  const r = spawnSync(process.execPath, [join(sdk, 'tools/cw.mjs'), ...args],
    { cwd, encoding: 'utf8', timeout: 90000 });
  assert.equal(r.status, ok ? 0 : 1, r.error?.message || r.stderr || r.stdout);
  const result = JSON.parse(r.stdout);
  assert.equal(result.ok, ok);
  if (result.dir) assert.equal(dirname(result.dir), join(cwd, 'out/playtests'));
  return result;
}
const caps = call('capabilities');
assert.equal(caps.assets.instances.setting,'mesh.expand_instances');
assert.deepEqual(caps.assets.growthLimits,['previewCallsGrowth','previewTrianglesGrowth','previewGpuMsGrowth','previewResourceBytesGrowth','previewTextureBytesGrowth','previewGeometryBytesGrowth']);
assert(caps.assets.textureLimits.includes('webgpuBc7Bytes'));
assert.deepEqual(caps.assets.sceneLimits,['sceneTriangles','scenePrimitives','unsupportedInstanceNodes']);
assert.deepEqual(caps.rewardLoops.mode,['return','stay']);
assert.match(caps.rewardLoops.within,/frames/);
assert.match(caps.rewardLoops.returnBuckets,/floor/);
assert.equal(caps.optimize.assetOwners.max,4);
assert(caps.optimize.memoryLimits.includes('peakAssetBytes'));
assert.equal(caps.visual.strokeCheck.properties.minContrast.default,4.5);
assert.equal(caps.visual.glyphCheck.properties.minCoverage.default,0.9);
assert.deepEqual(caps.visual.markerCheck.required,['radius']);
const dots=Buffer.alloc(32*32*3,255);
const checkDot=()=>{
  writeFileSync(join(cwd,'dot.ppm'),Buffer.concat([Buffer.from('P6\n32 32\n255\n'),dots]));
};
writeFileSync(join(cwd,'dot.json'),JSON.stringify({
  version:1,markers:[{name:'Port',center:[16,16],radius:4}],
  frames:[{frame:1,actual:'dot.ppm'}]
}));
checkDot();
assert.equal(invoke(false,'visual','dot.json').issues[0].issue,'low marker contrast');
dots.fill(0,(16*32+16)*3,(16*32+17)*3);
checkDot();
assert.equal(call('visual','dot.json').frames[0].markers[0].visibleSectors,8);
assert.equal(caps.netbench.version,1);
writeFileSync(join(cwd,'mesh.json'),JSON.stringify({
  version:1,workload:'rollback',transport:'udp',players:8,rounds:720,delayTicks:2
}));
const mesh=call('netbench','mesh.json');
assert(mesh.median.wallConfirmationP99Ms>0 && mesh.trials[0].counts.receivedPackets>0);
assert(mesh.trials[0].counts.commonTicks>=540 && mesh.trials[0].counts.corrections>0);
assert(mesh.median.localApplyP95Ms>0 && mesh.median.confirmationP99Ms>=mesh.median.localApplyP99Ms);
assert.deepEqual(call('netbench','mesh.json','--offline','--against',mesh.dir).trials,mesh.trials);
writeFileSync(join(cwd,'network-plan.json'),JSON.stringify({
  version:1,workload:'authority',players:8,workers:2,rounds:4,limits:{relayMiB:0}
}));
const network=invoke(false,'netbench','network-plan.json');
assert.equal(network.code,'NETWORK_BUDGET');
assert.equal(network.trials[0].counts.consumed,32);
const stored=invoke(false,'netbench','network-plan.json','--against',network.dir,'--offline');
assert.deepEqual(stored.trials,network.trials);
assert.equal(caps.validate.version,1);
assert.equal(caps.sdk.target, target);
assert.equal(caps.timing.offline,true);
writeFileSync(join(cwd,'sdk-trace.json'),JSON.stringify({
  otherData:{engine:'cartwheel',frames:1,first_frame:0},
  traceEvents:[{cat:'frame',name:'frame',ph:'X',tid:0,ts:0,dur:24000,
    args:{frame:0,tick:0,ticks:1,cpu_ms:24,wall_ms:25,wall_complete:true}}]
}));
assert.equal(call('timing','sdk-trace.json','stalls','--budget-ms','16.7').window.longestRun,1);
assert.equal(call('docs','node:Water3D.position').items[0].owner,'Node3D');
assert.match(call('docs','guide:input#actions-and-bindings').text,/cw_input_load_bindings/);
const timingReport=call('timing','sdk-trace.json','worst','--budget-ms','16.7');
assert.equal(timingReport.overBudget,true);
assert.equal(timingReport.gaps.afterCpuMs,1);
assert.equal(caps.protocol.version,1);
assert.deepEqual(invoke(false,'test','--bogus').next.argv,['capabilities','test']);
assert.equal(invoke(false,'simulate','--wokers=2').suggestions[0].name,'workers');
assert.deepEqual(invoke(false,'simluate').next.argv,['capabilities','simulate']);
const modules=target==='linux-'+process.arch && process.platform==='linux';
assert.equal(call('capabilities','explore').options.dev,modules?'boolean':undefined);
const exploreSchema=call('capabilities','explore','--schema').schemas;
assert.equal(exploreSchema.response.properties.command.const,'explore');
assert.equal(Object.hasOwn(exploreSchema.input.properties.options.properties,'dev'),modules);
assert.deepEqual(call('capabilities','test').plan,caps.plan);
assert.equal(call('capabilities','verify').options.all,'boolean');
assert.equal(call('capabilities','publish').options['dry-run'],'boolean');
assert.equal(caps.retest.usage.includes('--dev'),modules);
assert.equal(caps.explore.usage.includes('--dev'),modules);
assert.equal('dev' in caps.commands,modules);
if (!modules) {
  assert.equal(invoke(false,'explore','search.json','--dev').code,'UNSUPPORTED');
  assert.equal(invoke(false,'retest','run','--dev').code,'UNSUPPORTED');
}
assert.ok(existsSync(join(sdk,'tools/verify-exploration.mjs')));
assert(caps.capture.usage.includes('violations'));
assert.ok(caps.configured && caps.sdk.version && caps.sdk.commit);
assert.ok('new' in caps.commands && caps.plan.optional.includes('project'));
assert.equal(call('docs', 'cw_node_new').items[0].name, 'cw_node_new');
assert.ok(existsSync(join(sdk,'bin',target==='windows-x64'?'cwpreview.exe':'cwpreview')));
assert.deepEqual(caps.geometry.partitions,['median','boundary']);
assert.equal(invoke(false,'geometry','unused.glb','--partition','invalid').code,'USAGE');
assert.match(caps.assets.usage,/--turntable/);
const fitted=call('assets','game/roots.txt','--ragdoll','models/CesiumMan.glb','--parts','8');
assert.ok(fitted.totals.triangles>0 && fitted.totals.meshBytes>0);
assert.equal(fitted.ragdoll.count,8);
assert.deepEqual(fitted.ragdoll.roots,['Skeleton_torso_joint_1']);
for(const file of ['ragdoll.png','ragdoll.h']) assert(existsSync(join(fitted.dir,file)));
if (process.env.CW_HOST_CHECK_RUN !== '0') {
  const plan = { version: 1, app: 'hostcheck', frames: 30, input: [{ frame: 2, keys: ['f8'] }],
    assertions: [{ frame: 30, field: 'cw.tick', equals: 30 }] };
  writeFileSync(join(cwd, 'sdk-check.json'), JSON.stringify(plan));
  assert.equal(call('validate','sdk-check.json','--strict').totalFrames,plan.frames);
  const run = call('test', 'sdk-check.json');
  const why=call('why',run.dir,'2');
  assert.deepEqual(why.input,plan.input[0]);
  assert.deepEqual(why.changed['cw.tick'],[1,2]);
  assert.equal(run.last.tick, 30);
  writeFileSync(join(cwd,'miss.json'),JSON.stringify({...plan,assertions:[{frame:7,field:'cw.tick',equals:8}]}));
  const miss=invoke(false,'test','miss.json','--diagnose','--minimize','--trials','4');
  assert.equal(miss.code,'ASSERTION_FAILED');
  assert.equal(miss.review.route.frame,7);
  assert.equal(miss.review.reduction.retained,0);
  assert.deepEqual(invoke(false,...miss.next.argv).failure,miss.failure);
  call('replay', run.dir, '--build-dir', 'build/native');
  const search={app:'hostcheck',actions:[{frames:10}],depth:2,budget:2,goal:{sequence:[
    {all:[{field:'cw.tick',equals:8}]},
    {all:[{field:'ticks',atLeast:9},{field:'cw.tick',atMost:13}],frames:5}
  ]}};
  writeFileSync(join(cwd,'ordered.json'),JSON.stringify(search));
  writeFileSync(join(cwd,'short.json'),JSON.stringify({...search,goal:{field:'cw.tick',atLeast:21}}));
  const short=invoke(false,'explore','short.json');
  assert.equal(short.code,'GOAL_NOT_REACHED');
  assert.equal(short.nearest.distance,1);
  assert.equal(call('replay',join(short.dir,short.nearest.recording)).comparison.frames,20);
  writeFileSync(join(cwd,'layouts.json'),JSON.stringify({...search,seeds:[9,3],start:8,
    generation:{fields:['ticks'],frame:8,minDistinct:1}}));
  const layouts=call('explore','layouts.json','--jobs','2');
  assert.equal(layouts.reached,2);
  assert.deepEqual(layouts.generation.duplicates,[[9,3]]);
  const checkLayouts=['explore','layouts.json','--jobs','2','--against',layouts.report];
  const checked=call(...checkLayouts,'--replay-baseline');
  assert.equal(checked.generation.passed,true);
  assert.deepEqual(checked.comparison.replays,{checked:2,skipped:[],lost:[],diverged:[]});
  assert.deepEqual(JSON.parse(readFileSync(layouts.report)).results.map(r=>r.seed),[9,3]);
  writeFileSync(join(cwd,'partial.json'),JSON.stringify({...search,budget:1}));
  writeFileSync(join(cwd,'short-stage.json'),JSON.stringify({...search,actions:[{frames:5}]}));
  const preflight=invoke(false,'explore','short-stage.json','--validate','--strict','--attempts','1');
  assert.equal(preflight.code,'PLAN_WARNINGS');
  assert.equal(preflight.warnings[0].shortfall,1);
  const partial=invoke(false,'explore','partial.json','--diagnose','--minimize');
  assert.equal(partial.review.route.frame,10);
  assert.equal(partial.review.goal.remainingFrames,3);
  assert.equal(partial.code,'GOAL_NOT_REACHED');
  assert.equal(partial.partial.frame,10);
  assert.equal(partial.partial.progress.remainingFrames,3);
  assert.deepEqual(JSON.parse(readFileSync(partial.report)).attempts[0].goalGaps,{ticks:0,'cw.tick':0});
  assert.equal(call('replay',join(partial.dir,partial.partial.recording)).comparison.frames,10);
  const route=call('explore','ordered.json');
  assert.deepEqual(route.success.milestones,[8,13]);
  assert.equal(call('replay',join(route.dir,route.success.recording)).comparison.frames,13);
  if (modules) {
    writeFileSync(join(cwd,'siblings.json'),JSON.stringify({...search,actions:[{frames:10},{frames:9}]}));
    const siblings=call('explore','siblings.json','--timeline','--jobs','2','--attempts','4');
    assert.equal(siblings.workers,2);
    assert.deepEqual(siblings.success.milestones,[8,13]);
    assert.equal(siblings.discarded,1);
    const fast=call('dev','sdk-check.json');
    assert.equal(fast.mode,'module');
    assert.equal(fast.last.tick,30);
    const failedModule=invoke(false,'dev','miss.json');
    assert.equal(failedModule.code,'ASSERTION_FAILED');
    const smaller=call('minimize',failedModule.dir,'--timeline');
    assert.equal(smaller.timeline.verifiedFrames,7);
    assert.equal(smaller.retained,0);
    const replayed=invoke(false,'replay',smaller.dir);
    assert.equal(replayed.binary,failedModule.binary);
    assert.deepEqual(replayed.failure,failedModule.failure);
    call('verify',fast.dir);
    assert.deepEqual(call('explore','ordered.json','--dev').success.milestones,[8,13]);
  }
  const study={version:1,seeds:[3,9],variants:[{
    name:'clock',plan:{version:1,app:'hostcheck',frames:30,fields:['ticks']},
    stages:[{name:'start',all:[{field:'ticks',atLeast:1}]},
      {name:'steady',frames:3,all:[{field:'ticks',atLeast:2}]}],
    win:{field:'cw.tick',equals:30}
  }]};
  writeFileSync(join(cwd,'study.json'),JSON.stringify(study));
  const timing={...study.variants[0],from:10,through:12,early:1,late:1};
  delete timing.name;
  timing.plan={...timing.plan,input:[{frame:10,keys:['a']},{frame:12}]};
  writeFileSync(join(cwd,'timed.json'),JSON.stringify({version:1,seeds:[3],timing}));
  assert.deepEqual(call('balance','timed.json').timing.original,{from:-1,through:1,frames:3});
  const baseline=call('balance','study.json','--traces','--jobs','2');
  assert.deepEqual(baseline.variants[0].stages.map(s=>s.medianFrames),[1,3]);
  const compare=['balance','study.json','--against',baseline.report,'--strict'];
  assert.equal(call(...compare).variants[0].regression.changedTraces,0);
  if (target === 'linux-x64') {
    // In the disposable host-check game, skip one tick. Restore the source
    // before rebuilding the release cart and exercising the graphics host.
    const source = join(cwd, 'game/main.c'), clean = readFileSync(source, 'utf8');
    const broken = clean.replace('a->ticks++;', 'a->ticks += a->ticks == 7 ? 2 : 1;');
    assert.notEqual(broken, clean);
    plan.assertions = [{frame: 8, field: 'ticks', equals: 8}, {frame: 30, field: 'ticks', equals: 30}];
    const save = () => writeFileSync(join(cwd, 'bug.json'), JSON.stringify(plan));
    let bad, late, batch, drifting, change;
    try {
      writeFileSync(source, broken);
      save();
      bad = invoke(false, 'test', 'bug.json');
      assert.equal(bad.failure.frame, 8);
      const altered=invoke(false,...checkLayouts);
      assert.equal(altered.code,'GENERATION_FAILED');
      assert.deepEqual(altered.generation.changed,[9,3]);
      assert.equal(altered.reached,2);
      assert.deepEqual(JSON.parse(readFileSync(altered.report)).results[0].layout.changed,['ticks']);
      const changed=invoke(false,...compare);
      assert.equal(changed.code,'BALANCE_REGRESSION');
      assert.equal(changed.variants[0].wins,2);
      change=changed.variants[0].regression.first;
      assert.equal(change.seed,3);
      assert.equal(change.frame,8);
      assert.deepEqual(change.fields.ticks,[8,9]);
      // A passing control watches the engine clock. A stricter one also
      // observes the changed game clock, so its trace must diverge.
      const control = {assertions:[{frame:30,field:'cw.tick',equals:30}]};
      const cases = (fields) => {
        writeFileSync(join(cwd, 'cases.json'), JSON.stringify([{...control,fields},{}, {seed:9}]));
        return invoke(false, 'test', 'bug.json', '--cases', 'cases.json', '--jobs', '2');
      };
      batch = cases([]);
      drifting = cases(['ticks']);
      assert.equal(batch.failed, 2);
      assert.equal(batch.results[0].ok, true);
      plan.assertions[1].equals = 31;
      save();
      late = invoke(false, 'run', 'bug.json');
    } finally {
      writeFileSync(source, clean);
    }
    if (modules) {
      // Retest a copied recording with the producer's whole build tree absent.
      const original=join(cwd,'build/native'), moved=join(cwd,'build/producer');
      renameSync(original,moved);
      try {
        assert.equal(call('diagnose',bad.dir,'--offline').failure.frame,8);
        const local=join(cwd,'build/consumer');
        const config=spawnSync('cmake',['-S',join(cwd,'game'),'-B',local,'-G','Ninja',
          '-DCMAKE_BUILD_TYPE=Release','-Dcartwheel_DIR='+join(sdk,'lib/cmake/cartwheel')],{encoding:'utf8'});
        assert.equal(config.status,0,config.stderr);
        const repaired=call('retest',bad.dir,'--dev','--build-dir',local);
        assert.equal(repaired.repair.fixed,true);
        assert.equal(JSON.parse(readFileSync(join(repaired.dir,'plan.json'))).build,local);
        call('verify',repaired.dir);
        const retry=call('retest',batch.dir,'--dev','--build-dir',local,'--jobs','2');
        assert.equal(retry.repaired,2);
        call('verify',retry.dir,'--jobs','2');
        assert(!existsSync(original));
      } finally {
        renameSync(moved,original);
      }
    }
    const fixed = call('retest', bad.dir, '--build-dir', 'build/native', '--decisions');
    assert(fixed.repair.repeat.stateMatch);
    assert.deepEqual(fixed.repair.repeat.decisions,{complete:true,firstDifference:null});
    const offline=call('diagnose',bad.dir,'--offline','--against',fixed.dir);
    assert.equal(offline.failure.frame,8);
    assert.equal(offline.comparison.sameBinary,false);
    assert.equal(offline.comparison.inputChanges,0);
    assert.deepEqual(offline.comparison.firstDifference.fields.ticks,[9,8]);
    assert.equal(fixed.repair.fixed, true);
    assert.equal(fixed.repair.previousBinary, bad.binary);
    assert.notEqual(fixed.binary, bad.binary);
    assert.deepEqual(fixed.comparison.fields.ticks, [9, 8]);
    assert.equal(fixed.comparison.frame, 8);
    assert.equal(fixed.repair.repeat.frames, 30);
    assert.equal(invoke(false, 'replay', bad.dir).code, 'BINARY_CHANGED');
    assert.equal(invoke(false, 'verify', bad.dir).code, 'DIVERGED');
    const regression = invoke(false, 'retest', late.dir);
    assert.equal(regression.failure.frame, 30);
    assert.equal(regression.repair.fixed, false);
    call('replay', fixed.dir);
    const repaired = call('retest', batch.dir, '--jobs', '2', '--build-dir', 'build/native');
    assert.equal(repaired.repaired, 2);
    assert.equal(repaired.results[0].comparison.match, true);
    assert.equal(repaired.results[2].repair.repeat.frames, 30);
    assert.equal(invoke(false, 'retest', repaired.dir).code, 'NO_FAILURE');
    const drift = invoke(false, 'retest', drifting.dir, '--jobs', '2');
    assert.equal(drift.code, 'DIVERGED');
    assert.equal(drift.repaired, 2);
    assert.equal(drift.failed, 1);
    assert.equal(drift.first.index, 0);
    assert.equal(drift.first.comparison.frame, 8);
    call('verify', repaired.dir, '--jobs', '2');
    assert(call('retest',change.recording).repair.fixed);
    assert.equal(call(...compare).variants[0].regression.changedTraces,0);
  }
}
assert.ok(!existsSync(join(sdk, 'out')));
console.log('SDK command checks passed on', target);
