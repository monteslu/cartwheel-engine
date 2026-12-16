// Verify the native planner and save slot. Add --romdev for GL and WebGPU parity.
// Run after building the native river_canyon sample.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshots } from '../tools/state-trace.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const rendered=process.argv.includes('--romdev');
mkdirSync(resolve(root,'out/gate'),{recursive:true});
const out=rendered ? mkdtempSync(resolve(root,'out/gate/canyon-replay-')) : resolve(root,'out/canyon-plan');
function run(tool,args,env={}) {
  execFileSync(process.execPath,[resolve(root,'tools',tool+'.mjs'),...args],{
    cwd:root,env:{...process.env,CW_WORKERS:'0',...env},stdio:['ignore','ignore','inherit']
  });
}
const read=file=>JSON.parse(readFileSync(resolve(out,file),'utf8'));
run('learn-holds',['river_canyon','2100','canyon.nearby','canyon.cleared','7','e',out]);
const report=read('report.json');
assert.equal(report.attempts.find(a=>a.name==='tap').mask,0);
assert.equal(report.verified,true);
const events=read('replay.json');
assert.equal(events.length,6);
assert.deepEqual(report.attempts.at(-1).hits,[
  {frame:85,bits:1},{frame:652,bits:2},{frame:1348,bits:4}
]);
const input=resolve(out,'reload.json'), trace=resolve(out,'reload.jsonl');
writeFileSync(input,JSON.stringify([...events,
  {frame:2101,keys:['r']},{frame:2102,keys:[]},
  {frame:2110,keys:['b']},{frame:2230,keys:[]},
  {frame:2232,keys:['r']},{frame:2233,keys:[]}
]));
run('run-cart',['--host','native','--simulate','--app','river_canyon','--input',input,'--frames','2235'],
    {CW_STATE_TRACE:trace,CW_TRACE_FIELDS:'canyon.laps canyon.cleared canyon.floating canyon.flow_bend'});
let end=0;
for await (const {frame,state:s} of snapshots(trace)) {
  assert.ok(s['canyon.flow_bend']>0);
  if (frame===2100) assert.ok(s['canyon.laps']>=1);
  if (frame>=2101) {
    assert.equal(s['canyon.cleared'],frame<2229?7:0,'save slot at '+frame);
    assert.equal(s['canyon.floating'],0);
  }
  end=frame;
}
assert.equal(end,2235);
console.log('River Canyon passed idle, tap, hold, replay, lap, reload and 120-tick restore checks.');

if (rendered) {
  const { checkReplays } = await import('./canyon-romdev.mjs');
  await checkReplays(root,out);
}
