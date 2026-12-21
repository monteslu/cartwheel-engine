import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { renameSync, cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { executable, loadPlan, record, read, openRun } from '../tools/lib/playtest.mjs';
import { timeline, reductionTimeline } from '../tools/lib/timeline.mjs';
import { snapshots } from '../tools/state-trace.mjs';

if (process.platform!=='linux') process.exit(0);
mkdirSync('out',{recursive:true});
const dir=mkdtempSync(resolve('out/timeline-'));
const plan=loadPlan('tests/playtests/jump.json');
const frames=plan.frames;
{
  const reply=spawnSync(process.execPath,['tools/cw.mjs','timeline','tests/playtests/jump.json',
    '--elapsed-budget-ms','0.000001'],{input:'bad request\n{"op":"push","frame":10}\n{"op":"pop"}\n',encoding:'utf8',timeout:30000});
  assert.equal(reply.status,1,reply.stderr);
  const [bad,push,pop]=reply.stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(bad.code,'INVALID_REQUEST');
  assert.equal(bad.category,'invalid');
  for(const result of [push,pop]) {
    assert.equal(result.command,'timeline');
    assert.equal(result.code,'ELAPSED_BUDGET_EXCEEDED',JSON.stringify(result));
    assert.equal(result.elapsedBudget.scope,'request');
    assert.equal(result.elapsedBudget.met,false);
  }
}
// Keep walking forward across more edits than fit in the process stack,
// then invalidate every prefix with an edit on the first frame.
{
  const folder=mkdtempSync(join(dir,'prefix-'));
  const input=Array.from({length:24},(_,i)=>({frame:i+1,buttons:[]}));
  const p={...plan,input,frames:60,assertions:[{frame:60,field:'cw.tick',equals:61}]};
  const {failure,last}=await record(p,folder);
  const original=openRun(folder);
  await assert.rejects(reductionTimeline({...original,report:{binary:'changed'}},p,failure,last),
    {code:'BINARY_CHANGED'});
  await assert.rejects(reductionTimeline(original,{...p,input:[{frame:40,buttons:['start']}]},failure,last),
    {code:'DIVERGED'});
  const fast=await reductionTimeline(original,p,failure,last);
  try {
    let current=input;
    for(const event of input.slice(1)) {
      current=current.filter(e=>e!==event);
      assert(await fast.test(current));
    }
    assert.equal(fast.stats.peakCheckpoints,15);
    assert.equal(await fast.test([{frame:40,buttons:['start']}]),false);
    assert(await fast.test([]));
  } finally { await fast.close(); }
}
// A clean Quit before a push target is a short branch. Preserve its
// terminal state and its parent for inspection and rewind.
const quitPlan={...plan,commands:'@5 quit',assertions:[],frames:20};
const quitting=await timeline(quitPlan);
try {
  await quitting.request({op:'push',frame:3});
  await assert.rejects(quitting.request({op:'push',frame:12}),e=>e.code==='EARLY_EXIT' && e.details.frame===5);
  assert.equal((await quitting.request({op:'inspect'})).quit,true);
  assert.equal((await quitting.request({op:'pop'})).frame,3);
  assert.equal((await quitting.request({op:'push',frame:5})).quit,true);
  await assert.rejects(quitting.request({op:'push',frame:8}),{code:'EARLY_EXIT'});
} finally { await quitting.close(); }
await assert.rejects(reference(quitPlan),e=>e.code==='EARLY_EXIT' && e.details.frame===5);
const gainPlan={...plan,assertions:[],limits:[{field:'player.jumps',maxGain:0}]};
const gain=await timeline(gainPlan);
try {
  await gain.request({op:'push',frame:167});
  const jump=await gain.request({op:'push',frame:168});
  assert.equal(jump.failure.op,'maxGain');
  assert.equal(jump.failure.before,0);
  assert.deepEqual(jump.failure,(await reference(gainPlan)).failure);
  await gain.request({op:'pop'});
  assert.equal((await gain.request({op:'push',frame:168,input:[]})).failure,undefined);
} finally { await gain.close(); }
// A checkpoint taken during disagreement must preserve its original onset.
const paired={...plan,fields:[...plan.fields,'cw.tick'],
  assertions:[{field:'cw.tick',equalsField:'player.jumps',frame:165,through:180,maxMismatchFrames:4}],
  progress:[{field:'level.ticks',from:50,delta:1,within:40}]};
const pairTimeline=await timeline(paired);
try {
  const expected=(await reference(paired)).failure;
  assert.equal(expected.frame,169);
  assert.equal(expected.from,165);
  await pairTimeline.request({op:'push',frame:166});
  assert.deepEqual((await pairTimeline.request({op:'push',frame:173})).failure,expected);
  await pairTimeline.request({op:'pop'});
  assert.equal((await pairTimeline.request({op:'push',frame:168})).failure,undefined);
  assert.deepEqual((await pairTimeline.request({op:'push',frame:169})).failure,expected);
} finally { await pairTimeline.close(); }
const progressPlan={...plan,assertions:[],progress:[
  {field:'player.jumps',delta:1,within:127,when:{field:'level.ticks',atLeast:1}}
]};
const monitor=await timeline(progressPlan);
try {
  await monitor.request({op:'push',frame:150});
  assert.equal((await monitor.request({op:'push',frame:168})).failure,undefined);
  await monitor.request({op:'pop'});
  const miss=await monitor.request({op:'push',frame:190,input:[]});
  assert.equal(miss.failure.frame,168);
  assert.equal(miss.failure.op,'progress');
  const fresh=await reference({...progressPlan,input:plan.input.filter(e=>e.frame<=150)});
  assert.deepEqual(miss.failure,fresh.failure);
  assert.equal((await monitor.request({op:'seek',frame:167})).failure,undefined);
  assert.equal((await monitor.request({op:'push',frame:168,input:[{frame:168,buttons:['south']}]})).failure,undefined);
} finally { await monitor.close(); }
// Fork after one profitable return. The second landing on one branch
// must not consume the streak at the checkpoint or leak into a sibling.
const rewardPlan=loadPlan('tests/playtests/reward-discovery.json');
rewardPlan.rewardLoops[0].returnBuckets={'player.pos[2]':20};
const rewards=await timeline(rewardPlan);
try {
  const expected=(await reference(rewardPlan)).failure;
  assert.deepEqual(expected.returnTo,{'player.floor':1,checkpoint:0});
  assert.equal(expected.frame,254);
  assert.deepEqual(expected.returnBuckets,{'player.pos[2]':{width:20,index:-1}});
  await rewards.request({op:'push',frame:222});
  assert.deepEqual((await rewards.request({op:'push',frame:254})).failure,expected);
  await rewards.request({op:'pop'});
  assert.equal((await rewards.request({op:'push',frame:254,input:[{frame:223}]})).failure,undefined);
  await rewards.request({op:'pop'});
  assert.deepEqual((await rewards.request({op:'push',frame:254})).failure,expected);
} finally { await rewards.close(); }
// Keep the first two pickups across a fork. Jumping leaves the zone.
const stayPlan=loadPlan('tests/playtests/reward-discovery.json');
stayPlan.rewardLoops=read('tests/playtests/reward-stay.json').rewardLoops;
const pickups=await timeline(stayPlan);
try {
  const expected=(await reference(stayPlan)).failure;
  assert.equal(expected.frame,120);
  await pickups.request({op:'push',frame:105});
  assert.deepEqual((await pickups.request({op:'push',frame:120})).failure,expected);
  await pickups.request({op:'pop'});
  assert.equal((await pickups.request({op:'push',frame:120,input:[{frame:106,buttons:['south']}]})).failure,undefined);
  await pickups.request({op:'pop'});
  assert.deepEqual((await pickups.request({op:'push',frame:120})).failure,expected);
} finally { await pickups.close(); }
async function reference(p) {
  const out=mkdtempSync(join(dir,'ref-'));
  const r=await record(p,out);
  const hash=createHash('sha256');
  const rows=[];
  for await (const row of snapshots(join(out,'trace.jsonl'))) {
    rows.push(row);
    hash.update(JSON.stringify([row.frame,row.tick,row.state])+'\n');
  }
  return {...r,hash:hash.digest('hex'),rows};
}
// Many steering decisions share a single active child. Pop restores the
// sleeping parent, while seek replays the latest edited input from it.
{
  const ref=await reference(plan);
  const w=await timeline(plan);
  try {
    const observe=({depth,...row})=>assert.deepEqual(row,ref.rows[row.frame-1]);
    for(let frame=1;frame<=167;frame++)
      assert.equal((await w.request({op:'advance',frame},observe)).depth,1);
    await assert.rejects(w.request({op:'advance',frame:167}));
    const miss=await w.request({op:'push',frame:168,input:[]});
    assert.equal(miss.failure.frame,168);
    assert.deepEqual((await w.request({op:'advance',frame:200})).failure,miss.failure);
    assert.equal((await w.request({op:'pop'})).frame,167);
    await w.request({op:'advance',frame:200},observe);
    assert.equal((await w.request({op:'seek',frame:166})).state['player.jumps'],0);
    await w.request({op:'advance',frame:167,input:[]},observe);
    await w.request({op:'advance',frame:180,input:plan.input.filter(e=>e.frame>167 && e.frame<=plan.frames)},observe);
    assert.equal((await w.request({op:'seek',frame:168})).state['player.jumps'],1);
    assert.equal((await w.request({op:'pop'})).frame,0);
    for(let frame=1;frame<=16;frame++) await w.request({op:'push',frame});
    await assert.rejects(w.request({op:'push',frame:17}));
    assert.equal((await w.request({op:'advance',frame:17})).depth,16);
    assert.equal((await w.request({op:'pop'})).frame,15);
  } finally { await w.close(); }
}
async function checkStack(p,frames) {
  const ref=await reference(p);
  const w=await timeline(p);
  const saved=[];
  try {
    for (const frame of frames) {
      const row=await w.request({op:'push',frame},({depth,...actual})=>assert.deepEqual(actual,ref.rows[actual.frame-1]));
      saved.push(row);
    }
    while (saved.length>1) {
      saved.pop();
      assert.deepEqual(await w.request({op:'pop'}),saved.at(-1));
    }
    await w.request({op:'pop'});
    await assert.rejects(w.request({op:'pop'}),/root/);
  } finally { await w.close(); }
  assert(!existsSync('/proc/'+w.pid));
}
await checkStack(plan,[39,40,41,46,61,167,168,170,200]);
await checkStack({...plan,app:'arena_game',frames:160,assertions:[],fields:['ticks','score','coins.xz','player.pos'],
  input:[{frame:1,keys:['w','d']},{frame:41,keys:['w']},{frame:91,keys:['a']},{frame:151,keys:[]}]},[1,40,41,90,146,147,160]);
const live=await timeline(plan);
try {
  await live.request({op:'push',frame:60});
  await live.request({op:'push',frame:167});
  await live.request({op:'push',frame:200,input:[]});
  assert.equal((await live.request({op:'seek',frame:169})).failure.frame,168);
  assert.equal((await live.request({op:'seek',frame:120})).state['level.ticks'],80);
  assert.equal((await live.request({op:'seek',frame:200})).state['player.jumps'],0);
  await live.request({op:'seek',frame:60});
  assert.equal((await live.request({op:'seek',frame:200})).state['player.jumps'],0);
  await assert.rejects(live.request({op:'push',frame:160}),/later frame/);
} finally { await live.close(); }
assert(!existsSync('/proc/'+live.pid));
const tails=[[{frame:168,buttons:['south']}],[],[{frame:169,buttons:['south']}]];
const baseline=await Promise.all(tails.map(t=>reference({...plan,input:plan.input.filter(e=>e.frame<=167).concat(t)})));
const file=join(dir,'cases.json');
writeFileSync(file,JSON.stringify({prefix:167,tails:Array.from({length:36},(_,i)=>tails[i%3])}));
const simulation=['simulate','tests/playtests/jump.json','--cases',file];
const preview=invoke(0,...simulation,'--workers','3','--dry-run');
assert.equal(preview.jobs,3);
assert.equal(preview.prefixFrames,501);
assert.equal(preview.tailFrames,36*33);
assert.equal(preview.savedFrames,33*167);
assert.equal(preview.plannedFrames,preview.prefixFrames+preview.tailFrames);
assert.equal(preview.dir,undefined);
const deniedPath=join(dir,'denied');
const denied=invoke(1,...simulation,'--workers','3','--max-frames',String(preview.plannedFrames-1),'--out',deniedPath);
assert.equal(denied.code,'SIMULATION_BUDGET');
assert.equal(denied.category,'budget');
assert.equal(denied.maxWorkers,2);
assert.equal(denied.violations[0].overFrames,1);
assert(!existsSync(deniedPath));
for(const options of [['--stdio'],['--workers','2','--jobs','2'],['--workers','33'],['--max-frames','0.5'],
  ['--dry-run','--out',deniedPath],['--dry-run','--traces'],['--dry-run','--strict']])
  assert.equal(invoke(1,...simulation,...options).code,'USAGE');
const emptyPrefix=join(dir,'no-prefix.json');
writeFileSync(emptyPrefix,JSON.stringify({prefix:0,tails:[[],[]]}));
const cold=['simulate','tests/playtests/jump.json','--cases',emptyPrefix,'--dry-run','--workers','32'];
assert.equal(invoke(0,...cold).jobs,2);
assert.equal(invoke(1,...cold,'--max-frames','399').maxWorkers,0);
const exact=invoke(1,...simulation,'--traces','--workers','3','--max-frames',String(preview.plannedFrames),'--out',deniedPath);
assert.equal(exact.code,'ASSERTION_FAILED');
assert.equal(exact.executedFrames,preview.plannedFrames);
const child=spawnSync(process.execPath,['tools/cw.mjs','simulate','tests/playtests/jump.json','--cases',file,'--jobs','3'],
  {encoding:'utf8',timeout:30000});
assert.equal(child.status,1,child.stderr);
const result=JSON.parse(child.stdout);
assert.equal(result.code,'ASSERTION_FAILED',child.stdout);
assert.equal(result.failed,24);
assert.deepEqual(read(exact.report).results,read(result.report).results);
assert.equal(result.executedFrames,167*3+36*(frames-167));
for (const row of read(result.report).results) {
  const ref=baseline[row.index%3];
  assert.equal(row.hash,ref.hash);
  assert.deepEqual(row.failure,ref.failure);
}
assert.deepEqual(loadPlan(join(result.dir,'failure.json')).input,plan.input.filter(e=>e.frame<=167));
console.log('ok   nested rewind and held inputs, 36 parallel branches agree with cold runs',result.elapsedMs,'ms');
const active={field:'player.jumps',equals:1};
const deadline={...plan,assertions:[],temporal:[
  {op:'response',when:active,then:{...active,equals:2},within:40}
]};
const worker=await timeline(deadline);
try {
  const initial=await worker.request({op:'push',frame:167});
  assert.equal(initial.pendingTemporal,undefined);
  const jump=await worker.request({op:'push',frame:168});
  assert.deepEqual(jump.pendingTemporal,[{rule:0,op:'response',trigger:168,by:208}]);
  await worker.request({op:'push',frame:200});
  assert.deepEqual(await worker.request({op:'pop'}),jump);
  assert.deepEqual(await worker.request({op:'seek',frame:167}),initial);
  assert.equal((await worker.request({op:'push',input:[],frame:200})).pendingTemporal,undefined);
} finally { await worker.close(); }
const jobs=join(dir,'timed.json');
writeFileSync(jobs,JSON.stringify(deadline));
const timed=spawnSync(process.execPath,['tools/cw.mjs','simulate',jobs,'--cases',file,'--jobs','3'],
  {encoding:'utf8',timeout:30000});
assert.equal(timed.status,0,timed.stderr+timed.stdout);
const report=JSON.parse(timed.stdout);
assert.equal(report.pendingCases,24);
assert.equal(report.failed,0);
assert.equal(report.firstPending.index,0);
for(const row of read(report.report).results)
  assert.equal(row.pendingTemporal?.[0].trigger,[168,undefined,169][row.index%3]);
const outstanding=loadPlan(join(report.dir,'pending.json'));
assert.deepEqual(outstanding.input,plan.input.filter(e=>e.frame<=167).concat(tails[0]));
const strict=spawnSync(process.execPath,['tools/cw.mjs','simulate',jobs,'--cases',file,'--strict'],
  {encoding:'utf8',timeout:30000});
assert.equal(strict.status,1,strict.stderr+strict.stdout);
const refused=JSON.parse(strict.stdout);
assert.equal(refused.code,'PENDING_TEMPORAL');
assert.equal(refused.next.field,'firstPending');
assert.deepEqual(refused.firstPending,report.firstPending);
console.log('ok   pending deadlines survive rewind and match across one and three lanes');

// Materialize a later failure with a distinct input, then diagnose it
// using the regular recording tools. The producer did not save this trace.
function invoke(status,...args) {
  const child=spawnSync(process.execPath,['tools/cw.mjs',...args],
    {encoding:'utf8',timeout:args[0]==='build'?600000:30000});
  if(child.error) throw child.error;
  assert.equal(child.status,status,child.stderr+child.stdout);
  return JSON.parse(child.stdout);
}
// Early exits retain the first interrupted path, even when another lane
// returns first. A quit exactly at the shared checkpoint belongs to it.
const earlyPlan=join(dir,'quit.json');
writeFileSync(earlyPlan,JSON.stringify({...quitPlan,input:[{frame:1,buttons:['north']},{frame:7,buttons:['west']}]}));
for(const prefix of [0,3,5,7]) {
  const cases=join(dir,'quit-'+prefix+'.json'),out=join(dir,'stop-'+prefix);
  const tail=[{frame:prefix+1,buttons:['south']}];
  writeFileSync(cases,JSON.stringify({prefix,tails:[tail,[],[]]}));
  const early=invoke(1,'simulate',earlyPlan,'--cases',cases,'--workers','2','--traces','--out',out);
  assert.equal(early.code,'EARLY_EXIT');
  assert.equal(early.frame,5);
  assert.equal(early.tick,5);
  assert.equal(early.expected,20);
  assert.equal(early.phase,prefix>=5?'prefix':'tail');
  assert.equal(early.index,prefix>=5?undefined:0);
  assert.equal(early.completedCases,0);
  assert.equal(early.plannedFrames,2*prefix+3*(20-prefix));
  assert.ok(early.executedFrames===10 || (prefix<5 && early.executedFrames===5+prefix));
  assert.equal(existsSync(join(out,'batch.json')),false);
  assert.equal(read(join(out,'early-exit.json')).executedFrames,early.executedFrames);
  assert.deepEqual(early.next.argv,['run',join(out,'failure.json')]);
  const saved=loadPlan(early.reproduction);
  assert.deepEqual(saved.input,read(earlyPlan).input.filter(e=>e.frame<=prefix).concat(prefix>=5?[]:tail));
  const cold=invoke(1,...early.next.argv,'--out',join(dir,'cold-'+prefix));
  assert.equal(cold.code,'EARLY_EXIT');
  assert.equal(cold.frame,5);
  const last=invoke(0,'inspect',out,'5');
  assert.equal(last.quit,true);
  assert.deepEqual(last.state,early.state);
  assert.equal(invoke(0,'inspect',out,'1').offline,true);
  assert.equal(invoke(1,'inspect',out,'6').code,'USAGE');
  assert.equal(invoke(1,'inspect',out,'4','--case','1').code,'USAGE');
  const segment=join(out,'traces',prefix>=5?'prefix.jsonl.gz':'0.jsonl.gz');
  writeFileSync(segment,'truncated');
  assert.equal(invoke(1,'inspect',out,'1').code,'ARTIFACT_CHANGED');
}
const short=invoke(1,'simulate',earlyPlan,'--cases',join(dir,'quit-3.json'),'--out',join(dir,'short'));
assert.equal(invoke(1,'inspect',short.dir,'5').code,'NO_TRACES');
writeFileSync(earlyPlan,JSON.stringify({...quitPlan,frames:5}));
const final=invoke(0,'simulate',earlyPlan,'--cases',join(dir,'quit-3.json'),'--out',join(dir,'end'));
assert.equal(final.executedFrames,9);
assert.ok(read(final.report).results.every(r=>r.quit));
const typo=join(dir,'typo.json');
writeFileSync(typo,JSON.stringify({prefix:0,tails:[[{frame:1,button:'east'}]]}));
assert.equal(invoke(1,'simulate',earlyPlan,'--cases',typo,'--dry-run').code,'INVALID_PLAN');
console.log('ok   interrupted simulations retain the replay, work count and verified terminal trace');
{
  const file=join(dir,'session.json'), exe=join(dir,'host'), original=executable(plan);
  cpSync(original,exe);
  // A copied host without its pack still emits a full trace, but none
  // of its controls work. Reject it before scoring any of its branches.
  const bare={...plan,exe,assertions:[]};
  const missing=e=>e.code==='SIMULATION_ERROR' && e.message.includes('input.cfg');
  await assert.rejects(record(bare,mkdtempSync(join(dir,'bare-'))),missing);
  const empty=await timeline(bare);
  try {
    await assert.rejects(empty.request({op:'push',frame:20}),e=>missing(e) && e.details.frame===1);
  } finally { await empty.close(); }
  if(existsSync(original+'.cwpak')) cpSync(original+'.cwpak',exe+'.cwpak');
  mkdirSync(exe+'.assets');
  const save=changes=>writeFileSync(file,JSON.stringify({...plan,exe,fields:[...plan.fields,'player.pos'],...changes}));
  save();
  const cases=read('tests/playtests/jump-cases.json');
  const child=spawn(process.execPath,['tools/cw.mjs','simulate',file,'--stdio','--elapsed-budget-ms','60000','--workers','2',
    '--traces','--max-frames','600','--out',join(dir,'pool')],{stdio:['pipe','pipe','inherit']});
  const closed=once(child,'close');
  const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id=0;
  async function request(options={},code) {
    const timer=setTimeout(()=>child.kill(),30000);
    try {
      ++id;
      child.stdin.write((options===null?'invalid':JSON.stringify({id,cases,...options}))+'\n');
      const reply=JSON.parse((await replies.next()).value);
      assert.equal(reply.elapsedBudget.scope,'request');
      assert.equal(reply.elapsedBudget.met,true);
      if(options) assert.equal(reply.id,id);
      assert.equal(reply.code,code,JSON.stringify(reply));
      assert.equal(reply.ok,!code);
      return reply;
    } finally {clearTimeout(timer);}
  }
  try {
    const cold=await request();
    assert.equal(cold.executedFrames,433);
    const results=read(cold.report).results;
    rmSync(cold.dir,{recursive:true});
    await request(null,'USAGE');
    await request({maxFrames:-1},'USAGE');
    const over={prefix:0,tails:[[],[],[],[]]};
    await request({maxFrames:800,cases:over},'SIMULATION_BUDGET');
    const preview=await request({dryRun:true,maxFrames:99});
    assert.equal(preview.plannedFrames,99);
    assert.equal(preview.reusedWorkers,2);
    assert.equal(preview.dir,undefined);
    assert.equal((await request({maxFrames:98},'SIMULATION_BUDGET')).maxWorkers,0);
    const warm=await request({maxFrames:99});
    assert.equal(warm.executedFrames,99);
    assert.deepEqual(read(warm.report).results,results);
    assert.equal(invoke(0,'inspect',warm.dir,'168','--case','1').state['player.jumps'],1);
    assert(invoke(0,'replay',warm.dir,'--case','2','--out',join(dir,'warm-replay')).comparison.match);
    const changed=structuredClone(cases);
    changed.tails[1][1].frame=180;
    const varied=await request({cases:changed});
    assert.equal(varied.reusedWorkers,2);
    const variedResults=read(varied.report).results;
    assert.deepEqual(variedResults[0],results[0]);
    assert.notEqual(variedResults[1].hash,results[1].hash);
    assert(invoke(0,'verify',varied.dir,'--out',join(dir,'varied-cold')).comparison.match);
    await request({cases:{prefix:167,tails:[[]]}},'ASSERTION_FAILED');
    assert.equal((await request()).reusedWorkers,2);
    assert.equal((await request({reset:true,cases:{prefix:167,tails:[cases.tails[0]]}})).executedFrames,200);
    assert.equal((await request({maxFrames:265},'SIMULATION_BUDGET')).maxWorkers,1);
    assert.equal((await request()).executedFrames,266);
    assert.equal((await request({cases:{...cases,prefix:166}})).executedFrames,434);
    save({commands:'@5 quit'});
    assert.equal((await request({},'EARLY_EXIT')).frame,5);
    save();
    assert.equal((await request()).reusedWorkers,0);
    writeFileSync(join(exe+'.assets','probe'),'new');
    assert.equal((await request()).reusedWorkers,0);
    assert.equal((await request()).reusedWorkers,2);
    const replacement=exe+'.new';
    cpSync(original,replacement);
    writeFileSync(replacement,'changed',{flag:'a'});
    renameSync(replacement,exe);
    assert.equal((await request()).reusedWorkers,0);
    const full={prefix:0,tails:cases.tails.map(tail=>plan.input.filter(e=>e.frame<=167).concat(tail))};
    assert.equal((await request({cases:full})).executedFrames,600);
    const replay=await request({cases:full});
    assert.equal(replay.reusedWorkers,2);
    assert.deepEqual(read(replay.report).results,results);
  } finally {
    child.stdin.end();
    assert.deepEqual(await closed,[0,null]);
  }
  console.log('ok   persistent simulations reuse only matching checkpoints and retain independent traces');
}

function replay(status,index,...args) {
  return invoke(status,'replay',result.dir,'--case',String(index),...args);
}
assert.deepEqual(result.next.argv,['replay',result.dir,'--case','1']);
assert.equal(invoke(1,...result.next.argv).failure.frame,168);
const selected=replay(1,35);
assert.equal(selected.code,'ASSERTION_FAILED');
assert.equal(selected.comparison.index,35);
assert.equal(selected.comparison.actual,baseline[2].hash);
assert(selected.comparison.match);
assert.deepEqual(selected.failure,baseline[2].failure);
assert.deepEqual(loadPlan(join(selected.dir,'plan.json')).input,plan.input.filter(e=>e.frame<=167).concat(tails[2]));
assert.deepEqual(invoke(0,...selected.next.argv).failure,selected.failure);
const pass=replay(0,0,'--build-dir',plan.build);
assert(pass.comparison.match && pass.comparison.verdict && pass.comparison.endpoint);
assert.equal(invoke(0,'inspect',pass.dir,'168').state['player.jumps'],1);
{
  const diagnose=(status,...args)=>invoke(status,'diagnose',exact.dir,'--offline','--case','2',...args);
  const report=diagnose(0,'--against-case','0');
  assert.equal(report.offline,true);
  assert.equal(report.decisionsRecorded,false);
  assert.deepEqual(report.failure,baseline[2].failure);
  assert.equal(report.observation.frame,168);
  assert.equal(report.comparison.firstInput.frame,168);
  assert.equal(report.comparison.inputChanges,1);
  assert.deepEqual(report.comparison.firstDifference.fields,{'player.jumps':[0,1]});
  assert.equal(report.comparison.onsets[0].frame,168);
  assert.equal(report.comparison.observation.state['player.jumps'],1);
  assert.equal(diagnose(1,'--against-case','1').code,'NO_PASS');
  assert.equal(diagnose(1,'--against-case','00').code,'USAGE');
  assert.equal(diagnose(1,'--against',pass.dir).code,'USAGE');
  assert.equal(invoke(1,'diagnose',exact.dir,'--case','2').code,'USAGE');
  assert.equal(invoke(1,'diagnose',result.dir,'--case','2','--offline').code,'NO_TRACES');
  assert.equal(invoke(1,'diagnose',exact.dir,'--offline','--against-case','0').code,'USAGE');
  const saved=read(exact.report);
  saved.results[0].failure={frame:5};
  writeFileSync(exact.report,JSON.stringify(saved));
  assert.equal(diagnose(1,'--against-case','0').code,'ARTIFACT_CHANGED');
  delete saved.results[0].failure;
  writeFileSync(exact.report,JSON.stringify(saved));
  writeFileSync(join(exact.dir,'traces','0.jsonl.gz'),'changed',{flag:'a'});
  assert.equal(diagnose(1,'--against-case','0').code,'ARTIFACT_CHANGED');
  assert.equal(diagnose(0).failure.frame,168);
  const reduce=(status,index,...args)=>invoke(status,'minimize',result.dir,...args,'--case',String(index),
    '--by-control','--trials','16','--build-dir',plan.build,'--out',join(dir,'reduce-'+index+args.length));
  const reduced=reduce(0,2);
  const fast=reduce(0,2,'--timeline');
  assert.equal(fast.timeline.verifiedFrames,168);
  assert.deepEqual(JSON.parse(readFileSync(fast.plan)),JSON.parse(readFileSync(reduced.plan)));
  assert(reduced.comparison.match && reduced.complete && reduced.retained<reduced.initial);
  assert.deepEqual(reduced.failure,report.failure);
  assert.deepEqual(invoke(1,'run',reduced.plan).failure,report.failure);
  assert.deepEqual(invoke(0,'diagnose',reduced.original,'--offline').failure,report.failure);
  assert.equal(reduce(1,0).code,'NO_FAILURE');
  assert.equal(reduce(1,'02').code,'USAGE');
}
console.log('ok   diagnose verified branch pairs offline and minimize untraced failures');
{
  const script=join(dir,'choices.json');
  const jump={frame:168,buttons:['south']};
  // Minimize changes through the failure first, then the full script.
  // Keep the lowest case index when two candidates cost the same.
  const tails=[[],[{frame:167},jump],[jump,{frame:180},{frame:184}],[jump],[jump]];
  writeFileSync(script,JSON.stringify({prefix:166,tails}));
  const choices=invoke(1,'simulate','tests/playtests/jump.json','--cases',script,'--traces');
  const pick=invoke(0,'diagnose',choices.dir,'--case','0','--offline','--against-case','auto');
  assert.deepEqual(pick.selection,{automatic:true,eligible:4,through:168,index:3,changesThroughFailure:1,totalChanges:1});
  writeFileSync(script,JSON.stringify({prefix:166,tails:tails.slice(0,3)}));
  const fewer=invoke(1,'simulate','tests/playtests/jump.json','--cases',script,'--traces');
  const ranked=invoke(0,'diagnose',fewer.dir,'--case','0','--offline','--against-case','auto');
  assert.equal(ranked.selection.index,2);
  assert.equal(ranked.selection.totalChanges,3);
  const fixed=invoke(0,...pick.repair.argv,'--by-control','--save-removals','--build-dir',plan.build);
  assert.equal(fixed.simulation.selection.automatic,false);
  assert.equal(fixed.interventions[0].control,'buttons.south');
  assert.equal(fixed.controls[0].failure.frame,168);
  assert.equal(read(fixed.report).simulation.selection.index,3);
  assert.equal(invoke(0,'replay',fixed.dir).comparison.match,true);
  assert.equal(invoke(1,'explain',choices.dir,'--case','3').code,'NO_FAILURE');
  for(const args of [['--against-case','2'],['--case','0','--against',pass.dir],
    ['--case','0','--against-case','05'],['--case','0','--against-case','7']])
    assert.equal(invoke(1,'explain',choices.dir,...args).code,'USAGE');

  // The shorter jump script misses the second jump deadline beyond
  // the run. Neither partner selection nor edit removal may accept it.
  const timed=join(dir,'double.json');
  writeFileSync(timed,JSON.stringify({...plan,temporal:[{op:'response',when:active,
    then:{field:'player.double_jumps',equals:1},within:50}]}));
  const pair=[[],[jump],[jump,{frame:169},{...jump,frame:180}]];
  writeFileSync(script,JSON.stringify({prefix:167,tails:pair}));
  const batch=invoke(1,'simulate',timed,'--cases',script);
  assert.equal(batch.pendingCases,1);
  const repair=batch.inputRepair.argv;
  assert.deepEqual(repair,['explain',batch.dir,'--case','0']);
  assert.equal(invoke(1,...repair,'--against-case','1').code,'NO_PASS');
  for(const flags of [[],['--timeline']]) {
    const verified=invoke(0,...repair,...flags,'--save-removals','--decisions');
    assert.deepEqual(verified.decisionReplay,{originals:2,repair:1,removals:3});
    const route=invoke(0,...verified.controls[2].removal.why).window;
    assert.equal(route.from,180);
    assert.equal(route.through,200);
    assert.equal(verified.simulation.selection.index,2);
    assert(verified.complete);
    assert.equal(verified.retained,3);
    assert.equal(verified.controls[2].pendingTemporal[0].by,218);
    assert.equal(invoke(0,'replay',verified.dir).pendingTemporal,undefined);
  }
  writeFileSync(script,JSON.stringify({prefix:167,tails:pair.slice(0,2)}));
  const none=invoke(1,'simulate',timed,'--cases',script,'--traces');
  assert.equal(none.inputRepair,undefined);
  assert.equal(invoke(1,'explain',none.dir,'--case','0').code,'NO_PASS');
  assert.equal(invoke(1,'diagnose',none.dir,'--case','0','--offline','--against-case','auto').code,'NO_PASS');
}
console.log('ok   automatic branch selection and verified repairs reject pending obligations');
const late=invoke(0,'replay',report.dir,'--case','32');
assert.equal(late.pendingTemporal[0].trigger,169);
assert(late.comparison.match);
assert.equal(invoke(1,'replay',result.dir,'--case=-1').code,'USAGE');
for(const index of [36,'1.1','01']) assert.equal(replay(1,index).code,'USAGE');
assert.equal(replay(1,0,'--decisions').code,'USAGE');
const batch=read(result.report);
const alter=patch=>writeFileSync(result.report,JSON.stringify({...batch,...patch}));
alter({binary:'0'.repeat(64)});
assert.equal(replay(1,0).code,'BINARY_CHANGED');
alter({kind:undefined});
assert.equal(replay(1,0).code,'UNSUPPORTED');
for(const patch of [{hash:'0'.repeat(64)},{failure:{frame:5}},{state:{}}]) {
  alter({results:[{...batch.results[0],...patch},...batch.results.slice(1)]});
  const drift=replay(1,0);
  assert.equal(drift.code,'DIVERGED');
  assert.equal(drift.comparison.match,false);
}
alter({});
for(const name of ['cases.json','plan.json']) {
  const path=join(result.dir,name);
  const original=JSON.stringify(read(path),null,2)+'\n';
  writeFileSync(path,original+' ');
  assert.equal(replay(1,0).code,'ARTIFACT_CHANGED');
  writeFileSync(path,original);
}
console.log('ok   individual case replay checks inputs, executable, trace, final state and verdict');

// A changed executable may fix a failing branch, but must preserve every
// passing observation, even when the change does not break an assertion.
const repair=mkdtempSync(join(dir,'repair-'));
const nativeFixture=process.argv.includes('--native-fixture');
const game=nativeFixture?resolve('build/native/scoring-fixture'):join(repair,'game');
const code=join(game,'src/main.c');
const original=readFileSync('tests/agent-repair/cartwheel/src/main.c','utf8');
if(nativeFixture) assert.equal(readFileSync(code,'utf8'),original);
else cpSync('tests/agent-repair/cartwheel',game,{recursive:true});
try {
  const sample=join(repair,'plan.json'), cases=join(repair,'cases.json');
  writeFileSync(sample,JSON.stringify({version:1,app:'relay_pickups',project:nativeFixture?undefined:'game',frames:50,
    fields:['game.x','game.remaining'],limits:[{field:'game.score',max:1}]}));
  writeFileSync(cases,JSON.stringify({prefix:5,tails:[
    [],[{frame:6,keys:['right']}],[{frame:6,keys:['left']}],[{frame:7,keys:['right']}]
  ]}));
  const output=name=>['--out',join(repair,name)];
  invoke(0,'build',sample,...output('build'));
  const before=invoke(1,'simulate',sample,'--cases',cases,'--jobs','2','--traces',...output('before'));
  assert.equal(before.failed,2);
  assert.equal(read(before.report).traces.tails.length,4);
  assert(existsSync(join(before.dir,'traces/prefix.jsonl.gz')));
  const old=invoke(1,'verify',before.dir,'--jobs','3',...output('same'));
  assert.equal(old.code,'ASSERTION_FAILED');
  assert(old.comparison.match);
  const unfixed=invoke(1,'retest',before.dir,...output('unfixed'));
  assert.deepEqual(unfixed.comparison.unresolved,[1,3]);
  const fixed=original.replace('static int32_t x','static int seen[2];\nstatic int32_t x')
    .replace('if (abs(x - pickups[i]) <= 24) score++;',
      'if (!seen[i] && abs(x - pickups[i]) <= 24) { seen[i] = 1; score++; }');
  writeFileSync(code,fixed);
  const after=invoke(0,'retest',before.dir,'--jobs','2',...output('fixed'));
  assert.notEqual(before.binary,after.binary);
  assert.deepEqual(after.comparison.changed,[1,3]);
  assert.deepEqual(after.comparison.repaired,[1,3]);
  const first=after.comparison.firstDifference;
  assert.equal(first.index,1);
  assert.equal(first.frame,32);
  assert.deepEqual(first.fields,{'game.score':[2,1]});
  assert.deepEqual(after.comparison.repeat.indices,[1,3]);
  // The original executable no longer exists. Check both sides of the fix
  // and verify that a rule started inside the prefix forks at the first tail.
  const diagnosis=invoke(0,'diagnose',before.dir,'--offline','--case','1','--against-case','0');
  assert.equal(diagnosis.comparison.firstInput.frame,6);
  assert.equal(diagnosis.comparison.firstDifference.frame,6);
  assert.equal(diagnosis.failure.frame,32);
  assert.equal(invoke(1,'explain',before.dir,'--case','1').code,'BINARY_CHANGED');
  assert.equal(invoke(1,'minimize',before.dir,'--case','1',...output('stale')).code,'BINARY_CHANGED');
  const rules=join(repair,'checks.json');
  const review=(status,batch,...args)=>invoke(status,'check',batch,rules,...args);
  const saveRules=value=>writeFileSync(rules,JSON.stringify(value));
  saveRules({limits:[{field:'game.score',max:1}]});
  const regraded=review(1,before.dir);
  assert.equal(regraded.checkedFrames,5+4*45);
  assert.deepEqual(regraded.failedCases,[1,3]);
  assert.equal(regraded.first.failure.frame,32);
  assert.equal(invoke(0,...regraded.next.argv).state['game.score'],2);
  assert.equal(review(0,after.dir).failed,0);
  assert.equal(review(1,before.dir,'--case','3').failure.frame,33);
  assert.equal(review(0,before.dir,'--case','0').count,1);
  assert.equal(invoke(0,'inspect',before.dir,'5','--case','3').state['game.x'],64);
  assert.equal(invoke(0,'inspect',before.dir,'6','--case','1').state['game.x'],68);
  assert.equal(invoke(1,'inspect',before.dir,'6','--case','4').code,'USAGE');
  assert.equal(invoke(1,'inspect',before.dir,'6','--case','01').code,'USAGE');
  assert.equal(review(1,result.dir).code,'NO_TRACES');
  saveRules({temporal:[{op:'response',when:{field:'game.remaining',equals:595},
    then:{field:'game.x',atLeast:68},within:1}]});
  const response=review(1,before.dir);
  assert.deepEqual(response.failedCases,[0,2,3]);
  assert.equal(response.first.failure.trigger,5);
  saveRules({temporal:[{op:'response',when:{field:'game.x',atLeast:68},
    then:{field:'game.score',equals:99},within:100}]});
  assert.deepEqual(review(0,before.dir).pendingIndices,[1,3]);
  assert.equal(review(1,before.dir,'--strict').code,'PENDING_TEMPORAL');
  saveRules({limits:[{field:'game.x',maxGain:0}]});
  assert.equal(review(1,before.dir).first.failure.frame,6);
  saveRules({limits:[{field:'game.missing',max:1}]});
  assert.equal(review(1,before.dir).code,'MISSING_FIELD');
  saveRules({input:[]});
  assert.equal(review(1,before.dir).code,'INVALID_PLAN');
  saveRules({limits:[{field:'game.score',max:100}]});
  // Select a frame before the tail. A corrupted later segment still
  // invalidates that branch, but leaves other branches available.
  writeFileSync(join(after.dir,'traces/2.jsonl.gz'),'broken');
  assert.equal(invoke(1,'inspect',after.dir,'1','--case','2').code,'ARTIFACT_CHANGED');
  assert.equal(review(1,after.dir).code,'ARTIFACT_CHANGED');
  assert.equal(review(0,after.dir,'--case','1').failed,0);
  assert.equal(read(after.comparison.repeat.report).count,2);
  assert.equal(invoke(1,'retest',after.dir,...output('clean')).code,'NO_FAILURE');
  assert(invoke(0,'verify',after.dir,'--jobs','3',...output('repeat')).comparison.match);
  const drift=invoke(1,'verify',before.dir,...output('drift'));
  assert.equal(drift.code,'DIVERGED');
  assert.deepEqual(drift.comparison.diverged,[1,3]);
  assert(invoke(0,...drift.next.argv,...output('replay')).comparison.match);
  // One tick changes and recovers inside the shared prefix. Comparing
  // only the end state would approve this build.
  writeFileSync(code,fixed.replace('remaining--;',
    'remaining--; if (remaining==598) x++; if (remaining==597) x--;'));
  const regression=invoke(1,'retest',before.dir,...output('regressed'));
  assert.equal(regression.code,'DIVERGED');
  assert.equal(regression.failed,0);
  assert.deepEqual(regression.comparison.diverged,[0,2]);
  assert.deepEqual(regression.comparison.repaired,[1,3]);
  assert.deepEqual(regression.next.argv,['replay',regression.dir,'--case','0']);
  assert.deepEqual(read(before.report).results[0].state,read(regression.report).results[0].state);
  assert.equal(regression.comparison.firstDifference.frame,2);
  assert.deepEqual(regression.comparison.firstDifference.fields,{'game.x':[64,65]});
  writeFileSync(join(before.dir,'traces/prefix.jsonl.gz'),'broken');
  assert.equal(invoke(1,'verify',before.dir,...output('corrupt')).code,'ARTIFACT_CHANGED');
  writeFileSync(join(before.dir,'cases.json'),'{}');
  assert.equal(invoke(1,'verify',before.dir,...output('tampered')).code,'ARTIFACT_CHANGED');
} finally {
  if(nativeFixture) {
    writeFileSync(code,original);
    invoke(0,'build',join(repair,'plan.json'),'--out',join(repair,'restore'));
  }
  rmSync(repair,{recursive:true,force:true});
}
assert.equal(invoke(1,'verify',report.dir,'--strict').code,'PENDING_TEMPORAL');
assert.equal(invoke(1,'verify',report.dir,'--decisions').code,'USAGE');
assert.equal(invoke(1,'retest',report.dir,'--dev').code,'USAGE');
console.log('ok   simulation builds, sparse repairs, repeat confirmation and changed passing cases');
