// Dense loopback. Default rounds wait for every acknowledgement and
// neighbor. --rate sends at a fixed cadence, allowing superseded inputs.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createHistogram } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { startRelay } from './cwrelay.mjs';

const {positionals,values} = parseArgs({allowPositionals:true,options:{
  batch:{type:'boolean'}, compact:{type:'boolean'}, rate:{type:'string'},
  'max-superseded':{type:'string'}, 'max-age-ms':{type:'string'}
}});
const server = process.send && positionals[2]==='server';
assert(positionals.length<=(server?3:2),'Expected player count and rounds');
const count=Number(positionals[0]??64), rounds=Number(positionals[1]??30);
assert(Number.isInteger(count) && count >= 2 && count <= 512);
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 1000);
const hz = 30;
const compact = !!values.compact, batch = compact || !!values.batch;
const rate = Number(values.rate??0);
assert(values.rate===undefined || (Number.isInteger(rate) && rate >= 1 && rate <= 120 && rounds/rate <= 90),
  'Use --rate 1..120 inputs per player per second for at most 90 seconds');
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
} else {
  const child = fork(new URL(import.meta.url), [count,rounds,'server',...(rate?['--rate',rate]:[])]);
  const signal = AbortSignal.timeout(120000);
  const response = async () => (await once(child,'message',{signal}))[0];
  const clients = [], views = [], ids = new Set(), times = [];
  const failed = Promise.withResolvers();
  signal.onabort = () => failed.reject(signal.reason);
  failed.promise.catch(()=>{});
  const strideSlots=rounds+1;
  const sent=new Float64Array((count+1)*strideSlots);
  const deliveries=new Uint16Array(sent.length), owners=[];
  // Age covers every scheduled input, including those replaced before
  // a tick. Each receiver must reach at least that sequence.
  const age = createHistogram();
  let scheduleStart;
  const ack = createHistogram(), last = createHistogram(), lag = createHistogram();
  let messages = 0, payloadBytes = 0, acknowledgements = 0, round = 0, remaining = count*count, done = Promise.withResolvers();
  try {
    const port = await response();
    for (let i = 0; i < count; ++i) {
      const ws = new WebSocket('ws://127.0.0.1:'+port+'/dense'+(compact?'?batch=2':batch?'?batch=1':''));
      ws.binaryType = 'arraybuffer';
      clients.push(ws);
      // This isolated relay allocates IDs 1..count without reconnects.
      // Keep all 32 bytes of each sender in one slab per receiver.
      const states = Buffer.alloc((count+1)*32);
      const seen = new Uint8Array(count+1);
      views.push(seen);
      let own, tick;
      ws.onerror = () => failed.reject(Error('WebSocket error'));
      ws.onclose = () => failed.reject(Error('unexpected disconnect'));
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
          if (round) assert(step>tick);
          tick=step;
          packet.copy(states,base,pos+17,end);
        } else if (!round) {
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
        if (!round) {
          assert.equal(sequence,0);
          assert(!seen[id]);
          seen[id]=1;
        } else {
          assert(sequence>previous && sequence<=round);
          if (rate) assert.equal(states.readUInt32LE(base+4),updates+1);
          else assert.equal(sequence,round);
          const slot=id*strideSlots+sequence;
          const start=sent[slot];
          assert(start>0 && start<=arrived);
          if (id===own) {
            acknowledgements++;
            sample(ack,arrived-start);
          }
          const received=++deliveries[slot];
          assert(received<=count);
          if (received===count) {
            sample(last,arrived-start);
            if (rate) for (let n=previous+1; n<=sequence; ++n)
              sample(age,arrived-(scheduleStart+(n-1)*1000/rate));
          }
        }
        if ((!round || !rate || sequence===rounds) && !--remaining) done.resolve();
      }
      ws.onmessage = ({data}) => {
        try {
          const arrived = performance.now();
          const packet = Buffer.from(data);
          if (round) { messages++; payloadBytes+=packet.length; }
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
        } catch (error) { failed.reject(error); }
      };
    }
    await Promise.race([done.promise,failed.promise]);
    assert.equal(ids.size,count);
    for (const seen of views) for (const id of ids) assert(seen[id]);
    child.send('start');
    assert.equal(await response(),'ready');
    const cpu = process.cpuUsage(), start = performance.now();
    scheduleStart=start;
    const wait = () => Promise.race([done.promise,failed.promise]);
    for (let sequence=1; sequence<=rounds; sequence++) {
      if (!rate || sequence===1) {
        remaining = count*count;
        done = Promise.withResolvers();
      }
      if (rate) {
        const due=start+(sequence-1)*1000/rate;
        while(performance.now()<due) await Promise.race([sleep(Math.max(1,due-performance.now())),failed.promise]);
        sample(lag,performance.now()-due);
      }
      round=sequence;
      const input = Buffer.alloc(rate?9:6,1);
      input[0]=0x49;
      input.writeUInt32LE(sequence,1);
      if(rate) input.writeUInt32LE(sequence,5);
      const began = performance.now();
      for (const [i,ws] of clients.entries()) {
        sent[owners[i]*strideSlots+sequence]=performance.now();
        ws.send(input);
      }
      if (!rate) {
        await wait();
        times.push(performance.now()-began);
      }
    }
    if (rate) await wait();
    const usage=process.cpuUsage(cpu);
    child.send('end');
    const stats = await Promise.race([response(),failed.promise]);
    // Strict per-recipient sequence order plus N copies rules out gaps
    // masked by duplicate deliveries. Superseded inputs must have zero.
    let accepted=0;
    for (const id of ids) assert.equal(deliveries[id*strideSlots+rounds],count);
    for (const n of deliveries) if (n) {
      assert.equal(n,count);
      accepted++;
    }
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
    console.log(JSON.stringify({ok:!violations.length,violations,ageMs,players:count,rounds,hz,batch,compact,rate,messages,acknowledgements,
      submitted:count*rounds,superseded:count*rounds-accepted,inputBytes:count*rounds*(rate?9:6),payloadBytes,
      clientCpuMs:(usage.user+usage.system)/1000,ackMs:summary(ack,accepted),lastRecipientMs:summary(last,accepted),
      sendLagMs:rate?summary(lag,rounds):undefined,...stats,p95RoundMs:times[Math.ceil(times.length*0.95)-1]}));
  } finally {
    for (const ws of clients) ws.close();
    if (child.connected) child.disconnect();
  }
}
