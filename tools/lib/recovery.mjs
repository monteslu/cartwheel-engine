export const maxStallProbes=8;

// Keep standalone diagnostic branches aligned with the search script.
export function appendAction(input,frame,{frames,hold=frames,...event}) {
  input.push({...event,frame});
  if(hold<frames) input.push({frame:frame+hold});
  return frame+frames;
}

export function searchTemporal({start=1,temporal}) {
  return temporal?.map(r=>({...r,from:Math.max(start,r.from??1)}));
}

// Enumerate continuations by action count. Single actions have already
// been tested by coverageTracker before it reports a stalled prefix.
export function recoveryOptions(plan) {
  const r=plan.recovery;
  if (r===undefined) return;
  if (!plan.coverage || !r || typeof r!=='object' ||
      Object.keys(r).some(k=>!['depth','budget','required','cycles'].includes(k)) ||
      !Number.isInteger(r.depth) || r.depth<2 || r.depth>64 ||
      !Number.isInteger(r.budget) || r.budget<1 || r.budget>10000 ||
      (r.cycles!==undefined && typeof r.cycles!=='boolean') ||
      (r.required!==undefined && typeof r.required!=='boolean'))
    throw Error('Recovery needs coverage, depth 2..64, budget 1..10000 and optional booleans required and cycles');
  return r;
}

// Grow only the current suffix. A large action alphabet should not allocate
// the full Cartesian product before the first trial has even run.
function* continuations(count,depth) {
  for (let size=2;size<=depth;size++) {
    const suffix=Array(size).fill(0);
    for (;;) {
      yield suffix.slice();
      let i=size-1;
      while (i>=0 && ++suffix[i]===count) suffix[i--]=0;
      if (i<0) break;
    }
  }
}

export async function recover(options,stalls,count,probe,{workers=1,commit=value=>value}={}) {
  if(!Number.isInteger(workers) || workers<1 || workers>32) throw Error('Invalid recovery worker count');
  const routes=stalls.map(prefix=>({prefix,status:'incomplete',trials:[]}));
  const work=routes.map(()=>continuations(count,options.depth));
  let trials=0,active=routes.map((_,i)=>i);
  // Share a single budget round-robin so one hard prefix cannot monopolise it.
  while (active.length && trials<options.budget) {
    // Never launch a later suffix before determining if this prefix escaped.
    const fits=active.length<=workers;
    for (let i=0;i<active.length && trials<options.budget;) {
      const batch=[];
      while(i<active.length && batch.length<workers && trials+batch.length<options.budget) {
        const index=active[i++],item=routes[index];
        const next=work[index].next();
        if (next.done) { item.status='exhausted'; continue; }
        batch.push({item,index,suffix:next.value});
      }
      if(!batch.length) break;
      // Drain outstanding simulations on error before closing any workers.
      const results=await Promise.allSettled(batch.map(async({item,index,suffix},lane)=>
        probe(item.prefix,suffix,index,lane,fits && trials+batch.length<options.budget)));
      for(const [lane,{item,index,suffix}] of batch.entries()) {
        const output=results[lane];
        if(output.status==='rejected') throw output.reason;
        const result=await commit(output.value,index);
        trials++;
        item.trials.push({suffix,frames:result.frames,quit:result.quit,violation:result.violation});
        if (result.escape) {
          item.status='recovered';
          item.escape={suffix,...result.escape};
        }
      }
    }
    active=active.filter(i=>routes[i].status==='incomplete');
  }
  // Only look ahead after the shared budget stops the entire round.
  // The product can exceed the safe integer range even for two actions.
  let total=0n;
  for (let size=2;size<=options.depth;size++) total+=BigInt(count)**BigInt(size);
  for (const [i,item] of routes.entries()) {
    if (item.status==='incomplete') {
      const next=work[i].next();
      if (next.done) item.status='exhausted';
      else item.nextSuffix=next.value;
    }
    if (item.status!=='recovered') item.remaining=String(total-BigInt(item.trials.length));
  }
  const summary={continuationsPerPrefix:String(total),depth:options.depth,budget:options.budget,trials,required:options.required??false,
    recovered:0,exhausted:0,incomplete:0};
  for (const item of routes) summary[item.status]++;
  return {summary,routes};
}

// Find a subdivision separating a pair of simultaneous observations.
// Prefer unit buckets for counters before subdividing below one. Preserve
// the safe-integer bucket invariant even for fields with a large offset.
export function separatingWidth(width,a,b) {
  if(a===b || Math.floor(a/width)!==Math.floor(b/width)) return;
  const integer=Number.isInteger(width) && Number.isInteger(a) && Number.isInteger(b);
  while(width>0) {
    width=integer && width>1 && width<2 ? 1 : width/2;
    const left=Math.floor(a/width),right=Math.floor(b/width);
    if(!Number.isSafeInteger(left) || !Number.isSafeInteger(right)) return;
    if(left!==right) return width;
  }
}
