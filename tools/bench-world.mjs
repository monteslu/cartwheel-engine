// One shared grid, one socket per cell or everyone together with --dense. Validate every recipient and sequence.
// The server runs in a separate process so its CPU and RSS exclude the clients.
import { setTimeout as sleep } from 'node:timers/promises';
import { createHistogram } from 'node:perf_hooks';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { startRelay } from './cwrelay.mjs';

const delta = process.argv.includes('--delta');
const compact = process.argv.includes('--compact');
const batch = compact || process.argv.includes('--batch');
const dense = process.argv.includes('--dense');
const recover = process.argv.includes('--recover');
const count = Number(process.argv[2] || 128);
const rounds = Number(process.argv[3] || 10);
const at = process.argv.indexOf('--spectators');
const spectators = at < 0 ? 0 : Number(process.argv[at + 1]);
const total = count + spectators;
assert(Number.isInteger(spectators) && spectators >= 0 && total <= 5000);
assert(Number.isInteger(count) && count >= 2 && count <= 5000);
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 100);
if (process.argv[4] === 'relay' && process.send) {
  const relay = await startRelay({ port: 0, world: true, delta, spectators, slots: count, resumeMs: recover ? 30000 : 0 });
  process.send(relay.port);
  let cpu, start, forwarded, bytes;
  process.on('message', cmd => {
    if (cmd === 'begin') {
      assert.equal(relay.rooms.size, 1);
      assert.equal(relay.rooms.get('/world').size, total);
      assert.equal(relay.rooms.get('/world').spectators, spectators);
      forwarded = relay.stats.forwarded;
      bytes = relay.stats.bytes;
      cpu = process.cpuUsage();
      start = performance.now();
      process.send('ready');
    } else if (cmd === 'recovered') {
      process.send(relay.stats.resumed);
    } else {
      const usage = process.cpuUsage(cpu);
      process.send({ ms: performance.now() - start, relayCpuMs: (usage.user + usage.system) / 1000,
        forwardedBytes: relay.stats.bytes - bytes, relayRssBytes: process.memoryUsage.rss(), forwarded: relay.stats.forwarded - forwarded });
    }
  });
  process.on('disconnect', () => relay.close());
} else {
  assert(!dense || total <= 512, 'dense runs keep a per-client map of every sender, limit 512');
  const rate = Number(process.argv[4]?.startsWith('--') ? 0 : process.argv[4] || 0);
  assert(Number.isInteger(rate) && rate >= 0 && (!rate || count * rounds / rate < 65));
  let epoch, clientStart, measuring = false, messages = 0, payloadBytes = 0;
  const server = fork(new URL(import.meta.url), [count, rounds, 'relay', ...process.argv.slice(4).filter(s => s.startsWith('--') && s !== '--spectators'), '--spectators', spectators]);
  const signal = AbortSignal.timeout(90000);
  const clients = [], ids = new Map(), width = Math.ceil(Math.sqrt(count));
  const response = async () => (await once(server, 'message', { signal }))[0];
  const aborted = Promise.withResolvers();
  signal.onabort = () => aborted.reject(signal.reason);
  aborted.promise.catch(() => {});
  // All scripted clients share a monotonic clock. A round waits for every
  // delivery, so each sender needs only one timestamp and recipient count.
  const sent = new Float64Array(count), expected = new Uint32Array(count), remaining = new Uint32Array(count);
  const player = createHistogram(), spectator = createHistogram(), lastRecipient = createHistogram();
  function latency(hist, samples) {
    assert.equal(hist.count, samples);
    assert.equal(hist.exceeds, 0);
    if (!samples) return null;
    const [p50, p95, p99] = [50, 95, 99].map(p => hist.percentile(p) / 1000);
    const max = hist.max / 1000;
    assert(p50 > 0 && p50 <= p95 && p95 <= p99 && p99 <= max);
    return { samples, p50, p95, p99, max };
  }
  let pending, received = 0, edges = 0, spectatorEdges = 0;
  try {
    const port = await response();
    for (let i = 0; i < total; i++) {
      const camera = i >= count;
      const url = new URL('ws://127.0.0.1:' + port + '/world');
      if (camera) url.searchParams.set('spectate', '1');
      if (batch) url.searchParams.set('batch', compact ? '2' : '1');
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      const x = dense ? 0 : (i % count) % width, y = dense ? 0 : Math.floor((i % count) / width);
      const peer = { ws, x, y, ready: Promise.withResolvers(), next: new Map() };
      clients.push(peer);
      if (dense) {
        for (let j = 0; j < count; j++) if (j !== i) peer.next.set(j, 0);
        edges += peer.next.size;
      } else for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = (y + dy) * width + x + dx;
        if (x + dx >= 0 && x + dx < width && j >= 0 && j < count && i !== j) {
          peer.next.set(j, 0);
          edges++;
        }
      }
      for (const sender of peer.next.keys()) expected[sender]++;
      if (camera) spectatorEdges += peer.next.size;
      ws.onerror = () => aborted.reject(Error('socket error at client ' + i));
      function receive(packet, arrived, kind = packet[0]) {
        const id = packet.readUInt32LE(1);
        if (recover && kind === 3) {
          peer.ws.send(peer.ticket ?? Uint8Array.of(0));
          return;
        }
        if (recover && peer.sync) {
          const sync = peer.sync;
          if (kind === 4) {
            assert.equal(id, peer.id);
            assert.equal(packet.length, 21);
            assert.notDeepEqual(packet.subarray(5), peer.ticket);
            assert(!sync.accepted);
            peer.ticket = packet.subarray(5);
            sync.accepted = true;
          } else if (kind === 6) {
            assert.equal(id, peer.id);
            assert(sync.restored && !sync.missing.size);
            peer.sync = null;
            sync.resolve();
          } else {
            assert(sync.accepted);
            const ownCamera = camera && kind === 5;
            assert.equal(packet.length, ownCamera ? 9 : 37);
            const j = ownCamera ? i : packet.readUInt32LE(9);
            if (kind === 5) {
              assert.equal(j, i);
              assert(!sync.restored);
              sync.restored = true;
            } else {
              assert.equal(kind, 1);
              assert(sync.restored && sync.missing.delete(j));
            }
            assert.equal(id, clients[j].id);
            assert.equal(packet.readInt16LE(5), clients[j].x);
            assert.equal(packet.readInt16LE(7), clients[j].y);
            if (!ownCamera) assert.equal(packet.readUInt32LE(13), rounds);
          }
          return;
        }
        if (camera && kind === 6) {
          assert.equal(id, peer.id);
          assert.equal(packet.length, 5);
          peer.ready.resolve();
          return;
        }
        if (kind === (camera ? 8 : 0)) {
          assert.equal(packet.length, recover ? 21 : 5);
          if (recover) peer.ticket = packet.subarray(5);
          assert(id && !ids.has(id));
          ids.set(id, i);
          peer.id = id;
          if (camera) {
            const view = Buffer.alloc(4);
            view.writeInt16LE(x);
            view.writeInt16LE(y, 2);
            peer.ws.send(view);
          } else peer.ready.resolve();
          return;
        }
        const j = ids.get(id);
        const tick = peer.next.get(j);
        assert.notEqual(tick, undefined);
        if (delta && tick > 0) {
          // Up to 100 rounds, only the low byte of the sequence changes.
          assert.equal(kind, 7);
          assert.equal(packet.length, 10);
          assert.equal(packet.readUInt16LE(5), 4);
          assert.equal(packet.readUInt16LE(7), 28);
          assert.equal(packet[9], tick);
        } else {
          assert.equal(kind, 1);
          assert.equal(packet.length, 37);
          assert.equal(packet.readUInt32LE(9), j);
          assert.equal(packet.readInt16LE(5), clients[j].x);
          assert.equal(packet.readInt16LE(7), clients[j].y);
          assert.equal(packet.readUInt32LE(13), tick);
        }
        if (tick > 0 && tick <= rounds) {
          const us = Math.max(1, Math.round((arrived - sent[j]) * 1000));
          (camera ? spectator : player).record(us);
          assert(remaining[j] > 0);
          if (--remaining[j] === 0) lastRecipient.record(us);
        }
        peer.next.set(j, tick + 1);
        if (++received === pending.target) pending.resolve();
      }
      ws.onmessage = ({data}) => {
        try {
          const arrived = performance.now();
          const packet = Buffer.from(data);
          if (measuring) {
            messages++;
            payloadBytes += packet.length;
          }
          if (packet[0] === 12 || packet[0] === 13) {
            const stride = packet.readUInt16LE(1);
            const kind = packet[0] === 12 ? 1 : 7;
            assert(compact && packet.length <= 1200 && stride >= 8);
            assert(packet.length >= 3 + 2 * stride && (packet.length - 3) % stride === 0);
            // Byte zero is ignored when the group supplies the kind.
            for (let pos = 3; pos < packet.length; pos += stride)
              receive(packet.subarray(pos - 1, pos + stride), arrived, kind);
            return;
          }
          if (packet[0] !== 11) return receive(packet, arrived);
          assert(batch && packet.length <= 1200 && packet.length > 1);
          for (let pos = 1; pos < packet.length;) {
            const size = packet.readUInt16LE(pos);
            pos += 2;
            assert(size >= 5 && pos + size <= packet.length);
            const part = packet.subarray(pos, pos + size);
            assert(part[0] === 1 || part[0] === 7);
            receive(part, arrived);
            pos += size;
          }
        } catch (e) { aborted.reject(e); }
      };
      if (clients.length % 100 === 0 || clients.length === total)
        await Promise.race([aborted.promise, Promise.all(clients.slice(-100).map(c => c.ready.promise))]);
    }
    function publish(i, c, tick) {
      if (i >= count) return;
      const data = Buffer.alloc(32);
      data.writeInt16LE(c.x);
      data.writeInt16LE(c.y, 2);
      data.writeUInt32LE(i, 4);
      data.writeUInt32LE(tick, 8);
      if (tick > 0 && tick <= rounds) {
        assert.equal(remaining[i], 0);
        remaining[i] = expected[i];
        sent[i] = performance.now();
      }
      c.ws.send(data);
    }
    for (let tick = 0; tick <= rounds; tick++) {
      if (tick === 1) {
        server.send('begin');
        assert.equal(await response(), 'ready');
        measuring = true;
        clientStart = process.cpuUsage();
        epoch = performance.now();
      }
      pending = Promise.withResolvers();
      pending.target = edges * (tick + 1);
      for (const [i, c] of clients.entries()) {
        if (tick && rate && i < count && i % 32 === 0) {
          const due = epoch + 1000 * ((tick - 1) * count + i) / rate;
          const remaining = due - performance.now();
          if (remaining > 0) await sleep(remaining);
        }
        publish(i, c, tick);
      }
      await Promise.race([aborted.promise, pending.promise]);
    }
    measuring = false;
    const clientCpu = process.cpuUsage(clientStart);
    server.send('end');
    const result = await response();
    result.clientCpuMs = (clientCpu.user + clientCpu.system) / 1000;
    result.clientRssBytes = process.memoryUsage.rss();
    assert.equal(result.forwarded, edges * rounds);
    assert.equal(result.forwardedBytes, edges * rounds * (delta ? 10 : 37));
    for (const c of clients) for (const n of c.next.values()) assert.equal(n, rounds + 1);
    assert(messages > 0 && messages <= result.forwarded);
    if (!compact) assert(payloadBytes >= result.forwardedBytes);
    if (!batch) {
      assert.equal(messages, result.forwarded);
      assert.equal(payloadBytes, result.forwardedBytes);
    }
    if (recover) {
      // Time the outage separately from steady-state delivery.
      const affected = clients.filter((_, i) => (i >= count ? i - count : i) % 4 === 0);
      const start = performance.now();
      await Promise.all(affected.map(c => {
        const closed = once(c.ws, 'close', { signal });
        c.ws.close();
        return closed;
      }));
      for (let at = 0; at < affected.length; at += 100) {
        const reconnecting = affected.slice(at, at + 100).map(c => {
          c.sync = { ...Promise.withResolvers(), missing: new Set(c.next.keys()) };
          const ws = new WebSocket(c.ws.url);
          ws.binaryType = 'arraybuffer';
          ws.onerror = c.ws.onerror;
          ws.onmessage = c.ws.onmessage;
          c.ws = ws;
          return c.sync.promise;
        });
        await Promise.race([aborted.promise, Promise.all(reconnecting)]);
      }
      result.recoveryMs = performance.now() - start;
      server.send('recovered');
      result.resumed = await Promise.race([aborted.promise, response()]);
      assert.equal(result.resumed, affected.length);
      pending = Promise.withResolvers();
      pending.target = received + edges;
      for (const [i, c] of clients.entries()) publish(i, c, rounds + 1);
      await Promise.race([aborted.promise, pending.promise]);
      for (const c of clients) for (const n of c.next.values()) assert.equal(n, rounds + 2);
    }
    result.deliveryMs = {
      player: latency(player, (edges - spectatorEdges) * rounds),
      spectator: latency(spectator, spectatorEdges * rounds),
      lastRecipient: latency(lastRecipient, count * rounds)
    };
    console.log(JSON.stringify({ clients: total, players: count, spectators, worlds: 1, dense, delta, batch, compact, messages, payloadBytes, rounds, targetRate: rate, bytes: 32, ...result,
      inputsPerSecond: Math.round(count * rounds * 1000 / result.ms) }));
  } finally {
    for (const c of clients) c.ws.close();
    if (server.connected) server.disconnect();
  }
}
