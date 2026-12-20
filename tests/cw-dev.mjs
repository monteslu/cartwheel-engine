// Source-only Linux module smoke test. Keep the JSON driver open across
// edits, broken builds, bad plans and a packed input mapping change.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { existsSync, appendFileSync, cpSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform!=='linux') process.exit(0);
const tiny=process.argv.includes('--tcc');
const flags=tiny?['--tcc']:[];
const target=tiny?'relay_pickups_tiny':'relay_pickups_dev';
const dir=mkdtempSync(join(tmpdir(),'cw-dev-')),cli=resolve('tools/cw.mjs');
const project=join(dir,'game'),plan=join(dir,'plan.json');
cpSync('tests/agent-repair/cartwheel',project,{recursive:true});
const source=join(project,'src/main.c'),original=readFileSync(source,'utf8');
const settings=join(project,'project.cwproj'),mapping=readFileSync(settings,'utf8');
const config={version:1,project:'game',app:'relay_pickups',frames:12,fields:['game.score','game.remaining'],
  assertions:[{frame:1,field:'game.x',equals:68}],input:[{frame:1,buttons:['right']}]};
const save=()=>writeFileSync(plan,JSON.stringify(config));
save();
const driver=spawn(process.execPath,[cli,'dev',plan,...flags,'--stdio','--elapsed-budget-ms','600000','--out',join(dir,'runs')],{stdio:['pipe','pipe','inherit'],timeout:600000});
const closed=once(driver,'close');
const lines=createInterface({input:driver.stdout})[Symbol.asyncIterator]();
let seq=0;
async function request(code,options={}) {
  driver.stdin.write(JSON.stringify({id:++seq,...options})+'\n');
  const result=JSON.parse((await lines.next()).value);
  assert.equal(result.id,seq);
  assert.equal(result.elapsedBudget.scope,'request');
  assert.equal(result.elapsedBudget.met,true);
  assert.equal(result.code,code,JSON.stringify(result));
  assert.equal(result.ok,!code);
  return result;
}
function run(command,path,code,...args) {
  const r=spawnSync(process.execPath,[cli,command,path,...args],{encoding:'utf8',timeout:180000});
  assert.equal(r.status,code?1:0,r.stdout+r.stderr);
  const result=JSON.parse(r.stdout);
  assert.equal(result.code,code);
  return result;
}
try {
  for (const line of ['{','null']) {
    driver.stdin.write(line+'\n');
    const error=JSON.parse((await lines.next()).value);
    assert.equal(error.category,'usage');
    assert.deepEqual(error.next.argv,['capabilities']);
  }
  const first=await request();
  assert(first.compilation.lockMs>=0);
  assert(first.compilation.configureMs>=0 && first.compilation.configureMs<=first.compilation.ms);
  assert(first.totalMs>=first.compilation.lockMs+first.compilation.ms);
  assert.equal(first.mode,'module');
  assert.equal(first.compiler,tiny?'tcc':undefined);
  if (tiny) {
    const standard=run('dev',plan);
    assert.equal(standard.compiler,undefined);
    assert.equal(standard.hashes['trace.jsonl'],first.hashes['trace.jsonl']);
    assert.notEqual(standard.binary,first.binary);
    assert(run('verify',first.dir).comparison.match);
  }
  // Search before relying on any standalone binary. Both modes must
  // replay the packed input binding through the same gameplay module.
  const quick=join(dir,'quick.json');
  writeFileSync(quick,JSON.stringify({app:config.app,project:config.project,
    goal:{field:'game.x',atLeast:72},actions:[{frames:3},{frames:3,buttons:['right']}]}));
  for (const mode of [[],['--timeline']]) {
    const found=run('explore',quick,undefined,'--dev',...flags,...mode);
    assert.equal(found.mode,'module');
    assert.equal(found.compiler,tiny?'tcc':undefined);
    assert.equal(found.success.frame,2);
    const route=join(found.dir,found.success.recording);
    assert.equal(run('replay',route).binary,first.binary);
    assert(run('verify',route).comparison.match);
  }
  assert.equal(first.last.state['game.x'],112);
  assert.equal(first.last.state['game.remaining'],588);
  assert(run('replay',first.dir).comparison.match);
  const left=[{frame:1,buttons:['left']}];
  writeFileSync(join(dir,'left.json'),JSON.stringify(left));
  const cases=[{}, {input:'left.json',seed:9,assertions:[{frame:1,field:'game.x',equals:60}]},
    {frames:2,input:[],assertions:[{frame:1,field:'game.x',equals:64}]}, {}];
  const variants=join(dir,'variants.json');
  writeFileSync(variants,JSON.stringify(cases));
  const serial=run('dev',plan,undefined,...flags,'--cases',variants,'--jobs','1');
  const parallel=await request(undefined,{cases,jobs:3});
  assert.equal(parallel.jobs,3);
  assert.equal(parallel.failed,0);
  assert.equal(new Set(parallel.results.map(r=>r.dir)).size,4);
  assert.deepEqual(parallel.results.map(r=>r.last.state['game.x']),[112,16,64,112]);
  assert.deepEqual(parallel.results.map(r=>r.hashes),serial.results.map(r=>r.hashes));
  assert(parallel.results.every(r=>r.binary===first.binary));
  assert(run('replay',parallel.results[1].dir).comparison.match);
  // A changed handler can leave every measured field identical.
  writeFileSync(source,original.replace('  remaining--;',
    '  if (remaining == 594) cw_debug_note("input", 0, "move_right", "consumed");\n  remaining--;'));
  assert(run('verify',first.dir).comparison.match);
  const driftOnly=run('verify',first.dir,'DIVERGED','--decisions').comparison;
  assert(driftOnly.stateMatch && !driftOnly.match);
  assert.equal(driftOnly.reason,'decision');
  assert.equal(driftOnly.frame,7);
  assert.equal(driftOnly.decisions.firstDifference.after.detail,'consumed');
  writeFileSync(source,original);
  const verified=run('verify',parallel.dir,undefined,'--jobs','2');
  assert.equal(verified.jobs,2);
  assert.equal(verified.results.length,4);
  assert(verified.results.every(r=>r.comparison.match));
  assert.equal(new Set(verified.results.map(r=>r.binary)).size,1);
  run('verify',parallel.dir,'USAGE','--jobs','0');
  const failures=await request('ASSERTION_FAILED',{cases:[{input:left},{},{input:[]}],jobs:2});
  assert.equal(failures.failed,2);
  assert.equal(failures.first.index,0);
  assert.equal(failures.first.failure.actual,60);
  assert(failures.results[1].ok);
  // A shared, held input before the wrong turn must survive a checkpoint.
  const end=[{frame:12,field:'game.x',equals:112}];
  const pair=await request('ASSERTION_FAILED',{cases:[
    {assertions:end,input:[...config.input,{frame:5,buttons:['left','south']}]},
    {assertions:end,input:config.input}
  ]});
  const [miss,hit]=pair.results;
  const fast=run('minimize',miss.dir,undefined,'--timeline','--by-control');
  const cold=run('minimize',miss.dir,undefined,'--by-control');
  assert.equal(fast.timeline.verifiedFrames,12);
  assert(fast.timeline.reusedFrames>0);
  assert.deepEqual(JSON.parse(readFileSync(fast.plan)),JSON.parse(readFileSync(cold.plan)));
  const replay=run('replay',fast.dir,'ASSERTION_FAILED');
  assert.equal(replay.binary,first.binary);
  assert.deepEqual(replay.failure,miss.failure);
  const fix=run('explain',miss.dir,undefined,'--against',hit.dir,'--timeline');
  assert.equal(fix.prefix,4);
  assert.equal(run('replay',fix.dir).binary,first.binary);
  const identicalFailures=run('verify',failures.dir,'ASSERTION_FAILED','--jobs','2');
  assert.equal(identicalFailures.failed,2);
  assert(identicalFailures.results.every(r=>r.comparison.match));
  const missing=await request('RUN_FAILED',{cases:[{fields:['game.missing']},{}],jobs:2});
  assert.equal(missing.results[0].code,'MISSING_FIELD');
  assert.equal(missing.results[0].frame,1);
  assert(missing.results[1].ok);
  run('verify',missing.dir,'INVALID_BATCH');
  appendFileSync(join(serial.dir,'case-1','trace.jsonl'),' ');
  run('verify',serial.dir,'ARTIFACT_CHANGED');
  await request('INVALID_PLAN',{cases:[{app:'other'}]});
  await request('USAGE',{cases:[],jobs:1});
  await request('USAGE',{cases:[{}],jobs:33});
  await request('USAGE',{jobs:2});
  // A new translation unit, atomic editor save and removal must all be
  // visible to the running driver. Exercise libc, libm and compiler
  // runtime helpers (wide integer division on GCC x86-64).
  const helper=join(project,'src','helper.c');
  const definition=n=>`#include <math.h>
#include <stdlib.h>
int game_start(void) {
  volatile double arg = atof("${n}");
  int start = (int)sqrt(arg);
#if defined(__SIZEOF_INT128__) && !defined(__TINYC__)
  volatile __int128 divisor = 3;
  return (int)(((__int128)start * 3) / divisor);
#else
  return start;
#endif
}
`;
  writeFileSync(helper,definition(4096));
  writeFileSync(source,'extern int game_start(void);\n'+original.replace('cw_project_load_input();',
    'cw_project_load_input(); x = game_start();'));
  const extra=await request();
  run('minimize',miss.dir,'BINARY_CHANGED','--timeline');
  run('explain',miss.dir,'BINARY_CHANGED','--against',hit.dir,'--timeline');
  assert.equal(extra.last.state['game.x'],112);
  assert(run('verify',extra.dir).comparison.match);
  writeFileSync(helper+'.tmp',definition(4900));
  renameSync(helper+'.tmp',helper);
  assert.equal((await request('ASSERTION_FAILED')).failure.actual,74);
  rmSync(helper);
  writeFileSync(source,original);
  const removed=await request();
  assert.equal(removed.last.state['game.x'],112);
  assert(!readFileSync(join(project,'.cwbuild/native/project',target+'.so')).includes('game_start'));
  // Header-only changes must rebuild the module through Ninja's depfile.
  const header=join(project,'src','initial.h');
  writeFileSync(header,'#define INITIAL_X 64\n');
  writeFileSync(source,'#include "initial.h"\n'+original.replace('x = 64','x = INITIAL_X'));
  await request();
  writeFileSync(header,'#define INITIAL_X 70\n');
  assert.equal((await request('ASSERTION_FAILED')).failure.actual,74);
  writeFileSync(source,original);
  // Change only the host bytes after the driver's speculative hash.
  // A fresh replay must accept the new record and reject the old one.
  const cmake=join(project,'CMakeLists.txt');
  const unmodified=readFileSync(cmake,'utf8');
  // A cached header must be invalidated on a header-only change. The
  // standalone target must still compile with ordinary include order.
  if(!tiny) {
    writeFileSync(cmake,unmodified.replace(' SOURCES ',' EDIT_HEADERS src/initial.h SOURCES '));
    writeFileSync(header,'#pragma once\n#define INITIAL_X 64\n');
    writeFileSync(source,'#include "initial.h"\n'+original.replace('x = 64','x = INITIAL_X'));
    const cached=await request();
    assert.match(readFileSync(cached.compilation.log,'utf8'),/cmake_pch/);
    assert(run('verify',cached.dir).comparison.match);
    writeFileSync(header,'#pragma once\n#define INITIAL_X 70\n');
    const changedHeader=await request('ASSERTION_FAILED');
    assert.equal(changedHeader.failure.actual,74);
    assert.match(readFileSync(changedHeader.compilation.log,'utf8'),/cmake_pch/);
    writeFileSync(cmake,unmodified);
    writeFileSync(source,original);
  }
  // Like BoardKit, add shared gameplay code outside src/ after cw_add_app.
  const shared=join(project,'shared.c');
  writeFileSync(shared,'int shared_start(void) { return 64; }\n');
  appendFileSync(cmake,'\ntarget_sources(relay_pickups PRIVATE shared.c)\n');
  writeFileSync(source,'extern int shared_start(void);\n'+original.replace('cw_project_load_input();',
    'cw_project_load_input(); x = shared_start();'));
  const extended=await request();
  assert.equal(extended.last.state['game.x'],112);
  assert(run('verify',extended.dir).comparison.match);
  writeFileSync(shared,'int shared_start(void) { return 70; }\n');
  assert.equal((await request('ASSERTION_FAILED')).failure.actual,74);
  writeFileSync(cmake,unmodified);
  writeFileSync(source,original);
  rmSync(shared);
  writeFileSync(join(project,'stamp.cmake'),'file(APPEND "${HOST}" "cw-test-host-change")\n');
  appendFileSync(cmake,`
if(TARGET ${target})
  add_custom_command(TARGET ${target} POST_BUILD
    COMMAND "\${CMAKE_COMMAND}" "-DHOST=$<TARGET_FILE:cwhot>" -P "\${CMAKE_CURRENT_SOURCE_DIR}/stamp.cmake" VERBATIM)
endif()
`);
  const relinked=await request();
  assert.notEqual(relinked.binary,first.binary);
  assert(run('replay',relinked.dir).comparison.match);
  run('replay',first.dir,'BINARY_CHANGED');
  writeFileSync(cmake,unmodified);
  writeFileSync(source,original+'\n#error broken_edit\n');
  const bad=await request('BUILD_FAILED');
  assert(bad.compilation.lockMs>=0 && bad.compilation.configureMs<=bad.compilation.ms);
  assert.equal(bad.compilation.log,bad.log);
  assert.equal(bad.category,'build');
  assert.equal(bad.next.field,'diagnostics');
  assert(bad.diagnostics.some(d=>d.message.includes('broken_edit')));
  if(!tiny) {
    const broken=original.replace('if (!remaining)', 'if (!remainng)');
    assert.notEqual(broken,original);
    writeFileSync(source,broken);
    const result=await request('BUILD_FAILED');
    const diagnostic=result.diagnostics.find(d=>d.edits?.some(e=>e.replacement==='remaining'));
    assert(diagnostic,JSON.stringify(result.diagnostics));
    const [preview]=diagnostic.preview;
    const standalone=run('build',plan,'BUILD_FAILED');
    assert.deepEqual(standalone.diagnostics.find(d=>d.edits?.some(e=>e.replacement==='remaining'))?.preview,
      diagnostic.preview);
    assert.equal(preview.file,source);
    const hash=data=>createHash('sha256').update(data).digest('hex');
    const bytes=readFileSync(source);
    assert.equal(hash(bytes),preview.beforeSha256);
    assert.notEqual(hash(original),preview.beforeSha256);
    const [{edit,startByte,endByte}]=preview.ranges;
    assert.equal(bytes.subarray(startByte,endByte).toString(),'remainng');
    const fixed=Buffer.concat([bytes.subarray(0,startByte),Buffer.from(diagnostic.edits[edit].replacement),bytes.subarray(endByte)]);
    assert.equal(hash(fixed),preview.afterSha256);
    assert.equal(fixed.toString(),original);
    writeFileSync(source,fixed);
    assert((await request()).ok);
  }
  writeFileSync(source,original.replace('x = 64','x = 80'));
  const mismatch=await request('ASSERTION_FAILED');
  assert.equal(mismatch.failure.actual,84);
  // The original failed check must survive edits to the live plan. A
  // control with no input should keep its entire prior trace.
  const mixed=await request('ASSERTION_FAILED',{cases:[{},{
    input:[],assertions:[{frame:1,field:'game.x',equals:80}]
  }]});
  assert.equal(mixed.failed,1);
  await request('USAGE',{retest:mismatch.dir,cases:[{}]});
  await request('USAGE',{retest:mismatch.dir,jobs:2});
  await request('NO_FAILURE',{retest:first.dir});
  await request('ARTIFACT_CHANGED',{retest:serial.dir});
  run('retest',mismatch.dir,'USAGE','--tcc');
  run('retest',mismatch.dir,'USAGE','--dev','--build-dir',dir);
  run('verify',first.dir,'USAGE','--dev');
  const drift=run('verify',parallel.dir,'DIVERGED','--jobs','3');
  assert.equal(drift.failed,4);
  assert.equal(drift.first.index,0);
  assert.equal(drift.first.comparison.frame,1);
  assert.deepEqual(drift.first.comparison.fields['game.x'],[68,84]);
  assert.equal(mismatch.failure.frame,1);
  run('replay',first.dir,'BINARY_CHANGED');
  writeFileSync(plan,'{');
  await request('INVALID_PLAN');
  config.assertions[0].equals=84;
  save();
  const edited=await request();
  assert.equal(edited.last.state['game.x'],128);
  assert(run('verify',edited.dir).comparison.match);
  const unresolved=await request('ASSERTION_FAILED',{retest:mismatch.dir});
  assert.equal(unresolved.failure.expected,68);
  assert.equal(unresolved.repair.fixed,false);
  assert.equal(unresolved.repair.repeat,undefined);
  writeFileSync(plan,JSON.stringify({...config,project:'other-game'}));
  await request('PROJECT_MISMATCH',{retest:mismatch.dir});
  await request('PROJECT_MISMATCH',{retest:mixed.dir});
  save();
  writeFileSync(source,original);
  await request('USAGE',{decisions:true});
  await request('USAGE',{retest:mismatch.dir,decisions:'yes'});
  const repaired=await request(undefined,{retest:mismatch.dir,decisions:true});
  assert(repaired.repair.repeat.decisions.complete);
  assert.equal(repaired.mode,'module');
  assert.equal(repaired.compiler,tiny?'tcc':undefined);
  assert.equal(repaired.repair.previousFailure.actual,84);
  assert(repaired.repair.fixed && repaired.repair.repeat.match);
  assert(run('verify',repaired.dir).comparison.match);
  assert(run('retest',mismatch.dir,undefined,'--dev',...flags).repair.fixed);
  const regression=await request('DIVERGED',{retest:mixed.dir,jobs:2});
  assert.equal(regression.repaired,1);
  assert.equal(regression.first.index,1);
  assert.deepEqual(regression.first.comparison.fields['game.x'],[80,64]);
  writeFileSync(source,original.replace('x = 64','x = 80').replace(
    '  x += 4 *','  if (remaining == 600 && cw_action_pressed(0, right)) x = 64;\n  x += 4 *'));
  const clean=await request(undefined,{retest:mixed.dir,jobs:2,decisions:true});
  assert(clean.results[0].repair.repeat.decisions.complete);
  assert(clean.results[1].comparison.decisions.complete);
  assert.equal(clean.repaired,1);
  assert.equal(clean.failed,0);
  assert(clean.results.every(r=>r.mode==='module' && r.compiler===(tiny?'tcc':undefined)));
  assert(clean.results[0].repair.repeat.match && clean.results[1].comparison.match);
  assert.equal(run('retest',mixed.dir,undefined,'--dev',...flags,'--jobs','2').repaired,1);
  assert.equal(run('verify',clean.dir,undefined,'--jobs','2').failed,0);
  writeFileSync(source,original.replace('x = 64','x = 80'));
  writeFileSync(settings,mapping.replace('pad:right','pad:south'));
  const changed=await request('ASSERTION_FAILED');
  assert.equal(changed.failure.actual,80);
  assert.notEqual(changed.binary,edited.binary);
  config.input[0].buttons=['south'];
  save();
  const fixed=await request();
  assert.equal(fixed.last.state['game.x'],128);
  assert(run('verify',fixed.dir).comparison.match);
  // The same CLI process must own the build lock while its game runs.
  // Observe it from the child to detect a gap between build and replay.
  const lock=join(project,'.cwbuild/native.lock');
  config.env={EXPECT_LOCK:join(lock,'pid')};
  save();
  writeFileSync(source,'#include <unistd.h>\n'+original.replace('cw_project_load_input();',`
    FILE *lock=fopen(getenv("EXPECT_LOCK"),"r");
    int owner=0;
    if (!lock || fscanf(lock,"%d",&owner)!=1 || owner!=getppid()) abort();
    fclose(lock);
    cw_project_load_input();
    x=80;`));
  const locked=run('test',plan);
  assert(!existsSync(lock));
  assert(run('verify',locked.dir).comparison.match);
  const copies=join(dir,'locked-cases.json');
  writeFileSync(copies,'[{},{}]');
  const lockedBatch=run('test',plan,undefined,'--cases',copies,'--jobs','2');
  assert.equal(lockedBatch.failed,0);
  assert.equal(run('verify',lockedBatch.dir,undefined,'--jobs','2').failed,0);
  assert(!existsSync(lock));
  const search=join(dir,'search.json'),study=join(dir,'study.json');
  const {app,project:game,env}=config,goal={field:'game.remaining',atMost:598};
  writeFileSync(search,JSON.stringify({app,project:game,env,goal,actions:[{frames:3}]}));
  assert.equal(run('explore',search).success.frame,2);
  assert(!existsSync(lock));
  writeFileSync(search,JSON.stringify({app,project:game,env,goal,budget:1,
    actions:[{frames:3},{frames:3,typo:true}]}));
  run('explore',search,'INVALID_PLAN');
  assert(!existsSync(lock));
  symlinkSync(project,join(dir,'alias'));
  writeFileSync(study,JSON.stringify({version:1,seeds:[1,2],variants:[game,'alias'].map(name=>({
    name,plan:{version:1,app,project:name,env,frames:3},win:goal
  }))}));
  const result=run('balance',study,undefined,'--jobs','2');
  assert.equal(result.builds.length,1);
  assert.equal(result.count,4);
  assert.equal(result.failed,0);
  assert(!existsSync(lock));
  // A short state change recovers before finish. Both seeds still win.
  // Seed 2 diverges first even though its lane can complete last.
  const before=readFileSync(source,'utf8');
  const spec={version:1,seeds:[1,2],seedKey:'STUDY_SEED',variants:[{
    name:'transient',plan:{version:1,app,project:game,env,frames:11,fields:['game.x','game.score']},win:goal
  }]};
  writeFileSync(study,JSON.stringify(spec));
  const archive=run('balance',study,undefined,'--traces');
  writeFileSync(source,before.replace('  remaining--;',`
    int early=atoi(getenv("STUDY_SEED"))==2 ? 598 : 596;
    if (remaining==early) x++;
    if (remaining==early-2) x--;
    if (early==596) {
      if (remaining==597 || remaining==595) score+=7;
      if (remaining==596 || remaining==591) score-=7;
    }
    remaining--;`));
  const args=['--against',archive.report,'--jobs','2'];
  const info=run('balance',study,undefined,...args);
  assert.equal(info.variants[0].regression.first.recording,undefined);
  const strict=run('balance',study,'BALANCE_REGRESSION',...args,'--strict');
  assert(!existsSync(lock));
  const variant=strict.variants[0];
  assert.equal(variant.wins,2);
  assert.deepEqual(variant.regression.lost,[]);
  assert.equal(variant.regression.changedTraces,2);
  const {first:change}=variant.regression;
  assert.equal(change.seed,2);
  assert.equal(change.frame,3);
  assert.equal(change.changedFrames,2);
  assert.equal(change.recoveredAt,5);
  assert.deepEqual(change.fields,{'game.x':[80,81]});
  assert.equal(run('test',change.plan,'ASSERTION_FAILED').failure.frame,3);
  const [points,motion]=variant.regression.byField;
  assert.deepEqual(variant.regression.byField.map(r=>[r.field,r.affectedSeeds,r.changedFrames,r.episodes]),
    [['game.score',1,5,2],['game.x',2,4,2]]);
  assert.equal(motion.longest.seed,1); // Same length, first seed in study order.
  assert.deepEqual(points.longest,{seed:1,from:6,through:9,frames:4,expected:0,actual:7,plan:points.longest.plan});
  const score=run('test',points.longest.plan,'ASSERTION_FAILED').failure;
  assert.equal(score.frame,6);
  assert.equal(score.field,'game.score');
  writeFileSync(source,before);
  const checked=run('retest',change.recording,undefined,'--dev',...flags);
  assert(checked.repair.fixed && checked.repair.repeat.match);
  assert.equal(run('balance',study,undefined,...args,'--strict').variants[0].regression.changedTraces,0);
  const invalid=JSON.parse(readFileSync(study));
  invalid.variants[0].plan.fields=['game.absent'];
  writeFileSync(study,JSON.stringify(invalid));
  run('balance',study,'MISSING_FIELD','--jobs','2');
  assert(!existsSync(lock));
  appendFileSync(source,'\n#error lock_failure_control\n');
  const broken=run('test',plan,'BUILD_FAILED');
  assert.match(readFileSync(broken.log,'utf8'),/lock_failure_control/);
  assert(!existsSync(lock));
  console.log('ok   module build, compiler recovery, plan reload, source and asset changes, standalone parity');
} finally {
  driver.stdin.end();
  await closed;
  rmSync(dir,{recursive:true,force:true});
}
