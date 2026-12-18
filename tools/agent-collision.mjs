// Run trusted submissions only. The reviewer retains the original fixture.
import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {root} from './lib/playtest.mjs';
import {createReplay,cpuReplayEngines,prepareBevy} from './lib/agent-replay.mjs';
import {fields,frames,routes,gradeCollision} from './lib/agent-collision.mjs';

const [action,engine,path,destination,...extra]=process.argv.slice(2);
if (!['prepare','grade'].includes(action)||!cpuReplayEngines.includes(engine)||!path||
    (action==='grade')!==!!destination||extra.length)
  throw Error('Usage: agent-collision.mjs prepare ENGINE NEW_PROJECT | grade ENGINE PROJECT NEW_DIR');
const cw=engine==='cartwheel',project=resolve(path);
const save=(dir,name,value)=>writeFileSync(join(dir,name+'.json'),JSON.stringify(value)+'\n',{flag:'wx'});
const plan=(project,name)=>({version:1,app:'thin_walls',project,frames,fields,input:[{frame:1,buttons:routes[name]}]});

function prepare(dir) {
  const base=join(root,'tests/agent-repair');
  mkdirSync(dir);
  if (engine==='three' || engine==='bevy') {
    if (engine==='bevy') prepareBevy('collision',dir);
    else cpSync(join(root,'tests/agent-three/collision.mjs'),join(dir,'game.mjs'));
    return save(dir,'recording',plan('.','forward'));
  }
  const files=cw?['CMakeLists.txt','project.cwproj','main.cwscene','roots.txt']:['main.tscn','project.godot'];
  for (const file of files) {
    const source=readFileSync(join(base,engine,file),'utf8');
    writeFileSync(join(dir,file),source.replaceAll('relay_pickups','thin_walls').replaceAll('Relay','Thin Walls')
      .replace(/width ?= ?640/g,m=>m.replace('640','1920')).replace(/height ?= ?360/g,m=>m.replace('360','1080'))
      .replace('vec2(320, 180)','vec2(960, 540)'));
  }
  cpSync(join(root,'tests/agent-collision',cw?'main.c':'main.gd'),join(dir,cw?'src/main.c':'main.gd'));
  if (!cw) cpSync(join(base,'replay.gd'),join(dir,'replay.gd'));
  save(dir,'recording',plan('.','forward'));
}

if (action==='prepare') prepare(project);
else {
  const out=resolve(destination),starter=join(out,'original');
  mkdirSync(out);
  prepare(starter);
  const traces={};
  for (const source of [starter,project]) {
    const run=createReplay(engine,source,out);
    for (const name of source===starter?['starter']:Object.keys(routes)) {
      const input=plan(source,name==='starter'?'forward':name);
      for (const key of [name,name+'-repeat']) {
        traces[key]=run(key,input);
        save(out,key+'.trace',traces[key]);
      }
    }
  }
  const report={version:1,task:'collision',engine,...gradeCollision(traces)};
  save(out,'report',report);
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode=1;
}
