// Find and verify a keyboard replay for persistent interactions, using only
// two named bitmasks: prompts in reach and objectives already completed.
// node tools/learn-holds.mjs river_canyon 2100 canyon.nearby canyon.cleared 7 e out/canyon-plan
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshots } from './state-trace.mjs';

const [app, duration, prompt, done, target, key, directory] = process.argv.slice(2);
const frames=Number(duration), goal=Number(target);
if (!directory || !Number.isSafeInteger(frames) || frames<2 || !Number.isInteger(goal) ||
    goal<1 || goal>0x7fffffff || ![prompt,done].every(s=>/^[\w.-]+$/.test(s)) || prompt===done)
  throw Error('Expected APP FRAMES PROMPT_FIELD DONE_FIELD TARGET_MASK KEY OUTPUT_DIR');
const dir=resolve(directory);
mkdirSync(dir,{recursive:true});
const runner=join(dirname(fileURLToPath(import.meta.url)),'run-cart.mjs');
const attempts=[];

async function run(name,events) {
  const input=join(dir,name+'.json'), trace=join(dir,name+'.jsonl');
  writeFileSync(input,JSON.stringify(events,null,2)+'\n');
  execFileSync(process.execPath,[runner,'--host','native','--simulate','--app',app,
    '--frames',String(frames),'--input',input],{
    env:{...process.env,CW_WORKERS:'0',CW_TRACE_FIELDS:prompt+' '+done,CW_STATE_TRACE:trace},
    stdio:['ignore','ignore','inherit']
  });
  const windows=[], hits=[];
  let mask=0, last=0, end=0;
  for await (const {frame,state} of snapshots(trace)) {
    const shown=state[prompt], complete=state[done];
    if (![shown,complete].every(v=>Number.isInteger(v)&&v>=0&&v<=0xffffffff))
      throw Error('Expected two nonnegative integer masks at frame '+frame);
    const need=frame<frames ? shown & goal & ~complete : 0;
    if (need && need!==last) windows.push({from:frame+1,to:frame+1,bits:need});
    if (need && windows.length) windows.at(-1).to=Math.min(frame+1,frames);
    last=need;
    const changed=(complete & goal) & ~mask;
    if (changed) hits.push({frame,bits:changed});
    mask=complete & goal;
    end=frame;
  }
  if (end!==frames) throw Error('Incomplete replay '+name);
  const result={name,mask,missing:goal & ~mask,hits};
  attempts.push(result);
  return {...result,windows};
}

function script(windows,hits) {
  const events=[];
  let previous=0, i=0;
  for (const w of windows) {
    while (hits && i<hits.length && hits[i].frame<w.from) previous|=hits[i++].bits;
    if (!(w.bits & ~previous)) continue;
    const hit=hits?.find(h=>h.frame>=w.from && h.frame<=w.to && (h.bits&w.bits)===w.bits);
    const release=(hit?.frame ?? w.to)+1;
    if (events.length && events.at(-1).keys.length===0 && events.at(-1).frame===w.from)
      events.pop();
    else events.push({frame:w.from,keys:[key]});
    if (release<=frames) events.push({frame:release,keys:[]});
  }
  return events;
}

const base=await run('idle',[]);
if (!base.missing) throw Error('Idle already meets the goal. No input is needed.');
// Try a tap just after the first sight of each prompt. Retry missed
// interactions by holding through the observed window, then trim releases.
const taps=base.windows.map(w=>({...w,to:w.from}));
const tap=await run('tap',script(taps));
const held=tap.missing ? await run('hold',script(base.windows)) : tap;
const trimmed=script(tap.missing?base.windows:taps,held.hits);
let replay=await run('replay',trimmed);
if (!held.missing && replay.missing) replay=await run('replay',script(tap.missing?base.windows:taps));
const report={app,frames,prompt,done,goal,key,windows:base.windows,attempts,
  verified:!replay.missing,input:join(dir,'replay.json')};
writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
if (!report.verified) process.exitCode=1;
