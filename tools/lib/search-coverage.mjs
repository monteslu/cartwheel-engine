import { temporalFailure, temporalFields } from './temporal.mjs';
import { limitFields, limitViolation } from './limits.mjs';
// State coverage is projected onto explicit gameplay fields. Ticks and RNG
// counters are usually poor choices because they change on every step.
import { progressFields, progressFailure, rewardFields, rewardFailure } from './progress.mjs';
function bucketKey(widths) {
  return state=>widths.map(([k,w])=>{
    const bucket=Math.floor(state[k]/w);
    if(!Number.isSafeInteger(bucket)) throw Error('Invalid coverage bucket for '+k);
    return bucket;
  }).join(',');
}

export function coverageTracker(plan,maxFrames) {
  if(plan.coverage!==undefined && (!plan.coverage || typeof plan.coverage!=='object' ||
      Array.isArray(plan.coverage) || !Object.keys(plan.coverage).length)) throw Error('Expected coverage field widths');
  const widths=Object.entries(plan.coverage??{});
  const rules=plan.limits;
  if (!widths.every(([,v])=>Number.isFinite(v) && v>0)) throw Error('Invalid coverage');
  const fields=[...widths.map(([k])=>k),...limitFields(rules),...progressFields(plan.progress),...rewardFields(plan.rewardLoops),...temporalFields(plan.temporal,maxFrames)];
  const states=new Map(),transitions=new Set(),stalls=[];
  const key=bucketKey(widths);
  function observe(result,row) {
    const violation=limitViolation(rules,row,result.last?.state);
    if (violation && !result.failure) result.failure={...row,violation};
    if (!result.failure && plan.progress && row.frame>=(plan.start??1)) {
      const failure=progressFailure(row,plan.progress,result.windows??=[]);
      if (failure) result.failure={...row,violation:{...failure,reason:'progress'}};
    }
    if (!result.failure && plan.rewardLoops && row.frame>=(plan.start??1)) {
      const failure=rewardFailure(row,plan.rewardLoops,result.windows??=[],plan.progress?.length??0);
      if (failure) result.failure={...row,violation:{...failure,reason:failure.op}};
    }
    if (!result.failure && plan.temporal) {
      const offset=(plan.progress?.length??0)+(plan.rewardLoops?.length??0);
      const failure=temporalFailure(row,plan.temporal,result.windows??=[],offset);
      if(failure) result.failure={...row,violation:{...failure,reason:failure.op}};
    }
    if(!widths.length) return;
    const current=key(row.state);
    if(current===result.bucket) return;
    // Immutable links keep branches isolated when copying a checkpoint.
    result.changes={bucket:current,frame:row.frame,prev:result.changes};
    result.bucket=current;
  }
  function sample(route,result,from) {
    if(!widths.length) return {};
    const before=states.size,edges=transitions.size;
    let changed=false;
    for(let n=result.changes;n;n=n.prev) {
      if(n.frame>=from && n.prev) changed=true;
      if(n.prev) transitions.add(n.prev.bucket+'>'+n.bucket);
      const prior=states.get(n.bucket);
      if(!prior || n.frame<prior.frame) states.set(n.bucket,{bucket:n.bucket.split(',').map(Number),frame:n.frame,route});
    }
    return {newStates:states.size-before,newTransitions:transitions.size-edges,changed};
  }
  function expanded(route,children) {
    if(widths.length && route.length && children.length===plan.actions.length &&
      children.every(c=>!c.quit && !c.changed && !c.failure && !c.hit)) stalls.push(route);
  }
  function report() {
    return widths.length?{fields:widths.map(([k])=>k),states:[...states.values()],transitions:transitions.size,
      stalledRoutes:stalls}:undefined;
  }
  return {fields,observe,sample,expanded,report};
}

// Build a graph at action boundaries. A projection can hide a timer or
// inventory flag, so these are candidates for further play, never proofs.
// Multiple prefixes can share a bucket. Any observed exit vetoes closure,
// and at least one prefix per bucket must have tried the whole action set.
export function actionCycles(attempts,coverage,count) {
  const bucket=bucketKey(Object.entries(coverage));
  const graph=new Map(), ends=new Map();
  for (const [index,{route,state,hit,quit,failure,changed}] of attempts.entries()) {
    const key=bucket(state);
    if (!graph.has(key)) graph.set(key,{key,out:new Map(),incoming:new Set(),moving:false});
    const node=graph.get(key);
    const path=route.join(',');
    ends.set(path,{node,route,children:0});
    if (route.length===1) continue;
    const parent=ends.get(path.slice(0,path.lastIndexOf(',')));
    const source=parent.node;
    if (hit || quit || failure) source.exit=true;
    if (!source.out.has(node)) source.out.set(node,index);
    node.incoming.add(source);
    source.moving ||= changed;
    if (++parent.children===count && (!source.prefix || parent.route.length<source.prefix.length))
      source.prefix=parent.route;
  }

  // Iterative Kosaraju traversal keeps long searches off the call stack.
  const order=[],seen=new Set();
  for (const root of graph.values()) {
    if (seen.has(root)) continue;
    seen.add(root);
    const stack=[root];
    while (stack.length) {
      const node=stack.at(-1);
      node.edges??=node.out.keys();
      const {value:next,done}=node.edges.next();
      if (done) order.push(stack.pop());
      else if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
  }
  seen.clear();
  const cycles=[];
  for (const root of order.reverse()) {
    if (seen.has(root)) continue;
    const group=new Set([root]);
    for (const node of group) {
      seen.add(node);
      for (const from of node.incoming) if (!seen.has(from)) group.add(from);
    }
    const nodes=[...group];
    // A static singleton already appears in stalledRoutes. Keep a singleton
    // if an action left the bucket mid-step and returned before it ended.
    if (!nodes.some(n=>n.moving) ||
        nodes.some(n=>n.exit || !n.prefix || [...n.out.keys()].some(to=>!group.has(to)))) continue;
    const index=new Map(nodes.map((node,i)=>[node,i]));
    cycles.push(nodes.map(n=>({bucket:n.key.split(',').map(Number),prefix:n.prefix,
      edges:[...n.out].map(([to,attempt])=>({to:index.get(to),attempt}))})));
  }
  return cycles;
}
