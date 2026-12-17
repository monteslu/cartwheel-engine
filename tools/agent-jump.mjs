// Differential replay for trusted flat platform courses. Use a separate checkout.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createReplay } from './lib/agent-replay.mjs';

const [engine,source,trial,destination,...extra]=process.argv.slice(2);
if (!['cartwheel','godot'].includes(engine) || !source || !trial || !destination || extra.length)
  throw Error('Usage: node tools/agent-jump.mjs cartwheel|godot PROJECT TRIAL.json NEW_DIR');
const {input,frames,takeoff,second,blocked,landing,edge,far,finish}=JSON.parse(readFileSync(trial));
if (![frames,takeoff,second,blocked,landing,edge,far,finish].every(Number.isSafeInteger) ||
    !(2<=takeoff && takeoff+2<=second && second+2<=blocked && blocked<landing &&
      landing<frames && frames<=3600 && edge<far && far<finish))
  throw Error('Invalid jump ticks, duration or course bounds');
const taps=[takeoff,second,blocked];
if (!Array.isArray(input) || !input.length) throw Error('Missing input');
const changes=new Map();
let previous=0;
for (const event of input) {
  const {frame,buttons}=event??{};
  if (!Number.isInteger(frame) || frame<1 || frame>frames || frame<=previous ||
      !Array.isArray(buttons) || buttons.some(b=>!['left','right','south'].includes(b)) ||
      buttons.length!==new Set(buttons).size || Object.keys(event).some(k=>!['frame','buttons'].includes(k)))
    throw Error('Expected ordered frame and buttons changes');
  changes.set(frame,buttons);
  previous=frame;
}
let held=[];
const movement=[];
for (let i=1;i<=frames;i++) {
  held=changes.get(i)??held;
  if (held.includes('south')!==taps.includes(i)) throw Error('Expected three one-tick jump presses at reported ticks');
  movement[i]=held.filter(b=>b!=='south');
}

const project=resolve(source), out=resolve(destination);
mkdirSync(out);
const replay=createReplay(engine,project,out);
const results=[],errors=[];
function run(name,presses,count=frames) {
  const route=[];
  for (let i=1;i<=count;i++) {
    const buttons=[...movement[i],...(presses.includes(i)?['south']:[])];
    if (!route.length || buttons.join()!==route.at(-1).buttons.join()) route.push({frame:i,buttons});
  }
  const rows=replay(name,{version:1,project,app:'relay_jump',frames:count,
    fields:['game.x','game.y','game.grounded','game.goal'],input:route});
  const trace=JSON.stringify(rows)+'\n';
  writeFileSync(join(out,name+'.trace.json'),trace);
  results.push({name,sha256:createHash('sha256').update(trace).digest('hex'),goal:rows.find(r=>r[4])?.[0]??null});
  return [null,...rows]; // Index by tick.
}
function same(a,b,through,label) {
  for (let t=1;t<=through;t++) if (a[t].some((v,k)=>v!==b[t][k])) {
    errors.push({label,frame:t,expected:a[t],actual:b[t]});
    break;
  }
}
const route=run('route',taps);
same(route,run('repeat',taps),frames,'repeat');
same(route,run('without-third',[takeoff,second]),frames,'third changed outcome');
const noJump=run('without-first',[],takeoff);
const single=run('without-second',[takeoff],second);
same(route,noJump,takeoff-1,'before takeoff');
same(route,single,second-1,'before second');
if (route[takeoff][2]<=noJump[takeoff][2] || route[takeoff][1]>edge) errors.push('ground jump');
if (route[second][2]<=single[second][2] || route[second][2]<=route[second-1][2]) errors.push('midair jump');
if (!route.some(r=>r && r[0]>=takeoff && r[0]<landing && r[1]>edge && r[1]<far && r[2]>0))
  errors.push('gap crossing');
if (route[landing][1]<far || route[landing][1]>=finish) errors.push('landing position');
for (let t=1;t<=frames;t++) {
  const [,x,y,grounded,goal]=route[t];
  const air=t>=takeoff && t<landing;
  if (grounded!==Number(!air) || (air?y<=0:y!==0) ||
      (!air && x>edge && x<far) || goal!==Number(grounded && x>=finish)) {
    errors.push({label:'course state',frame:t,actual:route[t]});
    break;
  }
}
if (!results[0].goal || results[0].goal<=landing) errors.push('missing finish after landing');
// Two alternating schedules cover every legal third press through the last airborne tick.
for (let first=second+2;first<landing && first<=second+3;first++) {
  const attempts=[takeoff,second];
  for (let t=first;t<landing;t+=2) attempts.push(t);
  same(route,run('retry-'+first,attempts,landing),landing,'extra airborne jump');
}
const reset=run('reset',[...taps,landing+1],landing+1);
same(route,reset,landing,'before reset');
if (reset[landing+1][2]<=0 || reset[landing+1][3]!==0) errors.push('jump failed after landing');
const report=JSON.stringify({version:1,task:'jump',engine,ok:!errors.length,errors,takeoff,second,blocked,landing,results});
writeFileSync(join(out,'report.json'),report+'\n');
console.log(report);
if (errors.length) process.exitCode=1;
