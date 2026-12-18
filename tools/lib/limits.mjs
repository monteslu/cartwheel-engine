// Search and replay compare gains and flows to the preceding frame.
// The first frame establishes the baseline, even for a nonzero balance.
// Same zero-based numeric selector accepted by the debug fields command.
export function debugField(name) {
  const match=typeof name==='string' && /^([\w.-]+)(?:\[(0|[1-9]\d*)\])?$/.exec(name);
  return !!match && (match[2]===undefined || Number(match[2])<0xffffffff);
}
const bounds = ['min','max','maxGain','below'];
export function validFlows(rule) {
  const flows = rule.flows;
  return flows && typeof flows === 'object' && !Array.isArray(flows) &&
    Object.keys(flows).length > 0 && Object.entries(flows).every(([field,rate]) =>
      debugField(field) && field !== rule.field && Number.isSafeInteger(rate) && rate !== 0);
}
export function limitFields(rules=[]) {
  if (!Array.isArray(rules) || !rules.every(r=>r && typeof r.field==='string' &&
      Object.keys(r).every(k=>k==='field' || (k==='flows' ? validFlows(r) : bounds.includes(k) && Number.isFinite(r[k]))) &&
      Object.keys(r).length>1 && !(r.min>r.max) && !(r.min>=r.below) && !(r.maxGain<0)))
    throw Error('Invalid limits');
  return rules.flatMap(r=>[r.field,...Object.keys(r.flows??{})]);
}
export function integer(value,field,frame) {
  if (!Number.isSafeInteger(value)) throw Error('Expected safe integer for '+field+' at frame '+frame);
  return value;
}
function balance(rule,row,previous) {
  const {field,flows}=rule, {state,frame}=row;
  const actual=integer(state[field],field,frame);
  let expected=previous ? integer(previous[field],field,frame-1) : actual;
  const changes=[];
  for (const [key,rate] of Object.entries(flows)) {
    const now=integer(state[key],key,frame);
    if (!previous) continue;
    const before=integer(previous[key],key,frame-1);
    if (now===before) continue;
    const delta=integer(now-before,key,frame);
    const amount=integer(rate*delta,key,frame);
    expected=integer(expected+amount,field,frame);
    changes.push({field:key,before,actual:now,rate,amount});
  }
  if (expected!==actual) return {field,reason:'balance',limit:expected,actual,before:previous[field],changes};
}
export function limitViolation(rules,row,previous) {
  for (const rule of rules??[]) {
    const actual=row.state[rule.field], before=previous?.[rule.field];
    if (!Number.isFinite(actual)) throw Error('Expected numeric limit field '+rule.field+' at frame '+row.frame);
    const reason=actual<rule.min?'min':actual>rule.max?'max':actual-before>rule.maxGain?'maxGain':
      actual>=rule.below?'below':null;
    if (reason) return {field:rule.field,reason,limit:rule[reason],actual,
      ...(reason==='maxGain'?{before}: {})};
    if (rule.flows) {
      const failure=balance(rule,row,previous);
      if (failure) return failure;
    }
  }
}
