// Only the reviewer runs trusted submissions. The offline scorer reads JSON.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createReplay,cpuReplayEngines} from './lib/agent-replay.mjs';
import {fields,frames,input,gradeTabletop} from './lib/agent-tabletop.mjs';

const [engine,path,destination,...extra]=process.argv.slice(2);
if(!cpuReplayEngines.includes(engine)||!path||!destination||extra.length)
  throw Error('Usage: agent-tabletop.mjs ENGINE PROJECT NEW_DIR');
const project=resolve(path),out=resolve(destination);
mkdirSync(out);
const run=createReplay(engine,project,out),traces={};
for(const name of ['rules','repeat']) {
  traces[name]=run(name,{version:1,project,app:'tabletop',fields,frames,input});
  writeFileSync(join(out,name+'.trace.json'),JSON.stringify(traces[name])+'\n');
}
const report={version:1,task:'tabletop',engine,...gradeTabletop(traces)};
writeFileSync(join(out,'report.json'),JSON.stringify(report)+'\n');
console.log(JSON.stringify(report));
if(!report.ok) process.exitCode=1;
