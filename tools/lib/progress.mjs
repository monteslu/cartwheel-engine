// Deadlines measure elapsed replay frames. Count only contiguous active
// windows. Checkpoints share immutable observations and copy mutable indexes.
import { debugField as field, validFlows, integer } from './limits.mjs';
const object=o=>o && typeof o==='object' && !Array.isArray(o);
export function condition(c) {
  return object(c) && field(c.field) && Object.keys(c).length===2 &&
    ['equals','atLeast','atMost'].some(k=>Number.isFinite(c[k]));
}
export function progressFields(rules=[]) {
  if (!Array.isArray(rules) || !rules.every(r=>object(r) && field(r.field) &&
      Object.keys(r).every(k=>['field','within','delta','when','from'].includes(k)) &&
      Number.isSafeInteger(r.within) && r.within>0 && Number.isFinite(r.delta) && r.delta!==0 &&
      (r.from===undefined || Number.isSafeInteger(r.from) && r.from>0) &&
      (r.when===undefined || condition(r.when)))) throw Error('Invalid progress rule');
  return rules.flatMap(r=>r.when?[r.field,r.when.field]:[r.field]);
}
function value(row,k) {
  const n=row.state[k];
  if (!Number.isFinite(n)) throw Error('Expected numeric progress field '+k+' at frame '+row.frame);
  return n;
}
export function progressFailure(row,rules,windows) {
  if (!rules) return;
  for (let i=0;i<rules.length;i++) {
    const {field,when,within,delta}=rules[i];
    if (row.frame<rules[i].from) continue;
    if (when) {
      const v=value(row,when.field);
      if (('equals' in when && v!==when.equals) || v<when.atLeast || v>when.atMost) {
        windows[i]=undefined;
        continue;
      }
    }
    const actual=value(row,field), start=windows[i];
    const gained=start && actual-start.baseline;
    if (!start || (delta>0 ? gained>=delta : gained<=delta)) {
      windows[i]={from:row.frame,baseline:actual};
    } else if (row.frame-start.from>=within) {
      return {frame:row.frame,tick:row.tick,field,op:'progress',...start,within,delta,
        expected:start.baseline+delta,actual};
    }
  }
}

// Each state owns its departure balance and streak. An index can grow
// with the number of distinct states, so bound it and never evict silently.
export const rewardStateLimit=4096;
export function branchWindows(windows) {
  return windows.map(w=>w instanceof Map ? new Map(w) : w);
}

function validReturn({field:balance,returnTo,returnFields,returnBuckets}) {
  if (returnTo!==undefined && (!object(returnTo) || !Object.keys(returnTo).length ||
      !Object.entries(returnTo).every(([k,n])=>field(k) && k!==balance && Number.isFinite(n)))) return false;
  if (returnFields!==undefined && (!Array.isArray(returnFields) || !returnFields.length ||
      !returnFields.every(field))) return false;
  if (returnBuckets!==undefined && (!object(returnBuckets) || !Object.keys(returnBuckets).length ||
      !Object.entries(returnBuckets).every(([k,w])=>field(k) && Number.isFinite(w) && w>0))) return false;
  const keys=[...Object.keys(returnTo??{}),...returnFields??[],...Object.keys(returnBuckets??{})];
  return keys.length>0 && new Set(keys).size===keys.length && !keys.includes(balance);
}

export function rewardFields(rules=[]) {
  if (!Array.isArray(rules) || !rules.every(r=>object(r) && field(r.field) &&
      Object.keys(r).every(k=>['field','returnTo','returnFields','returnBuckets','minGain','cycles','from','flows','mode','within'].includes(k)) &&
      (r.mode===undefined || r.mode==='return' || r.mode==='stay') &&
      (r.within===undefined || Number.isSafeInteger(r.within) && r.within>0) &&
      validReturn(r) && (r.flows===undefined || validFlows(r)) &&
      Number.isSafeInteger(r.minGain) && r.minGain>0 &&
      Number.isSafeInteger(r.cycles) && r.cycles>=2 && r.cycles<=256 &&
      (r.from===undefined || Number.isSafeInteger(r.from) && r.from>0)))
    throw Error('Invalid reward loop rule');
  return rules.flatMap(r=>[r.field,...Object.keys(r.returnTo??{}),...r.returnFields??[],...Object.keys(r.returnBuckets??{}),...Object.keys(r.flows??{})]);
}

