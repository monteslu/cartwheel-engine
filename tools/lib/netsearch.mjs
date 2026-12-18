// Trusted native project plans. Each worker replays the original match before
// testing a bounded batch of edits against its in-memory checkpoint index.
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {check,read,workspace,executable,simulationAssets} from './playtest.mjs';
import {netreplay} from './desync.mjs';

const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const order=(a,b)=>a.tick-b.tick||a.player-b.player;
const rank=(a,b)=>b.gain-a.gain||a.edits.length-b.edits.length;
const save=(file,value)=>writeFileSync(file,JSON.stringify(value,null,2)+'\n');

function variants(moves,meta,data,offset) {
  const unique=new Map();
  let count=0;
  for(const move of moves) {
    const {player,byte,ticks}=move??{};
    const ops=['add','set','xor'].filter(k=>move?.[k]!==undefined);
    check(integer(player,0,meta.players-1)&&integer(byte,0,meta.inputSize-1)&&
      Array.isArray(ticks)&&ticks.length&&ops.length===1,'Expected player, byte, ticks and one of add/set/xor');
    const op=ops[0],values=move[op];
    check(Array.isArray(values)&&values.length&&(count+=values.length*ticks.length)<=65536&&
      values.every(n=>integer(n,op==='add'?-255:0,255)),'Invalid byte values or more than 65536 combinations');
    for(const tick of ticks) {
      check(integer(tick,0,meta.ticks-1),'Move tick outside recording');
      const start=offset(tick,player);
      const input=Buffer.from(data.subarray(start,start+meta.inputSize)),old=input[byte];
      for(const n of values) {
        input[byte]=op==='add'?(old+n)&255:op==='xor'?old^n:n;
        if(input[byte]!==old) unique.set([tick,player,input[byte],byte].join(),{tick,player,hex:input.toString('hex')});
      }
    }
  }
  check(unique.size,'No move changes the recorded controls');
  return [...unique.values()];
}

