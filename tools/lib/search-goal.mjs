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
// Prefer more completed stages, then the longest uninterrupted run on
// the next stage. Keep the earlier witness on a tie.
export function further(a,b) {
  return a && (!b || a.milestones.length>b.milestones.length ||
    (a.milestones.length===b.milestones.length && (a.streak>b.streak ||
      (a.streak===b.streak && a.row.frame<b.row.frame))));
}
export function searchGoal(goal,start) {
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
      (stage.distance===undefined || typeof stage.distance==='string' && /^[\w.-]+$/.test(stage.distance)) &&
      Array.isArray(stage.all) && stage.all.length>0 &&
      (stage.frames===undefined || Number.isSafeInteger(stage.frames) && stage.frames>0 && stage.frames<=2147483647),
      'Expected a nonempty all list, optional positive frames and optional distance field');
    return {frames:stage.frames??1,tests:stage.all.map(condition),distance:stage.distance};
  });
  return {
    fields:goal.sequence.flatMap(s=>s.all.map(c=>c.field).concat(s.distance??[])),
    // A branch may advance several stages before the next action boundary.
    distanceField:completed=>stages[completed]?.distance,
    observe(result,row) {
      if (row.frame<start) return;
      const done=result.milestones??[];
      const {frames,tests}=stages[done.length];
      result.streak=tests.every(test=>test(row.state)) ? (result.streak??0)+1 : 0;
      if (result.streak===frames) {
        result.milestones=[...done,row.frame];
        result.streak=0;
        if (result.milestones.length===stages.length) {
          result.hit=row;
          return;
        }
      } else if (!result.streak) return;
      const partial={row,milestones:result.milestones??done,streak:result.streak};
      if (further(partial,result.partial)) result.partial=partial;
    },
    score:()=>0,
    assertions:(_,milestones)=>milestones.flatMap((through,i)=>
      goal.sequence[i].all.map(c=>({...c,frame:through-stages[i].frames+1,through})))
  };
}
