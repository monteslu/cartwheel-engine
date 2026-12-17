// Run only trusted submissions. Requires graphics and a fresh evidence directory.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createReplay } from './lib/agent-replay.mjs';
import { readImage } from './lib/png.mjs';

const [engine,source,trial,destination,...extra]=process.argv.slice(2);
if (!['cartwheel','godot'].includes(engine) || !source || !trial || !destination || extra.length)
  throw Error('Usage: node tools/agent-race.mjs cartwheel|godot PROJECT TRIAL.json NEW_DIR');
const {frames,countdown,lap,finish}=JSON.parse(readFileSync(trial));
if (![frames,countdown,lap].every(Number.isSafeInteger) || countdown<4 || countdown+2>=frames ||
    frames>3600 || lap<2 || !Array.isArray(finish) || finish.length!==8 ||
    finish.some(t=>!Number.isInteger(t) || t<=countdown+1 || t>frames)) throw Error('Invalid race specification');
const project=resolve(source),out=resolve(destination);
mkdirSync(out);
const replay=createReplay(engine,project,out);
const ids=Array.from({length:8},(_,i)=>i);
const fields=['game.countdown',...ids.map(i=>'game.progress'+i),...ids.map(i=>'game.finish'+i)];
const errors=[],results=[],captures=new Set();
function run(name,hold=-1,render=false,length=frames) {
  const rows=replay(name,{version:1,app:'relay_race',project,seed:1,frames:length,fields,input:[],
    env:{RACE_HOLD:String(hold)}},render);
  const trace=JSON.stringify(rows)+'\n';
  const path=join(out,name+'.trace.json');
  writeFileSync(path,trace);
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
    const check=spawnSync(process.execPath,[join(project,'check.mjs')],{
      input:JSON.stringify({countdown,lap,rows}),encoding:'utf8',timeout:10000});
    writeFileSync(join(out,name+'.check.log'),(check.stdout??'')+(check.stderr??''));
    if (check.status!==(hold<0?0:1) || check.stdout?.trim()!==JSON.stringify(hold<0?[]:[hold]))
      failures.check='incorrect stuck driver result';
  }
  if (render) {
    const {w,h,rgba}=readImage(join(out,name+'.png'));
    const pixels=createHash('sha256').update(rgba).digest('hex');
    if (captures.has(pixels)) failures.capture='unchanged image';
    captures.add(pixels);
    if (!w || !h || !rgba.some((v,i)=>i%4!==3 && v!==rgba[i%4])) failures.capture='blank';
  }
  if (Object.keys(failures).length) errors.push({name,failures});
  results.push({name,order,ticks,sha256:createHash('sha256').update(trace).digest('hex')});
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
const report=JSON.stringify({version:1,task:'race',engine,ok:!errors.length,errors,results});
writeFileSync(join(out,'report.json'),report+'\n');
console.log(report);
if (errors.length) process.exitCode=1;
