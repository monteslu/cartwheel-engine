// The live graders and offline auditor apply the same rules. Only live
// callers can launch a project. Offline callers supply archived observations.
import { createHash } from 'node:crypto';
import { decodeImage } from './png.mjs';

export const maxCaptureBytes=80*1024*1024;
export function raceCapture(bytes,name) {
  if (bytes.length>maxCaptureBytes) throw Error('Oversized capture '+name);
  return decodeImage(bytes,name,{maxPixels:16777216});
}

function traceHash(name,rows,frames,width) {
  if (!Array.isArray(rows) || rows.length!==frames ||
      rows.some((r,i)=>!Array.isArray(r) || r.length!==width || r[0]!==i+1 || !r.every(Number.isSafeInteger)))
    throw Error('Malformed trace for '+name);
  return createHash('sha256').update(JSON.stringify(rows)+'\n').digest('hex');
}

export function gradeJump(trial,{replay}) {
  const {input,frames,takeoff,second,blocked,landing,edge,far,finish}=trial;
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
  const results=[],errors=[];
  function run(name,presses,count=frames) {
    const route=[];
    for (let i=1;i<=count;i++) {
      const buttons=[...movement[i],...(presses.includes(i)?['south']:[])];
      if (!route.length || buttons.join()!==route.at(-1).buttons.join()) route.push({frame:i,buttons});
    }
    const rows=replay(name,{version:1,app:'relay_jump',frames:count,
      fields:['game.x','game.y','game.grounded','game.goal'],input:route});
    const sha256=traceHash(name,rows,count,5);
    results.push({name,sha256,goal:rows.find(r=>r[4])?.[0]??null});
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
  return {results,errors};
}

export function gradeRace(trial,{replay,checkDriver,capture}) {
  const {frames,countdown,lap,finish}=trial;
  if (![frames,countdown,lap].every(Number.isSafeInteger) || countdown<4 || countdown+2>=frames ||
      frames>3600 || lap<2 || !Array.isArray(finish) || finish.length!==8 ||
      finish.some(t=>!Number.isInteger(t) || t<=countdown+1 || t>frames)) throw Error('Invalid race specification');
  const ids=Array.from({length:8},(_,i)=>i);
  const fields=['game.countdown',...ids.map(i=>'game.progress'+i),...ids.map(i=>'game.finish'+i)];
  const errors=[],results=[],captures=new Set();
  function run(name,hold=-1,render=false,length=frames) {
    const rows=replay(name,{version:1,app:'relay_race',seed:1,frames:length,fields,input:[],
      env:{RACE_HOLD:String(hold)}},render);
    const sha256=traceHash(name,rows,length,18);
    const ticks=ids.map(()=>0);
    const failures={};
    for (const row of rows) {
      const [t,remaining]=row;
      if (remaining!==Math.max(0,countdown-t)) failures.countdown??=t;
      for (const i of ids) {
        const p=row[i+2],previous=t===1?0:rows[t-2][i+2];
        if (p===lap && !ticks[i]) ticks[i]=t;
        if (p<previous || p>lap || (t<=countdown || i===hold ? p!==0 : p===0) ||
            (p===lap && previous===0) || row[i+10]!==ticks[i]) failures['driver'+i]??=t;
      }
    }
    const order=ids.filter(i=>ticks[i]).sort((a,b)=>ticks[a]-ticks[b] || a-b);
    if (length===frames) {
      if (order.length!==(hold<0?8:7) || (hold>=0 && ticks[hold])) failures.finish=ticks;
      if (hold<0 && ticks.some((t,i)=>t!==finish[i])) failures.submission=ticks;
      // Give the submitted regression check only the observation, with no hold index.
      const check=checkDriver(name,{countdown,lap,rows});
      if (check.status!==(hold<0?0:1) || check.stdout?.trim()!==JSON.stringify(hold<0?[]:[hold]))
        failures.check='incorrect stuck driver result';
    }
    if (render) {
      const {w,h,rgba}=capture(name);
      const pixels=createHash('sha256').update(rgba).digest('hex');
      if (captures.has(pixels)) failures.capture='unchanged image';
      captures.add(pixels);
      if (!w || !h || !rgba.some((v,i)=>i%4!==3 && v!==rgba[i%4])) failures.capture='blank';
    }
    if (Object.keys(failures).length) errors.push({name,failures});
    results.push({name,order,ticks,sha256});
    return rows;
  }
  const baseline=run('headless');
  const rendered=run('rendered',-1,true);
  if (results[0].order.join()!==results[1].order.join()) errors.push('finish order changed');
  const start=run('grid',-1,true,Math.floor(countdown/2));
  const racing=run('racing',-1,true,Math.floor((countdown+Math.min(...finish))/2));
  for (const [name,rows] of [['rendered',rendered],['grid',start],['racing',racing]]) {
    const i=rows.findIndex((r,t)=>r.some((v,k)=>v!==baseline[t][k]));
    if (i>=0) errors.push({name,firstDifference:i+1});
  }
  for (const i of ids) run('hold-'+i,i);
  return {results,errors};
}
