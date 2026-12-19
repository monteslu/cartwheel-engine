import assert from 'node:assert/strict';
import { worldAuthority } from '../tools/world-authority.mjs';
import { spatialWorld } from '../tools/spatial-world.mjs';
import arena from '../tools/arena-rules.mjs';

const spatial = spatialWorld({forwarded:0,bytes:0},true);
const rules = worldAuthority(arena(),spatial,30);
const players = [1,2].map(slot => {
  const player = {slot, send(packet) { if (packet[0] === 10) this.self = packet; }};
  rules.join(player);
  return player;
});
const [a,b] = players;
function input(player, seq, key) {
  rules.input(player, Buffer.from([0x49,seq,0,0,0,key]));
}
for (const p of players) {
  for (let seq = 1; seq <= 100; ++seq) input(p,seq,1);
  input(p,99,2);
}
rules.step();
for (const p of players) {
  assert.equal(p.x,1);
  assert.equal(p.self.readUInt32LE(13),100);
}
rules.step();
assert.equal(a.x,1); // no sticky input
input(b,101,1);
input(a,101,1);
rules.step();
assert.equal(a.self[17],1);
assert.equal(b.self[17],0);
assert.equal(b.self.readInt8(18),-2);
assert.equal(b.self.readUInt32LE(9),3);
input(a,102,2);
rules.disconnect(a);
rules.step();
assert.equal(a.x,2);
rules.restore(a);
assert.equal(a.self.readUInt32LE(13),101);
input(a,102,2);
rules.step();
assert.equal(a.x,1);
for (const invalid of [{x:65536,y:0},{x:0,y:0,data:Buffer.alloc(1184)}]) {
  const broken = worldAuthority({spawn:()=>invalid},spatial,30);
  assert.throws(()=>broken.join({slot:4}),RangeError);
}
console.log('ok   bounded commands per step, tie resolution, pending input disposal and state bounds');

// Compare the decoded stream of each observer, including the position
// of SELF among updates, with the ungrouped path on the same game.
function dense(compact,delta) {
  const stats={forwarded:0,bytes:0};
  const world=spatialWorld(stats,delta);
  const game=worldAuthority({
    spawn() { return {x:0,y:0,data:Buffer.alloc(24)}; },
    step(entries,tick) {
      for (const {id,state} of entries) {
        if (tick===2 && id===83) state.x=3;
        if (tick===3 && id===83) state.x=0;
        if (tick===4 && id===97) state.data=Buffer.alloc(800);
        // One player acknowledges a command without moving. Vary
        // the span lengths and leave a retained player disconnected.
        if (tick===5 && id===75) continue;
        state.data.writeUInt32LE(tick);
        if (tick===6 && id%5===0) state.data[20]=tick;
      }
    }
  },world,30);
  const groups=new Set(), observations=[];
  function observer(slot,spectator=false) {
    const packets=[];
    observations.push(packets);
    const player={slot,spectator,compact:compact && slot%51!==0,send(packet) {
      const kind=packet[0];
      if (kind!==12 && kind!==13) return packets.push(packet);
      assert(this.compact && packet.length<=1200);
      const stride=packet.readUInt16LE(1);
      assert(stride>=8 && packet.length>=3+2*stride && (packet.length-3)%stride===0);
      groups.add(kind);
      for(let pos=3;pos<packet.length;pos+=stride) {
        assert.notEqual(packet.readUInt32LE(pos),slot);
        packets.push(Buffer.concat([Buffer.from([kind===12?1:7]),packet.subarray(pos,pos+stride)]));
      }
    }};
    return player;
  }
  const peers=Array.from({length:274},(_,i)=>observer(i+1));
  for (const peer of peers) { world.join(peer,false,game); game.join(peer); }
  const camera=observer(275,true);
  world.update(camera,Buffer.alloc(4));
  // Capture each tick independently to catch a group left queued across ticks.
  for (const packets of observations) packets.length=0;
  peers[29].send=null;
  const history=[];
  for (let tick=1;tick<=6;tick++) {
    game.input(peers[74],Buffer.from([0x49,tick,0,0,0,1]));
    game.step();
    history.push(observations.map(packets=>{
      const data=Buffer.concat(packets);
      packets.length=0;
      return data;
    }));
  }
  if(compact) assert(groups.has(delta?13:12));
  return {stats,history};
}
for(const delta of [false,true]) {
  const simple=dense(false,delta), shared=dense(true,delta);
  assert.deepEqual(shared.stats,simple.stats);
  for(let step=0;step<simple.history.length;step++)
    for(let peer=0;peer<simple.history[step].length;peer++)
      assert(shared.history[step][peer].equals(simple.history[step][peer]),'stream mismatch '+[delta,step,peer]);
}
console.log('ok   shared dense updates preserve player, spectator and acknowledgement order');