export async function netsearch(path,dir) {
  const p=read(path),base=dirname(path),{goal,moves,depth=1,beam=3,budget=128}=p??{};
  check(p?.version===1&&typeof p.app==='string'&&p.app&&typeof p.trace==='string'&&p.trace&&
    Array.isArray(moves)&&moves.length&&integer(depth,1,8)&&integer(beam,1,32)&&integer(budget,1,4096),
    'Expected version 1, app, trace, moves, depth 1..8, beam 1..32 and budget 1..4096');
  check(typeof goal?.field==='string'&&/^[\w.]{1,128}$/.test(goal.field)&&
    (goal.index===undefined||integer(goal.index,0,65535))&&[undefined,'min','max'].includes(goal.direction)&&
    Number.isFinite(goal.improveBy)&&goal.improveBy>0,'Expected numeric field goal and positive improveBy');
  for(const key of ['exe','build']) check(p[key]===undefined||typeof p[key]==='string'&&p[key],'Invalid '+key);
  const exe=executable({app:p.app,exe:p.exe&&resolve(base,p.exe),build:p.build?resolve(base,p.build):join(workspace,'build/native')});
  const trace=resolve(base,p.trace),folder=name=>{const d=join(dir,name);mkdirSync(d);return d;};
  const original=folder('baseline'),meta=await netreplay(trace,original,false);
  check(!meta.staleTicks,'Expected a confirmed recording without stale inputs','INVALID_TRACE');
  const file=join(original,meta.file),data=readFileSync(file),{ticks,inputSize,players}=meta;
  const stride=4+players*inputSize,offset=(t,i=0)=>24+t*stride+i*inputSize;
  const options=variants(moves,meta,data,offset);
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('CW_')));
  simulationAssets(env,p,exe);
  Object.assign(env,{CW_SIMULATE:'1',CW_FRAMES:String(ticks),CW_WORKERS:'0',SDL_VIDEODRIVER:'dummy',SDL_AUDIODRIVER:'dummy'});
  let processes=0,steps=0,baseline;
  function run(replay,commands,prefix) {
    const child=spawnSync(exe,[],{encoding:'utf8',timeout:30000,maxBuffer:8388608,env:{
      ...env,CW_NET_REPLAY:replay,CW_DEBUG_CMDS:commands.join(';'),CW_SAVE_FILE:join(dir,'save-'+processes++),
      ...(prefix?{CW_NET_TRACE:prefix}:{})
    }});
    check(child.status===0,'Replay process failed','REPLAY_FAILED',{error:child.error?.message,stderr:child.stderr?.slice(-1000)});
    const lines=child.stdout.trim().split('\n');
    check(lines.length===commands.length,'Expected one debug reply per command','UNSUPPORTED');
    return lines.map((line,i)=>{
      let r;
      try { r=JSON.parse(line); } catch {}
      check(r&&!r.error,'Replay command failed','UNSUPPORTED',{request:commands[i],reply:line.slice(0,256)});
      if(commands[i].startsWith('net_seek ')) steps+=r.steps;
      return r;
    });
  }
  function score(r) {
    const value=r[goal.field],n=goal.index===undefined?value:Array.isArray(value)?value[goal.index]:undefined;
    check(Number.isFinite(n),'Goal must select a numeric field or array element');
    return n;
  }
  const end='net_seek '+ticks,query='fields '+goal.field;
  function verify(state,first=-1) {
    check(state.tick===ticks&&state.desyncs===0&&state.firstEdit===first&&
      state.checked===(first<0?ticks:first)+1&&integer(state.hash,0,0xffffffff),
      'Replay diverged before the requested change','DIVERGED',{state});
  }
  const attempts=[],seen=new Set();
  function evaluate(batch) {
    const commands=[end,query],indices=[];
    let previous=[];
    for(const edits of batch) {
      commands.push('net_seek '+Math.min(previous[0]?.tick??ticks,edits[0].tick));
      for(const e of previous) commands.push('net_edit '+e.tick+' '+e.player+' -');
      for(const e of edits) commands.push('net_edit '+e.tick+' '+e.player+' '+e.hex);
      indices.push(commands.length);
      commands.push(end,query);
      previous=edits;
    }
    const rows=run(file,commands);
    verify(rows[0]);
    baseline??=score(rows[1]);
    check(rows[0].hash===data.readUInt32LE(offset(ticks)-4)&&score(rows[1])===baseline,'Inconsistent baseline','DIVERGED');
    return batch.map((edits,i)=>{
      const pos=indices[i],state=rows[pos],value=score(rows[pos+1]);
      verify(state,edits[0].tick);
      return {edits,value,gain:(value-baseline)*(goal.direction==='min'?-1:1),hash:state.hash,firstDifference:state.firstDifference};
    });
  }
  let parents=[{edits:[]}];
  // Iterate options first so a partial final layer covers multiple parents.
  for(let level=1;level<=depth&&attempts.length<budget;level++) {
    const layer=[];
    expand: for(const option of options) for(const parent of parents) {
      if(parent.edits.some(e=>order(e,option)===0)) continue;
      const edits=[...parent.edits,option].sort(order),key=JSON.stringify(edits);
      if(seen.has(key)) continue;
      seen.add(key);
      layer.push(edits);
      if(layer.length+attempts.length===budget) break expand;
    }
    if(!layer.length) break;
    const results=[];
    const size=Math.max(1,Math.min(32,Math.floor(12000/(64+level*(64+2*inputSize)))));
    for(let i=0;i<layer.length;i+=size) results.push(...evaluate(layer.slice(i,i+size)));
    attempts.push(...results);
    parents=results.sort(rank).slice(0,beam);
    if(parents[0].gain>=goal.improveBy) break;
  }
  const best=attempts.slice().sort(rank)[0],edits=join(dir,'edits.json');
  save(edits,best.edits);
  const branch=folder('best');
  await netreplay(trace,branch,false,edits);
  // Independent run from tick zero. Confirm every command byte and every
  // original hash up to the edit, then replay all newly recorded hashes.
  const prefix=join(branch,'trace');
  const [actual]=run(join(branch,'game.cwr'),[query],prefix);
  const verified=folder('verified');
  const fresh=await netreplay(prefix+'-A.jsonl',verified,false);
  const recording=join(verified,fresh.file),bytes=readFileSync(recording);
  check(!fresh.staleTicks&&bytes.length===data.length&&score(actual)===best.value&&
    bytes.subarray(0,offset(best.edits[0].tick)).equals(data.subarray(0,offset(best.edits[0].tick))),
    'Fresh replay changed the prefix or outcome','DIVERGED');
  for(const e of best.edits) data.write(e.hex,offset(e.tick,e.player),'hex');
  for(let t=0;t<ticks;t++) {
    const start=offset(t),stop=start+stride-4;
    check(bytes.subarray(start,stop).equals(data.subarray(start,stop)),'Branch input mismatch','DIVERGED',{tick:t});
  }
  const [state,fields]=run(recording,[end,query]);
  verify(state);
  check(state.hash===best.hash&&score(fields)===best.value,'Independent replay disagrees with search','DIVERGED');
  const report={goal,baseline,best,trials:attempts.length,processes,steps,checked:state.checked,
    reached:best.gain>=goal.improveBy,branch:'best/game.cwr',replay:'verified/game.cwr'};
  save(join(dir,'search.json'),{...report,attempts});
  check(report.reached,'No tested branch reached the goal','GOAL_NOT_REACHED',report);
  return report;
}
