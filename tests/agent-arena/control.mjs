// Transport control for the grader. No engine or game is under test.
import {createServer,createConnection} from 'node:net';
import {createInterface} from 'node:readline';
const [role,id,port]=process.argv.slice(2);
const read=(input,callback)=>createInterface({input}).on('line',s=>callback(JSON.parse(s)));
const send=(stream,value)=>stream.write(JSON.stringify(value)+'\n');
const reply=value=>send(process.stdout,value);
if(role==='server') {
  const scores=[0,0,0,0],responses=new Map();
  let awarded=false,online=[];
  const server=createServer(socket=>read(socket,({id,round,claim,resume})=>{
    if(resume) return send(socket,{restored:scores});
    responses.set(id,socket);
    if(claim&&id<=4&&(!awarded||process.env.CW_TEST_DOUBLE==='1')) {
      scores[id-1]++;
      awarded=true;
    }
    if(responses.size===(round===3?4:5)) {
      for(const peer of responses.values()) send(peer,{round,scores});
      online=[...responses.keys()].filter(id=>id!==5).sort();
      responses.clear();
      awarded=false;
    }
  }));
  server.listen(0,'127.0.0.1',()=>reply({port:server.address().port}));
  read(process.stdin,({round})=>reply({round,scores,online}));
} else {
  let socket,pending,restored;
  read(process.stdin,cmd=>{
    if(cmd.disconnect) {
      socket.destroy();
      return reply({offline:true});
    }
    if(!socket||cmd.resume) {
      socket=createConnection({host:'127.0.0.1',port:Number(port)});
      read(socket,message=>{
        if(message.restored) {
          restored=message.restored;
          send(socket,{...pending,id:Number(id),resume:false});
        } else {
          reply({...message,restored});
          restored=undefined;
        }
      });
    }
    pending=cmd;
    send(socket,{...cmd,id:Number(id)});
  });
}
