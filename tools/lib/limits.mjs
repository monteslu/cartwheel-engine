// Both search and replay compare gains to the immediately preceding frame.
// The first frame has no predecessor, even if the value is already positive.
export function limitFields(rules=[]) {
  if (!Array.isArray(rules) || !rules.every(r=>r && typeof r.field==='string' &&
      Object.keys(r).every(k=>k==='field' || ['min','max','maxGain','below'].includes(k) && Number.isFinite(r[k])) &&
      Object.keys(r).length>1 && !(r.min>r.max) && !(r.min>=r.below) && !(r.maxGain<0)))
    throw Error('Invalid limits');
  return rules.map(r=>r.field);
}
export function limitViolation(rules,row,previous) {
  for (const rule of rules??[]) {
    const actual=row.state[rule.field], before=previous?.[rule.field];
    if (!Number.isFinite(actual)) throw Error('Expected numeric limit field '+rule.field+' at frame '+row.frame);
    const reason=actual<rule.min?'min':actual>rule.max?'max':actual-before>rule.maxGain?'maxGain':
      actual>=rule.below?'below':null;
    if (reason) return {field:rule.field,reason,limit:rule[reason],actual,
      ...(reason==='maxGain'?{before}: {})};
  }
}
