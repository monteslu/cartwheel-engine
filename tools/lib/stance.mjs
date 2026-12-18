// Measure cumulative horizontal travel during contact. Net displacement
// alone would miss a foot that slips out and returns to the same spot.
import {snapshots} from '../state-trace.mjs';
import {check} from './playtest.mjs';

const shape=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).every(k=>keys.includes(k));
const label=value=>typeof value==='string' && value.trim().length>0;
const support=['supportX','supportZ'];
const vertical=['maxLift','maxPenetration'];

// Invert the rigid deck pose. q maps local XYZ into world coordinates.
// Quaternion sign and small normalization errors must not look like slip.
function inDeck(spec,state,frame) {
  const x=state[spec.x]-(spec.supportX?state[spec.supportX]:0);
  const y=spec.y?state[spec.y]-(spec.supportY?state[spec.supportY]:0):0;
  const z=state[spec.z]-(spec.supportZ?state[spec.supportZ]:0);
  if (spec.rotation) {
    const q=spec.rotation.map(field=>state[field]);
    const length=Math.hypot(...q);
    check(Number.isFinite(length)&&length>1e-8,'Degenerate support rotation','INVALID_TRACE',{frame,fields:spec.rotation});
    const [a,b,c,d]=q.map(v=>v/length);
    const tx=2*(b*z-c*y),ty=2*(c*x-a*z),tz=2*(a*y-b*x);
    return [x-d*tx+b*tz-c*ty,y-d*ty+c*tx-a*tz,z-d*tz+a*ty-b*tx];
  }
  if (!spec.yaw) return [x,y,z];
  const yaw=state[spec.yaw],c=Math.cos(yaw),s=Math.sin(yaw);
  return [c*x-s*z,y,s*x+c*z];
}

export async function stance(run,config) {
  check(shape(config,['version','feet','maxSlide','minStances']) && config.version===1 &&
    Array.isArray(config.feet) && config.feet.length && Number.isFinite(config.maxSlide) &&
    config.maxSlide>=0,'Expected version 1, feet and a nonnegative maxSlide');
  const {maxSlide,minStances=1}=config;
  check(Number.isSafeInteger(minStances)&&minStances>0,'Expected a positive minStances');
  const names=new Set(),fields=new Set();
  const feet=config.feet.map(spec=>{
    check(shape(spec,['name','x','z','contact','clearance','plantBelow','releaseAbove','segment',...support,'yaw','y','supportY','rotation','planeY',...vertical]) && label(spec.name) &&
      !names.has(spec.name),'Expected a unique foot name and known fields');
    names.add(spec.name);
    const infer='clearance' in spec;
    check(infer ? !('contact' in spec) && Number.isFinite(spec.plantBelow) &&
      Number.isFinite(spec.releaseAbove) && spec.releaseAbove>=spec.plantBelow :
      'contact' in spec && !('plantBelow' in spec || 'releaseAbove' in spec || 'segment' in spec),
      'Choose contact or clearance with plantBelow and releaseAbove for '+spec.name);
    const required=['x','z',infer?'clearance':'contact'];
    if('segment' in spec) required.push('segment');
    const tilted='rotation' in spec;
    const moving=support.some(key=>key in spec)||'yaw' in spec||'supportY' in spec||tilted;
    const height=vertical.some(k=>k in spec);
    check(!tilted || (!('yaw' in spec) && Array.isArray(spec.rotation) && spec.rotation.length===4),
      'Use either yaw or four support rotation fields in XYZW order');
    check(vertical.every(k=>!(k in spec)||(Number.isFinite(spec[k]) && spec[k]>=0)) &&
      (!('planeY' in spec)||(height && Number.isFinite(spec.planeY))),
      'Expected nonnegative height limits and a finite optional planeY');
    check(('y' in spec)===(height||tilted) && ('supportY' in spec)===(moving && (height||tilted)),
      'Record y for height checks or tilted supports and supportY for a moving deck');
    const keys=[...required,...(moving?support:[]),...['yaw','y','supportY'].filter(k=>k in spec)];
    const channels=[...keys.map(k=>spec[k]),...(spec.rotation??[])];
    check(channels.every(label) && new Set(channels).size===channels.length,
      'Expected distinct contact and coordinate fields for '+spec.name);
    for(const field of channels) {
      check(run.plan.fields.includes(field),'Field was not recorded: '+field,'MISSING_FIELD',{field});
      fields.add(field);
    }
    return {spec,current:null,serial:0,summary:{name:spec.name,stances:0,plantedFrames:0,failed:0,worst:null,...(height?{height:{min:null,max:null,violations:0}}:{})}};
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
      const [x,y,z]=inDeck(spec,state,frame);
      check([x,y,z].every(Number.isFinite),'Support coordinates overflowed','INVALID_TRACE',{frame});
      if(!foot.current || foot.current.id!==id)
        foot.current={id,from:frame,x,z,slide:0,failed:false};
      const step=foot.current;
      if(summary.height) {
        const h=summary.height,clearance=y-(spec.planeY??0);
        check(Number.isFinite(clearance),'Clearance overflowed','INVALID_TRACE',{frame});
        if(!h.min || clearance<h.min.clearance) h.min={frame,clearance};
        if(!h.max || clearance>h.max.clearance) h.max={frame,clearance};
        const limit=clearance>0?'maxLift':'maxPenetration';
        if(limit in spec && Math.abs(clearance)>spec[limit]) {
          h.violations++;
          if(!step.failed) summary.failed++;
          step.failed=true;
          first??={name:spec.name,id,from:step.from,frame,tick,clearance,field:limit,limit:spec[limit],x,z};
        }
      }
      if(step.from===frame) continue;
      if(step.from===frame-1) summary.stances++;
      const before=step.slide;
      step.slide+=Math.hypot(x-step.x,z-step.z);
      check(Number.isFinite(step.slide),'Slide overflowed','INVALID_TRACE',{frame});
      if(before<=maxSlide && step.slide>maxSlide) {
        if(!step.failed) summary.failed++;
        step.failed=true;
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
  check(!first,'Planted foot exceeded '+(first?.field??'maxSlide'),'STANCE_BUDGET',report);
  check(!insufficient.length,'Too few multi-frame contacts','INSUFFICIENT_STANCES',report);
  return report;
}
