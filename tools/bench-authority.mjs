// Dense loopback. Default rounds wait for every acknowledgement and
// neighbor. --rate sends at a fixed cadence, allowing superseded inputs.
// --workers N partitions sockets across N client threads in one relay room.
import assert from 'node:assert/strict';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { fork } from 'node:child_process';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createHistogram } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { startRelay } from './cwrelay.mjs';

const {positionals,values} = parseArgs({allowPositionals:true,options:{
  workers:{type:'string'}, batch:{type:'boolean'}, compact:{type:'boolean'}, rate:{type:'string'},
  'max-superseded':{type:'string'}, 'max-age-ms':{type:'string'}
}});
const server = process.send && positionals[2]==='server';
assert(positionals.length<=(server?3:2),'Expected player count and rounds');
const count=Number(positionals[0]??64), rounds=Number(positionals[1]??30);
assert(Number.isInteger(count) && count >= 2 && count <= 1024);
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 1000);
const hz = 30;
const compact = !!values.compact, batch = compact || !!values.batch;
const rate = Number(values.rate??0);
assert(values.rate===undefined || (Number.isInteger(rate) && rate >= 1 && rate <= 120 && rounds/rate <= 90),
  'Use --rate 1..120 inputs per player per second for at most 90 seconds');
const workers = Number(values.workers??1);
assert(Number.isInteger(workers) && workers>=1 && workers<=Math.min(16,count),
  'Use --workers 1..16 with at least one player per worker');
const maxAge = Number(values['max-age-ms']??Infinity);
const maxSuperseded = Number(values['max-superseded']??Infinity);
if (values['max-age-ms']!==undefined)
  assert(rate && Number.isFinite(maxAge) && maxAge>0,'Use --max-age-ms with --rate and a positive number');
if (values['max-superseded']!==undefined)
  assert(rate && values['max-superseded'].trim() && Number.isSafeInteger(maxSuperseded) && maxSuperseded>=0,
    'Use --max-superseded with --rate and a nonnegative integer');

const steps = createHistogram();
let consumed = 0, measuring = false;
function sample(histogram, ms) {
  histogram.record(Math.max(1, Math.round(ms * 1e6)));
}
function summary(histogram, expected) {
  assert.equal(histogram.count,expected);
  return {samples:expected,p50:histogram.percentile(50)/1e6,p95:histogram.percentile(95)/1e6,
    p99:histogram.percentile(99)/1e6,max:histogram.max/1e6};
}

function rules() {
  return {
    spawn() { return {x:0, y:0, data:Buffer.alloc(32)}; },
    step(players) {
      const start = performance.now();
      for (const {state, input} of players) {
        if (!input) continue;
        assert.equal(input.length,rate ? 4 : 1);
        if (rate) {
          // Echo the sequence inside the public snapshot as well as SELF.
          const sequence = input.readUInt32LE();
          assert(sequence > state.data.readUInt32LE());
          state.data.writeUInt32LE(sequence);
          state.data.writeUInt32LE(state.data.readUInt32LE(4)+1,4);
        } else {
          assert.equal(input[0],1);
          state.data.writeUInt32LE(state.data.readUInt32LE()+1);
        }
        consumed++;
      }
      if (measuring) sample(steps,performance.now()-start);
    },
  };
}

if (server) {
  const relay = await startRelay({port:0, world:true, authority:rules, hz, slots:count, delta:true});
  let cpu, forwarded, start;
  process.on('message', message => {
    if (message === 'start') {
      measuring = true;
      forwarded = relay.stats.forwarded;
      cpu = process.cpuUsage();
      start = performance.now();
      process.send('ready');
    } else {
      const usage = process.cpuUsage(cpu);
      process.send({ms:performance.now()-start, relayCpuMs:(usage.user+usage.system)/1000,
        relayRssBytes:process.memoryUsage.rss(), consumed, ruleStepMs:summary(steps,steps.count),
        forwarded:relay.stats.forwarded-forwarded});
    }
  });
  process.on('disconnect', () => relay.close());
  process.send(relay.port);
} else if (parentPort) {
  const group = connect(workerData, message=>parentPort.postMessage(message), error=>{throw error;});
  parentPort.on('message',group.send);
} else {
  await benchmark();
}

function shared(Type, length) {
  return new Type(new SharedArrayBuffer(length*Type.BYTES_PER_ELEMENT));
}

