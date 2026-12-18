// Run only trusted submissions. Requires graphics and a fresh evidence directory.
import { spawnSync } from 'node:child_process';
import { gradeRace, raceCapture } from './lib/agent-controls.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createReplay, cpuReplayEngines } from './lib/agent-replay.mjs';

const [engine,source,trial,destination,...extra]=process.argv.slice(2);
// A GPU runner may lack the Rust toolchain. Use one trusted build for every route.
const binary=engine==='bevy' && extra.length===2 && extra[0]==='--binary' && extra[1];
if (!cpuReplayEngines.includes(engine) || !source || !trial || !destination || (extra.length && !binary))
  throw Error('Usage: node tools/agent-race.mjs cartwheel|godot|three|bevy PROJECT TRIAL.json NEW_DIR [--binary BEVY_EXE]');
const project=resolve(source),out=resolve(destination);
mkdirSync(out);
const run=createReplay(engine,project,out,binary?resolve(binary):undefined);
const spec=JSON.parse(readFileSync(trial));
const {results,errors}=gradeRace(spec,{
  replay(name,plan,render) {
    const rows=run(name,{...plan,project},render);
    writeFileSync(join(out,name+'.trace.json'),JSON.stringify(rows)+'\n');
    return rows;
  },
  capture:name=>raceCapture(readFileSync(join(out,name+'.png')),name+'.png'),
  checkDriver(name,observation) {
    const {status,stdout,stderr}=spawnSync(process.execPath,[join(project,'check.mjs')],{
      input:JSON.stringify(observation),encoding:'utf8',timeout:10000});
    writeFileSync(join(out,name+'.check.log'),(stdout??'')+(stderr??''));
    writeFileSync(join(out,name+'.check.json'),JSON.stringify({status,stdout})+'\n');
    return {status,stdout};
  }
});
const report=JSON.stringify({version:1,task:'race',engine,spec,ok:!errors.length,errors,results});
writeFileSync(join(out,'report.json'),report+'\n');
console.log(report);
if (errors.length) process.exitCode=1;
