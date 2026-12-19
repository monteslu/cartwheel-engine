import { connect } from 'node:net';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import arena from '../tools/arena-rules.mjs';
import { startRelay } from '../tools/cwrelay.mjs';

const relay=await startRelay({port:0,slots:2});
const transfer=await startRelay({port:0,slots:2,match:2,resumeMs:10000});
const rejoin=await startRelay({port:0,slots:2,match:2,resumeMs:10000});
const world=await startRelay({port:0,world:true});
const sessions=await startRelay({port:0,match:8});
const match=await startRelay({port:0,match:2});
const auth=await startRelay({port:0,world:true,authority:arena});
const watch=await startRelay({port:0,world:true,slots:1,spectators:1,delta:true});
const resume=await startRelay({port:0,world:true,slots:2,resumeMs:10000,delta:true});
const dir=mkdtempSync(join(tmpdir(),'cw-websocket-'));
try {
  const dump=join(dir,'result.json');
  const child=spawn('build/native/tests/unit/unit_net',[],{stdio:['ignore','ignore','pipe'],timeout:30000,
    env:{...process.env,CW_SIMULATE:'1',CW_FRAMES:'3',CW_WORKERS:'0',CW_DEBUG_DUMP:dump,
      CW_TEST_TRANSFER_REJOIN:'ws://127.0.0.1:'+transfer.port+'/snapshot',
      CW_TEST_REJOIN:'ws://127.0.0.1:'+rejoin.port+'/rejoin',
      CW_TEST_MATCH_SESSIONS:'ws://127.0.0.1:'+sessions.port+'/eight',
      CW_TEST_MATCH:'ws://127.0.0.1:'+match.port+'/duel?ready=0',
      CW_TEST_AUTHORITY:'ws://127.0.0.1:'+auth.port+'/arena',
      CW_TEST_WATCH:'ws://127.0.0.1:'+watch.port+'/camera',
      CW_TEST_RESUME:'ws://127.0.0.1:'+resume.port+'/resume',
      CW_TEST_WORLD:'ws://127.0.0.1:'+world.port+'/grid',CW_TEST_WS_ROOM:'ws://127.0.0.1:'+relay.port+'/test',SDL_VIDEODRIVER:'invalid',SDL_AUDIODRIVER:'invalid'}});
  let log='';
  child.stderr.on('data',d=>{log=(log+d).slice(-65536);});
  const code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});
  assert.equal(code,0,log);
  assert.equal(JSON.parse(readFileSync(dump))['unit.failed'],0,log);
  assert.equal(auth.stats.joined,2);
  assert.equal(match.stats.forwarded,1);
  assert.equal(sessions.stats.joined,8);
  assert.equal(resume.stats.resumed,1);
  assert.equal(resume.stats.joined,2);
  assert.equal(world.stats.joined,3);
  assert.equal(world.stats.forwarded,7 + 320 + 1 + 4 + 2);
  assert.equal(transfer.stats.joined,2);
  assert.equal(transfer.stats.resumed,1);
  assert.ok(transfer.stats.bytes>=524305);
  assert.match(log,/ws transfer: restored/);
  console.log(log.split('\n').find(line=>line.includes('ws transfer: restored')));
  assert.equal(rejoin.stats.joined,2);
  assert.equal(rejoin.stats.resumed,1);
  assert.equal(sessions.stats.joined,8);
  assert.ok(sessions.stats.bytes >= 7 * 1024 * 1024);
  console.log('ok   gameplay arrived before the 1 MiB snapshot on all seven WebSocket peers');
  assert.equal(relay.stats.joined,3);
  assert.equal(relay.stats.forwarded,4);
  // Force a TCP EOF without sending a WebSocket close frame.
  const peer=connect(relay.port,'127.0.0.1');
  try {
    peer.write(['GET /eof HTTP/1.1','Host: localhost','Upgrade: websocket','Connection: Upgrade',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==','Sec-WebSocket-Version: 13','',''].join('\r\n'));
    const signal=AbortSignal.timeout(3000);
    const [response]=await once(peer,'data',{signal});
    assert.match(response.toString(),/^HTTP\/1\.1 101/);
    assert.equal(relay.rooms.get('/eof').size,1);
    peer.end();
    await once(peer,'end',{signal});
    assert.equal(relay.rooms.has('/eof'),false);
  } finally { peer.destroy(); }
  console.log('ok   native WebSocket clients, full room refusal, packet limits, disconnect and slot reuse');
} finally {
  await transfer.close();
  await rejoin.close();
  await sessions.close();
  await match.close();
  await auth.close();
  await watch.close();
  await resume.close();
  await world.close();
  await relay.close();
  rmSync(dir,{recursive:true,force:true});
}

// Recover against a changed neighborhood in a full room.
assert.throws(() => startRelay({port:0,resumeMs:1}),RangeError);
assert.throws(() => startRelay({port:0,delta:true}),RangeError);
assert.throws(() => startRelay({port:0,spectators:1}),RangeError);
assert.throws(() => startRelay({port:0,world:true,spectators:-1}),RangeError);
const grid = await startRelay({port:0,world:true,slots:3,resumeMs:1500,spectators:2});
async function enter(request = [0], kind = 0, path = '/grid', server = grid) {
  const ws = new WebSocket('ws://127.0.0.1:' + server.port + path);
  ws.binaryType = 'arraybuffer';
  const queue = [];
  let wake;
  function push(msg) {
    queue.push(msg);
    wake?.();
  }
  ws.onmessage = ({data}) => push(Buffer.from(data));
  ws.onclose = () => push(null);
  async function read(expected, id) {
    if (!queue.length) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('timeout waiting for ' + expected)), 5000);
      wake = () => { clearTimeout(timer); wake = null; resolve(); };
    });
    const msg = queue.shift();
    if (expected === null) return assert.equal(msg, null);
    assert.equal(msg?.[0], expected);
    if (id !== undefined) assert.equal(msg.readUInt32LE(1), id);
    return msg;
  }
  assert.equal((await read(3, 0)).length, 5);
  ws.send(Uint8Array.from(request));
  const welcome = await read(kind);
  if (!welcome) return;
  assert.equal(welcome.length, 21);
  return {
    send: bytes => ws.send(Uint8Array.from(bytes)),
    id: welcome.readUInt32LE(1), ticket: welcome.subarray(5), read,
    watch: x => ws.send(Uint8Array.of(x,0,0,0)),
    move: (x, n) => ws.send(Uint8Array.of(x,0,0,0,n)),
    async close() { ws.close(); await read(null); },
  };
}
try {
  const a = await enter(), b = await enter(), c = await enter();
  await enter(a.ticket, null); // live owner
  a.move(0, 1);
  b.move(1, 2);
  await a.read(1, b.id);
  await b.read(1, a.id);
  await a.close();
  await enter([0], null); // no spare slot
  await enter(a.ticket, null, '/other');
  await enter(a.ticket.subarray(1), null);
  b.move(10, 3);
  await b.read(2, a.id);
  c.move(1, 4);
  await c.read(1, a.id);
  c.move(1, 5);
  // Wait for the relay to process c's second update before opening another TCP link.
  const deadline = Date.now() + 1000;
  while (grid.rooms.get('/grid').get(c.id).state[9] !== 5) {
    assert.ok(Date.now() < deadline);
    await new Promise(resolve => setImmediate(resolve));
  }
  const back = await enter(a.ticket, 4);
  assert.equal(back.id, a.id);
  assert.notDeepEqual(back.ticket, a.ticket);
  assert.equal((await back.read(5, a.id))[9], 1);
  assert.equal((await back.read(1, c.id))[9], 5);
  await back.read(6, a.id);
  await back.close();
  await enter(a.ticket, null); // old ticket after rotation
  await c.read(2, a.id); // grace expired
  await enter(back.ticket, null);
  const fresh = await enter();
  assert.notEqual(fresh.id, a.id);
  await fresh.close();
  const empty = await enter(fresh.ticket, 4);
  await empty.read(6, fresh.id); // no position published yet
  assert.equal(grid.stats.resumed, 2);
  assert.equal(grid.stats.left, 1);
  assert.equal(grid.stats.joined, 4);
  console.log('ok   spatial recovery, current neighborhood, rotation, room isolation, capacity and expiry');
  // Reuse one connection's staging area before any queued writes flush.
  // Cross both sides of the WebSocket length boundary and fill a group.
  const reader=await enter([0],0,'/frames?batch=1');
  const peer=grid.rooms.get('/frames').get(reader.id);
  const expected=[];
  for(const length of [125,126,1200,125]){
    const left=Buffer.alloc(10,17), right=Buffer.alloc(length-15,expected.length+1);
    left[0]=right[0]=1;
    const bytes=Buffer.alloc(length);
    bytes[0]=11;
    bytes.writeUInt16LE(left.length,1);
    left.copy(bytes,3);
    bytes.writeUInt16LE(right.length,13);
    right.copy(bytes,15);
    expected.push(bytes);
    peer.send(left);
    peer.send(right);
    peer.send(Buffer.from([6,0,0,0,0]));
  }
  for(const bytes of expected){
    assert.deepEqual(await reader.read(11),bytes);
    await reader.read(6,0);
  }
  await reader.close();
  console.log('ok   grouped frames preserve 125, 126 and 1200 bytes across staging buffer reuse');
  const path='/cameras', url=path+'?spectate=1';
  const player=await enter([0],0,path);
  const cam=await enter([0],8,url), other=await enter([0],8,url);
  await enter([0],null,url);
  cam.watch(2);
  await cam.read(6,cam.id);
  other.watch(2);
  await other.read(6,other.id);
  player.move(3,11);
  await cam.read(1,player.id);
  await other.read(1,player.id);
  await cam.close();
  await enter(cam.ticket,null,path);
  player.move(3,21);
  await other.read(1,player.id);
  const resumed=await enter(cam.ticket,4,url);
  assert.equal(resumed.id,cam.id);
  assert.notDeepEqual(resumed.ticket,cam.ticket);
  assert.equal((await resumed.read(5,cam.id)).readInt16LE(5),2);
  assert.equal((await resumed.read(1,player.id))[9],21);
  await resumed.read(6,cam.id);
  // Player admission remains available at the camera limit. A spectator
  // sending game bytes must be disconnected without publishing to anyone.
  const second=await enter([0],0,path);
  other.move(2,99);
  await other.read(null);
  second.move(3,22);
  await player.read(1,second.id);
  await resumed.read(1,second.id);
  await second.read(1,player.id);
  await player.close();
  await enter(player.ticket,null,url);
  const playerBack=await enter(player.ticket,4,path);
  await playerBack.read(5,player.id);
  await playerBack.read(1,second.id);
  await playerBack.read(6,player.id);
  await resumed.close();
  const grouped=await enter(resumed.ticket,4,url+'&batch=1');
  await grouped.read(5,cam.id);
  function checkPair(packet,kind) {
    const ids = [];
    for (let i = 1; i < packet.length;) {
      const length = packet.readUInt16LE(i);
      assert.equal(length,kind === 1 ? 10 : 5);
      assert.equal(packet[i+2],kind);
      ids.push(packet.readUInt32LE(i+3));
      i += length + 2;
    }
    assert.deepEqual(ids,[player.id,second.id]);
  }
  checkPair(await grouped.read(11),1);
  await grouped.read(6,cam.id);
  grouped.watch(10);
  checkPair(await grouped.read(11),2);
  await grouped.read(6,cam.id);
  grouped.watch(2);
  checkPair(await grouped.read(11),1);
  await grouped.read(6,cam.id);
  second.send([3,0,0,0,...Array(1191).fill(42)]);
  const full = await grouped.read(1,second.id);
  assert.equal(full.length,1200);
  assert.equal(full[1199],42);
  assert.deepEqual(await playerBack.read(1,second.id),full);
  // Resume into mixed lengths, then revisit two equally sized snapshots.
  await grouped.close();
  const packed=await enter(grouped.ticket,4,url+'&batch=2');
  await packed.read(5,cam.id);
  await packed.read(1,player.id);
  assert.deepEqual(await packed.read(1,second.id),full);
  await packed.read(6,cam.id);
  second.move(3,31);
  await packed.read(1,second.id);
  packed.watch(10);
  checkPair(await packed.read(11),2);
  await packed.read(6,cam.id);
  packed.watch(2);
  const same=await packed.read(12);
  assert.equal(same.readUInt16LE(1),9);
  assert.equal(same.length,21);
  assert.deepEqual([same.readUInt32LE(3),same[11],same.readUInt32LE(12),same[20]],[player.id,21,second.id,31]);
  await packed.read(6,cam.id);
  console.log('ok   grouped recovery, camera order, full-size snapshots and mixed links');
  console.log('ok   spectator invisibility, independent capacity, camera recovery and role separation');
} finally { await grid.close(); }

