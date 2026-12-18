// Review and isolate submissions before executing them.
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createReplay,cpuReplayEngines} from './lib/agent-replay.mjs';
import {fields,frames,routes,gradeSwim} from './lib/agent-swim.mjs';

const [engine,path,trial,destination,...extra]=process.argv.slice(2);
if(!cpuReplayEngines.includes(engine)||!path||!trial||!destination||extra.length)
  throw Error('Usage: agent-swim.mjs ENGINE PROJECT TRIAL.json NEW_DIR');
const project=resolve(path),out=resolve(destination);
const spec=JSON.parse(readFileSync(trial)),inputs=routes(spec);
mkdirSync(out);
const save=(name,data)=>writeFileSync(join(out,name+'.json'),JSON.stringify(data)+'\n');
save('trial',spec);
const run=createReplay(engine,project,out),traces={};
for(const [name,input] of Object.entries(inputs)) {
  traces[name]=run(name,{version:1,project,app:'swim',fields,frames,input});
  save(name+'.trace',traces[name]);
}
const report={version:1,task:'swim',engine,...gradeSwim(spec,traces)};
save('report',report);
console.log(JSON.stringify(report));
if(!report.ok) process.exitCode=1;
