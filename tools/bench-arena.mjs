// Run the shipped pickup race through a separate authoritative relay.
// Check the entire visible scoreboard after each move, including absences.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {startRelay} from './cwrelay.mjs';
import arena from './arena-rules.mjs';

const [n='32',r='24',role,...extra]=process.argv.slice(2);
const count=Number(n), rounds=Number(r);
const server=process.send && role==='server';
assert(!extra.length && (server || role===undefined) && Number.isInteger(count) &&
  count>=2 && count<=1024 && Number.isInteger(rounds) && rounds>=8 && rounds<=256,
  'Usage: node tools/bench-arena.mjs [players 2..1024] [moves 8..256]');
const hz=30;
function timing(samples) {
  samples.sort((a,b)=>a-b);
  const at=q=>samples[Math.ceil(samples.length*q)-1];
  assert(samples.length);
  return {samples:samples.length,p50:at(.5),p95:at(.95),max:at(1)};
}

if(server) {
  let cpu, start, base, steps=[];
  function rules(){
    const game=arena();
    return {...game,step(...args){
      const t=performance.now();
      game.step(...args);
      if(cpu) steps.push(performance.now()-t);
    }};
  }
  const relay=await startRelay({port:0,world:true,authority:rules,hz,slots:count,delta:true});
  process.on('disconnect',()=>relay.close());
  process.on('message',action=>{
    if(action==='start'){
      base=relay.stats.forwarded;
      cpu=process.cpuUsage();
      start=performance.now();
      process.send('ready');
    } else {
      const usage=process.cpuUsage(cpu);
      process.send({ms:performance.now()-start,relayCpuMs:(usage.user+usage.system)/1000,
        relayRssBytes:process.memoryUsage.rss(),ruleStepMs:timing(steps),
        forwarded:relay.stats.forwarded-base});
    }
  });
  process.send(relay.port);
} else await play();

// Compact same-kind groups omit the per-event kind byte. Keep a separate
// offset to the body so decoding never changes bytes in a previous event.
function unpack(packet,receive) {
  assert(packet.length>=5 && packet.length<=1200);
  const kind=packet[0];
  if(kind===12 || kind===13) {
    const size=packet.readUInt16LE(1);
    assert(size>=8 && packet.length>=3+2*size && (packet.length-3)%size===0);
    for(let i=3;i<packet.length;i+=size) receive(kind===12?1:7,i,size);
  } else if(kind===11) {
    for(let i=1;i<packet.length;) {
      const size=packet.readUInt16LE(i);
      i+=2;
      assert(size>=5 && i+size<=packet.length);
      receive(packet[i],i+1,size-1);
      i+=size;
    }
  } else receive(kind,1,packet.length-1);
}

