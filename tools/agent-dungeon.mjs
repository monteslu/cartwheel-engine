// Run only trusted projects. The offline benchmark scorer never invokes either game.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createReplay,cpuReplayEngines} from './lib/agent-replay.mjs';
import {controls,fields,frames,gradeDungeon,modes,validSeeds} from './lib/agent-dungeon.mjs';

const [engine,path,destination,...values]=process.argv.slice(2);
const seeds=values.map(Number);
if (!cpuReplayEngines.includes(engine)||!path||!destination||!validSeeds(seeds))
  throw Error('Usage: agent-dungeon.mjs ENGINE PROJECT NEW_DIR SEED1 SEED2 SEED3');
const project=resolve(path),out=resolve(destination);
mkdirSync(out);
const run=createReplay(engine,project,out),runs={};
for (const seed of seeds) {
  const trial=runs[seed]={};
  for (const mode of modes) {
    const name=seed+'-'+mode;
    const env={DUNGEON_SEED:String(seed),DUNGEON_BOT:mode==='bot'?'1':'0',DUNGEON_NO_KEY:mode==='absent'?'1':'0'};
    const input=mode==='bot'||mode==='idle'?[]:controls(trial.bot);
    trial[mode]=run(name,{version:1,project,app:'dungeon',frames,fields,seed,input,env});
    writeFileSync(join(out,name+'.trace.json'),JSON.stringify(trial[mode])+'\n');
  }
}
const report={version:1,task:'dungeon',engine,seeds,...gradeDungeon(seeds,runs)};
writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
if (!report.ok) process.exitCode=1;
