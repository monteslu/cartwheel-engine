import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './playtest.mjs';

const digest=body=>createHash('sha256').update(body).digest('hex');

// Both games run in a fresh process per route. Reuse the native build.
export function createReplay(engine,project,out) {
  const save=(name,body)=>writeFileSync(join(out,name),body);
  let built=false;
  return function replay(name,plan,render=false) {
    const file=join(out,name+'.json');
    save(name+'.json',JSON.stringify(plan,null,2)+'\n');
    const cw=engine==='cartwheel';
    const dir=join(out,name);
    const exe=cw?process.execPath:process.env.GODOT_BIN||'godot';
    const env={...process.env,...plan.env};
    if (plan.seed!==undefined) env.CW_SEED=String(plan.seed);
    let args;
    if (!cw) {
      if (render) env.RACE_SCREENSHOT=dir+'.png';
      else delete env.RACE_SCREENSHOT;
      args=[...(render?[]:['--headless','--disable-render-loop']),'--fixed-fps','60','--path',project,
        '--script',join(root,'tests/agent-repair/replay.gd'),'--',file];
    } else if (render) {
      if (!built || plan.input.length) throw Error('Render requires a built autonomous race');
      mkdirSync(dir);
      delete env.CW_SIMULATE;
      Object.assign(env,{CW_STATE_TRACE:join(dir,'trace.jsonl'),CW_TRACE_FIELDS:plan.fields.join(' '),
        CW_WORKERS:'0',CW_SAVE_FILE:join(dir,'save.bin')});
      args=[join(root,'tools/run-cart.mjs'),'--host','native','--app',plan.app,
        '--exe',join(project,'.cwbuild/native/project',plan.app),'--frames',String(plan.frames),
        '--seed',String(plan.seed),'--shot',dir+'.png'];
    } else args=[join(root,'tools/cw.mjs'),built?'run':'test',file,'--out',dir];
    const r=spawnSync(exe,args,{env,encoding:'utf8',timeout:render?150000:built?30000:600000,maxBuffer:8<<20});
    save(name+'.log',(r.stdout||'')+(r.stderr||''));
    if (r.error || r.status!==0 || (!cw && /SCRIPT ERROR:|ERROR:/.test(r.stderr)))
      throw Error(r.error?.message||'Replay failed. See '+join(out,name+'.log'));
    built=true;
    const rows=cw?readFileSync(join(dir,'trace.jsonl'),'utf8').trim().split('\n').map(line=>{
      const {frame,state}=JSON.parse(line);
      return [frame,...plan.fields.map(field=>state[field])];
    }):r.stdout.split('\n').filter(s=>s.startsWith('TRACE ')).map(s=>JSON.parse(s.slice(6)));
    if (rows.length!==plan.frames || rows.some((r,i)=>r.length!==plan.fields.length+1 || r[0]!==i+1 || !r.every(Number.isSafeInteger)))
      throw Error('Malformed trace for '+name);
    return rows;
  }
}

export function createGrader(engine,project,out,mode) {
  const replay=createReplay(engine,project,out);
  const seeded=mode==='pickups';
  return function grade(name,input,seed) {
    const plan={version:1,project,app:'relay_pickups',frames:620,fields:['game.x','game.remaining','game.score'],input};
    if (seeded) {
      plan.seed=seed;
      plan.fields.push('game.pickup');
    }
    const rows=replay(name,plan);
    const pickup=rows[0][4];
    const oracle=expected(input,seeded?[pickup]:[192,448],mode==='starter');
    if (seeded) for (const row of oracle) row.push(pickup);
    const again=replay(name+'-repeat',plan);
    const mismatches={};
    for (let i=0;i<rows.length;i++) {
      for (const [key,k] of [['x',1],['remaining',2],['score',3],...(seeded?[['pickup',4]]:[])]) {
        if (rows[i][k]!==oracle[i][k]) mismatches[key]??={frame:i+1,expected:oracle[i][k],actual:rows[i][k]};
        if (rows[i][k]!==again[i][k]) mismatches.repeat??={frame:i+1,field:key,expected:rows[i][k],actual:again[i][k]};
      }
    }
    const trace=JSON.stringify(rows)+'\n';
    writeFileSync(join(out,name+'.trace.json'),trace);
    return {name,...(seeded?{seed,pickup,collected:rows.find(row=>row[3]>0)?.[0]??null}:{}),sha256:digest(trace),mismatches,final:rows.at(-1)};
  }
}

// Geometry is a 32 px player, 8 px radius pickups and a 4 px step.
// Compute contacts from the route, independent of either game's reported x.
function expected(input,centers,starter=false) {
  const changes=new Map(input.map(e=>[e.frame,e.buttons]));
  let x=64, buttons=[],score=0;
  const collected=new Set();
  return Array.from({length:620},(_,index)=>{
    const frame=index+1;
    buttons=changes.get(frame)??buttons;
    if (frame<=600) {
      x=Math.min(624,Math.max(16,x+4*(buttons.includes('right')-buttons.includes('left'))));
      for (const center of centers) if (Math.abs(x-center)<=24) {
        if (starter || !collected.has(center)) score++;
        collected.add(center);
      }
    }
    return [frame,x,Math.max(0,600-frame),score];
  });
}
