// Measure cumulative horizontal travel during contact. Net displacement
// alone would miss a foot that slips out and returns to the same spot.
import {snapshots} from '../state-trace.mjs';
import {check} from './playtest.mjs';

const shape=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).every(k=>keys.includes(k));
const label=value=>typeof value==='string' && value.trim().length>0;
const support=['supportX','supportZ'];

export async function stance(run,config) {
  check(shape(config,['version','feet','maxSlide','minStances']) && config.version===1 &&
    Array.isArray(config.feet) && config.feet.length && Number.isFinite(config.maxSlide) &&
    config.maxSlide>=0,'Expected version 1, feet and a nonnegative maxSlide');
  const {maxSlide,minStances=1}=config;
  check(Number.isSafeInteger(minStances)&&minStances>0,'Expected a positive minStances');
  const names=new Set(),fields=new Set();
  const feet=config.feet.map(spec=>{
    check(shape(spec,['name','x','z','contact','clearance','plantBelow','releaseAbove','segment',...support,'yaw']) && label(spec.name) &&
      !names.has(spec.name),'Expected a unique foot name and known fields');
    names.add(spec.name);
    const infer='clearance' in spec;
    check(infer ? !('contact' in spec) && Number.isFinite(spec.plantBelow) &&
      Number.isFinite(spec.releaseAbove) && spec.releaseAbove>=spec.plantBelow :
      'contact' in spec && !('plantBelow' in spec || 'releaseAbove' in spec || 'segment' in spec),
      'Choose contact or clearance with plantBelow and releaseAbove for '+spec.name);
    const required=['x','z',infer?'clearance':'contact'];
    if('segment' in spec) required.push('segment');
    const moving=support.some(key=>key in spec)||'yaw' in spec;
    const keys=[...required,...(moving?support:[]),...('yaw' in spec?['yaw']:[])];
    check(keys.every(key=>label(spec[key])) && new Set(keys.map(key=>spec[key])).size===keys.length,
      'Expected distinct contact and coordinate fields for '+spec.name);
    for(const key of keys) {
      const field=spec[key];
      check(run.plan.fields.includes(field),'Field was not recorded: '+field,'MISSING_FIELD',{field});
      fields.add(field);
    }
    return {spec,current:null,serial:0,summary:{name:spec.name,stances:0,plantedFrames:0,failed:0,worst:null}};
  });
  let frames=0,first=null;
  for await(const {frame,tick,state} of snapshots(run.trace)) {
    frames=frame;
    for(const field of fields) check(Object.hasOwn(state,field) && Number.isFinite(state[field]),
      'Expected a numeric trace field: '+field,'INVALID_TRACE',{field,frame});
    for(const foot of feet) {
      const {spec,summary}=foot;
      let id;
      if(spec.clearance) {
        // Hysteresis avoids splitting a step when the sole bobs near the ground.
        const segment=spec.segment ? state[spec.segment] : 0;
        if(segment!==foot.segment) foot.current=null;
        foot.segment=segment;
        const limit=foot.current ? spec.releaseAbove : spec.plantBelow;
        id=state[spec.clearance]<=limit ? (foot.current?.id ?? ++foot.serial) : 0;
      } else {
        id=state[spec.contact];
        check(Number.isSafeInteger(id)&&id>=0,'Expected a nonnegative contact ID','INVALID_TRACE',{field:spec.contact,frame});
      }
      if(!id) { foot.current=null; continue; }
      summary.plantedFrames++;
      let x=state[spec.x],z=state[spec.z];
      if(spec.supportX) {
        const dx=x-state[spec.supportX],dz=z-state[spec.supportZ];
        // Undo the support's right-handed rotation about +Y.
        const yaw=spec.yaw?state[spec.yaw]:0,c=Math.cos(yaw),s=Math.sin(yaw);
        x=c*dx-s*dz;
        z=s*dx+c*dz;
      }
      check(Number.isFinite(x)&&Number.isFinite(z),'Support coordinates overflowed','INVALID_TRACE',{frame});
      const step=foot.current;
      if(!step || step.id!==id) {
        foot.current={id,from:frame,x,z,slide:0};
        continue;
      }
      if(step.from===frame-1) summary.stances++;
      const before=step.slide;
      step.slide+=Math.hypot(x-step.x,z-step.z);
      check(Number.isFinite(step.slide),'Slide overflowed','INVALID_TRACE',{frame});
      if(before<=maxSlide && step.slide>maxSlide) {
        summary.failed++;
        first??={name:spec.name,id,from:step.from,frame,tick,slide:step.slide,x,z};
      }
      step.x=x; step.z=z;
      if(!summary.worst || step.slide>=summary.worst.slide)
        summary.worst={id,from:step.from,through:frame,slide:step.slide};
    }
  }
  check(frames===run.plan.frames,'Incomplete recording','INCOMPLETE_RUN');
  const summaries=feet.map(f=>f.summary);
  const insufficient=summaries.filter(f=>f.stances<minStances).map(f=>f.name);
  const report={run:run.dir,frames,maxSlide,minStances,feet:summaries,first,insufficient,
    traceSha256:run.report.hashes['trace.jsonl']};
  check(!first,'Planted foot exceeded maxSlide','STANCE_BUDGET',report);
  check(!insufficient.length,'Too few multi-frame contacts','INSUFFICIENT_STANCES',report);
  return report;
}
