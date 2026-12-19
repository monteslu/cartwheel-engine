// Each checkpoint can shallow-copy windows. Never mutate a prior rule state.
import { condition } from './progress.mjs';
import { debugField } from './limits.mjs';

export const temporalOps={
  response:['when','then','within'], sequence:['steps','by'],
  transitions:['field','allow'], dwell:['when','min','max'], cooldown:['when','spacing']
};
const positive=n=>Number.isSafeInteger(n) && n>0;
export function temporalFields(rules=[],frames) {
  if(!Array.isArray(rules)) throw Error('Expected temporal rules');
  return rules.flatMap((r,i)=>{
    const invalid=()=>{throw Error('Invalid temporal rule '+i)};
    if(!r || !Object.hasOwn(temporalOps,r.op) ||
        (r.from!==undefined && !positive(r.from)) ||
        !Object.keys(r).every(k=>k==='op'||k==='from'||temporalOps[r.op].includes(k))) invalid();
    switch(r.op) {
      case 'sequence':
        if(!Array.isArray(r.steps)||!r.steps.length||!r.steps.every(condition)||
            !positive(r.by)||r.by>frames||r.by-(r.from??1)+1<r.steps.length) invalid();
        return r.steps.map(s=>s.field);
      case 'transitions':
        if(!debugField(r.field)||!Array.isArray(r.allow)||!r.allow.every(pair=>
          Array.isArray(pair)&&pair.length===2&&pair.every(Number.isFinite))) invalid();
        return [r.field];
      case 'response':
        if(!condition(r.then)||!positive(r.within)) invalid();
        break;
      case 'cooldown':
        if(!positive(r.spacing)) invalid();
        break;
      case 'dwell':
        if(!positive(r.min)||!positive(r.max)||r.max<r.min) invalid();
        break;
      default: invalid();
    }
    if(!condition(r.when)) invalid();
    return r.then?[r.when.field,r.then.field]:[r.when.field];
  });
}

export function temporalFailure(row,rules,windows,offset) {
  if(!rules) return;
  const {frame,tick,state}=row;
  function value(field) {
    if(!Number.isFinite(state[field])) throw Error('Expected numeric field '+field+' at frame '+frame);
    return state[field];
  }
  function matches(p) {
    const n=value(p.field);
    return 'equals' in p?n===p.equals:'atLeast' in p?n>=p.atLeast:n<=p.atMost;
  }
  for(const [rule,r] of rules.entries()) {
    if(frame<(r.from??1)) continue;
    const slot=offset+rule, prior=windows[slot];
    const fail=(field,expected,actual,extra)=>({op:r.op,rule,frame,tick,field,expected,actual,...extra});
    if(r.op==='sequence') {
      const index=prior??0;
      if(index===r.steps.length) continue;
      const next=windows[slot]=index+Number(matches(r.steps[index]));
      if(frame===r.by && next<r.steps.length) {
        const step=r.steps[next];
        return fail(step.field,step,value(step.field),{step:next});
      }
    } else if(r.op==='transitions') {
      const n=windows[slot]=value(r.field);
      if(prior!==undefined && prior!==n && !r.allow.some(([a,b])=>a===prior&&b===n))
        return fail(r.field,r.allow.filter(([a])=>a===prior).map(([,b])=>b),n,{from:prior});
    } else {
      const active=matches(r.when),start=active&&!prior?.active;
      if(r.op==='response') {
        const pending=prior?.pending??(start?frame:undefined);
        const done=matches(r.then);
        if(!done && pending!==undefined && frame-pending>=r.within)
          return fail(r.then.field,r.then,value(r.then.field),{trigger:pending});
        windows[slot]={active,pending:done?undefined:pending};
      } else {
        const since=start?frame:prior?.since;
        if(r.op==='cooldown' && start && prior?.since!==undefined && frame-prior.since<r.spacing)
          return fail(r.when.field,r.spacing,frame-prior.since,{previousStart:prior.since});
        if(r.op==='dwell') {
          const length=frame-since+Number(active);
          if(active && length>r.max || !active && prior?.active && length<r.min)
            return fail(r.when.field,{min:r.min,max:r.max},length,{since});
        }
        windows[slot]={active,since};
      }
    }
  }
}

// Prefix recordings cannot certify a sequence whose deadline is still ahead.
// Retain the complete set of fields so a shorter recording can be rechecked.
export function temporalPrefix(plan,frames) {
  return plan.temporal?.filter(r=>r.op!=='sequence'||r.by<=frames);
}

// A truncated recording can end with an active obligation. Report only
// observations made through this prefix, even if a longer route was tried.
export function pendingTemporal(plan,windows,frame) {
  if(!plan.temporal?.length) return;
  const offset=(plan.progress?.length??0)+(plan.assertions?.length??0)+(plan.rewardLoops?.length??0);
  const pending=[];
  for(const [rule,r] of plan.temporal.entries()) {
    const state=windows?.[offset+rule], op=r.op;
    if(frame<r.from) pending.push({rule,op,from:r.from});
    else if(op==='sequence' && (state??0)<r.steps.length)
      pending.push({rule,op,step:state??0,by:r.by});
    else if(op==='response' && state?.pending!==undefined)
      pending.push({rule,op,trigger:state.pending,by:state.pending+r.within});
    else if(op==='dwell' && state?.active && frame-state.since+1<r.min)
      pending.push({rule,op,since:state.since,through:state.since+r.min-1});
  }
  if(pending.length) return pending;
}
