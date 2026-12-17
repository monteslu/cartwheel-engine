// Test the starter and a controlled implementation. Neither is a scored attempt.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const tmp=mkdtempSync(join(tmpdir(),'cw-feature-'));
try {
  for (const engine of ['cartwheel','godot']) {
    const project=join(tmp,engine),cw=engine==='cartwheel';
    function run(label) {
      const args=['tools/agent-feature.mjs',label?'grade':'prepare',engine,project];
      if(label) args.push(join(tmp,engine+'-'+label));
      const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:600000});
      assert.equal(r.status,label==='starter'?1:0,r.stderr+r.stdout);
      if(label) { assert(r.stdout,r.stderr); return JSON.parse(r.stdout); }
    }
    run();
    const starter=run('starter');
    assert.equal(starter.key,'restore');
    assert.equal(starter.field,'game.p2');
    const file=join(project,cw?'src/main.c':'main.gd');
    const original=readFileSync(file,'utf8');
    const fixed=cw?original.replace('  int bit=1<<cursor;',`
  static int last=-1, used[3];
  int owner=3-turn;
  if(last>=0 && !used[owner] && cw_action_just_pressed(0,owner==1?undo1:undo2)) {
    turn=owner;
    used[owner]=1;
    if(owner==1) { p1^=1<<last; score1-=last+1; }
    else { p2^=1<<last; score2-=last+1; }
    last=-1;
  }
  int bit=1<<cursor;`).replace('  if(turn==1)', '  last=cursor;\n  if(turn==1)'):
      original.replace('var previous','var last := -1\nvar used := {}\nvar previous').replace('    var bit := 1 << cursor',`
    var owner := 3-turn
    if last>=0 and not used.has(owner) and pressed.has("ui_cancel" if owner==1 else "ui_home"):
        turn=owner
        used[owner]=true
        if owner==1:
            p1 ^= 1<<last
            score1 -= last+1
        else:
            p2 ^= 1<<last
            score2 -= last+1
        last=-1
    var bit := 1 << cursor`).replace('    if turn == 1:', '    last=cursor\n    if turn == 1:');
    writeFileSync(file,fixed);
    const result=run('fixed');
    assert(result.ok);
    console.log(engine,result.frames,'ticks passed, original rejected');
  }
} catch(e) {
  console.error(tmp);
  throw e;
}
rmSync(tmp,{recursive:true,force:true});
