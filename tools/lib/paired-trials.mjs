// Percentile intervals for the ratio of total spend per accepted task.
// Sample whole matched trials, preserving each task's original sample size.
export function pairedTrials(pairs) {
  const strata = new Map();
  for (const pair of pairs) {
    const task = pair[0].task;
    if (!strata.has(task)) strata.set(task,[]);
    strata.get(task).push(pair);
  }
  const groups = [...strata.keys()].sort().map(k=>strata.get(k)
    .sort(([a],[b])=>a.trial<b.trial?-1:a.trial>b.trial?1:0));
  const repeats = groups.every(g=>g.length>=2) ? 10000 : 0;
  let state = 0x75ae0973;
  function index(n) {
    state ^= state<<13;
    state ^= state>>>17;
    state ^= state<<5;
    return Math.floor((state>>>0)*n/4294967296);
  }
  function sample(resample) {
    const accepted=[0,0], ms=[0,0], usd=[0,0], tokens=[0,0];
    for (const group of groups) for (const pair of group) {
      const chosen = resample ? group[index(group.length)] : pair;
      for (let i=0;i<2;i++) {
        const a = chosen[i];
        accepted[i] += Number(a.accepted);
        ms[i] += a.accepted ? a.elapsedMs : a.limitMs;
        usd[i] += a.costUSD;
        tokens[i] += a.inputTokens+a.outputTokens;
      }
    }
    const ratio = v => accepted[0] && accepted[1] && v[1]>0 ?
      (v[0]/accepted[0])/(v[1]/accepted[1]) : null;
    return {chargedMs:ratio(ms),costUSD:ratio(usd),tokens:ratio(tokens)};
  }
  const estimates = sample(false);
  const draws = Array.from({length:repeats},()=>sample(true));
  const ratios = {};
  for (const [metric,estimate] of Object.entries(estimates)) {
    const valid = draws.map(v=>v[metric]).filter(v=>v!==null).sort((a,b)=>a-b);
    // Never silently discard failed resamples to make an interval narrower.
    const interval95 = repeats && valid.length===repeats ? [valid[249],valid[9749]] : null;
    ratios[metric] = {estimate,interval95,undefinedSamples:repeats-valid.length};
  }
  return {repeats,ratios};
}
