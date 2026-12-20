import {join} from 'node:path';
import {check,read} from './playtest.mjs';
import {decodeId,subjectCapture} from './capture.mjs';

const under=(path,root)=>path===root || path?.startsWith(root+'/');

export function obstruction(capture,region,frame) {
  const {node,occluder,name,maxObstruction}=region;
  check(typeof occluder==='string' && !under(node,occluder) && !under(occluder,node) &&
    Number.isFinite(maxObstruction) && maxObstruction>=0 && maxObstruction<=1,
    'Use separate subject and occluder paths and maxObstruction from 0 to 1','INVALID_REGION',{frame,name});
  check(capture.unblocked?.blocker===occluder,'Capture occluder_off with the named occluder',
    'INVALID_CAPTURE',{frame,name});
  const {mask,objects,unblocked,w}=capture;
  const ids=(items,path)=>new Set(items.filter(o=>under(o.path,path)).map(o=>o.id));
  const subject=ids(objects,node),revealed=ids(unblocked.objects,node),blocking=ids(objects,occluder);
  check(revealed.size && !ids(unblocked.objects,occluder).size,
    'Control must show the subject and hide the occluder','INVALID_CAPTURE',{frame,name});
  const id=(bytes,i)=>decodeId(bytes[i],bytes[i+1],bytes[i+2]);
  let total=0,blocked=0,pixel=null;
  for(let i=0;i<mask.rgba.length;i+=4) {
    const original=id(mask.rgba,i);
    if(revealed.has(id(unblocked.mask.rgba,i))) {
      total++;
      if(subject.has(original)) continue;
      check(blocking.has(original),'Revealed pixel was outside the occluder','INVALID_CAPTURE',{frame,name});
      blocked++;
      pixel??=[i/4%w,Math.floor(i/4/w)];
    } else if(subject.has(original)) {
      check(false,'Subject moved between object masks','INVALID_CAPTURE',{frame,name});
    }
  }
  return {occluder,total,blocked,fraction:blocked/total,pixel};
}

// Compare each four-connected boundary pair once. Exclude both internal
// boundaries between child meshes and edges outside the picture.
export const neighborLimit=8;
export function silhouette({mask,w,h,image,controls=[],objects:scene},objects,{neighbors,edgeAgainst}={}) {
  const filter=edgeAgainst===undefined ? null : edgeAgainst===0 ? new Set([0]) :
    new Set(scene.filter(o=>under(o.path,edgeAgainst)).map(o=>o.id));
  const member=new Set(objects.map(o=>o.id)),inside=new Uint8Array(w*h);
  const ids=mask.rgba;
  for(let i=0;i<inside.length;i++)
    inside[i]=+member.has(decodeId(ids[4*i],ids[4*i+1],ids[4*i+2]));
  const rows=[{image},...controls].map(({image,view,target})=>({view,target,rgba:image.rgba,gaps:new Uint32Array(256),channelGaps:new Uint32Array(256),sum:0,rgb:0,luma:0}));
  let pixels=0,edges=0,weakest=null,weakestChannel=null,borderPixels=0;
  const point=i=>[i%w,Math.floor(i/w)];
  const luma=(b,i)=>(54*b[i]+183*b[i+1]+19*b[i+2]+128)>>8;
  function edge(i,j) {
    if(inside[j]) return;
    const a=4*i,b=4*j;
    const id=(filter || neighbors) ? decodeId(ids[b],ids[b+1],ids[b+2]) : 0;
    if(filter && !filter.has(id)) return;
    edges++;
    let adjacent;
    if(neighbors) {
      adjacent=neighbors.get(id);
      if(!adjacent) {
        adjacent={objectId:id,edges:0,sums:new Float64Array(rows.length*2),weakest:null};
        neighbors.set(id,adjacent);
      }
      adjacent.edges++;
    }
    let offset=0;
    for(const row of rows) {
      const c=row.rgba;
      const gap=Math.abs(luma(c,a)-luma(c,b));
      row.gaps[gap]++;
      row.sum+=gap;
      const channelGap=Math.max(Math.abs(c[a]-c[b]),Math.abs(c[a+1]-c[b+1]),Math.abs(c[a+2]-c[b+2]));
      if(adjacent) {
        adjacent.sums[offset++]+=gap;
        adjacent.sums[offset++]+=channelGap;
        if(row===rows[0] && (!adjacent.weakest || gap<adjacent.weakest.gap))
          adjacent.weakest={gap,inside:point(i),outside:point(j)};
      }
      row.rgb+=channelGap;
      row.channelGaps[channelGap]++;
      if(row===rows[0] && (!weakestChannel || channelGap<weakestChannel.gap))
        weakestChannel={gap:channelGap,inside:point(i),outside:point(j)};
      if(row===rows[0] && (!weakest || gap<weakest.gap))
        weakest={gap,inside:point(i),outside:point(j)};
    }
  }
  for(let i=0;i<inside.length;i++) if(inside[i]) {
    pixels++;
    const x=i%w;
    if(!x || x===w-1 || i<w || i>=inside.length-w) borderPixels++;
    for(const row of rows) row.luma+=luma(row.rgba,4*i);
    if(x) edge(i,i-1);
    if(x<w-1) edge(i,i+1);
    if(i>=w) edge(i,i-w);
    if(i<inside.length-w) edge(i,i+w);
  }
  function p10(gaps) {
    if(!edges) return null;
    let rank=Math.ceil(edges/10);
    for(let i=0;i<gaps.length;i++) if((rank-=gaps[i])<=0) return i;
  }
  const measure=row=>({p10LumaGap:p10(row.gaps),meanLuma:pixels?row.luma/pixels:null,meanLumaGap:edges?row.sum/edges:null,
    p10MaxChannelGap:p10(row.channelGaps),meanMaxChannelGap:edges?row.rgb/edges:null});
  return {pixels,borderPixels,edgeAgainst,edges,weakest,weakestChannel,...measure(rows[0]),
    controls:rows.slice(1).map(row=>({view:row.view,target:row.target,...measure(row),
      channelGapChangeWhenDisabled:edges?(row.rgb-rows[0].rgb)/edges:null,
      gapChangeWhenDisabled:edges?(row.sum-rows[0].sum)/edges:null}))};
}

