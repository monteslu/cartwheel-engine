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
  return bootstrap(groups, sample);
  function sample(draw) {
    const accepted=[0,0], ms=[0,0], usd=[0,0], tokens=[0,0];
    for (const chosen of draw) {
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
}

// The runner alternates engine order. Preserve that mix in each draw,
// while always dividing Cartwheel time by the matched Godot time.
export function pairedEdits(rounds) {
  if (rounds.length<2) throw Error('Need at least two edit rounds');
  const orders = [[],[]];
  for (const round of rounds) {
    const cw = round.find(r=>r.engine==='cartwheel'), gd = round.find(r=>r.engine==='godot');
    if (round.length!==2 || !cw || !gd || !Array.isArray(cw.observed) ||
        JSON.stringify(cw.observed)!==JSON.stringify(gd.observed) ||
        !round.every(r=>Number.isFinite(r.ms) && r.ms>0 && Number.isFinite(r.exitMs) && r.exitMs>=r.ms))
      throw Error('Expected two matched edit results with valid timings');
    orders[round.indexOf(cw)].push([cw,gd]);
  }
  return bootstrap(orders, draw=>{
    let cwFirst=0, gdFirst=0, cwExit=0, gdExit=0;
    for (const [cw,gd] of draw) {
      cwFirst+=cw.ms;
      gdFirst+=gd.ms;
      cwExit+=cw.exitMs;
      gdExit+=gd.exitMs;
    }
    return {firstTick:cwFirst/gdFirst,throughExit:cwExit/gdExit};
  });
}

function bootstrap(groups, evaluate) {
  const repeats = groups.every(g=>g.length>=2) ? 10000 : 0;
  let state = 0x75ae0973;
  function index(n) {
    state ^= state<<13;
    state ^= state>>>17;
    state ^= state<<5;
    return Math.floor((state>>>0)*n/4294967296);
  }
  const draw=[];
  function sample(resample) {
    draw.length=0;
    for (const group of groups) for (const pair of group)
      draw.push(resample ? group[index(group.length)] : pair);
    return evaluate(draw);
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
