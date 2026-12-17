// Compare every received snapshot with the sender's current state while
// independent players move, resize, patch, leave and re-enter each other's view.
import assert from 'node:assert/strict';
import { spatialWorld } from '../tools/spatial-world.mjs';

let seed = 2813;
function pick(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed * n / 4294967296);
}
const stats = {forwarded: 0, bytes: 0};
const world = spatialWorld(stats, true);
let patches = 0, updates = 0, leaves = 0;
const peers = Array.from({length: 30}, (_, i) => ({
  slot: i + 1, view: new Map(), spectator: i >= 24, synced: 0,
  send(packet) {
    const id = packet.readUInt32LE(1);
    if (packet[0] === (this.spectator ? 8 : 0)) {
      assert.equal(this.slot, id);
      return;
    }
    if (packet[0] === 6) {
      assert(this.spectator && this.slot === id);
      this.synced++;
      return;
    }
    assert(!peers[id - 1].spectator);
    assert.notEqual(id, this.slot);
    const source = peers[id - 1].latest;
    if (packet[0] === 2) {
      leaves++;
      assert(this.view.delete(id));
      return;
    }
    if (packet[0] === 1) {
      updates++;
      this.view.set(id, Buffer.from(packet.subarray(5)));
    } else {
      patches++;
      assert.equal(packet[0], 7);
      const prior = this.view.get(id);
      assert(prior && packet.length < prior.length + 5);
      assert.equal(packet.readUInt16LE(7), prior.length - 4);
      packet.copy(prior, 4 + packet.readUInt16LE(5), 9);
    }
    assert(this.view.get(id).equals(source));
  },
}));
for (const p of peers) world.join(p);
for (let step = 0; step < 10000; step++) {
  const p = peers[pick(peers.length)];
  const data = p.spectator ? Buffer.alloc(4) : !p.latest || !pick(8) ? Buffer.alloc(4 + [0, 1, 15, 100, 1191][pick(5)]) : Buffer.from(p.latest);
  if (p.spectator || !p.latest || !pick(6)) {
    data.writeInt16LE(pick(7) - 3);
    data.writeInt16LE(pick(7) - 3, 2);
  }
  const edits = pick(5);
  for (let i = 0; i < edits && data.length > 4; i++) data[4 + pick(data.length - 4)] = pick(256);
  p.latest = data;
  const synced = p.synced;
  world.update(p, data);
  assert.equal(p.synced, synced + Number(p.spectator));
  for (const q of peers) {
    if (q === p || !q.latest) continue;
    const nearby = Math.abs(data.readInt16LE() - q.latest.readInt16LE()) <= 1 &&
      Math.abs(data.readInt16LE(2) - q.latest.readInt16LE(2)) <= 1;
    assert.equal(p.view.has(q.slot), nearby && !q.spectator);
    assert.equal(q.view.has(p.slot), nearby && !p.spectator);
    if (nearby && !p.spectator) assert(q.view.get(p.slot).equals(data));
    if (nearby && !q.spectator) assert(p.view.get(q.slot).equals(q.latest));
  }
}
assert(patches > 1000 && updates > 1000 && leaves > 1000);
assert.equal(patches + updates + leaves, stats.forwarded);
console.log('ok   spatial snapshot delivery', {patches, updates, leaves});