export const hiddenLimit=8;
export function meshVisibility(capture,node) {
  if(!capture.inventory) return undefined;
  const matches=capture.inventory.filter(o=>under(o.path,node));
  const hidden=matches.filter(o=>o.hiddenBy!==undefined);
  return {indexed:matches.length,hidden:hidden.length,
    examples:hidden.slice(0,hiddenLimit).map(({path,id,hiddenBy,hiddenName})=>({
      path,id,hiddenBy,hiddenName,source:id===hiddenBy?'mesh':'ancestor'
    }))};
}

export function explainVisibility(dir,node) {
  const {frames,backends,images}=read(join(dir,'capture.json'));
  check(typeof node==='string' && node.startsWith('/root/') && !node.endsWith('/'),
    'Use an absolute scene node path, such as /root/Room/Chrome','USAGE');
  check(Number.isSafeInteger(frames) && frames>0 && Array.isArray(backends) && backends.length &&
    new Set(backends).size===backends.length && Array.isArray(images) && images.every(i=>backends.includes(i?.backend) &&
    /^[a-f0-9]{64}$/.test(i?.sha256)),'Expected a hashed diagnostic capture','INVALID_CAPTURE');
  const result={};
  for(const backend of backends) {
    const capture=subjectCapture(dir,backend,frames,true);
    check(capture.mask,'Capture object_id with the color pass','INVALID_CAPTURE',{backend});
    const objects=capture.objects.filter(o=>under(o.path,node));
    const revealed=capture.unblocked?.objects.some(o=>under(o.path,node));
    const blocker=capture.unblocked?.blocker;
    const blocked=blocker && !under(blocker,node) && !under(node,blocker) && (objects.length || revealed)?
      obstruction(capture,{node,occluder:blocker,name:node,maxObstruction:1},frames):null;
    const adjacent=new Map();
    const outline=silhouette(capture,objects,{neighbors:adjacent});
    const owners=new Map(capture.objects.map(o=>[o.id,o.path]));
    const neighbors=[...adjacent.values()].sort((a,b)=>b.edges-a.edges || a.objectId-b.objectId)
      .slice(0,neighborLimit).map(({objectId,edges,sums,weakest})=>({
        objectId,path:owners.get(objectId)??null,edges,fraction:edges/outline.edges,
        meanLumaGap:sums[0]/edges,meanMaxChannelGap:sums[1]/edges,weakest,
        probe:['probe',dir,...weakest.outside.map(String)],
        controls:outline.controls.map(({view,target},i)=>({view,target,
          gapChangeWhenDisabled:(sums[2*i+2]-sums[0])/edges,
          channelGapChangeWhenDisabled:(sums[2*i+3]-sums[1])/edges}))
      }));
    const box=objects.reduce((a,{box:[x,y,w,h]})=>[Math.min(a[0],x),Math.min(a[1],y),
      Math.max(a[2],x+w),Math.max(a[3],y+h)],[capture.w,capture.h,0,0]);
    box[2]-=box[0]; box[3]-=box[1];
    const point=blocked?.pixel??outline.weakest?.inside;
    const meshes=meshVisibility(capture,node);
    const hidden=meshes?.indexed>0 && meshes.hidden===meshes.indexed;
    result[backend]={state:objects.length?'visible':blocked?'obstructed':hidden?'hidden':'unobserved',meshes,
      box:objects.length?box:null,screenFraction:outline.pixels/(capture.w*capture.h),
      silhouette:outline,neighborCount:adjacent.size,neighbors,obstruction:blocked,probe:point?['probe',dir,...point.map(String)]:null};
  }
  return {node,frames,backends:result};
}