assert.throws(() => startRelay({authority:arena}),TypeError);
assert.throws(() => startRelay({world:true,authority:arena,hz:0}),RangeError);
const game = await startRelay({port:0,world:true,authority:arena,resumeMs:5000,spectators:1,delta:true});
try {
  const join = (path='/play') => enter([0],9,path,game);
  const a = await join();
  const initial = await a.read(10,a.id);
  assert.equal(initial.readUInt32LE(13),0);
  const cam = await enter([0],8,'/play?spectate=1',game);
  cam.watch(1);
  await cam.read(1,a.id);
  await cam.read(6,cam.id);
  a.send([0x49,5,0,0,0,1]);
  const first = await a.read(10,a.id);
  assert.equal(first.readInt16LE(5),1);
  assert.equal((await cam.read(1,a.id)).readInt16LE(5),1);
  a.send([0x49,5,0,0,0,2]);
  a.send([0x49,4,0,0,0,2]);
  a.send([0x49,6,0,0,0,1]);
  const second = await a.read(10,a.id);
  assert.equal(second.readInt16LE(5),2);
  assert.equal(second.readUInt32LE(13),6);
  assert.equal(second[17],1);
  assert.equal(second.readInt8(18),-2);
  assert.deepEqual((await cam.read(1,a.id)).subarray(9),second.subarray(17));
  await a.close();
  const back = await enter(a.ticket,4,'/play',game);
  const restored = await back.read(10,a.id);
  assert.deepEqual(restored.subarray(13),second.subarray(13));
  await back.read(6,a.id);
  back.send([0x49,6,0,0,0,1]);
  back.send([0x49,7,0,0,0,2]);
  assert.equal((await back.read(10,a.id)).readInt16LE(5),1);
  const other = await join('/other');
  assert.equal((await other.read(10,other.id)).readInt8(18),2);
  other.move(17,255); // client-supplied position and score
  await other.read(null);
  for (const bytes of [[0x49,0,0,0,0], [0x49,1,0,0,0,...Array(257).fill(1)]]) {
    const bad = await join('/bad'+bytes.length);
    await bad.read(10,bad.id);
    bad.send(bytes);
    await bad.read(null);
  }
  cam.send([0x49,1,0,0,0,1]);
  await cam.read(1,a.id);
  await cam.read(null);
  console.log('ok   authoritative input, camera, resume, stale packets, invalid frames and separate rooms');
} finally { await game.close(); }
