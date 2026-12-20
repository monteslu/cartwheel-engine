// Keep the last nine trace frames for delayed timestamp query results.
// The first also closes the final measured start-to-start interval.
import assert from 'node:assert/strict';

export const drain=9;
export function gpuTraversal(events,window) {
  function counter(name) {
    const values=events.filter(e=>e.ph==='C' && e.tid===0 && e.name==='geometry.'+name).map(e=>e.args.value);
    assert.equal(values.length,window+drain,name);
    return values;
  }
  const rendered=counter('render_frame');
  const slots=[0,1,2,3].map(i=>({source:counter('source'+i),ms:counter('ms'+i)}));
  const supported=counter('timer_supported'),submitted=counter('submitted');
  const pending=new Map(),samples=[];
  let available=false;
  for(const [i,id] of rendered.entries()) {
    assert(Number.isSafeInteger(id) && (!i || id>rendered[i-1]));
    if(i<window) pending.set(id,i);
    assert([0,1].includes(supported[i]),"GPU timer never initialized");
    if(supported[i]!==1) continue;
    available=true;
    for(const {source,ms} of slots) {
      if(!source[i] || source[i]<rendered[0]) continue;
      assert(source[i]<id,'timing must refer to a previous render');
      if(source[i]>rendered[window-1]) continue;
      const index=pending.get(source[i]);
      assert.notEqual(index,undefined,'duplicate or unknown timing');
      assert(Number.isFinite(ms[i]) && ms[i]>=0);
      samples.push({renderFrame:source[i],gpuMs:ms[i],submitted:submitted[index],lag:i-index});
      pending.delete(source[i]);
    }
  }
  const result={available,measured:samples.length,missing:window-samples.length};
  if(!available) return result;
  assert(samples.length>0,"GPU timing enabled but no query resolved");
  samples.sort((a,b)=>a.gpuMs-b.gpuMs);
  // Sparse results are insufficient evidence for tail latency.
  if(samples.length<window*.95) return result;
  const quantile=p=>samples[Math.floor(samples.length*p)].gpuMs;
  return {...result,median:quantile(.5),p95:quantile(.95),p99:quantile(.99),max:samples.at(-1).gpuMs,
    slowest:samples.at(-1)};
}
