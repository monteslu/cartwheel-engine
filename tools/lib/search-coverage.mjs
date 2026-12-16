// State coverage is projected onto explicit gameplay fields. Ticks and RNG
// counters are usually poor choices because they change on every step.
import { progressFields, progressFailure } from './progress.mjs';
export function coverageTracker(plan) {
  if(plan.coverage!==undefined && (!plan.coverage || typeof plan.coverage!=='object' ||
      Array.isArray(plan.coverage) || !Object.keys(plan.coverage).length)) throw Error('Expected coverage field widths');
  const widths=Object.entries(plan.coverage??{});
  const rules=plan.limits??[];
  if(!widths.every(([,v])=>Number.isFinite(v) && v>0) ||
     !Array.isArray(rules) || !rules.every(r=>r && typeof r.field==='string' &&
       Object.keys(r).every(k=>k==='field' || ['min','max','maxGain'].includes(k) && Number.isFinite(r[k])) &&
       Object.keys(r).length>1 && !(r.min>r.max) && !(r.maxGain<0)))
    throw Error('Invalid coverage or limits');
  const fields=[...widths.map(([k])=>k),...rules.map(r=>r.field),...progressFields(plan.progress)];
  const states=new Map(),transitions=new Set(),stalls=[];
  const key=state=>widths.map(([k,w])=>{
    const bucket=Math.floor(state[k]/w);
    if(!Number.isSafeInteger(bucket)) throw Error('Invalid coverage bucket for '+k);
    return bucket;
  }).join(',');
  function observe(result,row) {
    for(const rule of rules) {
      const v=row.state[rule.field], before=result.last?.state[rule.field];
      const reason=v<rule.min?'min':v>rule.max?'max':v-before>rule.maxGain?'maxGain':null;
      if(reason && !result.failure) {
        result.failure={...row,violation:{field:rule.field,reason,limit:rule[reason],actual:v,
          ...(reason==='maxGain'?{before}: {})}};
      }
    }
    if (!result.failure && plan.progress && row.frame>=(plan.start??1)) {
      const failure=progressFailure(row,plan.progress,result.windows??=[]);
      if (failure) result.failure={...row,violation:{...failure,reason:'progress'}};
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
      children.every(c=>!c.changed && !c.failure && !c.hit)) stalls.push(route);
  }
  function report() {
    return widths.length?{fields:widths.map(([k])=>k),states:[...states.values()],transitions:transitions.size,
      stalledRoutes:stalls}:undefined;
  }
  return {fields,observe,sample,expanded,report};
}
