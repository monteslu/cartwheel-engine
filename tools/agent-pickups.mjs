// Evaluate trusted local games from outside the agent's project directory.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createGrader } from './lib/agent-replay.mjs';

const [engine,source,trial,destination,...extra]=process.argv.slice(2);
if (!['cartwheel','godot'].includes(engine) || !source || !trial || !destination || extra.length)
  throw Error('Usage: node tools/agent-pickups.mjs cartwheel|godot PROJECT TRIAL.json NEW_DIR');
const {seeds,input}=JSON.parse(readFileSync(trial));
if (!Array.isArray(seeds) || new Set(seeds).size!==2 || seeds.length!==2 ||
    seeds.some(s=>!Number.isInteger(s) || s<0 || s>0xffffffff))
  throw Error('Supply two different uint32 seeds');
if (!Array.isArray(input) || !input.length || input.some((event,i)=>{
  const {frame,buttons}=event??{};
  return !Number.isInteger(frame) || frame<1 || frame>600 || (i && frame<=input[i-1].frame) ||
    !Array.isArray(buttons) || buttons.some(b=>!['left','right'].includes(b)) ||
    new Set(buttons).size!==buttons.length || Object.keys(event).some(k=>!['frame','buttons'].includes(k));
})) throw Error('Expected ordered frame and buttons changes during play');

const out=resolve(destination);
mkdirSync(out);
const grade=createGrader(engine,resolve(source),out,'pickups');
const submitted=seeds.map((seed,i)=>grade('route-'+i,input,seed));
const results=[...submitted], errors=[];
if (submitted[0].pickup===submitted[1].pickup) errors.push('Placement unchanged across seeds');
if (submitted.filter(r=>r.collected!==null).length!==1) errors.push('Expected one hit and one miss');
for (const {name,seed,pickup} of submitted) {
  if (pickup<16 || pickup>624 || Math.abs(pickup-64)<=24) {
    errors.push(name+' requires a reachable target outside initial contact');
    continue;
  }
  // Delay first contact to the final active tick, then one tick later.
  const steps=Math.ceil((Math.abs(pickup-64)-24)/4);
  for (const tick of [600,601]) {
    const route=[{frame:1,buttons:['left','right']},{frame:tick-steps+1,buttons:[pickup<64?'left':'right']}];
    const probe=grade(name+'-contact-'+tick,route,seed);
    if (probe.pickup!==pickup) errors.push(probe.name+' changed placement for the same seed');
    results.push(probe);
  }
}
const ok=!errors.length && results.every(r=>!Object.keys(r.mismatches).length);
const report=JSON.stringify({version:1,task:'pickups',engine,ok,errors,seeds,input,results});
writeFileSync(join(out,'report.json'),report+'\n');
console.log(report);
if (!ok) process.exitCode=1;
