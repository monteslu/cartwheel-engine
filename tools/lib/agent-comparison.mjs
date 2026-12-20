import {pairedScores} from './paired-trials.mjs';

// Reverse each permutation once. Every pair then runs in both orders,
// even when the trial count cannot divide evenly across starting positions.
export function orderFor(count,block,trials=3) {
  if(count===2) return block%2?[1,0]:[0,1]; // preserve existing schedule IDs
  // Keep the original pilot schedule byte-compatible. Larger studies
  // reverse consecutive trials, balancing each task to within one trial.
  const span=trials===3?3:1;
  const group=Math.floor(block/span);
  const shift=(Math.floor(group/2)*span+block%span)%count;
  const order=Array.from({length:count},(_,slot)=>{
    // Williams design. Alternate forward and backward from the start.
    const index=slot%2?(slot+1)/2:count-slot/2;
    return (index+shift)%count;
  });
  return group%2?order.reverse():order;
}

function median(values) {
  if(!values.length) return null;
  values.sort((a,b)=>a-b);
  const i=Math.floor(values.length/2);
  return values.length%2?values[i]:(values[i-1]+values[i])/2;
}

// Two marginal medians can come from disjoint successes. Require both
// resource savings in the very same trial, with both submissions accepted.
function jointCounts() {
  const side=()=>({lower:0,halfOrLess:0,thirdOrLess:0});
  return {left:side(),right:side(),tradeoff:0,tied:0};
}

function countResources(summary,a,b) {
  const x=a.elapsedMs,y=b.elapsedMs;
  const m=a.inputTokens+a.outputTokens,n=b.inputTokens+b.outputTokens;
  if(x===y || m===n) { summary.tied++; return; }
  if((x<y)!==(m<n)) { summary.tradeoff++; return; }
  const side=x<y?summary.left:summary.right;
  side.lower++;
  const time=Math.min(x,y),tokens=Math.min(m,n);
  if(time*2<=Math.max(x,y) && tokens*2<=Math.max(m,n)) side.halfOrLess++;
  if(time*3<=Math.max(x,y) && tokens*3<=Math.max(m,n)) side.thirdOrLess++;
}

// Each trial is one paired observation. Never pair a best run with an
// unrelated trial, and never treat a fast rejection as a speedup.
export function compareEngines(engines,attempts,{intervals=false}={}) {
  const byEngine=engines.map(({name})=>new Map(attempts
    .filter(a=>a.engine===name).map(a=>[a.task+'/'+a.trial,a])));
  const comparisons=[];
  for(let i=0;i<engines.length;i++) for(let j=i+1;j<engines.length;j++) {
    const left=byEngine[i],right=byEngine[j];
    const elapsed=[],tokens=[],frame=[],pairs=[],jointSavings=jointCounts();
    let leftOnly=0,rightOnly=0,neither=0;
    for(const [id,a] of left) {
      const b=right.get(id);
      if(!b || b.promptHash!==a.promptHash) throw Error('Unmatched observation '+id);
      if(intervals) pairs.push([a,b]);
      if(a.accepted && b.accepted) {
        countResources(jointSavings,a,b);
        elapsed.push(a.elapsedMs/b.elapsedMs);
        tokens.push((a.inputTokens+a.outputTokens)/(b.inputTokens+b.outputTokens));
        frame.push(a.p95Ms/b.p95Ms);
      } else if(a.accepted) leftOnly++;
      else if(b.accepted) rightOnly++;
      else neither++;
    }
    comparisons.push({left:engines[i].name,right:engines[j].name,
      ...(intervals?{paired:pairedScores(pairs)}:{}),
      both:elapsed.length,leftOnly,rightOnly,neither,jointSavings,
      medianLeftOverRight:{elapsedMs:median(elapsed),tokens:median(tokens),p95Ms:median(frame)}});
  }
  return comparisons;
}

// Every task has the same trial count. Keep all paired trials
// together and retain zero scores for failures when omitting a task.
export function scoreSensitivity(byTask) {
  const results=[];
  const names=byTask[0].sides.map(s=>s.name);
  const sign=x=>Math.abs(x)<1e-10?0:Math.sign(x);
  for(let i=0;i<names.length;i++) for(let j=i+1;j<names.length;j++) {
    const gaps=byTask.map(({sides})=>sides[i].score-sides[j].score);
    const total=gaps.reduce((a,b)=>a+b,0);
    const gap=total/gaps.length;
    const without=byTask.map(({task},k)=>{
      const remaining=(total-gaps[k])/(gaps.length-1);
      return {task,gap:remaining,orderChanged:sign(remaining)!==sign(gap)};
    });
    results.push({left:names[i],right:names[j],gap,without});
  }
  return results;
}
