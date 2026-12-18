import { debugField } from './limits.mjs';
// Count a seed only if every seat permutation finished.
import { check } from './playtest.mjs';

function* subsets(bots,n,start=0) {
  if(!n) { yield []; return; }
  for(let i=start;i<=bots.length-n;i++)
    for(const rest of subsets(bots,n-1,i+1)) yield [bots[i],...rest];
}
function* permutations(bots) {
  if(!bots.length) { yield []; return; }
  for(const bot of bots)
    for(const rest of permutations(bots.filter(b=>b!==bot))) yield [bot,...rest];
}

export function tournamentVariants({tournament:t,seedKey,seeds,variants}) {
  if (t===undefined) return variants;
  check(variants===undefined && t && typeof t==='object' &&
    Object.keys(t).every(k=>['bots','seats','seatsKey','winner','draw','plan','finish','stages',
      'minPairedRate','maxSeatGap','rejectDominant'].includes(k)),
    'Use one tournament or a variants list');
  const {bots,seatsKey,winner,draw,finish,plan,stages}=t;
  const {seats=2}=t;
  check(Array.isArray(bots) && Number.isInteger(seats) && seats>=2 && seats<=bots.length,
    'Use at least two seats and a different bot per seat');
  let count=seeds.length;
  for(let i=0;i<seats;i++) {
    count*=bots.length-i;
    check(count<=10000,'Use at most 10000 games across all seeds and seat permutations');
  }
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
    (draw===undefined || (Number.isSafeInteger(draw) && (draw<0 || draw>=seats))),
    'Expected finish, winner field and optional integer draw code outside the seat indices');
  for (const k of ['minPairedRate','maxSeatGap']) if (k in t)
    check(Number.isFinite(t[k]) && t[k]>=0 && t[k]<=1,'Expected tournament rate in [0,1]');
  check(t.rejectDominant===undefined || typeof t.rejectDominant==='boolean','Expected boolean rejectDominant');
  const games=[];
  for (const lineup of subsets(bots,seats)) {
    for (const order of permutations(lineup)) games.push({
      name:JSON.stringify(order.map(bot=>bot.name)),finish,win:{field:winner,equals:0},stages,
      plan:{...plan,env:{...plan.env,[seatsKey]:order.map(bot=>bot.value).join(',')}}
    });
  }
  return games;
}

export function validWinner(t,seat) {
  return Number.isSafeInteger(seat) && ((seat>=0 && seat<(t.seats??2)) || seat===t.draw);
}

function outcome(t,result) {
  if (!result.finished || result.failure) return null;
  const seat=result.state?.[t.winner];
  check(validWinner(t,seat),
    'Finished game has no recognized winner','INVALID_OUTCOME',{seed:result.seed,field:t.winner,actual:seat});
  return seat;
}

export function tournamentReport(t,groups,previous,violations,saveExamples) {
  const standings=t.bots.map(({name})=>({name,wins:0,losses:0,draws:0,opponentsBeaten:0}));
  const matchups=[],n=t.seats??2;
  // Count an opponent only if the bot outscores them in every shared lineup.
  const beaten=new Map(standings.map(bot=>[bot,new Set(standings.filter(other=>bot!==other))]));
  let index=0;
  for (const lineup of subsets(standings,n)) {
    const orders=[...permutations(lineup.map((_,i)=>i))];
    const legs=groups.slice(index,index+orders.length);
    const bots=lineup.map(bot=>bot.name),wins=Array(n).fill(0),seatWins=Array(n).fill(0);
    const sweeps=Array(n).fill(0),incomplete=[],changed=[];
    let paired=0,draws=0;
    const examples=new Map();
    for (const [j,{seed}] of legs[0].results.entries()) {
      const seats=legs.map(g=>outcome(t,g.results[j]));
      if (previous) {
        const old=previous.groups.slice(index,index+legs.length).map(g=>outcome(t,g.results[j]));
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
      const winners=seats.map((seat,leg)=>seat===t.draw?null:orders[leg][seat]);
      for (const [leg,seat] of seats.entries()) {
        if (seat===t.draw) { draws++; continue; }
        seatWins[seat]++;
        wins[winners[leg]]++;
      }
      let kind='mixed';
      if(seats.includes(t.draw)) kind='draw';
      else if(seats.every(seat=>seat===seats[0])) kind='seat-'+seats[0];
      else if(winners.every(bot=>bot===winners[0])) {
        kind='bot-'+winners[0];
        sweeps[winners[0]]++;
      }
      if (!examples.has(kind)) examples.set(kind,{seed,seats});
    }
    const rate=paired/legs[0].results.length;
    const gap=paired?(Math.max(...seatWins)-Math.min(...seatWins))/(legs.length*paired):null;
    const row={bots,paired,pairedRate:rate,incomplete,wins,draws,seatWins,seatGap:gap,sweeps,
      examples:Object.fromEntries([...examples].map(([kind,example])=>
        [kind,{...example,plans:saveExamples(index,kind,example.seed,legs.length)}])),...(previous?{changed}:{})};
    if(n>2) row.seatOrders=orders;
    matchups.push(row);
    if (rate<t.minPairedRate || (gap!==null && gap>t.maxSeatGap) || changed.length)
      violations.push({bots,pairedRate:rate,minPairedRate:t.minPairedRate,seatGap:gap,maxSeatGap:t.maxSeatGap,changed});
    for (const [k,bot] of lineup.entries()) {
      bot.wins+=wins[k];
      bot.losses+=paired*legs.length-draws-wins[k];
      bot.draws+=draws;
      for(const [j,other] of lineup.entries())
        if(incomplete.length || wins[k]<=wins[j]) beaten.get(bot).delete(other);
    }
    index+=legs.length;
  }
  for(const bot of standings) bot.opponentsBeaten=beaten.get(bot).size;
  const dominant=standings.find(b=>b.opponentsBeaten===standings.length-1)?.name??null;
  if (dominant && t.rejectDominant) violations.push({dominant});
  return {standings,dominant,matchups};
}
