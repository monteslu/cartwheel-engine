// Exercise both real engines with a repair, a wrong diagnosis and an
// unchanged submission. Fix only temporary project copies.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gradeRegression,routes} from '../tools/lib/agent-regression.mjs';

const dir=mkdtempSync(join(tmpdir(),'cw-regression-'));
const diagnosis={frame:418,field:'game.score',expected:2,actual:3};
const traces=[];
try {
  for(const engine of ['cartwheel','godot']) {
    const project=join(dir,engine),tool='tools/agent-regression.mjs';
    execFileSync(process.execPath,[tool,'prepare',engine,project]);
    writeFileSync(join(project,'diagnosis.json'),JSON.stringify(diagnosis));
    function grade(label,pass) {
      const target=project+'-'+label;
      const r=spawnSync(process.execPath,[tool,'grade',engine,project,target],{encoding:'utf8',timeout:660000});
      assert.equal(r.status,pass?0:1,r.stderr+r.stdout);
      assert.ok(r.stdout.trim(),r.stderr);
      const report=JSON.parse(r.stdout);
      assert.equal(report.ok,pass);
      assert.deepEqual(report.first,diagnosis);
      assert.equal(report.checks[1],true);
      return {target,report};
    }
    const bad=grade('bad',false);
    assert.deepEqual(bad.report.mismatches.recording,diagnosis);
    const cw=engine==='cartwheel';
    const path=join(project,cw?'src/main.c':'main.gd');
    const original=readFileSync(path,'utf8');
    // A bogus fix suppressing all late scoring passes the public input but
    // breaks the final permitted pickup at tick 600 on the hidden route.
    writeFileSync(path,original.replace(cw?'if (touching &&':'if touching and',
      cw?'if (remaining > 300 && touching &&':'if remaining > 300 and touching and'));
    const partial=grade('partial',false);
    assert.deepEqual(partial.report.checks,[true,true,true,false]);
    assert.equal(partial.report.mismatches.timeout.frame,600);
    writeFileSync(path,original.replace(cw?'active[i] = touching;':'active[target] = touching',
      cw?'if (touching) active[i] = 1;':'if touching: active[target] = true'));
    const {target}=grade('good',true);
    const observations={};
    for(const name of ['starter',...Object.keys(routes)]) for(const suffix of ['','-repeat']) {
      const key=name+suffix;
      observations[key]=JSON.parse(readFileSync(join(target,key+'.trace.json')));
    }
    traces.push(observations);
    assert.deepEqual(gradeRegression({...diagnosis,frame:417},observations).checks,[false,true,true,true]);
    const changed=structuredClone(observations);
    changed['timeout-repeat'][599][3]=0;
    assert.deepEqual(gradeRegression(diagnosis,changed).checks,[true,true,true,false]);
    console.log('ok',engine,'original fails, correction passes, diagnosis and held-out trace enforced');
  }
  assert.deepEqual(traces[0],traces[1]);
  console.log('ok   both engines agree on every tick');
} finally {rmSync(dir,{recursive:true,force:true});}