async function play() {
  const relay=fork(new URL(import.meta.url),[n,r,'server']);
  const failure=Promise.withResolvers(), sockets=[], clients=new Map();
  const fail=failure.reject;
  const timer=setTimeout(()=>fail(Error('Timed out waiting for arena updates')),180000);
  relay.on('error',fail);
  relay.on('exit',code=>fail(Error('Relay exited: '+code)));
  const wait=promise=>Promise.race([promise,failure.promise]);
  const reply=async()=> (await wait(once(relay,'message')))[0];
  const ack=[],move=[],sync=[];
  let barrier=Promise.withResolvers(),pending=count*count,sequence=0;
  let payloadBytes=0, snapshots=0, departures=0, deltas=0, checks=0, awards=0;
  const arrive=()=>{ if(--pending===0) barrier.resolve(); };
  try {
    const port=await reply();
    for(let i=0;i<count;i++){
      const ws=new WebSocket('ws://127.0.0.1:'+port+'/race?batch=2');
      sockets.push(ws);
      ws.binaryType='arraybuffer';
      const client={ws,view:new Map(),tick:-1,sequence:0,x:0,score:0};
      ws.onerror=()=>fail(Error('WebSocket error'));
      ws.onclose=()=>fail(Error('Disconnected'));
      ws.onmessage=({data})=>{
        try {
          const now=performance.now(), packet=Buffer.from(data);
          if(sequence) payloadBytes+=packet.length;
          unpack(packet,(kind,pos,size)=>{
            const id=packet.readUInt32LE(pos);
            assert(id>=1 && id<=count);
            if(kind===9){
              assert(size===4 && !client.id && !clients.has(id));
              client.id=id;
              clients.set(id,client);
              return;
            }
            assert(client.id);
            const {view}=client;
            const old=view.get(id);
            if(kind===2){
              assert(sequence && size===4 && id!==client.id && view.delete(id));
              departures++;
              return;
            }
            if(kind===7){
              assert(sequence && old && id!==client.id && size>=9);
              const offset=packet.readUInt16LE(pos+4);
              assert(packet.readUInt16LE(pos+6)===2 && offset+size-8<=2);
              packet.copy(old.data,offset,pos+8,pos+size);
              deltas++;
              return;
            }
            const self=id===client.id;
            assert.equal(kind,self?10:1);
            assert.equal(size,self?18:10);
            assert.equal(packet.readInt16LE(pos+6),0);
            const x=packet.readInt16LE(pos+4);
            const bytes=packet.subarray(pos+size-2,pos+size);
            view.set(id,{x,data:bytes});
            if(!sequence){
              assert(!old && x===0 && bytes[0]===0 && bytes[1]===2);
              arrive();
            } else if(!self) snapshots++;
            if(!self) return;
            const tick=packet.readUInt32LE(pos+8), seq=packet.readUInt32LE(pos+12);
            // A pickup by another player may refresh SELF without new input.
            assert(tick>client.tick && seq>=client.sequence && seq<=sequence);
            client.tick=tick;
            if(seq===client.sequence) return;
            assert.equal(seq,client.sequence+1);
            client.sequence=seq;
            if(seq%2) {
              client.moveTick=tick;
              ack.push(now-client.sent);
            }
            arrive();
          });
        } catch(error){fail(error);}
      };
    }
    await wait(barrier.promise);
    assert.equal(clients.size,count);
    const players=[...clients.values()].sort((a,b)=>a.id-b.id);
    async function send(moving) {
      sequence++;
      barrier=Promise.withResolvers();
      pending=count;
      const t=performance.now();
      const input=Buffer.alloc(6);
      input[0]=0x49;
      input.writeUInt32LE(sequence,1);
      for(const p of players){
        input[5]=moving?p.key:0;
        p.sent=performance.now();
        p.ws.send(input);
      }
      await wait(barrier.promise);
      (moving?move:sync).push(performance.now()-t);
    }
    relay.send('start');
    assert.equal(await reply(),'ready');
    const cpu=process.cpuUsage();
    let target=2;
    for(let round=0;round<rounds;round++){
      // Split into two packs. One chases the pickup, the other races to
      // its next location. Swap sides periodically to force crossings.
      for(const p of players) {
        const goal=(p.id+Math.floor(round/8))%2?target:-target;
        // Every fifth player holds the center, receiving target deltas.
        p.key=p.id%5===0?0:p.x<goal?1:2;
      }
      await send(true);
      // A neutral input changes no state. Its ordered SELF fences the
      // previous move's snapshots, including late arrivals from other ticks.
      await send(false);
      // Reconstruct awards from acknowledged ticks and join order alone.
      // Only the first player on the target in a given tick can score.
      let awardedTick=-1;
      for(const p of [...players].sort((a,b)=>a.moveTick-b.moveTick || a.id-b.id)){
        p.x=Math.max(-4,Math.min(4,p.x+(p.key===1?1:p.key===2?-1:0)));
        if(p.x===target && p.moveTick!==awardedTick){
          awardedTick=p.moveTick;
          p.score++;
          awards++;
          target=-target;
        }
      }
      for(const p of players) for(const other of players){
        const state=p.view.get(other.id);
        const visible=Math.abs(p.x-other.x)<=1;
        if(visible?(!state || state.x!==other.x || state.data[0]!==other.score ||
          state.data.readInt8(1)!==target):state!==undefined)
          throw Error('Incorrect view at move '+(round+1)+', observer '+p.id+', player '+other.id);
        checks++;
      }
    }
    const usage=process.cpuUsage(cpu);
    relay.send('end');
    const stats=await reply();
    assert.equal(stats.forwarded,snapshots+departures+deltas);
    assert.equal(ack.length,count*rounds);
    assert(awards>0 && departures>0 && snapshots>0);
    console.log(JSON.stringify({ok:true,players:count,rounds,hz,awards,checks,
      snapshots,departures,deltas,inputBytes:sequence*count*6,payloadBytes,
      clientCpuMs:(usage.user+usage.system)/1000,clientRssBytes:process.memoryUsage.rss(),
      ackMs:timing(ack),moveMs:timing(move),syncMs:timing(sync),...stats}));
  } finally {
    clearTimeout(timer);
    if(relay.connected) relay.disconnect();
    for(const ws of sockets) ws.close();
  }
}
