// Run trusted submissions only. The starter is built outside the participant's project.
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {preparePickups} from './lib/agent-pickup-project.mjs';
import {createReplay,cpuReplayEngines,prepareBevy} from './lib/agent-replay.mjs';
import {fields,routes,reference,gradeRegression} from './lib/agent-regression.mjs';

const [action,engine,path,destination,...extra]=process.argv.slice(2);
if(!['prepare','grade'].includes(action) || !cpuReplayEngines.includes(engine) || !path ||
   (action==='grade')!==!!destination || extra.length)
  throw Error('Usage: agent-regression.mjs prepare ENGINE NEW_PROJECT | grade ENGINE PROJECT NEW_DIR');
const project=resolve(path);
const save=(dir,name,value)=>writeFileSync(join(dir,name+'.json'),JSON.stringify(value)+'\n',{flag:'wx'});
const plan=name=>({version:1,app:'relay_pickups',frames:620,fields,input:routes[name]});

function prepare(dir) {
  if (engine==='bevy') { mkdirSync(dir); prepareBevy('regression',dir); }
  else preparePickups(dir,engine);
  save(dir,'recording',{...plan('recording'),project:'.'});
  save(dir,'known-good',reference('recording'));
}

if(action==='prepare') prepare(project);
else {
  const out=resolve(destination);
  mkdirSync(out);
  const starter=join(out,'original');
  prepare(starter);
  const diagnosis=JSON.parse(readFileSync(join(project,'diagnosis.json')));
  save(out,'diagnosis',diagnosis);
  const observations={};
  for(const source of [starter,project]) {
    const run=createReplay(engine,source,out);
    for(const name of source===starter?['starter']:Object.keys(routes)) {
      const input=plan(name==='starter'?'recording':name);
      for(const suffix of ['','-repeat']) {
        const key=name+suffix;
        const rows=run(key,{...input,project:source});
        save(out,key+'.trace',rows);
        observations[key]=rows;
      }
    }
  }
  const report={version:1,task:'replay',engine,...gradeRegression(diagnosis,observations)};
  save(out,'report',report);
  console.log(JSON.stringify(report));
  if(!report.ok) process.exitCode=1;
}
