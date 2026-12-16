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
