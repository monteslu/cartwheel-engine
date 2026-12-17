// Run only reviewed adapters in an isolated workspace. One loopback TCP
// bridge per client lets the game keep its own framing and wire protocol.
import {spawn} from 'node:child_process';
import {createServer,createConnection} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {gradeArena,stages} from './lib/agent-arena.mjs';

const [manifest,out,...extra]=process.argv.slice(2);
if(!manifest||!out||extra.length) throw Error('Usage: agent-arena.mjs ADAPTER.json NEW_DIR');
const config=JSON.parse(readFileSync(manifest));
mkdirSync(out);
const children=[],servers=[],sockets=new Set(),fail=Promise.withResolvers();
const data={version:1,delayMs:50,rounds:[]};
let closing=false;
function launch(role,...args) {
  if(closing) throw Error('Arena closed');
  const cmd=role==='client' ? config.clients?.[args[0]]??config.client : config.server;
  if(!Array.isArray(cmd)||!cmd.length||!cmd.every(s=>typeof s==='string')) throw Error('Invalid '+role);
  const child=spawn(cmd[0],[...cmd.slice(1),...args.map(String)],{
    cwd:dirname(resolve(manifest)),stdio:['pipe','pipe','inherit']});
  children.push(child);
  child.on('error',fail.reject);
  child.stdin.on('error',fail.reject);
  child.once('exit',()=>{if(!closing) fail.reject(Error('Unexpected exit of '+role));});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  return async command=>{
    if(command) child.stdin.write(JSON.stringify(command)+'\n');
    const {value,done}=await lines.next();
    if(done) throw Error('Adapter closed stdout');
    return JSON.parse(value);
  };
}
function track(socket) {
  sockets.add(socket);
  socket.on('close',()=>sockets.delete(socket));
  socket.on('error',e=>{if(!closing) fail.reject(e);});
  socket.setNoDelay();
  return socket;
}
async function play() {
  const server=launch('server'),{port}=await server();
  if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid loopback port');
  const peers=[];
  for(let id=1;id<=5;id++) {
    if(closing) return;
    const peer={id,connection:0,sent:0,received:0};
    const bridge=createServer(front=>{
      track(front);
      const back=track(createConnection({host:'127.0.0.1',port}));
      peer.connection++;
      peer.front=front;
      peer.back=back;
      function forward(from,to,key) {
        from.on('data',chunk=>{
          // Delay each chunk independently so throughput does not depend on packet boundaries.
          delay(50).then(()=>{
            if(!to.destroyed&&!from.destroyed) {
              peer[key]+=chunk.length;
              if(!to.write(chunk)) {
                from.pause();
                to.once('drain',()=>from.resume());
              }
            }
          });
        });
        from.on('close',()=>to.destroy());
      }
      forward(front,back,'sent');
      forward(back,front,'received');
    });
    servers.push(bridge);
    bridge.listen(0,'127.0.0.1');
    await once(bridge,'listening');
    peer.ask=launch('client',id,bridge.address().port);
    peers.push(peer);
  }
  for(const [round,{players,claims}] of stages.entries()) {
    if(round===3) {
      const peer=peers[3];
      peer.front.destroy();
      peer.back.destroy();
      if(!(await peer.ask({disconnect:true})).offline) throw Error('Client failed to disconnect');
    }
    const clients=await Promise.all([...players,5].map(async id=>{
      const peer=peers[id-1],{sent,received}=peer,start=performance.now(),claim=claims.includes(id);
      const result=await peer.ask({round,claim,resume:round===4&&id===4});
      if(result.round!==round) throw Error('Wrong observation round');
      return {id,claim,scores:result.scores,restored:result.restored,connection:peer.connection,
        sent:peer.sent-sent,received:peer.received-received,ms:performance.now()-start};
    }));
    const result=await server({round});
    if(result.round!==round) throw Error('Wrong server round');
    data.rounds.push({server:result.scores,online:result.online,clients});
  }
  const report=gradeArena(data);
  console.log(JSON.stringify(report));
  if(!report.ok) process.exitCode=1;
}
const timer=setTimeout(()=>fail.reject(Error('Arena timed out')),60000);
try {
  await Promise.race([fail.promise,play()]);
} finally {
  closing=true;
  clearTimeout(timer);
  for(const server of servers) server.close();
  for(const socket of sockets) socket.destroy();
  for(const child of children) child.kill('SIGKILL');
  writeFileSync(join(out,'rounds.json'),JSON.stringify(data,null,2)+'\n');
}
