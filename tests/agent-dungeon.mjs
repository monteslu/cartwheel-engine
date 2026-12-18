// Exercise the engine adapters. These controlled projects test the
// grader and do not represent a participant's submission or score.
import {cpuEngines,prepareProject} from './agent-project.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gradeDungeon,modes} from '../tools/lib/agent-dungeon.mjs';

const temp=mkdtempSync(join(tmpdir(),'cw-dungeon-')),seeds=[21,74,103];
const traces=[];
try {
  for (const engine of cpuEngines) {
    const project=join(temp,engine),out=project+'-results';
    prepareProject(engine,'dungeon',project);
    if (engine==='cartwheel') {
      const config=join(project,'project.cwproj');
      writeFileSync(config,readFileSync(config,'utf8').replace('relay_pickups','dungeon')+
        '\ninput.move_up = key:up, pad:up\ninput.move_down = key:down, pad:down\n');
      cpSync('tests/agent-dungeon/main.c',join(project,'src/main.c'));
    } else if (engine==='godot') cpSync('tests/agent-dungeon/main.gd',join(project,'main.gd'));
    const r=spawnSync(process.execPath,['tools/agent-dungeon.mjs',engine,project,out,...seeds.map(String)],
      {encoding:'utf8',timeout:720000});
    if (r.status!==0) {
      try { console.error(readFileSync(join(out,seeds[0]+'-bot.log'),'utf8').slice(0,1000)); } catch {}
    }
    assert.equal(r.status,0,r.stderr+' '+r.stdout);
    const runs={};
    for (const seed of seeds) {
      runs[seed]={};
      for (const mode of modes)
        runs[seed][mode]=JSON.parse(readFileSync(join(out,seed+'-'+mode+'.trace.json')));
    }
    assert(gradeDungeon(seeds,runs).ok);
    traces.push(runs);
    console.log(engine,JSON.parse(r.stdout).results);
  }
  for (const runs of traces.slice(1)) assert.deepEqual(traces[0],runs);
  console.log('ok   matching bot, directional replay and missing-key runs across engines');
} finally {rmSync(temp,{recursive:true,force:true});}
