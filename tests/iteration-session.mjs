// Drive the same persistent session an agent uses. Inject compiler failures in a
// disposable CMake project so the checkout stays buildable throughout.
import { createHash } from 'node:crypto';
import { spawnSync, spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const build = resolve('build/native');
const tmp = mkdtempSync(resolve('build/iteration-'));
const source = join(tmp, 'game.c');
const original = readFileSync('samples/hot_demo/main.c','utf8');
const template = JSON.parse(readFileSync(join(build,'compile_commands.json')))
  .find(e => e.command.includes('/hot_demo_hot.dir/') && e.file.endsWith('/hot_demo/main.c'));
const includes = template.command.split(/\s+/).filter(s => /^-I/.test(s)).join(' ');
async function session(dir, name, test, ...options) {
  const child = spawn(process.execPath,['tools/iterate.mjs',dir,name,...options],{stdio:['pipe','pipe','inherit']});
  const closed = new Promise(resolve => child.once('exit',resolve));
  const lines = createInterface({ input:child.stdout })[Symbol.asyncIterator]();
  try {
    await test(async req => {
      child.stdin.write(JSON.stringify(req)+'\n');
      return JSON.parse((await lines.next()).value);
    });
  } finally {
    child.stdin.end();
    assert.equal(await closed,0);
  }
}
function replay(dir,code) {
  const child=spawnSync(process.execPath,['tools/iterate.mjs',tmp,'--replay',dir],{encoding:'utf8', timeout:30000});
  assert.equal(child.status,code?1:0,child.stderr+child.stdout);
  const result=JSON.parse(child.stdout);
  assert.equal(result.code,code,child.stdout);
  return result;
}
const archive=join(tmp,'archive'), level=join(tmp,'level');
try {
  symlinkSync(join(build,'cwhot'),join(tmp,'cwhot'));
  symlinkSync(join(build,'samples/hot_demo_hot.so'),join(tmp,'game_hot.so'));
  await session(tmp,'game_hot.so',async call=>{
    const normal=await call({steps:1,fields:['spin.ticks']});
    assert(normal.ok && !('index' in normal) && !('cw.tick' in normal.state));
  });
  const assets=join(tmp,'game.assets'), scenes=join(tmp,'scenes');
  mkdirSync(assets);
  await session(tmp,'game_hot.so',async call=>{
    for (const x of [1,7]) {
      writeFileSync(join(assets,'room.cwscene'),`[scene format=1]
[node name="Room" type="Node3D"]
[node name="Light" parent="." type="Node3D"]
position = vec3(${x},2,3)
`);
      const result=await call({commands:['reload_scene room.cwscene','get Room/Light position']});
      assert.equal(result.replies[1].value,`vec3(${x}, 2, 3)`);
    }
    const reset=await call({restart:true,steps:2,expect:{'spin.ticks':3}});
    assert(reset.ok);
  },'--record',scenes);
  rmSync(assets,{recursive:true});
  assert.equal(replay(scenes).verified,3);
  const sceneLog=JSON.parse(readFileSync(join(scenes,'session.json')));
  writeFileSync(join(scenes,sceneLog.entries[0].assets[0][1]),'changed');
  replay(scenes,'ARTIFACT_CHANGED');
  writeFileSync(source,original);
  writeFileSync(join(tmp,'CMakeLists.txt'),`cmake_minimum_required(VERSION 3.18)
project(iterate C)
add_library(game_edit MODULE game.c)
set_target_properties(game_edit PROPERTIES PREFIX "" COMPILE_FLAGS "${includes}")`);
  execFileSync('cmake',['-G','Ninja','-S',tmp,'-B',tmp]);
  await session(tmp,'game_hot.so',async call => {
    const blocked=await call({commands:['resume']});
    assert(!blocked.ok && !('index' in blocked));
    const start = await call({steps:1,fields:['spin.ticks']});
    assert(start.ok);
    writeFileSync(source,'#error deliberate\n');
    const failure = await call({rebuild:true});
    assert(!failure.ok && failure.phase === 'compile');
    assert.equal(failure.digest,start.digest);
    assert.equal(failure.diagnostics[0].line,1);
    assert.match(failure.diagnostics[0].message,/deliberate/);
    const expected = {'spin.ticks':start.state['spin.ticks']+1, 'spin.speed': Math.fround(.04)};
    writeFileSync(source,original.replace('0.01f','0.04f'));
    const fixed = await call({rebuild:true, steps:1, expect:expected});
    assert(fixed.ok,JSON.stringify(fixed));
    assert.notEqual(fixed.digest,start.digest);
    assert.equal(fixed.programs,start.programs);
    const moved=await call({commands:['set Level/Box position vec3(1,2,3)','get Level/Box position']});
    assert.equal(moved.replies[1].value,'vec3(1, 2, 3)');
    const rejected = await call({expect:{'spin.ticks':-1}});
    assert.deepEqual(rejected.failed,['spin.ticks']);
  },'--record',archive);
  // The replay must neither compile the source nor depend on either original module.
  writeFileSync(source,'#error cannot recompile\n');
  rmSync(join(tmp,'game_edit.so'));
  rmSync(join(tmp,'game_hot.so'));
  assert.equal(replay(archive).verified,4);
  const manifest=join(archive,'session.json');
  const log=JSON.parse(readFileSync(manifest));
  assert.equal(log.entries[3].outcome.ok,false);
  assert.equal(log.entries[2].outcome.replies[1].value,'vec3(1, 2, 3)');
  log.entries[2].outcome.replies[1].value='vec3(0, 0, 0)';
  const bytes=JSON.stringify(log);
  writeFileSync(manifest,bytes);
  replay(archive,'ARTIFACT_CHANGED');
  writeFileSync(manifest+'.sha256',createHash('sha256').update(bytes).digest('hex'));
  assert.equal(replay(archive,'DIVERGED').index,2);
  writeFileSync(join(archive,log.entries[1].module),'changed');
  replay(archive,'ARTIFACT_CHANGED');
  await session(build,'games/platformer3d_hot.so',async call => {
    let last = 0;
    for (const rebuild of [false,true,'programs']) {
      const response = await call({rebuild, steps:5, fields:['cw.tick','level.ticks']});
      assert(response.ok);
      assert.equal(response.state['cw.tick'],response.state['level.ticks']);
      assert(response.state['cw.tick'] >= last + 5);
      last = response.state['cw.tick'];
    }
    const asset = await call({commands:['reload audio/jump.wav']});
    assert.equal(asset.replies[0].reloaded[0].version,2);
    const scene = await call({commands:['reload_scene scenes/level2.cwscene']});
    assert(scene.ok && scene.replies[0].reread && scene.replies[0].nodes > 1);
    const bad = await call({commands:['reload_scene scenes/no-such-scene.cwscene']});
    assert(!bad.ok && bad.phase === 'command');
    const retry = await call({commands:['reload_scene scenes/level2.cwscene']});
    assert(retry.ok && retry.replies[0].nodes === scene.replies[0].nodes);
  },'--record',level);
  assert.equal(replay(level).verified,7);
  rmSync(join(tmp,'cwhot'));
  writeFileSync(join(tmp,'cwhot'),'different host');
  replay(level,'HOST_CHANGED');
  console.log('ok   replayed native swaps, a property edit, packed scene reloads and rejected checks');
  console.log('ok   incremental build, diagnostics, recovery, verification and persistent platformer state');
} finally { rmSync(tmp,{recursive:true,force:true}); }
