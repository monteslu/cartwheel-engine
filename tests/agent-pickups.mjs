// Optional integration test. Build disposable reference games, never trial receipts.
import { passingReport } from '../tools/lib/agent-evidence.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir=mkdtempSync(join(tmpdir(),'cw-agent-pickups-'));
const trial=join(dir,'trial.json');
const seeds=[0,4294967295];
const input=[{frame:1,buttons:['right']},{frame:33,buttons:[]}];
const hashes=[];
try {
  for (const engine of ['cartwheel','godot']) {
    const project=join(dir,engine);
    cpSync(join('tests/agent-repair',engine),project,{recursive:true});
    const cw=engine==='cartwheel';
    const path=join(project,cw?'src/main.c':'main.gd');
    const source=readFileSync(path,'utf8');
    const game=cw?source.replace('static const int pickups[] = {192, 448};','static int32_t pickup;')
      .replace('cw_project_load_input();',`cw_project_load_input();
  const char *seed = getenv("CW_SEED");
  pickup = seed && (strtoul(seed, NULL, 10) & 1) ? 19 : 192;
  cw_debug_i32("game.pickup", &pickup);`)
      .replace(/for \(int i[^]*?\n  }/,'if (!score && abs(x - pickup) <= 24) score++;')
      .replace('for (int i = 0; i < 2; i++)','if (!score)').replace('pickups[i]','pickup'):
      source.replace('const PICKUPS := [192, 448]','var pickup := 19 if int(OS.get_environment("CW_SEED")) & 1 else 192')
        .replace(/for target in PICKUPS:[^]*?score \+= 1/,'if not score and abs(x - pickup) <= 24:\n        score += 1')
        .replace('for target in PICKUPS:', 'if not score:').replace('Vector2(target','Vector2(pickup');
    function check(name,code,ok,order=seeds) {
      writeFileSync(path,code);
      writeFileSync(trial,JSON.stringify({seeds:order,input}));
      const out=join(dir,engine+'-'+name);
      const r=spawnSync(process.execPath,['tools/agent-pickups.mjs',engine,project,trial,out],
        {encoding:'utf8',timeout:660000});
      assert.equal(r.status,ok?0:1,r.stderr+r.stdout);
      assert(r.stdout.trim(),r.stderr || 'Grader exited without a report');
      const report=JSON.parse(r.stdout);
      assert.equal(report.ok,ok);
      assert.equal(passingReport(report),ok);
      const audit=spawnSync(process.execPath,['tools/agent-suite.mjs','audit',out],{encoding:'utf8'});
      assert.equal(audit.status,ok?0:1,audit.stderr);
      if (ok) assert.equal(JSON.parse(audit.stdout).controls,report.results.length);
      return report;
    }
    const good=check('valid',game,true);
    assert.deepEqual(good.results.map(r=>r.collected),[26,null,600,null,600,null]);
    hashes.push(good.results.map(r=>r.sha256));
    const reversed=check('reverse',game,true,[...seeds].reverse());
    assert.deepEqual(reversed.results.slice(0,2).map(r=>r.sha256),hashes.at(-1).slice(0,2).reverse());
    const frozen=check('constant',game.replace('19','192'),false);
    assert.ok(frozen.errors.includes('Placement unchanged across seeds'));
    const early=check('early',game.replace(cw?'!score &&':'not score and',cw?'remaining > 1 && !score &&':'remaining > 1 and not score and'),false);
    assert.deepEqual(early.results[2].mismatches.score,{frame:600,expected:1,actual:0});
    const late=check('late',game.replace(cw?'if (!remaining) return;':'if remaining == 0:\n        return',
      cw?'if (!remaining) { if (abs(x - pickup) <= 28) score = 1; return; }':
      'if remaining == 0:\n        if abs(x - pickup) <= 28:\n            score = 1\n        return'),false);
    assert.deepEqual(late.results[3].mismatches.score,{frame:601,expected:0,actual:1});
  }
  assert.deepEqual(hashes[0],hashes[1]);
  console.log('ok   matched seeded routes, reversed seeds, constant placement and both timeout edges');
} catch (error) {
  console.error('Inspect failed trial at '+dir);
  throw error;
}
rmSync(dir,{recursive:true,force:true});