// Each receiver independently applies every delta. A worker records the last
// arrival only once every socket in its group has observed that sequence.
// No worker reads another's timing data while handling messages.
function connect({port,size,sent,ackAt,finished,lagAt},notify,fail) {
  const clients=[], views=[], ids=new Set(), owners=[];
  const strideSlots=rounds+1, deliveries=new Uint16Array(sent.length);
  let messages=0, payloadBytes=0, acknowledgements=0, observed=0;
  let playing=false, remaining=size*count;
  function complete() {
    remaining=size*count;
    if (!playing) {
      assert.equal(ids.size,size);
      for (const seen of views) for (let id=1;id<=count;id++) assert(seen[id]);
      playing=true;
      notify({owners});
    } else {
      notify({messages,payloadBytes,acknowledgements,observed});
    }
  }
  for (let i = 0; i < size; ++i) {
    const ws = new WebSocket('ws://127.0.0.1:'+port+'/dense'+(compact?'?batch=2':batch?'?batch=1':''));
    ws.binaryType = 'arraybuffer';
    clients.push(ws);
    // This isolated relay allocates IDs 1..count without reconnects.
    // Keep all 32 bytes of each sender in one slab per receiver.
    const states = Buffer.alloc((count+1)*32);
    const seen = new Uint8Array(count+1);
    views.push(seen);
    let own, tick;
    ws.onerror = () => fail(Error('WebSocket error'));
    ws.onclose = () => fail(Error('unexpected disconnect'));
    function receive(packet,arrived,pos,end,kind) {
      assert(end-pos>=5);
      const id = packet.readUInt32LE(pos+1);
      assert(id>0 && id<=count);
      if (kind===9) {
        assert(!own && !ids.has(id) && end-pos===5);
        ids.add(id);
        owners[i]=own=id;
        return;
      }
      assert(own);
      const base=id*32;
      const previous=states.readUInt32LE(base);
      const updates=states.readUInt32LE(base+4);
      if (id===own) {
        assert.equal(kind,10);
        assert.equal(end-pos,49);
        assert.equal(packet.readUInt32LE(pos+13),packet.readUInt32LE(pos+17));
        const step=packet.readUInt32LE(pos+9);
        if (playing) assert(step>tick);
        tick=step;
        packet.copy(states,base,pos+17,end);
      } else if (!playing) {
        assert.equal(kind,1);
        assert.equal(end-pos,41);
        packet.copy(states,base,pos+9,end);
      } else {
        assert.equal(kind,7);
        assert(end-pos>9);
        assert.equal(packet.readUInt16LE(pos+7),32);
        const offset=packet.readUInt16LE(pos+5);
        assert(offset+end-pos-9<=32);
        // Avoid constructing a Buffer view per neighbor in a group.
        for(let src=pos+9,dst=base+offset;src<end;src++) states[dst++]=packet[src];
      }
      const sequence=states.readUInt32LE(base);
      if (!playing) {
        assert.equal(sequence,0);
        assert(!seen[id]);
        seen[id]=1;
      } else {
        assert(sequence>previous && sequence<=rounds);
        if (rate) assert.equal(states.readUInt32LE(base+4),updates+1);
        else assert.equal(sequence,previous+1);
        const slot=id*strideSlots+sequence;
        if (id===own) {
          acknowledgements++;
          ackAt[slot]=arrived;
        }
        observed++;
        const received=++deliveries[slot];
        assert(received<=size);
        if (received===size) finished[slot]=arrived;
      }
      if ((!playing || !rate || sequence===rounds) && !--remaining) complete();
    }
    ws.onmessage = ({data}) => {
      try {
        const arrived = performance.now();
        const packet = Buffer.from(data);
        if (playing) { messages++; payloadBytes+=packet.length; }
        assert(packet.length <= 1200);
        if (packet[0]===12 || packet[0]===13) {
          const stride=packet.readUInt16LE(1);
          assert(compact && stride>=8 && packet.length>=3+2*stride && (packet.length-3)%stride===0);
          const kind=packet[0]===12?1:7;
          for(let pos=3;pos<packet.length;pos+=stride)
            receive(packet,arrived,pos-1,pos+stride,kind);
          return;
        }
        if (packet[0] !== 11) return receive(packet,arrived,0,packet.length,packet[0]);
        assert(batch);
        for (let pos = 1; pos < packet.length;) {
          const size = packet.readUInt16LE(pos);
          pos += 2;
          assert(size >= 5 && pos + size <= packet.length);
          receive(packet,arrived,pos,pos+size,packet[pos]);
          pos += size;
        }
      } catch (error) { fail(error); }
    };
  }

  return {
    send(sequence) {
      lagAt[sequence]=performance.now();
      const input = Buffer.alloc(rate?9:6,1);
      input[0]=0x49;
      input.writeUInt32LE(sequence,1);
      if(rate) input.writeUInt32LE(sequence,5);
      for (const [i,ws] of clients.entries()) {
        sent[owners[i]*strideSlots+sequence]=performance.now();
        ws.send(input);
      }
    },
    close() { for (const ws of clients) ws.close(); }
  };
}

