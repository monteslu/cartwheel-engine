import { debugField } from './limits.mjs';
// A paired seed is the unit of comparison. An unfinished reverse leg
// would give one strategy more chances to move first than its opponent.
import { check } from './playtest.mjs';

export function tournamentVariants({tournament:t,seedKey,seeds,variants}) {
  if (t===undefined) return variants;
  check(variants===undefined && t && typeof t==='object' &&
    Object.keys(t).every(k=>['bots','seatsKey','winner','draw','plan','finish','stages',
      'minPairedRate','maxSeatGap','rejectDominant'].includes(k)),
    'Use one tournament or a variants list');
  const {bots,seatsKey,winner,draw,finish,plan,stages}=t;
  check(Array.isArray(bots) && bots.length>=2 && bots.length*(bots.length-1)*seeds.length<=10000,
    'Use at least two bots and at most 10000 games');
  const names=new Set(),values=new Set();
  for (const bot of bots) {
    check(bot && Object.keys(bot).length===2 && typeof bot.name==='string' && bot.name.trim() &&
      typeof bot.value==='string' && bot.value.trim() && !/[,\0]/.test(bot.value) &&
      !names.has(bot.name) && !values.has(bot.value),'Expected unique bot names and comma-free string values');
    names.add(bot.name);
    values.add(bot.value);
  }
  check(plan && typeof plan==='object' && !Array.isArray(plan) &&
    (plan.env===undefined || (plan.env && typeof plan.env==='object' && !Array.isArray(plan.env))) &&
    typeof seatsKey==='string' && /^[A-Za-z_]\w*$/.test(seatsKey) && !seatsKey.startsWith('CW_') &&
    seatsKey!==seedKey && !Object.hasOwn(plan.env??{},seatsKey),'Expected a game-specific seatsKey outside plan.env');
  check(finish && debugField(winner) &&
    (draw===undefined || (Number.isSafeInteger(draw) && draw!==0 && draw!==1)),
    'Expected finish, winner field and optional integer draw code distinct from 0 and 1');
  for (const k of ['minPairedRate','maxSeatGap']) if (k in t)
    check(Number.isFinite(t[k]) && t[k]>=0 && t[k]<=1,'Expected tournament rate in [0,1]');
  check(t.rejectDominant===undefined || typeof t.rejectDominant==='boolean','Expected boolean rejectDominant');
  const games=[];
  for (const [i,a] of bots.entries()) for (const b of bots.slice(i+1)) {
    for (const [first,second] of [[a,b],[b,a]]) games.push({
      name:JSON.stringify([first.name,second.name]),finish,win:{field:winner,equals:0},stages,
      plan:{...plan,env:{...plan.env,[seatsKey]:first.value+','+second.value}}
    });
  }
  return games;
}

function outcome(t,result) {
  if (!result.finished || result.failure) return null;
  const seat=result.state?.[t.winner];
  check(seat===0 || seat===1 || (t.draw!==undefined && seat===t.draw),
    'Finished game has no recognized winner','INVALID_OUTCOME',{seed:result.seed,field:t.winner,actual:seat});
  return seat;
}

export function tournamentReport(t,groups,previous,violations,savePair) {
  const standings=t.bots.map(({name})=>({name,wins:0,losses:0,draws:0,opponentsBeaten:0}));
  const matchups=[];
  let index=0;
  for (const [i,a] of standings.entries()) for (const b of standings.slice(i+1)) {
    const legs=groups.slice(index,index+2);
    const bots=[a.name,b.name],wins=[0,0],seatWins=[0,0],sweeps=[0,0],incomplete=[],changed=[];
    let paired=0,draws=0;
    const examples=new Map();
    for (const [j,{seed}] of legs[0].results.entries()) {
      const seats=legs.map(g=>outcome(t,g.results[j]));
      if (previous) {
        const old=previous.groups.slice(index,index+2).map(g=>outcome(t,g.results[j]));
        if (old.some((v,k)=>v!==null && v!==seats[k])) {
          changed.push(seed);
          if (!examples.has('changed')) examples.set('changed',{seed,seats,before:old});
        }
      }
      if (seats.includes(null)) {
        incomplete.push(seed);
        if (!examples.has('incomplete')) examples.set('incomplete',{seed,seats});
        continue;
      }
      paired++;
      for (const [leg,seat] of seats.entries()) {
        if (seat===t.draw) { draws++; continue; }
        seatWins[seat]++;
        wins[leg===0?seat:1-seat]++;
      }
      const kind=seats.includes(t.draw)?'draw':seats[0]===seats[1]?'seat-'+seats[0]:'bot-'+seats[0];
      if (!seats.includes(t.draw) && seats[0]!==seats[1]) sweeps[seats[0]]++;
      if (!examples.has(kind)) examples.set(kind,{seed,seats});
    }
    const rate=paired/legs[0].results.length;
    const gap=paired?Math.abs(seatWins[0]-seatWins[1])/(2*paired):null;
    const row={bots,paired,pairedRate:rate,incomplete,wins,draws,seatWins,seatGap:gap,sweeps,
      examples:Object.fromEntries([...examples].map(([kind,example])=>
        [kind,{...example,plans:savePair(index,kind,example.seed)}])),...(previous?{changed}:{})};
    matchups.push(row);
    if (rate<t.minPairedRate || (gap!==null && gap>t.maxSeatGap) || changed.length)
      violations.push({bots,pairedRate:rate,minPairedRate:t.minPairedRate,seatGap:gap,maxSeatGap:t.maxSeatGap,changed});
    for (const [k,bot] of [a,b].entries()) {
      bot.wins+=wins[k];
      bot.losses+=wins[1-k];
      bot.draws+=draws;
      if (!incomplete.length && wins[k]>wins[1-k]) bot.opponentsBeaten++;
    }
    index+=2;
  }
  const dominant=standings.find(b=>b.opponentsBeaten===standings.length-1)?.name??null;
  if (dominant && t.rejectDominant) violations.push({dominant});
  return {standings,dominant,matchups};
}
