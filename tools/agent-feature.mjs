// Run trusted submissions only. The reviewer retains the original fixture.
import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {root} from './lib/playtest.mjs';
import {createReplay,cpuReplayEngines,prepareBevy} from './lib/agent-replay.mjs';
import {plan,names,legacy,gradeFeature} from './lib/agent-feature.mjs';

const [action,engine,path,destination,...extra]=process.argv.slice(2);
if (!['prepare','grade'].includes(action)||!cpuReplayEngines.includes(engine)||!path||
    (action==='grade')!==!!destination||extra.length)
  throw Error('Usage: agent-feature.mjs prepare ENGINE NEW_PROJECT | grade ENGINE PROJECT NEW_DIR');
const cw=engine==='cartwheel',project=resolve(path);
const save=(dir,name,value)=>writeFileSync(join(dir,name+'.json'),JSON.stringify(value)+'\n',{flag:'wx'});
function prepare(dir) {
  const base=join(root,'tests/agent-repair');
  mkdirSync(dir);
  if (engine==='three' || engine==='bevy') {
    if (engine==='bevy') prepareBevy('feature',dir);
    else cpSync(join(root,'tests/agent-three/feature.mjs'),join(dir,'game.mjs'));
    return save(dir,'recording',plan('.','controls'));
  }
  const files=cw?['CMakeLists.txt','project.cwproj','main.cwscene','roots.txt']:['main.tscn','project.godot'];
  for (const file of files) {
    let source=readFileSync(join(base,engine,file),'utf8');
    if(file==='project.cwproj') source+='\ninput.place = key:space, pad:south\ninput.undo1 = key:a, pad:east\ninput.undo2 = key:b, pad:north\n';
    writeFileSync(join(dir,file),source.replaceAll('relay_pickups','placement').replaceAll('Relay','Placement')
      .replace(/width ?= ?640/g,m=>m.replace('640','1920')).replace(/height ?= ?360/g,m=>m.replace('360','1080'))
      .replace('vec2(320, 180)','vec2(960, 540)'));
  }
  cpSync(join(root,'tests/agent-feature',cw?'main.c':'main.gd'),join(dir,cw?'src/main.c':'main.gd'));
  if (!cw) cpSync(join(base,'replay.gd'),join(dir,'replay.gd'));
  save(dir,'recording',plan('.','controls'));
}

if (action==='prepare') prepare(project);
else {
  const out=resolve(destination);
  mkdirSync(out);
  const run=createReplay(engine,project,out),traces={};
  for(const name of names) {
    const path=legacy(name)?join(out,name+'.save'):'';
    if(path) writeFileSync(path,legacy(name)+'\n');
    const input=plan(project,name,path);
    for(const key of [name,name+'-repeat']) {
      traces[key]=run(key,input);
      save(out,key+'.trace',traces[key]);
    }
  }
  const report={version:1,task:'feature',engine,...gradeFeature(traces)};
  save(out,'report',report);
  console.log(JSON.stringify(report));
  if(!report.ok) process.exitCode=1;
}
