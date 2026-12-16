// One shared grid, one socket per cell. Validate every recipient and sequence.
// The server runs in a separate process so its CPU and RSS exclude the clients.
import { setTimeout as sleep } from 'node:timers/promises';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { startRelay } from './cwrelay.mjs';

const count = Number(process.argv[2] || 128);
const rounds = Number(process.argv[3] || 10);
assert(Number.isInteger(count) && count >= 2 && count <= 5000);
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 100);
if (process.argv[4] === 'relay' && process.send) {
  const relay = await startRelay({ port: 0, world: true, slots: count });
  process.send(relay.port);
  let cpu, start, forwarded;
  process.on('message', cmd => {
    if (cmd === 'begin') {
      assert.equal(relay.rooms.size, 1);
      assert.equal(relay.rooms.get('/world').size, count);
      forwarded = relay.stats.forwarded;
      cpu = process.cpuUsage();
      start = performance.now();
      process.send('ready');
    } else {
      const usage = process.cpuUsage(cpu);
      process.send({ ms: performance.now() - start, relayCpuMs: (usage.user + usage.system) / 1000,
        relayRssBytes: process.memoryUsage.rss(), forwarded: relay.stats.forwarded - forwarded });
    }
  });
  process.on('disconnect', () => relay.close());
} else {
  const rate = Number(process.argv[4] || 0);
  assert(Number.isInteger(rate) && rate >= 0 && (!rate || count * rounds / rate < 65));
  let epoch;
  const server = fork(new URL(import.meta.url), [count, rounds, 'relay']);
  const signal = AbortSignal.timeout(90000);
  const clients = [], ids = new Set(), width = Math.ceil(Math.sqrt(count));
  const response = async () => (await once(server, 'message', { signal }))[0];
  const aborted = Promise.withResolvers();
  signal.onabort = () => aborted.reject(signal.reason);
  aborted.promise.catch(() => {});
  let pending, received = 0, edges = 0;
  try {
    const port = await response();
    for (let i = 0; i < count; i++) {
      const ws = new WebSocket('ws://127.0.0.1:' + port + '/world');
      ws.binaryType = 'arraybuffer';
      const x = i % width, y = Math.floor(i / width);
      const peer = { ws, x, y, ready: Promise.withResolvers(), next: new Map() };
      clients.push(peer);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = (y + dy) * width + x + dx;
        if (x + dx >= 0 && x + dx < width && j >= 0 && j < count && i !== j) {
          peer.next.set(j, 0);
          edges++;
        }
      }
      ws.onerror = () => aborted.reject(Error('socket error at client ' + i));
      ws.onmessage = ({data}) => {
        try {
          const packet = Buffer.from(data), id = packet.readUInt32LE(1);
          if (packet[0] === 0) {
            assert(id && !ids.has(id));
            ids.add(id);
            peer.id = id;
            peer.ready.resolve();
            return;
          }
          assert.equal(packet[0], 1);
          assert.equal(packet.length, 37);
          const j = packet.readUInt32LE(9);
          assert.equal(clients[j].id, id);
          assert.equal(packet.readInt16LE(5), clients[j].x);
          assert.equal(packet.readInt16LE(7), clients[j].y);
          const tick = packet.readUInt32LE(13);
          assert.equal(peer.next.get(j), tick);
          peer.next.set(j, tick + 1);
          if (++received === pending.target) pending.resolve();
        } catch (e) { aborted.reject(e); }
      };
      if (clients.length % 100 === 0 || clients.length === count)
        await Promise.race([aborted.promise, Promise.all(clients.slice(-100).map(c => c.ready.promise))]);
    }
    for (let tick = 0; tick <= rounds; tick++) {
      if (tick === 1) {
        server.send('begin');
        assert.equal(await response(), 'ready');
        epoch = performance.now();
      }
      pending = Promise.withResolvers();
      pending.target = edges * (tick + 1);
      for (const [i, c] of clients.entries()) {
        if (tick && rate && i % 32 === 0) {
          const due = epoch + 1000 * ((tick - 1) * count + i) / rate;
          const remaining = due - performance.now();
          if (remaining > 0) await sleep(remaining);
        }
        const data = Buffer.alloc(32);
        data.writeInt16LE(c.x);
        data.writeInt16LE(c.y, 2);
        data.writeUInt32LE(i, 4);
        data.writeUInt32LE(tick, 8);
        c.ws.send(data);
      }
      await Promise.race([aborted.promise, pending.promise]);
    }
    server.send('end');
    const result = await response();
    assert.equal(result.forwarded, edges * rounds);
    for (const c of clients) for (const n of c.next.values()) assert.equal(n, rounds + 1);
    console.log(JSON.stringify({ clients: count, worlds: 1, rounds, targetRate: rate, bytes: 32, ...result,
      inputsPerSecond: Math.round(count * rounds * 1000 / result.ms) }));
  } finally {
    for (const c of clients) c.ws.close();
    if (server.connected) server.disconnect();
  }
}
