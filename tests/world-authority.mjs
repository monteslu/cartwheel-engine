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
