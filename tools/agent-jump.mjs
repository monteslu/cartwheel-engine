// Differential replay for trusted flat platform courses. Use a separate checkout.
import { gradeJump } from './lib/agent-controls.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createReplay, cpuReplayEngines } from './lib/agent-replay.mjs';

const [engine,source,trial,destination,...extra]=process.argv.slice(2);
if (!cpuReplayEngines.includes(engine) || !source || !trial || !destination || extra.length)
  throw Error('Usage: node tools/agent-jump.mjs cartwheel|godot|three|bevy PROJECT TRIAL.json NEW_DIR');
const project=resolve(source), out=resolve(destination);
mkdirSync(out);
const run=createReplay(engine,project,out);
const spec=JSON.parse(readFileSync(trial));
const {results,errors}=gradeJump(spec,{
  replay(name,plan,render) {
    const rows=run(name,{...plan,project},render);
    writeFileSync(join(out,name+'.trace.json'),JSON.stringify(rows)+'\n');
    return rows;
  }
});
const {takeoff,second,blocked,landing}=spec;
const report=JSON.stringify({version:1,task:'jump',engine,spec,ok:!errors.length,errors,takeoff,second,blocked,landing,results});
writeFileSync(join(out,'report.json'),report+'\n');
console.log(report);
if (errors.length) process.exitCode=1;
