// Dense loopback run. Every player sees every other player. Wait for all
// acknowledgements and all neighbor updates before sending the next round.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { startRelay } from './cwrelay.mjs';

const count = Number(process.argv[2] ?? 64), rounds = Number(process.argv[3] ?? 30);
assert(Number.isInteger(count) && count >= 2 && count <= 512);
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 1000);
const hz = 30;
const batch = process.argv.includes('--batch');

function rules() {
  return {
    spawn() { return {x:0, y:0, data:Buffer.alloc(32)}; },
    step(players) {
      for (const {state, input} of players) {
        if (!input) continue;
        assert.equal(input.length,1);
        assert.equal(input[0],1);
        state.data.writeUInt32LE(state.data.readUInt32LE() + 1);
      }
    },
  };
}

if (process.send && process.argv[4] === 'server') {
  const relay = await startRelay({port:0, world:true, authority:rules, hz, slots:count, delta:true});
  let cpu, forwarded, start;
  process.on('message', message => {
    if (message === 'start') {
      forwarded = relay.stats.forwarded;
      cpu = process.cpuUsage();
      start = performance.now();
      process.send('ready');
    } else {
      const usage = process.cpuUsage(cpu);
      process.send({ms:performance.now()-start, relayCpuMs:(usage.user+usage.system)/1000,
        relayRssBytes:process.memoryUsage.rss(), forwarded:relay.stats.forwarded-forwarded});
    }
  });
  process.on('disconnect', () => relay.close());
  process.send(relay.port);
} else {
  const child = fork(new URL(import.meta.url), [count,rounds,'server']);
  const signal = AbortSignal.timeout(120000);
  const response = async () => (await once(child,'message',{signal}))[0];
  const clients = [], views = [], ids = new Set(), times = [];
  const failed = Promise.withResolvers();
  signal.onabort = () => failed.reject(signal.reason);
  failed.promise.catch(()=>{});
  let messages = 0, round = 0, remaining = count*count, done = Promise.withResolvers();
  try {
    const port = await response();
    for (let i = 0; i < count; ++i) {
      const ws = new WebSocket('ws://127.0.0.1:'+port+'/dense'+(batch?'?batch=1':''));
      ws.binaryType = 'arraybuffer';
      clients.push(ws);
      const states = new Map();
      views.push(states);
      let own, tick;
      ws.onerror = () => failed.reject(Error('WebSocket error'));
      ws.onclose = () => failed.reject(Error('unexpected disconnect'));
      function receive(packet) {
        const kind = packet[0], id = packet.readUInt32LE(1);
        if (kind === 9) {
          assert(!own && id && !ids.has(id));
          ids.add(id);
          own = id;
          return;
        }
        assert(own && id);
        let state = states.get(id);
        if (id === own) {
          assert.equal(kind,10);
          if (round) assert.equal(state.readUInt32LE(),round-1);
          assert.equal(packet.readUInt32LE(13),round);
          const step = packet.readUInt32LE(9);
          if (round) assert(step > tick);
          tick = step;
          state = packet.subarray(17);
        } else if (!round) {
          assert.equal(kind,1);
          assert(!state);
          state = packet.subarray(9);
        } else {
          assert.equal(kind,7);
          assert.equal(packet.readUInt16LE(7),32);
          assert.equal(state.readUInt32LE(),round-1);
          packet.copy(state,packet.readUInt16LE(5),9);
        }
        assert.equal(state.length,32);
        assert.equal(state.readUInt32LE(),round);
        if (!round) assert(!states.has(id));
        states.set(id,state);
        if (!--remaining) done.resolve();
      }
      ws.onmessage = ({data}) => {
        try {
          const packet = Buffer.from(data);
          if (round) messages++;
          assert(packet.length <= 1200);
          if (packet[0] !== 11) return receive(packet);
          assert(batch);
          for (let pos = 1; pos < packet.length;) {
            const size = packet.readUInt16LE(pos);
            pos += 2;
            assert(size >= 5 && pos + size <= packet.length);
            receive(packet.subarray(pos,pos+size));
            pos += size;
          }
        } catch (error) { failed.reject(error); }
      };
    }
    await Promise.race([done.promise,failed.promise]);
    assert.equal(ids.size,count);
    for (const states of views) {
      assert.equal(states.size,count);
      for (const id of ids) assert(states.has(id));
    }
    child.send('start');
    assert.equal(await response(),'ready');
    for (round = 1; round <= rounds; ++round) {
      remaining = count*count;
      done = Promise.withResolvers();
      const input = Buffer.from([0x49,0,0,0,0,1]);
      input.writeUInt32LE(round,1);
      const start = performance.now();
      for (const ws of clients) ws.send(input);
      await Promise.race([done.promise,failed.promise]);
      times.push(performance.now()-start);
    }
    child.send('end');
    const stats = await response();
    assert.equal(stats.forwarded,count*(count-1)*rounds);
    times.sort((a,b)=>a-b);
    console.log(JSON.stringify({players:count, rounds, hz, batch, messages, acknowledgements:count*rounds,
      ...stats, p95RoundMs:times[Math.ceil(times.length*0.95)-1]}));
  } finally {
    for (const ws of clients) ws.close();
    if (child.connected) child.disconnect();
  }
}
