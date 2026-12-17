import assert from 'node:assert/strict';
import { matchmaker } from '../tools/matchmaker.mjs';
import { startRelay } from '../tools/cwrelay.mjs';

for (const opts of [{match:1},{match:9},{match:3,slots:2},{match:2,world:true}])
  assert.throws(() => startRelay(opts),RangeError);
const wait = matchmaker(2);
const entries = [];
for (let i=0; i<64; ++i)
  entries.push(wait('/full',()=>{},()=>assert.fail('unexpected start'),false));
assert.equal(wait('/full',()=>{},()=>{},false),null);
for (const entry of entries) entry.cancel();
const reopened = wait('/full',()=>{},()=>{},true);
assert(reopened);
reopened.cancel();

const relay = await startRelay({port:0,match:2});
const clients = [];
function join(path = '/arena', server = relay) {
  const ws = new WebSocket('ws://127.0.0.1:'+server.port+path);
  clients.push(ws);
  ws.binaryType = 'arraybuffer';
  let next = Promise.withResolvers();
  const messages = [];
  function push(packet) {
    messages.push(packet);
    next.resolve();
  }
  ws.onmessage = ({data}) => push([...new Uint8Array(data)]);
  ws.onclose = () => push(null);
  async function read(expected) {
    if (!messages.length) {
      const timer = setTimeout(() => next.reject(Error('timeout waiting for '+expected)),3000);
      try { await next.promise; } finally { clearTimeout(timer); }
    }
    assert.deepEqual(messages.shift(),expected);
    if (!messages.length) next = Promise.withResolvers();
  }
  const send = bytes => ws.send(Uint8Array.from(bytes));
  return {
    read, send, ready: flag => send([255,82,+flag]),
    queue: (waiting,ready,self) => read([255,81,waiting,ready,2,+self]),
    async matched(slot) {
      await read([255,87,slot,slot+1]);
      await read([255,74,1-slot]);
    },
    async close() { ws.close(); await read(null); },
  };
}
try {
  const a = join('/arena?ready=0');
  await a.queue(1,0,false);
  const outside = join('/other');
  await outside.queue(1,1,true);
  a.ready(true);
  await a.queue(1,1,true);
  a.ready(false);
  await a.queue(1,0,false);
  const quit = join();
  await quit.queue(2,1,true);
  await a.queue(2,1,false);
  await quit.close();
  await a.queue(1,0,false);
  const b = join();
  await b.queue(2,1,true);
  await a.queue(2,1,false);
  const c = join();
  await b.matched(0);
  await c.matched(1);
  await a.queue(1,0,false);
  a.ready(true);
  await a.queue(1,1,true);
  const d = join();
  await a.matched(0);
  await d.matched(1);
  assert.equal(relay.rooms.size,2);
  a.send([254,11]);
  c.send([0,22]);
  await d.read([0,11]);
  await b.read([1,22]);
  await d.close();
  await a.read([255,76,1]);
  const e = join();
  await e.queue(1,1,true);
  const f = join();
  await e.matched(0);
  await f.matched(1);
  assert.equal(relay.rooms.size,3);
  assert.equal(relay.stats.forwarded,2);
  const bad = join('/invalid');
  await bad.queue(1,1,true);
  bad.send([0,123]);
  await bad.read(null);
  await outside.close();
  await a.close();
  await b.close();
  await c.read([255,76,0]);
  await c.close();
  await e.close();
  await f.read([255,76,0]);
  await f.close();
  assert.equal(relay.rooms.size,0);
  console.log('ok   readiness, cancellation, pool isolation, concurrent matches and no mid-game replacement');
} finally {
  for (const ws of clients) ws.close();
  await relay.close();
}

const expiring = await startRelay({port:0,match:2,waitMs:150});
try {
  for (let i=0; i<2; ++i) {
    const waiting = join('/short',expiring);
    await waiting.queue(1,1,true);
    await waiting.read(null);
    assert.equal(expiring.stats.joined,0);
  }
  console.log('ok   lobby capacity and timeout release waiting slots');
} finally { await expiring.close(); }
