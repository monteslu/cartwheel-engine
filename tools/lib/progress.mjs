// Deadlines measure elapsed replay frames. Count only contiguous active
// windows. A checkpoint can copy the array because entries are immutable.
const field=k=>typeof k==='string' && /^[\w.-]+$/.test(k);
const object=o=>o && typeof o==='object' && !Array.isArray(o);
function condition(c) {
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

// A loop must leave the named state and return to it. Track both the last
// return and the last frame before departure so waiting for a payout or
// repeatedly spending and refunding one balance cannot count as farming.
export function rewardFields(rules=[]) {
  if (!Array.isArray(rules) || !rules.every(r=>object(r) && field(r.field) &&
      Object.keys(r).every(k=>['field','returnTo','minGain','cycles','from'].includes(k)) &&
      object(r.returnTo) && Object.keys(r.returnTo).length>0 &&
      Object.entries(r.returnTo).every(([k,n])=>field(k) && k!==r.field && Number.isFinite(n)) &&
      Number.isSafeInteger(r.minGain) && r.minGain>0 &&
      Number.isSafeInteger(r.cycles) && r.cycles>=2 && r.cycles<=256 &&
      (r.from===undefined || Number.isSafeInteger(r.from) && r.from>0)))
    throw Error('Invalid reward loop rule');
  return rules.flatMap(r=>[r.field,...Object.keys(r.returnTo)]);
}
export function rewardFailure(row,rules,windows,offset=0) {
  if (!rules) return;
  for (const [i,{field,returnTo,minGain,cycles,from=1}] of rules.entries()) {
    if (row.frame<from) continue;
    const actual=value(row,field);
    if (!Number.isSafeInteger(actual)) throw Error('Expected integer balance for '+field+' at frame '+row.frame);
    let home=true;
    for (const [key,n] of Object.entries(returnTo)) if (value(row,key)!==n) home=false;
    if (!home) continue;
    const slot=offset+i, prior=windows[slot];
    let trips=prior?.trips??[];
    if (prior && row.frame>prior.frame+1) {
      const baseline=Math.max(prior.balance,trips.at(-1)?.actual??prior.balance);
      const gain=actual-baseline;
      if (!Number.isSafeInteger(gain)) throw Error('Unsafe loop gain for '+field+' at frame '+row.frame);
      trips=gain<minGain ? [] : [...trips,{from:prior.frame,through:row.frame,before:prior.balance,baseline,actual,gain}];
      if (trips.length===cycles) return {frame:row.frame,tick:row.tick,field,op:'rewardLoop',
        returnTo,minGain,cycles,from:trips[0].from,actual,trips};
    }
    windows[slot]={frame:row.frame,balance:actual,trips};
  }
}
