import { expected } from './agent-oracle.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './playtest.mjs';

export const replayEngines=['cartwheel','godot','three'];
export const cpuReplayEngines=[...replayEngines,'bevy'];

export function prepareBevy(task,project) {
  const base=join(root,'tests/agent-bevy',task==='race'?'race':'');
  mkdirSync(join(project,'src'),{recursive:true});
  for (const file of ['Cargo.toml','Cargo.lock','src/main.rs'])
    copyFileSync(join(base,file),join(project,file));
  if (task==='race') return;
  copyFileSync(join(base,task==='jump'?'src/game.rs':task+'.rs'),join(project,'src/game.rs'));
}

// Trusted projects only. Capture Cargo's chosen executable once, then launch
// a fresh process for each input route without repeating the build.
export function buildBevy(project,out,name,release=false) {
  // Starter and submission have the same package name. A shared target
  // directory can otherwise reuse the newer starter for the older edited
  // project. Salt only the final crate, keeping dependency artifacts warm.
  const identity=digest(project).slice(0,24);
  const r=spawnSync('cargo',['rustc','--locked','--offline',...(release?['--release']:[]),'--bin','cw-replay','--message-format=json',
    '--','--cfg','cw_project_'+identity],
    {cwd:project,encoding:'utf8',timeout:release?1800000:600000,maxBuffer:32<<20});
  const log=join(out,name+'.cargo.log');
  writeFileSync(log,(r.stdout||'')+(r.stderr||''));
  if (r.error || r.status!==0) throw Error(r.error?.message||'Bevy build failed. See '+log);
  const artifacts=r.stdout.trim().split('\n').map(row=>JSON.parse(row)).filter(row=>row.reason==='compiler-artifact');
  if (!artifacts.some(row=>row.target.name==='bevy' && row.package_id.endsWith('#bevy@0.20.1')))
    throw Error('Expected a Bevy 0.20.1 artifact in '+log);
  const artifact=artifacts.find(row=>row.target.name==='cw-replay' && row.executable);
  if (!artifact) throw Error('No cw-replay binary in '+log);
  const exe=join(out,name+(process.platform==='win32'?'.exe':'.bin'));
  copyFileSync(artifact.executable,exe);
  return exe;
}

const digest=body=>createHash('sha256').update(body).digest('hex');

// All games run in a fresh process per route. Reuse the native build.
export function createReplay(engine,project,out,bevyBinary) {
  const save=(name,body)=>writeFileSync(join(out,name),body);
  let built=false,bevy=bevyBinary;
  return function replay(name,plan,render=false) {
    const file=join(out,name+'.json');
    save(name+'.json',JSON.stringify(plan,null,2)+'\n');
    const cw=engine==='cartwheel';
    const dir=join(out,name);
    let exe=cw||engine==='three'?process.execPath:process.env.GODOT_BIN||'godot';
    const env={...process.env,...plan.env};
    if (plan.seed!==undefined) env.CW_SEED=String(plan.seed);
    let args;
    if (engine==='bevy') {
      bevy??=buildBevy(project,out,name);
      exe=bevy;
      args=render?[file,dir+'.png']:[file];
    } else if (engine==='three') {
      args=[join(root,'tools/lib/agent-three.mjs'),file,...(render?[dir+'.png']:[])];
    } else if (!cw) {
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
