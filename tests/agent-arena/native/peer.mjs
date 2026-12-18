// Headless Three.js scoreboard. The relay owns all awards and resume state.
import assert from 'node:assert/strict';
import {on} from 'node:events';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';

const pkg=process.env.THREE_JS_DIR || '../../../deps/three.c/build/three-r187/package';
const {name,version}=JSON.parse(readFileSync(join(pkg,'package.json')));
assert.equal(name,'three');
assert.equal(version,'0.187.0');
const THREE=await import(pathToFileURL(join(pkg,'build/three.module.js')));
const scene=new THREE.Scene();
for (let i=0;i<4;i++) {
  const bar=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial());
  bar.position.x=i*2;
  scene.add(bar);
}
function apply(data) {
  assert.equal(data.length,5);
  scene.children.forEach((bar,i)=>{
    bar.scale.y=data[i+1];
    bar.position.y=bar.scale.y/2;
  });
  scene.updateMatrixWorld();
  return scene.children.map(bar=>bar.scale.y);
}

const [id,port]=process.argv.slice(2).map(Number),camera=id===5;
const url='ws://127.0.0.1:'+port+'/flag'+(camera?'?spectate=1':'');
let ws,inbox,ticket,slot;
async function receive() {
  const {value,done}=await inbox.next();
  if (done) return null;
  const packet=Buffer.from(value[0].data);
  assert(packet.length>=5);
  return packet;
}
function snapshot(packet) {
  if (camera && packet[0]===1) return packet.subarray(9);
  if (!camera && packet[0]===10 && packet.readUInt32LE(1)===slot) return packet.subarray(17);
}
async function connect(resume) {
  ws=new WebSocket(url);
  ws.binaryType='arraybuffer';
  inbox=on(ws,'message',{close:['close']});
  const ready=await receive();
  assert(ready.length===5 && ready[0]===3);
  ws.send(resume?ticket:Uint8Array.of(0));
  const hello=await receive();
  assert(hello.length===21 && hello[0]===(resume?4:camera?8:9));
  if (resume) assert.equal(hello.readUInt32LE(1),slot);
  slot=hello.readUInt32LE(1);
  ticket=hello.subarray(5);
  if (!resume) return;
  let data;
  for (;;) {
    const packet=await receive();
    if (packet[0]===6) break;
    data=snapshot(packet)??data;
  }
  assert.equal(data?.length,5);
  return data;
}
for await (const line of createInterface({input:process.stdin})) {
  const {disconnect,claim,round,resume}=JSON.parse(line);
  if (disconnect) {
    ws.close();
    ws=null;
    console.log(JSON.stringify({offline:true}));
    continue;
  }
  const result={round};
  let restored;
  if (!ws) restored=await connect(resume);
  const request=Uint8Array.of(0x49,round+1,0,0,0,id,round,Number(claim));
  if (camera && claim) {
    ws.send(request);
    while (await receive()) {} // Relay must disconnect a spectator sending input.
    restored=await connect(true);
  }
  if (resume) {
    assert.equal(restored[0],round-1,'missed round');
    result.restored=apply(restored);
  }
  ws.send(camera?new Uint8Array(4):request);
  let synced=!camera;
  if (camera && restored?.[0]===round) result.scores=apply(restored);
  while (!synced || !result.scores) {
    const packet=await receive();
    assert(packet,'unexpected disconnect');
    if (packet[0]===6) synced=true;
    const data=snapshot(packet);
    if (data?.[0]!==round) continue;
    if (!camera) assert.equal(packet.readUInt32LE(13),round+1);
    result.scores=apply(data);
  }
  console.log(JSON.stringify(result));
}
ws?.close();
