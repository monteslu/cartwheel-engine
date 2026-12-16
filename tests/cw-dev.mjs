// Source-only Linux module smoke test. Keep the JSON driver open across
// edits, broken builds, bad plans and a packed input mapping change.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform!=='linux') process.exit(0);
const dir=mkdtempSync(join(tmpdir(),'cw-dev-')),cli=resolve('tools/cw.mjs');
const project=join(dir,'game'),plan=join(dir,'plan.json');
cpSync('tests/agent-repair/cartwheel',project,{recursive:true});
const source=join(project,'src/main.c'),original=readFileSync(source,'utf8');
const settings=join(project,'project.cwproj'),mapping=readFileSync(settings,'utf8');
const config={version:1,project:'game',app:'relay_pickups',frames:12,fields:['game.score','game.remaining'],
  assertions:[{frame:1,field:'game.x',equals:68}],input:[{frame:1,buttons:['right']}]};
const save=()=>writeFileSync(plan,JSON.stringify(config));
save();
const driver=spawn(process.execPath,[cli,'dev',plan,'--stdio','--out',join(dir,'runs')],{stdio:['pipe','pipe','inherit'],timeout:600000});
const closed=once(driver,'close');
const lines=createInterface({input:driver.stdout})[Symbol.asyncIterator]();
let seq=0;
async function request(code) {
  driver.stdin.write(JSON.stringify({id:++seq})+'\n');
  const result=JSON.parse((await lines.next()).value);
  assert.equal(result.id,seq);
  assert.equal(result.code,code,JSON.stringify(result));
  assert.equal(result.ok,!code);
  return result;
}
function run(command,path,code) {
  const r=spawnSync(process.execPath,[cli,command,path],{encoding:'utf8',timeout:180000});
  assert.equal(r.status,code?1:0,r.stdout+r.stderr);
  const result=JSON.parse(r.stdout);
  assert.equal(result.code,code);
  return result;
}
try {
  const first=await request();
  assert.equal(first.mode,'module');
  assert.equal(first.last.state['game.x'],112);
  assert.equal(first.last.state['game.remaining'],588);
  assert(run('replay',first.dir).comparison.match);
  // Change only the host bytes after the driver's speculative hash.
  // A fresh replay must accept the new record and reject the old one.
  const cmake=join(project,'CMakeLists.txt');
  const unmodified=readFileSync(cmake,'utf8');
  writeFileSync(join(project,'stamp.cmake'),'file(APPEND "${HOST}" "cw-test-host-change")\n');
  appendFileSync(cmake,`
if(TARGET relay_pickups_dev)
  add_custom_command(TARGET relay_pickups_dev POST_BUILD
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
  assert(bad.diagnostics.some(d=>d.message.includes('broken_edit')));
  writeFileSync(source,original.replace('x = 64','x = 80'));
  const mismatch=await request('ASSERTION_FAILED');
  assert.equal(mismatch.failure.actual,84);
  assert.equal(mismatch.failure.frame,1);
  run('replay',first.dir,'BINARY_CHANGED');
  writeFileSync(plan,'{');
  await request('INVALID_PLAN');
  config.assertions[0].equals=84;
  save();
  const edited=await request();
  assert.equal(edited.last.state['game.x'],128);
  assert(run('verify',edited.dir).comparison.match);
  writeFileSync(settings,mapping.replace('pad:right','pad:south'));
  const changed=await request('ASSERTION_FAILED');
  assert.equal(changed.failure.actual,80);
  assert.notEqual(changed.binary,edited.binary);
  config.input[0].buttons=['south'];
  save();
  const fixed=await request();
  assert.equal(fixed.last.state['game.x'],128);
  assert(run('verify',fixed.dir).comparison.match);
  console.log('ok   module build, compiler recovery, plan reload, source and asset changes, standalone parity');
} finally {
  driver.stdin.end();
  await closed;
  rmSync(dir,{recursive:true,force:true});
}
