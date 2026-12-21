// The plan selects network conditions, never an executable or a project.
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {spawn,spawnSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build,projectBinary,projectBuild,root,sdk} from './lib/playtest.mjs';
import {createProject} from './lib/project.mjs';

const [players='8',rounds='720',loss='10',delay='0',transport='loopback',
  latency='55',jitter='45',dup='5',seed='712',prediction='16']=process.argv.slice(2);
const app='bench_rollback';
let exe=join(root,'build/native/tests/unit',app+(process.platform==='win32'?'.exe':''));
let temp;
try {
  if(!['linux','darwin','win32'].includes(process.platform)) throw Error('Live rollback runs need Linux, macOS or Windows');
  if(sdk) {
    // Compile the tiny simulation against the installed SDK. Compilation
    // and process startup are outside all timing windows.
    temp=mkdtempSync(join(tmpdir(),'cw-rollback-'));
    const {project}=createProject(join(temp,app),'empty_2d',app);
    for(const [from,to] of [['bench_rollback.c','main.c'],['rollback_mover.h','rollback_mover.h']])
      copyFileSync(join(root,'tests/unit',from),join(project,'src',to));
    exe=join(project,projectBinary(app));
    await build({project,app,exe,build:join(project,projectBuild)},temp);
  }
  const env={...process.env,CW_SIMULATE:'1',CW_FRAMES:'1',CW_WORKERS:'0',
    CW_MESH_PLAYERS:players,CW_MESH_ROUNDS:rounds,CW_MESH_LOSS:loss,CW_MESH_DELAY:delay,
    CW_MESH_LATENCY:latency,CW_MESH_JITTER:jitter,CW_MESH_DUP:dup,CW_MESH_SEED:seed,CW_MESH_PREDICTION:prediction};
  delete env.CW_MESH_SLOT;
  if(transport==='udp') console.log(JSON.stringify(await udpMesh(env)));
  else {
    const run=spawnSync(exe,[],{env,timeout:60000,encoding:'utf8'});
    if(run.error || run.status!==0) {
      console.error(run.stderr || run.error?.message || 'Rollback benchmark failed');
      if(run.error?.code==='ENOENT') console.error('Run ninja -C build/native bench_rollback');
      process.exitCode=1;
    } else process.stdout.write(run.stdout);
  }
} catch(e) {
  console.error(e.message,e.tail??'');
  process.exitCode=1;
} finally {
  if(temp) rmSync(temp,{recursive:true,force:true});
}

function distribution(values) {
  if(!values.length) throw Error('No confirmed inputs');
  values.sort((a,b)=>a-b);
  const percentile=p=>values[Math.ceil(p*values.length/100)-1];
  return {samples:values.length,p95:percentile(95),p99:percentile(99),max:values.at(-1)};
}

// One native process per player. Pipes carry the initial port list, a frame
// barrier and measurements. All game traffic passes through the OS UDP stack.
async function udpMesh(env) {
  if(!Number.isInteger(+players) || +players<2 || +players>8) throw Error('Invalid player count');
  const children=[];
  const stop=()=>{for(const {child} of children) if(child.exitCode===null) child.kill('SIGKILL');};
  const deadline=setTimeout(stop,100000);
  try {
    for(let i=0;i<+players;i++) {
      const child=spawn(exe,[],{env:{...env,CW_MESH_SLOT:String(i)},stdio:['pipe','pipe','inherit']});
      child.on('error',e=>console.error(e.message));
      child.stdin.on('error',e=>console.error(e.message));
      const closed=new Promise(resolve=>child.once('close',resolve));
      const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
      const next=async()=>{
        const {value,done}=await lines.next();
        if(done) throw Error('UDP peer '+i+' stopped early');
        return value;
      };
      children.push({child,closed,next,sampled:[]});
    }
    const read=()=>Promise.all(children.map(p=>p.next()));
    const ports=(await read()).map(line=>Number(/^port (\d+)$/.exec(line)?.[1]));
    if(ports.some(p=>!p || p>65535) || new Set(ports).size!==+players) throw Error('Invalid UDP port list');
    children.forEach(({child},i)=>{if(i) child.stdin.write(ports.slice(0,i).join(' ')+'\n');});
    if((await read()).some(line=>line!=='ready')) throw Error('UDP peer failed to initialize');
    const advances=[],lag=[],local=[],confirmed=[],wall=[],late=[],started=[];
    const hz=60,dt=1000/hz,start=performance.now();
    let common=0;
    for(let step=0;step<+rounds;step++) {
      const due=start+step*dt;
      while(performance.now()<due) await sleep(Math.max(1,due-performance.now()));
      started.push(performance.now());
      late.push(started[step]-due);
      for(const {child} of children) child.stdin.write(step+'\n');
      const samples=(await read()).map(line=>JSON.parse(line));
      const end=performance.now();
      let through=step+1;
      samples.forEach(([tick,verified,ran,cost],i)=>{
        if(ran) children[i].sampled[tick-1]=step;
        lag.push(tick-verified);
        advances.push(cost);
        through=Math.min(through,verified);
      });
      while(common<through) {
        const t=common++ - Number(delay);
        if(t>=0) for(const {sampled} of children) {
          local.push((sampled[t+Number(delay)]-sampled[t])*dt);
          confirmed.push((step-sampled[t])*dt);
          wall.push(end-started[sampled[t]]);
        }
      }
    }
    const ms=performance.now()-start;
    const reports=(await read()).map(line=>JSON.parse(line));
    if((await Promise.all(children.map(p=>p.closed))).some(code=>code!==0)) throw Error('UDP peer failed');
    const conditions={latencyMs:+latency,jitterMs:+jitter,duplicatePercent:+dup,networkSeed:+seed};
    for(const [i,r] of reports.entries()){
      if(r.players!==+players || r.rounds!==+rounds || r.hz!==hz || r.lossPercent!==+loss ||
        r.delayTicks!==+delay || r.maxPredictionTicks!==+prediction || r.peers?.length!==1 ||
        Object.entries(conditions).some(([k,v])=>r.conditions?.[k]!==v))
        throw Error('UDP peer '+i+' reported different network settings. Rebuild bench_rollback.');
    }
    const sum=k=>reports.reduce((n,r)=>n+r[k],0);
    return {transport:'udp',conditions,maxPredictionTicks:+prediction,players:+players,rounds:+rounds,lossPercent:+loss,delayTicks:+delay,hz,ms,
      cpuMs:sum('cpuMs'),peakRssBytes:sum('peakRssBytes'),peers:reports.flatMap(r=>r.peers),
      advanceMs:distribution(advances),predictionTicks:distribution(lag),localApplyMs:distribution(local),
      confirmationMs:distribution(confirmed),wallConfirmationMs:distribution(wall),startLagMs:distribution(late)};
  } finally {
    clearTimeout(deadline);
    stop();
    await Promise.all(children.map(p=>p.closed));
  }
}
