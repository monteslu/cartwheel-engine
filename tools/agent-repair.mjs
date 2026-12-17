// Independent fixed-tick check for the two repair starters and submitted projects.
// Runs trusted local project code. Keep this evaluator outside the trial checkout.
import { createGrader } from './lib/agent-replay.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [mode,engine,source,destination,...extra] = process.argv.slice(2);
if (!['starter','fixed'].includes(mode) || !['cartwheel','godot'].includes(engine) || !source || !destination || extra.length)
  throw Error('Usage: node tools/agent-repair.mjs starter|fixed cartwheel|godot PROJECT NEW_DIR');
const project=resolve(source), out=resolve(destination);
mkdirSync(out);
const save=(name,body)=>writeFileSync(join(out,name),body);
const routes={
  overlap:[[1,'right'],[33],[140,'right'],[204],[222,'right'],[300],[600,'left']],
  reverse:[[1,'right'],[97],[220,'left'],[304],[440,'left'],[510]],
  timeout:[[1,'left'],[40], [60,'left','right'], [560,'right'],[601,'left']]
};
const grade=createGrader(engine,project,out,mode);
const results=[];
for (const [name,events] of Object.entries(routes)) {
  const input=events.map(([frame,...buttons])=>({frame,buttons}));
  results.push(grade(name,input));
}
const ok=results.every(r=>!Object.keys(r.mismatches).length);
const report=JSON.stringify({version:1,task:'repair',engine,mode,ok,results});
save('report.json',report+'\n');
console.log(report);
if (!ok) process.exitCode=1;
