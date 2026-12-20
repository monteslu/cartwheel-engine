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

// Grid vertices are the corners of pixels. Join below-threshold boundary
// segments at shared endpoints, counting edges even when they close a loop.
// Roots store -(1 + edge count). Positive entries point to parent index + 1.
function weakOutline(w,h,below) {
  const stride=w+1,links=new Int32Array(stride*(h+1));
  const result={below,edges:0,components:0,largest:0,sample:null};
  let largestRoot;
  function root(v) {
    while(links[v]>0) {
      const parent=links[v]-1;
      if(links[parent]>0) links[v]=links[parent];
      v=parent;
    }
    if(!links[v]) { links[v]=-1; result.components++; }
    return v;
  }
  function add(i,j,gap) {
    const x=i%w,y=Math.floor(i/w),nx=j%w,ny=Math.floor(j/w);
    const v=Math.max(x,nx)+Math.max(y,ny)*stride;
    let a=root(v),b=root(v+(x===nx?1:stride));
    if(a!==b) {
      if(links[a]>links[b]) [a,b]=[b,a];
      links[a]+=links[b]+1;
      links[b]=a+1;
      result.components--;
    }
    result.edges++;
    links[a]--;
    const count=-links[a]-1;
    if(count>result.largest) {
      largestRoot=a;
      result.largest=count;
      result.sample={gap,inside:[x,y],outside:[nx,ny]};
    }
  }
  function inLargest(i,j) {
    return root(Math.max(i%w,j%w)+Math.floor(Math.max(i,j)/w)*stride)===largestRoot;
  }
  return {add,result,inLargest};
}

