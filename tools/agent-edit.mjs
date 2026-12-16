// Warm edit -> verified first tick. Both CLI processes start afresh each time.
// Run from the source checkout. Original projects are never modified.
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir, cpus, platform, arch } from 'node:os';
import { resolve, join } from 'node:path';
import { root } from './lib/playtest.mjs';
import { createHash } from 'node:crypto';

const [dest,count='20',...extra]=process.argv.slice(2);
const runs=Number(count);
if (!dest || extra.length || !Number.isInteger(runs) || runs<2 || runs>500)
  throw Error('Usage: node tools/agent-edit.mjs NEW_DIR [RUNS_PER_ENGINE]');
const out=resolve(dest), starters=join(root,'tests/agent-repair');
const godot=process.env.GODOT_BIN||'godot';
const version=spawnSync(godot,['--version'],{encoding:'utf8',timeout:10000});
if (version.status!==0) throw Error('Set GODOT_BIN to a Godot 4 executable');
mkdirSync(out);
const temp=mkdtempSync(join(tmpdir(),'relay-edit-'));
const cp=join(temp,'cartwheel'),gd=join(temp,'godot');
const plan=join(temp,'plan.json');
const tracked=spawnSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,encoding:'utf8'});
const report={version:1,runs,trackedChanges:tracked.status===0?!!tracked.stdout.trim():null,cpu:cpus()[0]?.model,platform:platform(),arch:arch(),ldflags:process.env.LDFLAGS??'',timedCompilerCache:false,node:process.version,
  godot:version.stdout.trim(),revision:spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).stdout?.trim(),rounds:[]};
const save=()=>writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');
async function measure(engine,i) {
  const cw=engine==='cartwheel';
  // Unique positions avoid benchmarking a compiler cache hit on an
  // earlier edit. Skip starts that touch either pickup after moving.
  let x=16+(48+i)%506;
  if (x>=164) x+=49;
  if (x>=420) x+=49;
  const file=cw?join(cp,'src/main.c'):join(gd,'main.gd');
  const original=readFileSync(join(starters,engine,cw?'src/main.c':'main.gd'),'utf8');
  const text=original.replace(cw?'x = 64':'x := 64',cw?'x = '+x:'x := '+x);
  const sourceHash=createHash('sha256').update(text).digest('hex');
  const run=join(out,'run-'+i);
  const args=cw?[join(root,'tools/cw.mjs'),'test',plan,'--out',run]:
    ['--headless','--disable-render-loop','--fixed-fps','60','--path',gd,'--script',join(starters,'replay.gd'),'--',plan];
  writeFileSync(file,text);
  const start=performance.now();
  const child=spawn(cw?process.execPath:godot,args,{env:i?{...process.env,CCACHE_DISABLE:'1'}:process.env,timeout:i?30000:600000});
  let stdout='',stderr='',observed,buildMs,ms;
  child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
  // The message is usable before shutdown. Time both milestones so a
  // slow teardown cannot be mistaken for a slow edit or simulation.
  child.stdout.setEncoding('utf8').on('data',chunk=>{
    stdout+=chunk;
    if (observed) return;
    const line=stdout.match(cw?/^(\{.*\})\r?\n/m:/^TRACE (.*)\r?\n/m);
    if (!line) return;
    const data=JSON.parse(line[1]);
    if (cw) {
      if (!data.ok) return;
      buildMs=data.compilation.ms;
      const {frame,state}=data.last;
      observed=[frame,state['game.x'],state['game.remaining'],state['game.score']];
    } else observed=data;
    if (JSON.stringify(observed)===JSON.stringify([1,x+4,599,0])) ms=performance.now()-start;
  });
  const code=await new Promise((done,fail)=>child.once('error',fail).once('close',done));
  const exitMs=performance.now()-start;
  writeFileSync(join(out,engine+'-'+i+'.log'),stdout+stderr);
  if (code!==0 || !ms || /SCRIPT ERROR:|ERROR:/.test(stderr)) throw Error(engine+' failed tick validation in round '+i);
  return {engine,sourceHash,observed,buildMs,ms,exitMs};
}
try {
  cpSync(join(starters,'cartwheel'),cp,{recursive:true});
  cpSync(join(starters,'godot'),gd,{recursive:true});
  writeFileSync(plan,JSON.stringify({version:1,project:cp,app:'relay_pickups',frames:1,
    fields:['game.x','game.remaining','game.score'],input:[{frame:1,buttons:['right']}]}));
  const engines=['cartwheel','godot'];
  report.warmup=[];
  for (const e of engines) report.warmup.push(await measure(e,0));
  save();
  for (let i=1;i<=runs;i++) {
    const round=[];
    report.rounds.push(round);
    for (const e of i%2?engines:engines.slice().reverse()) {
      round.push(await measure(e,i));
      save();
    }
  }
  report.summary=engines.map(engine=>{
    const values=report.rounds.flat().filter(r=>r.engine===engine).map(r=>r.ms).sort((a,b)=>a-b);
    const exits=report.rounds.flat().filter(r=>r.engine===engine).map(r=>r.exitMs).sort((a,b)=>a-b);
    return {engine,exitP50:exits[Math.ceil(.5*runs)-1],p50:values[Math.ceil(.5*runs)-1],p95:values[Math.ceil(.95*runs)-1],max:values.at(-1)};
  });
  save();
  console.log(JSON.stringify(report.summary));
} finally {
  rmSync(temp,{recursive:true,force:true});
}