// Compare with both the last payout and the balance before departure.
// Stay rules instead track one contiguous visit and count payments above
// its running net peak. Never mutate a streak shared by timeline branches.
export function rewardFailure(row,rules,windows,offset=0) {
  if (!rules) return;
  for (const [i,{field,returnTo={},returnFields=[],returnBuckets,flows,minGain,cycles,mode,within,from=1}] of rules.entries()) {
    if (row.frame<from) continue;
    const actual=value(row,field);
    if (!Number.isSafeInteger(actual)) throw Error('Expected integer balance for '+field+' at frame '+row.frame);
    // Compare balances after subtracting legitimate cumulative payouts.
    // Apply the same adjustment to the previous high-water mark so a
    // spend and refund between visits cannot create a second gain.
    let accounted=0;
    for (const [name,rate] of Object.entries(flows??{})) {
      const count=integer(row.state[name],name,row.frame);
      accounted=integer(accounted+integer(rate*count,name,row.frame),field,row.frame);
    }
    const net=integer(actual-accounted,field,row.frame);
    let home=true;
    for (const [key,n] of Object.entries(returnTo)) if (value(row,key)!==n) home=false;
    const slot=offset+i,stay=mode==='stay';
    if (!home) {
      if(stay) windows[slot]=undefined;
      continue;
    }
    let prior=windows[slot],index,key,values,position;
    if (returnFields.length || returnBuckets) {
      if(!stay) index=windows[slot]??=new Map();
      values=returnFields.map(k=>value(row,k));
      if (returnBuckets) {
        // Group coordinates for lookup. Retain raw observations for the replay.
        position=Object.fromEntries(Object.keys(returnBuckets).map(name=>{
          const n=value(row,name);
          values.push(integer(Math.floor(n/returnBuckets[name]),name,row.frame));
          return [name,n];
        }));
      }
      key=JSON.stringify(values);
      if(index) prior=index.get(key);
      if (!prior && index && index.size>=rewardStateLimit)
        throw Error('Reward loop exceeded '+rewardStateLimit+' states for '+field+' at frame '+row.frame+
          '. Use fewer fields, wider buckets or constrain returnTo.');
    }
    if(stay && prior && (prior.key!==key || row.frame!==prior.frame+1)) prior=undefined;
    let trips=prior?.trips??[];
    if (prior && (stay || row.frame>prior.frame+1)) {
      const last=trips.at(-1);
      const peak=stay?prior.peak:Math.max(prior.net,last?.net??last?.actual??prior.net);
      const baseline=integer(peak+accounted,field,row.frame);
      const gain=actual-baseline;
      if (!Number.isSafeInteger(gain)) throw Error('Unsafe loop gain for '+field+' at frame '+row.frame);
      if(gain>=minGain) {
        if(within!==undefined) trips=trips.filter(t=>row.frame-t.through<=within);
        trips=[...trips,{from:prior.frame,through:row.frame,before:prior.balance,baseline,actual,gain,
          ...(flows?{net,accounted}:{}),...(position?{departure:prior.position,arrival:position}:{})}];
      } else if(!stay) trips=[];
      if (trips.length===cycles) return {frame:row.frame,tick:row.tick,field,op:'rewardLoop',
        returnTo:returnFields.length ? {...returnTo,...Object.fromEntries(returnFields.map((k,j)=>[k,values[j]]))} : returnTo,
        ...(returnBuckets?{returnBuckets:Object.fromEntries(Object.entries(returnBuckets).map(([name,width],j)=>
          [name,{width,index:values[returnFields.length+j]}]))}:{}),
        ...(mode?{mode}:{}),...(within!==undefined?{within}:{}),
        minGain,cycles,from:trips[0].from,actual,trips,...(flows?{flows}:{})};
    }
    const current={frame:row.frame,balance:actual,net,trips,position};
    if(stay) {
      current.key=key;
      current.peak=Math.max(net,prior?.peak??net);
    }
    if (index) index.set(key,current);
    else windows[slot]=current;
  }
}
