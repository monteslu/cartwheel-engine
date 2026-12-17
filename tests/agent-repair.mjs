// Optional local integration test. Requires Godot 4 and native build dependencies.
import { passingReport } from '../tools/lib/agent-evidence.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const dir=mkdtempSync(join(tmpdir(),'cw-agent-repair-'));
function grade(engine,run,mode,expected) {
  const out=join(dir,engine+'-'+run);
  const p=spawnSync(process.execPath,['tools/agent-repair.mjs',mode,engine,join(dir,engine),out],
    {encoding:'utf8',timeout:660000});
  assert.equal(p.status,expected?0:1,p.stderr+p.stdout);
  assert(p.stdout.trim(),p.stderr || 'Grader exited without a report');
  const report=JSON.parse(readFileSync(join(out,'report.json')));
  assert.equal(report.ok,expected);
  assert.equal(passingReport(report),expected);
  const audit=spawnSync(process.execPath,['tools/agent-suite.mjs','audit',out],{encoding:'utf8'});
  assert.equal(audit.status,expected?0:1,audit.stderr);
  if (expected) assert.equal(JSON.parse(audit.stdout).controls,report.results.length);
  return report.results;
}
try {
  // A physical controller event during an idle replay must not change x.
  const script=join(dir,'noisy.gd'), plan=join(dir,'idle.json');
  const driver=readFileSync('tests/agent-repair/replay.gd','utf8');
  const noisy=driver.replace('    tick += 1',`    tick += 1
    if tick == 4:
        var event := InputEventJoypadButton.new()
        event.button_index = JOY_BUTTON_DPAD_RIGHT
        event.pressed = true
        Input.parse_input_event(event)`);
  assert.notEqual(noisy,driver);
  writeFileSync(script,noisy);
  writeFileSync(plan,JSON.stringify({frames:10,input:[],fields:['game.x']}));
  const probe=spawnSync(process.env.GODOT_BIN||'godot',['--headless','--disable-render-loop',
    '--fixed-fps','60','--path',resolve('tests/agent-repair/godot'),'--script',script,'--',plan],
    {encoding:'utf8',timeout:30000});
  assert.equal(probe.status,0,probe.stderr);
  assert.deepEqual(probe.stdout.split('\n').filter(s=>s.startsWith('TRACE ')).map(s=>JSON.parse(s.slice(6))[1]),
    Array(10).fill(64));
  const hashes=[];
  for (const engine of ['cartwheel','godot']) {
    const project=join(dir,engine);
    cpSync(join('tests/agent-repair',engine),project,{recursive:true});
    const before=grade(engine,'original','starter',true);
    const rejected=grade(engine,'negative','fixed',false);
    assert.deepEqual(rejected[0].mismatches.score,{frame:27,expected:1,actual:2});
    // Apply a known repair only in the temporary checkout. The agent
    // sessions receive just their respective unmodified project directory.
    const cw=engine==='cartwheel';
    const path=join(project,cw?'src/main.c':'main.gd');
    const source=readFileSync(path,'utf8');
    const repaired=cw?source.replace('static int32_t x','static int seen[2];\nstatic int32_t x')
      .replace('if (abs(x - pickups[i]) <= 24) score++;',
        'if (!seen[i] && abs(x - pickups[i]) <= 24) { seen[i] = 1; score++; }'):
      source.replace('var score', 'var seen := {}\nvar score')
        .replace('if abs(x - target) <= 24:', 'if not seen.has(target) and abs(x - target) <= 24:\n            seen[target] = true');
    writeFileSync(path,repaired);
    const after=grade(engine,'repair','fixed',true);
    assert.deepEqual(after.map(r=>r.final[3]),[2,2,1]);
    hashes.push([...before,...after].map(r=>r.sha256));
    writeFileSync(path,repaired.replace(cw?'remaining--;':'remaining -= 1',cw?'remaining -= 2;':'remaining -= 2'));
    const broken=grade(engine,'timer','fixed',false);
    assert.equal(broken[0].mismatches.remaining.frame,1);
  }
  assert.deepEqual(hashes[0],hashes[1]);
  console.log('ok   matched original and repaired traces, scoring and timer controls');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
