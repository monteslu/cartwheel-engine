// Drive the same persistent session an agent uses. Inject compiler failures in a
// disposable CMake project so the checkout stays buildable throughout.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const build = resolve('build/native');
const tmp = mkdtempSync(resolve('build/iteration-'));
const source = join(tmp, 'game.c');
const original = readFileSync('samples/hot_demo/main.c','utf8');
const template = JSON.parse(readFileSync(join(build,'compile_commands.json')))
  .find(e => e.command.includes('/hot_demo_hot.dir/') && e.file.endsWith('/hot_demo/main.c'));
const includes = template.command.split(/\s+/).filter(s => /^-I/.test(s)).join(' ');
async function session(dir, name, test) {
  const child = spawn(process.execPath,['tools/iterate.mjs',dir,name],{stdio:['pipe','pipe','inherit']});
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
try {
  symlinkSync(join(build,'cwhot'),join(tmp,'cwhot'));
  symlinkSync(join(build,'samples/hot_demo_hot.so'),join(tmp,'game_hot.so'));
  writeFileSync(source,original);
  writeFileSync(join(tmp,'CMakeLists.txt'),`cmake_minimum_required(VERSION 3.18)
project(iterate C)
add_library(game_edit MODULE game.c)
set_target_properties(game_edit PROPERTIES PREFIX "" COMPILE_FLAGS "${includes}")`);
  execFileSync('cmake',['-G','Ninja','-S',tmp,'-B',tmp]);
  await session(tmp,'game_hot.so',async call => {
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
    const rejected = await call({expect:{'spin.ticks':-1}});
    assert.deepEqual(rejected.failed,['spin.ticks']);
  });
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
  });
  console.log('ok   incremental build, diagnostics, recovery, verification and persistent platformer state');
} finally { rmSync(tmp,{recursive:true,force:true}); }
