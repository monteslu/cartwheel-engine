import { connect } from 'node:net';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRelay } from '../tools/cwrelay.mjs';

const relay=await startRelay({port:0,slots:2});
const world=await startRelay({port:0,world:true});
const dir=mkdtempSync(join(tmpdir(),'cw-websocket-'));
try {
  const dump=join(dir,'result.json');
  const child=spawn('build/native/tests/unit/unit_net',[],{stdio:['ignore','ignore','pipe'],timeout:30000,
    env:{...process.env,CW_SIMULATE:'1',CW_FRAMES:'3',CW_WORKERS:'0',CW_DEBUG_DUMP:dump,
      CW_TEST_WORLD:'ws://127.0.0.1:'+world.port+'/grid',CW_TEST_WS_ROOM:'ws://127.0.0.1:'+relay.port+'/test',SDL_VIDEODRIVER:'invalid',SDL_AUDIODRIVER:'invalid'}});
  let log='';
  child.stderr.on('data',d=>{log=(log+d).slice(-65536);});
  const code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});
  assert.equal(code,0,log);
  assert.equal(JSON.parse(readFileSync(dump))['unit.failed'],0,log);
  assert.equal(world.stats.joined,2);
  assert.equal(world.stats.forwarded,7);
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
  await world.close();
  await relay.close();
  rmSync(dir,{recursive:true,force:true});
}
