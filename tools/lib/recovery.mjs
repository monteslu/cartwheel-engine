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

export async function recover(options,stalls,count,probe) {
  const routes=stalls.map(prefix=>({prefix,status:'incomplete',trials:[]}));
  const work=routes.map(()=>continuations(count,options.depth));
  let trials=0;
  // Share a single budget round-robin so one hard prefix cannot monopolise it.
  while (trials<options.budget) {
    let advanced=false;
    for (let i=0;i<routes.length && trials<options.budget;i++) {
      const item=routes[i];
      if (item.status!=='incomplete') continue;
      const next=work[i].next();
      if (next.done) { item.status='exhausted'; continue; }
      advanced=true;
      const suffix=next.value;
      const result=await probe(item.prefix,suffix,i);
      trials++;
      item.trials.push({suffix,frames:result.frames,quit:result.quit,violation:result.violation});
      if (result.escape) {
        item.status='recovered';
        item.escape={suffix,...result.escape};
      }
    }
    if (!advanced) break;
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
