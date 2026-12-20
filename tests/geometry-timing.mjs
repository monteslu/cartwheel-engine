// CPU controls for late, out-of-order and missing timestamp queries.
import assert from 'node:assert/strict';
import {drain,gpuTraversal} from './lib/geometry-timing.mjs';

const window=100;
function trace({support=1,skip=0,duplicate=false}={}) {
  const events=[];
  const counter=(name,value)=>events.push({ph:'C',tid:0,name:'geometry.'+name,args:{value}});
  for(let i=0;i<window+drain;i++) {
    counter('render_frame',100+i);
    counter('timer_supported',support);
    counter('submitted',1000+i);
    for(let j=0;j<4;j++) {
      // Four queries arrive together, newest first. The last batch
      // is in the drain, after the measured window.
      const source=i-1-j;
      const available=i%4===0 && source>=skip && source<window;
      counter('source'+j,available?100+source+(duplicate && j===1?1:0):0);
      counter('ms'+j,available?100-source:0);
    }
  }
  return gpuTraversal(events,window);
}
assert.deepEqual(trace(),{available:true,measured:100,missing:0,median:51,p95:96,p99:100,max:100,
  slowest:{renderFrame:100,gpuMs:100,submitted:1000,lag:4}});
assert.equal(trace({skip:5}).max,95);
assert.deepEqual(trace({skip:6}),{available:true,measured:94,missing:6});
assert.deepEqual(trace({support:0,skip:100}),{available:false,measured:0,missing:100});
assert.throws(()=>trace({support:-1}),/never initialized/);
assert.throws(()=>trace({skip:100}),/no query resolved/);
assert.throws(()=>trace({duplicate:true}),/duplicate or unknown/);
console.log('ok   geometry GPU timer batches, late results, sparse data and disabled timers');
