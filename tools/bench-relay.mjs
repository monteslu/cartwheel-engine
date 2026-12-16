// Bounded loopback diagnostic. CPU and memory include clients and relay.
import { startRelay } from './cwrelay.mjs';
import assert from 'node:assert/strict';

const counts = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [2, 8, 32, 128];
const rounds = 60, bytes = 32;
for (const clients of counts) {
  if (!Number.isInteger(clients) || clients < 2 || clients > 1024 || (clients > 8 && clients % 8))
    throw Error('Use 2..8 clients or multiples of 8 up to 1024');
  const size = Math.min(clients, 8);
  const relay = await startRelay({ port: 0, slots: size });
  const peers = [];
  const abort = AbortSignal.timeout(30000);
  const fail = Promise.withResolvers();
  abort.addEventListener('abort', () => fail.reject(abort.reason), { once: true });
  const samples = [];
  let received = 0, pending;
  try {
    await Promise.race([fail.promise, Promise.all(Array.from({ length: clients }, (_, id) => {
      const room = Math.floor(id / size);
      const ws = new WebSocket('ws://127.0.0.1:' + relay.port + '/room-' + room);
      ws.binaryType = 'arraybuffer';
      const peer = { ws, room, slot: -1, next: new Uint32Array(size) };
      peers.push(peer);
      const ready = Promise.withResolvers();
      ws.onerror = () => fail.reject(Error('socket error ' + id));
      ws.onmessage = ({ data }) => {
        try {
          const a = new Uint8Array(data);
          if (a[0] === 255) {
            if (a[1] === 87) {
              peer.slot = a[2];
              ready.resolve();
            }
            return;
          }
          assert.equal(a.length, bytes);
          const sender = a[0];
          assert.ok(sender < size && sender !== peer.slot);
          assert.equal(a[1], room);
          assert.equal(a[2], sender);
          assert.equal(a[3], peer.next[sender]++);
          received++;
          if (received === pending.target) pending.resolve();
        } catch (e) { fail.reject(e); }
      };
      return ready.promise;
    }))]);
    const cpu = process.cpuUsage(), start = performance.now();
    for (let tick = 0; tick < rounds; tick++) {
      const at = performance.now();
      pending = Promise.withResolvers();
      pending.target = (tick + 1) * clients * (size - 1);
      for (const { ws, room, slot } of peers) {
        const data = new Uint8Array(bytes);
        data.set([254, room, slot, tick]);
        ws.send(data);
      }
      await Promise.race([pending.promise, fail.promise]);
      samples.push(performance.now() - at);
    }
    const ms = performance.now() - start, usage = process.cpuUsage(cpu);
    const expected = rounds * clients * (size - 1);
    assert.equal(received, expected);
    assert.equal(relay.stats.forwarded, expected);
    assert.equal(relay.stats.bytes, bytes * expected);
    samples.sort((a,b) => a-b);
    console.log(JSON.stringify({ clients, rooms: clients / size, size, rounds, bytes, received, ms,
      inputsPerSecond: Math.round(clients * rounds * 1000 / ms),
      broadcastRoundP95Ms: samples[Math.ceil(rounds * .95) - 1],
      totalCpuMs: (usage.user + usage.system) / 1000, rssBytes: process.memoryUsage().rss }));
  } finally {
    for (const { ws } of peers) ws.close();
    await relay.close();
  }
}
