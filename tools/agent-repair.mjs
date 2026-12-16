// Independent fixed-tick check for the two repair starters and submitted projects.
// Runs trusted local project code. Keep this evaluator outside the trial checkout.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { root } from './lib/playtest.mjs';

const [mode,engine,source,destination,...extra] = process.argv.slice(2);
if (!['starter','fixed'].includes(mode) || !['cartwheel','godot'].includes(engine) || !source || !destination || extra.length)
  throw Error('Usage: node tools/agent-repair.mjs starter|fixed cartwheel|godot PROJECT NEW_DIR');
const project=resolve(source), out=resolve(destination);
mkdirSync(out);
const save=(name,body)=>writeFileSync(join(out,name),body);
const digest=body=>createHash('sha256').update(body).digest('hex');
const routes={
  overlap:[[1,'right'],[33],[140,'right'],[204],[222,'right'],[300],[600,'left']],
  reverse:[[1,'right'],[97],[220,'left'],[304],[440,'left'],[510]],
  timeout:[[1,'left'],[40], [60,'left','right'], [560,'right'],[601,'left']]
};
let built=false;
function replay(name,plan) {
  const file=join(out,name+'.json');
  save(name+'.json',JSON.stringify(plan,null,2)+'\n');
  const cw=engine==='cartwheel';
  const dir=join(out,name);
  const exe=cw?process.execPath:process.env.GODOT_BIN||'godot';
  const args=cw?[join(root,'tools/cw.mjs'),built?'run':'test',file,'--out',dir]:
    ['--headless','--disable-render-loop','--fixed-fps','60','--path',project,'--script',join(root,'tests/agent-repair/replay.gd'),'--',file];
  const r=spawnSync(exe,args,{encoding:'utf8',timeout:built?30000:600000,maxBuffer:8<<20});
  save(name+'.log',(r.stdout||'')+(r.stderr||''));
  if (r.error || r.status!==0 || (!cw && /SCRIPT ERROR:|ERROR:/.test(r.stderr)))
    throw Error(r.error?.message||'Replay failed. See '+join(out,name+'.log'));
  built=true;
  const rows=cw?readFileSync(join(dir,'trace.jsonl'),'utf8').trim().split('\n').map(line=>{
    const {frame,state}=JSON.parse(line);
    return [frame,state['game.x'],state['game.remaining'],state['game.score']];
  }):r.stdout.split('\n').filter(s=>s.startsWith('TRACE ')).map(s=>JSON.parse(s.slice(6)));
  if (rows.length!==plan.frames || rows.some((r,i)=>r.length!==4 || r[0]!==i+1 || !r.every(Number.isSafeInteger)))
    throw Error('Malformed trace for '+name);
  return rows;
}

// Geometry is a 32 px player, two 8 px radius pickups and a 4 px step.
// Compute contacts from the route, independent of either game's reported x.
function expected(input) {
  const changes=new Map(input.map(e=>[e.frame,e.buttons]));
  let x=64, buttons=[],score=0;
  const collected=new Set();
  return Array.from({length:620},(_,index)=>{
    const frame=index+1;
    buttons=changes.get(frame)??buttons;
    if (frame<=600) {
      x=Math.min(624,Math.max(16,x+4*(buttons.includes('right')-buttons.includes('left'))));
      for (const center of [192,448]) if (Math.abs(x-center)<=24) {
        if (mode==='starter' || !collected.has(center)) score++;
        collected.add(center);
      }
    }
    return [frame,x,Math.max(0,600-frame),score];
  });
}
const results=[];
for (const [name,events] of Object.entries(routes)) {
  const input=events.map(([frame,...buttons])=>({frame,buttons}));
  const plan={version:1,project,app:'relay_pickups',frames:620,fields:['game.x','game.score','game.remaining'],input};
  const oracle=expected(input);
  const rows=replay(name,plan);
  const again=replay(name+'-repeat',plan);
  const mismatches={};
  for (let i=0;i<rows.length;i++) {
    for (const [key,k] of [['x',1],['remaining',2],['score',3]]) {
      if (rows[i][k]!==oracle[i][k]) mismatches[key]??={frame:i+1,expected:oracle[i][k],actual:rows[i][k]};
      if (rows[i][k]!==again[i][k]) mismatches.repeat??={frame:i+1,field:key,expected:rows[i][k],actual:again[i][k]};
    }
  }
  const trace=JSON.stringify(rows)+'\n';
  save(name+'.trace.json',trace);
  results.push({name,sha256:digest(trace),mismatches,final:rows.at(-1)});
}
const ok=results.every(r=>!Object.keys(r.mismatches).length);
const report=JSON.stringify({version:1,engine,mode,ok,results});
save('report.json',report+'\n');
console.log(report);
if (!ok) process.exitCode=1;
