// Exercise the engine adapters. These controlled projects test the
// grader and do not represent a participant's submission or score.
import {cpuEngines,prepareProject} from './agent-project.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gradeTabletop,frames} from '../tools/lib/agent-tabletop.mjs';

const temp=mkdtempSync(join(tmpdir(),'cw-tabletop-'));
let baseline;
try {
  for(const engine of cpuEngines) {
    const project=join(temp,engine),out=project+'-results';
    prepareProject(engine,'tabletop',project);
    if(engine==='cartwheel') {
      const config=join(project,'project.cwproj');
      writeFileSync(config,readFileSync(config,'utf8').replace('relay_pickups','tabletop')+
        '\ninput.move_up = key:up, pad:up\ninput.move_down = key:down, pad:down\n'+
        'input.place = key:space, pad:south\ninput.reset = key:r, pad:east\n');
      cpSync('tests/agent-tabletop/main.c',join(project,'src/main.c'));
    } else if (engine==='godot') cpSync('tests/agent-tabletop/main.gd',join(project,'main.gd'));
    const r=spawnSync(process.execPath,['tools/agent-tabletop.mjs',engine,project,out],
      {encoding:'utf8',timeout:720000});
    if(r.status!==0) {
      try { console.error(readFileSync(join(out,'rules.log'),'utf8').slice(0,1000)); } catch {}
    }
    assert.equal(r.status,0,r.stderr+' '+r.stdout);
    const traces={};
    for(const name of ['rules','repeat'])
      traces[name]=JSON.parse(readFileSync(join(out,name+'.trace.json'),'utf8'));
    baseline ??= structuredClone(traces);
    assert.deepEqual(traces,baseline);
    assert.deepEqual(gradeTabletop(traces),{ok:true,frames,lines:28,wins:56});
    const win=traces.repeat.find(row=>row[4]===2);
    win[4]=0;
    assert.deepEqual(gradeTabletop(traces),{ok:false,name:'repeat',frame:win[0],field:'game.winner',expected:2,actual:0});
    traces.rules.pop();
    assert.equal(gradeTabletop(traces).name,'rules');
    console.log(r.stdout.trim());
  }
} finally { rmSync(temp,{recursive:true,force:true}); }
