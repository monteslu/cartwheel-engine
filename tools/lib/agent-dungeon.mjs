// Independently simulate the recorded buttons. Never trust a reported win
// without checking the intervening cells and the missing-key control.
import {isDeepStrictEqual} from 'node:util';

export const fields=['seed','start','key','exit','cell','move','held','won',
  ...Array.from({length:8},(_,i)=>'row'+i)].map(k=>'game.'+k);
export const frames=128;
export const modes=['bot','manual','absent','idle'];
const buttons=['','left','right','up','down'];
export const validSeeds=v=>Array.isArray(v)&&v.length===3&&new Set(v).size===3&&
  v.every(n=>Number.isInteger(n)&&n>0&&n<=0x7fffffff);
export function controls(rows) {
  return rows.map(([frame,,,,,,move])=>({frame,buttons:buttons[move]?[buttons[move]]:[]}));
}
function check(ok,message) { if (!ok) throw Error(message); }
const validCell=n=>n>=0&&n<64;
function inspect(rows,seed,original,mode) {
  const absent=mode==='absent',idle=mode==='idle';
  check(Array.isArray(rows)&&rows.length===frames,'Expected '+frames+' ticks');
  let position,held=0,won=0,layout,acquired,finished,blocked;
  for (let i=0;i<frames;i++) {
    const row=rows[i],frame=i+1;
    const require=(ok,msg)=>check(ok,'Tick '+frame+': '+msg);
    require(Array.isArray(row)&&row.length===fields.length+1&&row.every(Number.isSafeInteger),'invalid row');
    const [tick,level,start,key,exit,cell,move,hasKey,success,...map]=row;
    require(tick===frame && level===seed,'unexpected tick or seed');
    const kind=n=>(map[n>>3]>>((n&7)*2))&3;
    if (!i) {
      layout={start,key,exit,map};
      require(map.every(n=>n>=0&&n<=65535),'invalid row mask');
      const cells=Array.from({length:64},(_,i)=>kind(i));
      require(cells.includes(1)&&cells.includes(2)&&!cells.includes(3),'expected walls and enemies');
      const places=absent?[start,exit]:[start,key,exit];
      require(places.every(n=>validCell(n)&&!kind(n))&&new Set(places).size===places.length,'invalid spawn, key or exit');
      require(!absent || key===-1,'key was not removed');
      position=start;
    }
    require(isDeepStrictEqual(layout,{start,key,exit,map}),'layout changed during run');
    require(move>=0 && move<buttons.length && (i>0 || move===0),'invalid input');
    if (original) {
      const source=original[i];
      require(move===(idle?0:source[6]) && start===source[2] && exit===source[4] &&
        isDeepStrictEqual(map,source.slice(9)) && (absent || key===source[3]),'route or map differs from bot run');
    }
    if (!won) {
      const next=position+[0,-1,1,-8,8][move];
      const wraps=(move===1 && position%8===0)||(move===2 && position%8===7);
      if (!wraps && validCell(next) && !kind(next)) {
        if (next===exit&&!held) blocked??=frame;
        else position=next;
      }
      if (position===key && !held) { held=1; acquired=frame; }
      if (position===exit) { won=1; finished=frame; }
    }
    require(cell===position,'expected cell '+position+', observed '+cell);
    require(hasKey===held && success===won,'incorrect inventory or win flag');
  }
  if (idle) check(!held && !won,'Idle control progressed');
  else if (absent) check(blocked && !won,'Missing-key replay never challenged the locked exit');
  else check(acquired && finished>acquired,'Exit not reached after key pickup');
  return {layout,acquired,finished,blocked};
}

export function gradeDungeon(seeds,runs) {
  check(validSeeds(seeds),'Expected three distinct positive 31-bit seeds');
  const errors=[],layouts=new Set(),results=[];
  let bot=true,replay=true,locked=true;
  for (const seed of seeds) {
    const trial=runs?.[seed];
    const result={seed};
    for (const mode of modes) {
      try {
        if (mode!=='bot') check(Array.isArray(trial?.bot),'Missing bot inputs');
        const r=inspect(trial?.[mode],seed,mode==='bot'?null:trial.bot,mode);
        if (mode==='bot') {
          layouts.add(JSON.stringify(r.layout.map));
          result.acquired=r.acquired;
          result.finished=r.finished;
        }
        if (mode==='absent') result.blocked=r.blocked;
      } catch (e) {
        errors.push({seed,mode,message:e.message});
        if (mode==='bot') bot=false;
        if (mode==='manual'||mode==='idle') replay=false;
        if (mode==='absent') locked=false;
      }
    }
    results.push(result);
  }
  if (layouts.size!==3) errors.push({message:'Expected three distinct obstacle maps'});
  const checks=[layouts.size===3,bot,bot&&replay,locked];
  return {checks,ok:checks.every(Boolean),results,errors};
}