// Compare each four-connected boundary pair once. Exclude both internal
// boundaries between child meshes and edges outside the picture.
export const neighborLimit=8;
export function silhouette({mask,w,h,image,controls=[],objects:scene},objects,{neighbors,edgeAgainst,coverage,weakGap}={}) {
  const weak=weakGap===undefined?null:weakOutline(w,h,weakGap);
  const filter=edgeAgainst===undefined ? null : edgeAgainst===0 ? new Set([0]) :
    new Set(scene.filter(o=>under(o.path,edgeAgainst)).map(o=>o.id));
  const member=new Set(objects.map(o=>o.id)),inside=coverage??new Uint8Array(w*h);
  const ids=mask.rgba;
  for(let i=0;i<inside.length;i++)
    inside[i]=+member.has(decodeId(ids[4*i],ids[4*i+1],ids[4*i+2]));
  const rows=[{image},...controls].map(({image,view,target})=>({view,target,rgba:image.rgba,gaps:new Uint32Array(256),channelGaps:new Uint32Array(256),sum:0,rgb:0,luma:0}));
  let pixels=0,edges=0,weakest=null,weakestChannel=null,borderPixels=0;
  const point=i=>[i%w,Math.floor(i/w)];
  const luma=(b,i)=>(54*b[i]+183*b[i+1]+19*b[i+2]+128)>>8;
  const difference=(c,a,b)=>Math.max(Math.abs(c[a]-c[b]),Math.abs(c[a+1]-c[b+1]),Math.abs(c[a+2]-c[b+2]));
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
      const channelGap=difference(c,a,b);
      if(weak && row===rows[0] && channelGap<weakGap) weak.add(i,j,channelGap);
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
  function visit(i,x,fn) {
    if(x) fn(i,i-1);
    if(x<w-1) fn(i,i+1);
    if(i>=w) fn(i,i-w);
    if(i<inside.length-w) fn(i,i+w);
  }
  for(let i=0;i<inside.length;i++) if(inside[i]) {
    pixels++;
    const x=i%w;
    if(!x || x===w-1 || i<w || i>=inside.length-w) borderPixels++;
    for(const row of rows) row.luma+=luma(row.rgba,4*i);
    visit(i,x,edge);
  }
  // Revisit only the winning component for attribution. This keeps the
  // comparison on the same edges even if disabling a light moves the
  // lowest-contrast patch to the opposite side of the subject.
  if(weak?.result.largest) {
    const patch=weak.result,sums=new Float64Array(rows.length),restored=new Uint32Array(rows.length);
    let left=w,top=h,right=0,bottom=0;
    function measurePair(i,j) {
      if(inside[j]) return;
      const a=4*i,b=4*j;
      if(filter && !filter.has(decodeId(ids[b],ids[b+1],ids[b+2]))) return;
      if(difference(rows[0].rgba,a,b)>=weakGap || !weak.inLargest(i,j)) return;
      const x=i%w,y=Math.floor(i/w);
      left=Math.min(left,x); right=Math.max(right,x);
      top=Math.min(top,y); bottom=Math.max(bottom,y);
      for(let k=0;k<rows.length;k++) {
        const gap=difference(rows[k].rgba,a,b);
        sums[k]+=gap;
        if(gap>=weakGap) restored[k]++;
      }
    }
    for(let i=0;i<inside.length;i++) if(inside[i]) visit(i,i%w,measurePair);
    patch.box=[left,top,right-left+1,bottom-top+1];
    patch.meanMaxChannelGap=sums[0]/patch.largest;
    patch.controls=rows.slice(1).map(({view,target},k)=>({view,target,
      restored:restored[k+1],channelGapChangeWhenDisabled:(sums[k+1]-sums[0])/patch.largest}));
  }
  function p10(gaps) {
    if(!edges) return null;
    let rank=Math.ceil(edges/10);
    for(let i=0;i<gaps.length;i++) if((rank-=gaps[i])<=0) return i;
  }
  const measure=row=>({p10LumaGap:p10(row.gaps),meanLuma:pixels?row.luma/pixels:null,meanLumaGap:edges?row.sum/edges:null,
    p10MaxChannelGap:p10(row.channelGaps),meanMaxChannelGap:edges?row.rgb/edges:null});
  return {pixels,borderPixels,edgeAgainst,weakOutline:weak?.result,edges,weakest,weakestChannel,...measure(rows[0]),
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

// Object numbers can differ across processes. Compare pixels after each
// backend has resolved its own IDs to the requested scene subtree.
function compareCoverage(dir,gl,webgpu) {
  let intersection=0,union=0;
  const only={gl:0,webgpu:0},probes={};
  for(let i=0;i<gl.bits.length;i++) {
    const a=gl.bits[i],b=webgpu.bits[i];
    if(!a && !b) continue;
    union++;
    if(a && b) { intersection++; continue; }
    const backend=a?'gl':'webgpu';
    only[backend]++;
    probes[backend]??=['probe',dir,String(i%gl.w),String(Math.floor(i/gl.w))];
  }
  return {intersection,union,iou:union?intersection/union:null,only,probes};
}

export function explainVisibility(dir,node,minIou,all=false,{minPixels,maxPixelDrop,weakGap}={}) {
  const manifest=read(join(dir,'capture.json'));
  const {frames,backends,images}=manifest;
  check(typeof node==='string' && node.startsWith('/root/') && !node.endsWith('/'),
    'Use an absolute scene node path, such as /root/Room/Chrome','USAGE');
  check(Number.isSafeInteger(frames) && frames>0 && Array.isArray(backends) && backends.length &&
    new Set(backends).size===backends.length && Array.isArray(images) && images.every(i=>backends.includes(i?.backend) &&
    /^[a-f0-9]{64}$/.test(i?.sha256)),'Expected a hashed diagnostic capture','INVALID_CAPTURE');
  const gate=minIou!==undefined;
  if(gate) {
    check(Number.isFinite(minIou) && minIou>0 && minIou<=1,
      'Use --min-iou with a number above zero and at most one','USAGE');
    check(backends.length===2,'Capture both backends with --gpu both and --views object_id','INVALID_CAPTURE');
  }
  if(minPixels!==undefined) check(Number.isSafeInteger(minPixels) && minPixels>=1,
    'Use --min-pixels with a positive integer','USAGE');
  if(maxPixelDrop!==undefined) check(all && Number.isFinite(maxPixelDrop) && maxPixelDrop>=0 && maxPixelDrop<1,
    'Use --all and --max-pixel-drop with a fraction from zero up to but excluding one','USAGE');
  if(weakGap!==undefined) check(Number.isInteger(weakGap) && weakGap>=1 && weakGap<=255,
    'Use --weak-gap with an integer from 1 to 255','USAGE');
  if(all) return sequence(dir,node,minIou,manifest,minPixels,maxPixelDrop,weakGap);
  const result={},masks={};
  for(const backend of backends) {
    const capture=subjectCapture(dir,backend,frames,true);
    check(capture.mask,'Capture object_id with the color pass','INVALID_CAPTURE',{backend});
    const objects=capture.objects.filter(o=>under(o.path,node));
    const revealed=capture.unblocked?.objects.some(o=>under(o.path,node));
    const blocker=capture.unblocked?.blocker;
    const blocked=blocker && !under(blocker,node) && !under(node,blocker) && (objects.length || revealed)?
      obstruction(capture,{node,occluder:blocker,name:node,maxObstruction:1},frames):null;
    const adjacent=new Map();
    const coverage=backends.length===2 ? new Uint8Array(capture.w*capture.h) : undefined;
    if(coverage) masks[backend]={bits:coverage,w:capture.w,trace:capture.trace};
    const outline=silhouette(capture,objects,{neighbors:adjacent,coverage,weakGap});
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
    const point=blocked?.pixel??outline.weakOutline?.sample?.inside??outline.weakest?.inside;
    const meshes=meshVisibility(capture,node);
    const hidden=meshes?.indexed>0 && meshes.hidden===meshes.indexed;
    result[backend]={state:objects.length?'visible':blocked?'obstructed':hidden?'hidden':'unobserved',meshes,
      box:objects.length?box:null,screenFraction:outline.pixels/(capture.w*capture.h),
      silhouette:outline,neighborCount:adjacent.size,neighbors,obstruction:blocked,probe:point?['probe',dir,...point.map(String)]:null};
  }
  const report={node,frames,backends:result};
  if(masks.gl && masks.webgpu) {
    const matched=/^[a-f0-9]{64}$/.test(masks.gl.trace) && masks.gl.trace===masks.webgpu.trace;
    if(gate) check(matched,'GL and WebGPU need the same replay trace','INVALID_CAPTURE',{node,frames});
    if(matched) {
      const comparison=report.comparison=compareCoverage(dir,masks.gl,masks.webgpu);
      if(gate) comparison.minIou=minIou;
    }
  }
  if(minPixels!==undefined) {
    report.minPixels=minPixels;
    report.belowMinimum=backends.filter(b=>result[b].silhouette.pixels<minPixels);
  }
  if(gate) check(report.comparison.iou!==null && report.comparison.iou>=minIou,
    report.comparison.union?'Subject masks differ beyond the permitted overlap loss':'Neither backend shows the subject',
    'VISUAL_REGRESSION',report);
  check(!report.belowMinimum?.length,'Subject has too few visible pixels','VISUAL_REGRESSION',report);
  return report;
}

// Read each sample independently. Retain only the counts and links so
// a long replay does not keep a pair of full-resolution masks per frame.
function sequence(dir,node,minIou,{frames,backends,images,binary,size,samples},minPixels,maxPixelDrop,weakGap) {
  check(Array.isArray(samples) && samples.length && new Set(samples.map(s=>s?.frame)).size===samples.length &&
    samples.every(s=>Number.isSafeInteger(s?.frame) && s.frame>0 && s.frame<frames && s.path==='frame-'+s.frame),
    'Use the root of a capture with distinct --at samples','INVALID_CAPTURE');
  const trace=images[0]?.trace;
  check(/^[a-f0-9]{64}$/.test(binary) && /^[a-f0-9]{64}$/.test(trace) && images.every(i=>i.trace===trace),
    'Expected a single replay and executable','INVALID_CAPTURE');
  const timeline=[],skipped=[];
  let firstFailure=null;
  for(const {frame,path} of [...samples].sort((a,b)=>a.frame-b.frame).concat({frame:frames,path:'.'})) {
    const folder=join(dir,path);
    if(frame!==frames) {
      const m=read(join(folder,'capture.json'));
      check(m.version===1 && m.binary===binary && m.frames===frame && m.traceFrames===frames &&
        m.size?.w===size?.w && m.size?.h===size?.h && Array.isArray(m.backends) &&
        m.backends.length===backends.length && backends.every(b=>m.backends.includes(b)) &&
        Array.isArray(m.images) && m.images.every(i=>i?.trace===trace),
        'Sample differs from the parent capture','INVALID_CAPTURE',{frame});
      if(frame<3) { skipped.push(frame); continue; }
    }
    const report=explainVisibility(folder,node,undefined,false,{weakGap});
    const previous=timeline.at(-1);
    const failures=[];
    const rows=Object.fromEntries(backends.map(b=>{
      const r=report.backends[b];
      const pixels=r.silhouette.pixels;
      const row={state:r.state,pixels};
      if(weakGap!==undefined) row.weakOutline=r.silhouette.weakOutline;
      if(minPixels!==undefined && pixels<minPixels) failures.push({backend:b,metric:'minPixels',observed:pixels});
      if(previous && maxPixelDrop!==undefined) {
        const before=previous.backends[b].pixels;
        row.drop=before ? Math.max(0,before-pixels)/before : null;
        if(row.drop!==null && row.drop>maxPixelDrop) failures.push({backend:b,metric:'maxPixelDrop',
          observed:row.drop,previousFrame:previous.frame,previousPixels:before,inspectPrevious:previous.inspect});
      }
      return [b,row];
    }));
    const comparison=report.comparison;
    const entry={frame,backends:rows,comparison,inspect:['visibility',folder,node]};
    if(minIou!==undefined && !(comparison?.iou>=minIou)) failures.push({metric:'minIou',observed:comparison?.iou});
    if(weakGap!==undefined) entry.inspect.push('--weak-gap',String(weakGap));
    if(failures.length) {
      entry.failures=failures;
      firstFailure??=entry;
    }
    timeline.push(entry);
  }
  if(maxPixelDrop!==undefined) check(timeline.length>=2,
    'Capture at least two object ID samples from frame 3 onward','INVALID_CAPTURE');
  const result={node,frames,timeline,skipped,minIou,minPixels,maxPixelDrop,firstFailure};
  check(!firstFailure,'Subject visibility failed at frame '+firstFailure?.frame,'VISUAL_REGRESSION',result);
  return result;
}
