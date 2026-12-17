// Measure disagreement in one recorded simulation, including intervals
// still open at the end. Keep only the first, largest and longest examples.
import { snapshots } from '../state-trace.mjs';
import { check } from './playtest.mjs';

export async function drift(run,left,right,tolerance) {
  check(left!==right,'Choose two different fields','USAGE');
  for (const field of [left,right]) check(run.plan.fields.includes(field),
    'Field was not recorded: '+field,'MISSING_FIELD',{field});
  let first=null,peak=null,longest=null,current=null,last=null;
  let mismatchFrames=0,intervals=0;
  for await (const {frame,tick,state} of snapshots(run.trace)) {
    for (const field of [left,right]) check(Object.hasOwn(state,field) && Number.isFinite(state[field]),
      'Expected numeric trace field '+field,'INVALID_TRACE',{field,frame});
    const gap=Math.abs(state[left]-state[right]);
    check(Number.isFinite(gap),'Field difference overflowed','INVALID_TRACE',{frame});
    last={frame,tick,left:state[left],right:state[right],gap};
    if (!peak || gap>peak.gap) peak=last;
    if (gap<=tolerance) {
      if (current) current.recoveredAt=frame;
      current=null;
      continue;
    }
    first??=last;
    mismatchFrames++;
    if (!current) {
      intervals++;
      current={from:frame,through:frame,frames:0,recoveredAt:null};
    }
    current.through=frame;
    current.frames++;
    if (!longest || current.frames>longest.frames) longest=current;
  }
  check(last.frame===run.plan.frames,'Incomplete recording','INCOMPLETE_RUN');
  return {left,right,tolerance,frames:last.frame,intervals,mismatchFrames,first,peak,longest,last,
    withinToleranceAtEnd:current===null,traceSha256:run.report.hashes['trace.jsonl']};
}
