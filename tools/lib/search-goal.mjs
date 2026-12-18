import { debugField } from './limits.mjs';
// Search witnesses become ordinary replay assertions. A sequence advances at
// most once per frame, with immutable completion times shared across branches.
import { check, operators, predicates } from './playtest.mjs';

const object=x=>x && typeof x==='object' && !Array.isArray(x);
function condition(c) {
  const op=predicates.find(k=>Object.hasOwn(c??{},k));
  check(object(c) && typeof c.field==='string' && Object.keys(c).length===2 &&
    op && Number.isFinite(c[op]),'Expected a goal field and one numeric '+predicates.join(', '));
  return state=>operators[op](state[c.field],c[op]);
}
// A range has a common unit and a meaningful distance on either side.
// No ordering is implied for exclusions, conflicting bounds or unrelated fields.
function interval(all) {
  const field=all[0].field;
  let low=-Infinity,high=Infinity;
  for (const c of all) {
    if (c.field!==field || Object.hasOwn(c,'differs')) return;
    low=Math.max(low,c.atLeast??c.equals??-Infinity);
    high=Math.min(high,c.atMost??c.equals??Infinity);
  }
  if (low<=high) return state=>Math.max(0,low-state[field],state[field]-high);
}
// A conjunction can mix clocks, counters and flags. Compare each range in
// its own units. Equality-only fields can be enum values, so a miss costs
// one regardless of the enum's numeric encoding.
function ranges(all) {
  if (!all.some(c=>'atLeast' in c || 'atMost' in c)) return;
  const groups=new Map();
  for (const c of all) {
    if (!groups.has(c.field)) groups.set(c.field,[]);
    groups.get(c.field).push(c);
  }
  if (groups.size<2) return;
  const measures=[];
  for (const [field,group] of groups) {
    const gap=interval(group);
    if (!gap) return;
    measures.push([field,group.every(c=>'equals' in c) ? state=>Number(gap(state)!==0) : gap]);
  }
  return state=>Object.fromEntries(measures.map(([field,measure])=>[field,measure(state)]));
}

// Dominance is a partial order. Incomparable alternatives must not be
// treated as equal by a sort comparator.
export function improves(a,b) {
  let better=false;
  for (const field of Object.keys(a)) {
    if (a[field]>b[field]) return false;
    if (a[field]<b[field]) better=true;
  }
  return better;
}

// Compare progress within a single stage. Distances to two different
// destinations have no common scale. Negative distances mean no route.
export function further(a,b,preferEarlier=true) {
  if (!a || !b) return !!a;
  if (a.milestones.length!==b.milestones.length) return a.milestones.length>b.milestones.length;
  if (a.streak!==b.streak) return a.streak>b.streak;
  const cost=p=>p.distance>=0?p.distance:Infinity;
  if (cost(a)!==cost(b)) return cost(a)<cost(b);
  if (a.gaps) {
    if (improves(a.gaps,b.gaps)) return true;
    if (improves(b.gaps,a.gaps)) return false;
  }
  if (a.matched!==b.matched) return a.matched>b.matched;
  if (a.gap!==b.gap) return a.gap<b.gap;
  return preferEarlier && a.row.frame<b.row.frame;
}
export function searchGoal(goal,start,navigation) {
  check(object(goal),'Expected a search goal');
  if (!Object.hasOwn(goal,'sequence')) {
    const matches=condition(goal);
    const target=goal.atLeast??goal.atMost??goal.equals;
    return {
      fields:[goal.field],
      observe(result,row) {
        if (matches(row.state)) result.hit=row;
        else if (row.frame>=start && target!==undefined) {
          const value=row.state[goal.field];
          const distance=Math.abs(value-target);
          if (Number.isFinite(distance) && (!result.nearest || distance<result.nearest.distance))
            result.nearest={row,distance,value,target};
        }
      },
      // Preserve the original atLeast priority. Other predicates approach
      // their target from above or either side.
      score(state) {
        const value=state[goal.field];
        if ('atLeast' in goal) return value;
        if ('atMost' in goal) return -value;
        return 'equals' in goal ? -Math.abs(value-goal.equals) : Number(matches(state));
      },
      assertions:row=>[{...goal,frame:row.frame}]
    };
  }
  check(Object.keys(goal).length===1 && Array.isArray(goal.sequence) && goal.sequence.length>0,
    'Expected a nonempty goal sequence');
  const stages=goal.sequence.map(stage=>{
    check(object(stage) && Object.keys(stage).every(k=>k==='frames'||k==='all'||k==='distance') &&
      (stage.distance===undefined || debugField(stage.distance)) &&
      Array.isArray(stage.all) && stage.all.length>0 &&
      (stage.frames===undefined || Number.isSafeInteger(stage.frames) && stage.frames>0 && stage.frames<=2147483647),
      'Expected a nonempty all list, optional positive frames and optional distance field');
    const tests=stage.all.map(condition);
    return {frames:stage.frames??1,tests,distance:stage.distance??navigation?.distance,gap:interval(stage.all),gaps:ranges(stage.all)};
  });
  function count(stage,state) {
    let matched=0;
    for (const test of stage.tests) if (test(state)) matched++;
    return matched;
  }
  return {
    fields:goal.sequence.flatMap(s=>s.all.map(c=>c.field).concat(s.distance??[])),
    // A branch may advance several stages before the next action boundary.
    distanceField:completed=>stages[completed]?.distance,
    gap:(completed,state)=>stages[completed]?.gap?.(state),
    gaps:(completed,state)=>stages[completed]?.gaps?.(state),
    observe(result,row) {
      if (row.frame<start) return;
      const done=result.milestones??[];
      const current=stages[done.length];
      const {frames,tests}=current;
      let matched=count(current,row.state);
      result.streak=matched===tests.length ? (result.streak??0)+1 : 0;
      if (result.streak===frames) {
        result.milestones=[...done,row.frame];
        result.streak=0;
        if (result.milestones.length===stages.length) {
          result.hit=row;
          return;
        }
      }
      const milestones=result.milestones??done;
      const stage=stages[milestones.length];
      const distance=stage.distance===undefined?undefined:row.state[stage.distance];
      if (stage!==current) matched=count(stage,row.state);
      const gap=stage.gap?.(row.state),gaps=stage.gaps?.(row.state);
      if (!milestones.length && !matched && !(distance>=0) && gap===undefined && !gaps) return;
      const partial={row,milestones,streak:result.streak,matched,distance,gap,gaps};
      if (further(partial,result.partial)) result.partial=partial;
    },
    describe({row,milestones,streak,matched,distance}) {
      const stage=stages[milestones.length];
      matched??=count(stage,row.state);
      if(stage.distance!==undefined) distance=row.state[stage.distance];
      const unmet=goal.sequence[milestones.length].all.flatMap((c,i)=>{
        if (stage.tests[i](row.state)) return [];
        const op=predicates.find(k=>Object.hasOwn(c,k));
        const actual=row.state[c.field],expected=c[op];
        return [{field:c.field,op,actual,expected,...(op==='differs'?{}:{gap:Math.abs(expected-actual)})}];
      });
      return {matched,unmet,remainingFrames:stage.frames-streak,
        ...(stage.distance===undefined?{}:{distanceField:stage.distance,distance})};
    },
    score:()=>0,
    assertions:(_,milestones)=>milestones.flatMap((through,i)=>
      goal.sequence[i].all.map(c=>({...c,frame:through-stages[i].frames+1,through})))
  };
}
