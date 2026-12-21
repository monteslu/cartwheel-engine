import {maxRouteCells,routeFields,routeFailure} from './placement-route.mjs';
// Positions are packed in the game's axis order. Keep the original slot
// numbers in diagnostics even when a pool has inactive entries.
const field=k=>typeof k==='string' && /^[\w.-]+$/.test(k);
const keys=(v,names)=>v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).every(k=>names.includes(k));
const positive=n=>Number.isFinite(n) && n>0;
const count=n=>Number.isSafeInteger(n) && n>=0;
function validRoute(r,vector) {
  if(!keys(r,['origin','size','cellSize','start','grid','obstacles','maxSteps']) ||
    !vector(r.origin) || !positive(r.cellSize) || !vector(r.size) ||
    !r.size.every(n=>count(n) && n>0) || r.size.reduce((a,b)=>a*b,1)>maxRouteCells ||
    !r.size.every((n,i)=>{
      const lo=r.origin[i],hi=lo+n*r.cellSize;
      return Number.isFinite(hi) && lo+r.cellSize>lo && hi-r.cellSize<hi;
    }) ||
    !(vector(r.start) || field(r.start)) || ('grid' in r && !field(r.grid)) ||
    ('maxSteps' in r && !count(r.maxSteps))) return false;
  if(r.obstacles===undefined) return !!r.grid;
  return Array.isArray(r.obstacles) && r.obstacles.length>0 && r.obstacles.every(o=>
    keys(o,['field','halfExtents','inactive']) && field(o.field) && vector(o.halfExtents) &&
    o.halfExtents.every(positive) && (!('inactive' in o) || vector(o.inactive)));
}

export function placementFields(rules=[],frames) {
  if (!Array.isArray(rules)) throw Error('Expected an array of placement rules');
  return rules.flatMap(r=>{
    const vector=v=>Array.isArray(v) && v.length===r.dimensions && v.every(Number.isFinite);
    if (!keys(r,['field','dimensions','frame','through','inactive','min','max','minCount','maxCount','minSpacing','clearance','route']) ||
        !field(r.field) || ![2,3].includes(r.dimensions) ||
        !Number.isSafeInteger(r.frame) || r.frame<1 || r.frame>frames ||
        (r.through!==undefined && (!Number.isSafeInteger(r.through) || r.through<r.frame || r.through>frames)) ||
        !['min','max','minCount','maxCount','minSpacing','clearance','route'].some(k=>k in r) ||
        ['min','max','inactive'].some(k=>k in r && !vector(r[k])) ||
        (r.min && r.max && r.min.some((n,i)=>n>r.max[i])) ||
        ['minCount','maxCount'].some(k=>k in r && !count(r[k])) || r.minCount>r.maxCount ||
        ('route' in r && !validRoute(r.route,vector)) ||
        ('minSpacing' in r && !positive(r.minSpacing)) ||
        ('clearance' in r && (!Array.isArray(r.clearance) || !r.clearance.length || !r.clearance.every(c=>
          keys(c,['field','point','minDistance']) && positive(c.minDistance) &&
          ('field' in c ? !('point' in c) && field(c.field) && c.field!==r.field : vector(c.point))))))
      throw Error('Invalid placement rule');
    return [r.field,...routeFields(r.route),...(r.clearance??[]).flatMap(c=>c.field?[c.field]:[])];
  });
}

function positions(row,field,dimensions,inactive) {
  const values=row.state[field];
  if (!Array.isArray(values) || values.length%dimensions || !values.every(Number.isFinite))
    throw Object.assign(Error('Expected packed '+dimensions+'D coordinates in '+field+' at frame '+row.frame),
      {code:'INVALID_TRACE',details:{field,frame:row.frame}});
  const points=[];
  for (let i=0;i<values.length;i+=dimensions) {
    const point=values.slice(i,i+dimensions);
    if (!inactive || !point.every((x,j)=>x===inactive[j])) points.push({slot:i/dimensions,point});
  }
  return points;
}

// Sweep along the first axis. Compare only points inside the distance
// window. For clearance, compare opposite sets and ignore same-set pairs.
function overlap(points,minimum,other) {
  const sorted=other ? points.concat(other.map(p=>({...p,other:true}))) : points.slice();
  sorted.sort((a,b)=>a.point[0]-b.point[0]);
  for (let i=0;i<sorted.length;i++) {
    const a=sorted[i];
    for (let j=i+1;j<sorted.length;j++) {
      const b=sorted[j];
      if (b.point[0]-a.point[0]>=minimum) break;
      if (other && a.other===b.other) continue;
      const distance=Math.hypot(...a.point.map((x,k)=>x-b.point[k]));
      if (distance<minimum) {
        const [p,q]=a.other?[b,a]:[a,b];
        return {slot:p.slot,point:p.point,...(q.slot===undefined?{}:{otherSlot:q.slot}),otherPoint:q.point,actual:distance,expected:minimum};
      }
    }
  }
}

export function placementFailure(row,rules) {
  if (!rules) return;
  for (const rule of rules) {
    const {field,dimensions,frame,through=frame,inactive,min,max,minCount,maxCount,minSpacing,clearance}=rule;
    if (row.frame<frame || row.frame>through) continue;
    const points=positions(row,field,dimensions,inactive);
    const failure=(reason,info)=>({frame:row.frame,tick:row.tick,field,op:'placement',reason,...info});
    if (points.length<minCount || points.length>maxCount)
      return failure('count',{actual:points.length,expected:points.length<minCount?minCount:maxCount});
    for (const {slot,point} of points) for (const [axis,actual] of point.entries()) {
      if (actual<min?.[axis] || actual>max?.[axis])
        return failure('bounds',{slot,point,axis,actual,expected:actual<min?.[axis]?min[axis]:max[axis]});
    }
    if (minSpacing) {
      const pair=overlap(points,minSpacing);
      if (pair) return failure('spacing',pair);
    }
    for (const c of clearance??[]) {
      const others=c.field?positions(row,c.field,dimensions):[{point:c.point}];
      const pair=overlap(points,c.minDistance,others);
      if (pair) return failure('clearance',{...(c.field?{otherField:c.field}:{}),...pair});
    }
    if(rule.route) {
      const issue=routeFailure(row,rule.route,points,positions);
      if(issue) return failure(issue.reason,issue);
    }
  }
}
