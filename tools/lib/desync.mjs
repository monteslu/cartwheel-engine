// Compare by confirmed simulation tick. Clocks, prediction depth and the
// number of times each peer simulated a tick are deliberately absent.
import {join} from 'node:path';
import {createReadStream,openSync,writeSync,closeSync,renameSync,rmSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {createGunzip} from 'node:zlib';
import {check} from './playtest.mjs';

const natural=n=>Number.isSafeInteger(n)&&n>=0;
const word=n=>natural(n)&&n<=0xffffffff;
const hex=(s,n)=>typeof s==='string'&&s.length===n&&/^[0-9a-f]+$/.test(s);
const schema=['dt','first','last','players','inputSize'];
function valid(r) {
  return r?.version===1 && Number.isFinite(r.dt) && r.dt>0 && natural(r.first) && natural(r.last) && r.first<=r.last &&
    natural(r.tick) && r.tick<=r.last && word(r.hash) && natural(r.treeTick) && hex(r.rng,32) &&
    natural(r.players) && r.players>=1 && r.players<=8 && natural(r.inputSize) && r.inputSize>=1 && r.inputSize<=32 &&
    ['known','used'].every(k=>Array.isArray(r[k]) && r[k].length===(r.tick?r.players:0) &&
      r[k].every(x=>hex(x,r.inputSize*2))) &&
    ['physics2d','physics3d'].every(k=>r[k]===undefined || hex(r[k],16)) &&
    Array.isArray(r.nodes) && r.nodes.length && r.nodes.every((n,i)=>typeof n?.type==='string' &&
      typeof n.name==='string' && (i?natural(n.parent)&&n.parent<i:n.parent===-1) && natural(n.index) &&
      Array.isArray(n.fields) && n.fields.every(f=>Array.isArray(f)&&f.length===4&&
        typeof f[0]==='string'&&typeof f[1]==='string'&&word(f[2])&&typeof f[3]==='string'));
}

async function* records(path) {
  const file=createReadStream(path);
  const input=path.endsWith('.gz')?file.pipe(createGunzip()):file;
  if(input!==file) file.on('error',e=>input.destroy(e));
  const lines=createInterface({input,crlfDelay:Infinity});
  let header,count=0;
  try {
    for await (const line of lines) {
      let row;
      try { row=JSON.parse(line); } catch {}
      header??=row;
      check(valid(row) && schema.every(k=>row[k]===header[k]) && row.tick===header.first+count,
        'Malformed or out-of-order rollback record','INVALID_TRACE',{path,line:count+1});
      count++;
      yield row;
    }
    check(header && count===header.last-header.first+1,'Missing confirmed rollback records','INVALID_TRACE',
      {path,line:count+1,expectedTick:header?header.first+count:undefined});
  } finally {
    lines.close();
    input.destroy();
    if(input!==file) file.destroy();
  }
}

function describe(nodes,i,field) {
  if(!nodes[i]) return null;
  const {name,type,index,parent}=nodes[i];
  const path=[];
  for(let j=i;j>=0;j=nodes[j].parent) path.push(nodes[j].name);
  const item={node:i,name,type,index,parent,path:path.reverse()};
  if(field) [item.owner,item.property,item.fingerprint,item.value]=field;
  return item;
}

function stateDifference(a,b) {
  for(const field of ['treeTick','rng'])
    if(a[field]!==b[field]) return {kind:field,left:a[field],right:b[field]};
  for(let i=0;i<Math.max(a.nodes.length,b.nodes.length);i++) {
    const x=a.nodes[i],y=b.nodes[i];
    if(!x||!y||x.type!==y.type||x.parent!==y.parent||x.index!==y.index)
      return {kind:'structure',left:describe(a.nodes,i),right:describe(b.nodes,i)};
    for(let j=0;j<Math.max(x.fields.length,y.fields.length);j++) {
      const f=x.fields[j],g=y.fields[j];
      if(!f||!g||f[0]!==g[0]||f[1]!==g[1]||f[2]!==g[2])
        return {kind:!f||!g||f[0]!==g[0]||f[1]!==g[1]?'schema':f[1]==='$private'?'private':'property',
          left:describe(a.nodes,i,f),right:describe(b.nodes,i,g)};
    }
  }
  for(const field of ['physics2d','physics3d','hash'])
    if(a[field]!==b[field]) return {kind:field,left:a[field]??null,right:b[field]??null};
}

export async function desync(left,right) {
  const a=records(left),b=records(right);
  let compared=0,first,last;
  try {
    for (;;) {
      const [x,y]=await Promise.all([a.next(),b.next()]);
      if(x.done&&y.done) return {match:true,compared,first,last};
      const l=x.value,r=y.value;
      check(l&&r&&schema.every(k=>l[k]===r[k]),'Use the same tick range, fixed step, player count and input size',
        'INVALID_TRACE',{line:compared+1});
      first??=l.first;
      last=l.tick;
      const inputs=[];
      for(let player=0;player<l.known.length;player++) {
        const known=[l.known[player],r.known[player]],used=[l.used[player],r.used[player]];
        if(known[0]!==known[1] || known[0]!==used[0] || known[1]!==used[1]) inputs.push({player,known,used});
      }
      const state=stateDifference(l,r);
      if(inputs.length||state) {
        const reason=inputs.some(x=>x.known[0]!==x.known[1])?'input':inputs.length?'prediction':'state';
        const difference={tick:last,inputTick:last?last-1:null,reason,inputs,state,hashes:[l.hash,r.hash]};
        check(false,'Rollback traces differ at confirmed tick '+last,'DIVERGED',
          {match:false,compared,first,difference});
      }
      compared++;
    }
  } finally {
    await Promise.allSettled([a.return(),b.return()]);
  }
}

// Only player bytes and hashes are needed to replay on a fresh world.
// Stream to a temporary file so invalid tails never yield playable files.
export async function netreplay(path,dir,used) {
  const source=used?'used':'known',file='game.cwr',tmp=join(dir,file+'.tmp');
  const fd=openSync(tmp,'wx');
  let checksum=2166136261,bytes=0,meta,staleTicks=0;
  function write(buf) {
    for(const byte of buf) checksum=Math.imul(checksum^byte,16777619)>>>0;
    let pos=0;
    while(pos<buf.length) {
      const n=writeSync(fd,buf,pos,buf.length-pos);
      check(n>0,'Short replay write','WRITE_FAILED');
      pos+=n;
    }
    bytes+=buf.length;
  }
  try {
    try {
      for await(const row of records(path)) {
        if(!meta) {
          const {players,inputSize,dt,first,last}=row;
          check(!first&&last>0&&28+last*(4+players*inputSize)<=0x7fffffff,
            'Replay needs tick zero, at least one step and a file under 2 GiB','INVALID_TRACE',{path});
          meta={players,inputSize,dt,ticks:last};
          const h=Buffer.alloc(20);
          h.write('CWR1');
          h[4]=players;
          h[5]=inputSize;
          h[6]=Number(!!used);
          h.writeUInt32LE(last,8);
          h.writeDoubleLE(dt,12);
          write(h);
        }
        if(row.used.some((s,i)=>s!==row.known[i])) staleTicks++;
        const inputs=Buffer.from(row[source].join(''),'hex');
        const packet=Buffer.alloc(inputs.length+4);
        inputs.copy(packet);
        packet.writeUInt32LE(row.hash,inputs.length);
        write(packet);
      }
      const trailer=Buffer.alloc(4);
      trailer.writeUInt32LE(checksum);
      write(trailer);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp,join(dir,file));
    return {file,format:'CWR1',source,staleTicks,bytes,...meta};
  } finally {
    rmSync(tmp,{force:true});
  }
}
