// Exercise the live adapters. These headless controls contain no artwork.
import {cpuEngines,prepareProject} from './agent-project.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gradeSwim,names} from '../tools/lib/agent-swim.mjs';

const temp=mkdtempSync(join(tmpdir(),'cw-swim-'));
let baseline;
try {
  for(const engine of cpuEngines) {
    const project=join(temp,engine),out=project+'-results';
    prepareProject(engine,'swim',project);
    const trial=join(temp,'trial.json'),spec={dive:40,release:120};
    writeFileSync(trial,JSON.stringify(spec));
    if(engine==='cartwheel') {
      const config=join(project,'project.cwproj');
      writeFileSync(config,readFileSync(config,'utf8').replace('relay_pickups','swim')+
        '\ninput.dive = key:space, pad:south\n');
      cpSync('tests/agent-swim/main.c',join(project,'src/main.c'));
    } else if (engine==='godot') cpSync('tests/agent-swim/main.gd',join(project,'main.gd'));
    const r=spawnSync(process.execPath,['tools/agent-swim.mjs',engine,project,trial,out],
      {encoding:'utf8',timeout:720000});
    if(r.status!==0) {
      try {console.error(readFileSync(join(out,'route.log'),'utf8').slice(-600));} catch {}
    }
    assert.equal(r.status,0,r.stderr+' '+r.stdout);
    const traces={};
    for(const name of names)
      traces[name]=JSON.parse(readFileSync(join(out,name+'.trace.json'),'utf8'));
    baseline ??= structuredClone(traces);
    assert.deepEqual(traces,baseline);
    assert.deepEqual(gradeSwim(spec,traces),{ok:true,crossing:101,reverse:310,frames:2100});
    for(const [route,tick,column,value] of [
      ['route',21,4,0],['repeat',12,1,100],['surface',101,5,1],['route',101,5,0],
      ['dry',55,4,1],['reverse',310,5,1],['route',180,2,-1500],['route',405,4,1],
      ['route',80,3,200],['dry',120,5,1],['route',172,1,0]
    ]) {
      const altered=structuredClone(traces);
      altered[route][tick-1][column]=value;
      const bad=gradeSwim(spec,altered);
      assert.equal(bad.ok,false);
      assert.equal(bad.tick,tick);
    }
    console.log(r.stdout.trim());
  }
} finally {rmSync(temp,{recursive:true,force:true});}