async function benchmark() {
  const child = fork(new URL(import.meta.url), [count,rounds,'server',...(rate?['--rate',rate]:[])]);
  const signal = AbortSignal.timeout(120000);
  const groups=[], times=[], strideSlots=rounds+1;
  const failed=Promise.withResolvers();
  const fail=failed.reject;
  signal.onabort=()=>fail(signal.reason);
  child.on('error',fail);
  child.on('exit',code=>fail(Error('Relay exited: '+code)));
  const wait = promise=>Promise.race([promise,failed.promise]);
  const response = async () => (await wait(once(child,'message',{signal})))[0];
  // One writer per sender, including its acknowledgement. Read only after
  // the completion barrier. All threads use the same performance time origin.
  const sent=shared(Float64Array,(count+1)*strideSlots), ackAt=shared(Float64Array,sent.length);
  const age=createHistogram(), ack=createHistogram(), last=createHistogram(), lag=createHistogram();
  try {
    const port=await response();
    for(let i=0;i<workers;i++) {
      const size=Math.floor(count/workers)+(i<count%workers?1:0);
      const finished=shared(Float64Array,sent.length), lagAt=shared(Float64Array,strideSlots);
      const data={port,size,sent,ackAt,finished,lagAt};
      const group={finished,lagAt,next:Promise.withResolvers()};
      groups.push(group);
      const notify=message=>group.next.resolve(message);
      if(workers===1) Object.assign(group,connect(data,notify,fail));
      else {
        const worker=new Worker(new URL(import.meta.url),{workerData:data,argv:process.argv.slice(2)});
        worker.on('message',notify);
        worker.on('error',fail);
        worker.on('exit',code=>fail(Error('Client worker exited: '+code)));
        group.send=sequence=>worker.postMessage(sequence);
        group.close=()=>worker.terminate();
      }
    }
    const barrier=()=>wait(Promise.all(groups.map(g=>g.next.promise)));
    const ready=await barrier();
    assert.equal(new Set(ready.flatMap(g=>g.owners)).size,count);
    child.send('start');
    assert.equal(await response(),'ready');
    const cpu=process.cpuUsage(), start=performance.now();
    let totals;
    for(let sequence=1;sequence<=rounds;sequence++) {
      if (!rate || sequence===1) for(const g of groups) g.next=Promise.withResolvers();
      if (rate) {
        const due=start+(sequence-1)*1000/rate;
        while(performance.now()<due) await wait(sleep(Math.max(1,due-performance.now())));
      }
      const began=performance.now();
      for(const g of groups) g.send(sequence);
      if(!rate) {
        totals=await barrier();
        times.push(performance.now()-began);
      }
    }
    if(rate) totals=await barrier();
    const usage=process.cpuUsage(cpu), clientRssBytes=process.memoryUsage.rss();
    child.send('end');
    const stats=await response();
    const sum=key=>totals.reduce((total,g)=>total+g[key],0);
    const messages=sum('messages'), payloadBytes=sum('payloadBytes'), acknowledgements=sum('acknowledgements');
    if(rate) for(let n=1;n<=rounds;n++) {
      const due=start+(n-1)*1000/rate;
      let latest=0;
      for(const g of groups) {
        assert(g.lagAt[n]>=due);
        latest=Math.max(latest,g.lagAt[n]);
      }
      sample(lag,latest-due);
    }
    let accepted=0;
    for(let id=1;id<=count;id++) {
      let previous=0;
      for(let sequence=1;sequence<=rounds;sequence++) {
        const slot=id*strideSlots+sequence;
        const began=sent[slot], acknowledged=ackAt[slot];
        assert(began>0);
        let arrived=0;
        for(const g of groups) {
          const t=g.finished[slot];
          assert.equal(t!==0,acknowledged!==0,'missing group delivery or acknowledgement');
          if(t) assert(t>=began);
          arrived=Math.max(arrived,t);
        }
        if(!acknowledged) continue;
        assert(acknowledged>=began && acknowledged<=arrived);
        sample(ack,acknowledged-began);
        sample(last,arrived-began);
        if(rate) for(let n=previous+1;n<=sequence;n++)
          sample(age,arrived-(start+(n-1)*1000/rate));
        previous=sequence;
        accepted++;
      }
      assert.equal(previous,rounds);
    }
    // No partial copies of superseded sequences may hide between complete groups.
    assert.equal(sum('observed'),accepted*count,'unexpected partial deliveries');
    assert.equal(accepted,stats.consumed);
    assert.equal(acknowledgements,accepted);
    assert.equal(stats.forwarded,accepted*(count-1));
    if (!rate) assert.equal(accepted,count*rounds);
    times.sort((a,b)=>a-b);
    const ageMs = rate?summary(age,count*rounds):undefined;
    const violations=[];
    if (ageMs?.p95>maxAge) violations.push({key:'ageMs.p95',value:ageMs.p95,limit:maxAge});
    if (count*rounds-accepted>maxSuperseded)
      violations.push({key:'superseded',value:count*rounds-accepted,limit:maxSuperseded});
    if (violations.length) process.exitCode=1;
    console.log(JSON.stringify({ok:!violations.length,violations,ageMs,players:count,workers,rounds,hz,batch,compact,rate,messages,acknowledgements,
      submitted:count*rounds,superseded:count*rounds-accepted,inputBytes:count*rounds*(rate?9:6),payloadBytes,
      clientRssBytes,clientCpuMs:(usage.user+usage.system)/1000,ackMs:summary(ack,accepted),lastRecipientMs:summary(last,accepted),
      sendLagMs:rate?summary(lag,rounds):undefined,...stats,p95RoundMs:times[Math.ceil(times.length*0.95)-1]}));
  } finally {
    if (child.connected) child.disconnect();
    await Promise.all(groups.map(g=>g.close?.()));
  }
}
