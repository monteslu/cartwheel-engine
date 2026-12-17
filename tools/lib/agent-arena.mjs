// The winner of a tie is unspecified. Every observer must agree with the
// server, and the winner must be among the players who claimed this round.
import {isDeepStrictEqual as same} from 'node:util';
export const stages=[
  {players:[1,2,3,4],claims:[]},
  {players:[1,2,3,4],claims:[5]},
  {players:[1,2,3,4],claims:[1,2,3,4]},
  {players:[1,2,3],claims:[2,3]},
  {players:[1,2,3,4],claims:[]},
  {players:[1,2,3,4],claims:[4]}
];
export function gradeArena(data) {
  if(data?.version!==1||data.delayMs!==50||!Array.isArray(data.rounds)||data.rounds.length!==stages.length)
    return {ok:false,error:'Missing arena rounds or incorrect one-way delay'};
  let prior=[0,0,0,0],camera=1;
  for(const [round,{players,claims}] of stages.entries()) {
    const item=data.rounds[round],scores=item?.server;
    const fail=error=>({ok:false,round,error});
    if(!same(item?.online,players)) return fail('Incorrect online players');
    if(!Array.isArray(scores)||scores.length!==4||!scores.every(Number.isSafeInteger))
      return fail('Missing server scores');
    const eligible=claims.filter(id=>players.includes(id));
    if(!eligible.length?!same(prior,scores):!eligible.some(id=>same(scores,prior.map((n,i)=>n+Number(i+1===id)))))
      return fail('Invalid flag award');
    const clients=item.clients;
    if(!Array.isArray(clients)||!same(clients.map(c=>c?.id),[...players,5]))
      return fail('Missing player or spectator');
    for(const c of clients) {
      if(!same(c.scores,scores)||c.claim!==claims.includes(c.id)) return fail('Client disagrees with server or input');
      if(round===4&&c.id===4&&!same(c.restored,prior)) return fail('Incorrect score at reconnect');
      // A rejected claim can close the spectator socket. Only permit
      // one replacement during that round, then require continuity.
      if(round===1&&c.id===5&&c.connection===2) camera=2;
      const connection=c.id===5?camera:round>=4&&c.id===4?2:1;
      if(![c.sent,c.received].every(n=>Number.isSafeInteger(n)&&n>0)||
         !Number.isFinite(c.ms)||c.ms<98||c.ms>30000||c.connection!==connection)
        return fail('Missing delayed exchange or incorrect connection');
    }
    prior=scores;
  }
  return {ok:true,scores:prior};
}
