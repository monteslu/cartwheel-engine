// Capture one orbit in a single game process so every view reuses the same
// packed resource and shader state. Retain full resolution PNGs for inspection.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { check, read, root, sdk, sha } from './playtest.mjs';
import { assetHostEnv } from './asset-host.mjs';
import { readImage, writePng } from './png.mjs';

const count=12, passes=9, warmup=count, measured=count*passes, frames=warmup+measured+5;
export const growthLimits=['previewCallsGrowth','previewTrianglesGrowth','previewGpuMsGrowth','previewResourceBytesGrowth','previewTextureBytesGrowth','previewGeometryBytesGrowth'];
export const previewLimits=['previewResourceBytes','previewTextureBytes','previewGeometryBytes','previewCalls','previewTriangles','previewClippedViews','previewBlankViews','previewGpuMs',...growthLimits];
export const minTimingSamples=3;

export function checkOrbit(orbit,limits,summary) {
  const {views,model,timerSupported}=orbit;
  const costs=orbit.costs={};
  function metric(field,actual,views,action) {
    costs[field]=actual;
    if(!Object.hasOwn(limits,field) || (actual!==null && actual<=limits[field])) return;
    const examples=views.map(({degrees,file})=>({degrees,file}));
    summary.violations.push({field,limit:limits[field],actual,path:model,views:examples,
      ...(actual===null?{reason:timerSupported?'insufficientSamples':'timerUnavailable'}:{})});
    summary.repairs.push({field,path:model,action});
  }
  function peak(field,key,action) {
    const max=Math.max(...views.map(v=>v[key]));
    metric(field,max,views.filter(v=>v[key]===max),action);
  }
  metric('previewResourceBytes',orbit.load.resourceBytes,[],'Review loaded geometry, texture resolution and the texture format on this backend.');
  metric('previewTextureBytes',orbit.load.textureBytes,[],'Check texture resolution, BC7 fallback and extra material views.');
  metric('previewGeometryBytes',orbit.load.geometryBytes,[],'Check mesh attributes, morph targets and LOD indices.');
  peak('previewCalls','calls','Check the number of mesh primitives and merge compatible materials.');
  peak('previewTriangles','triangles','Inspect repeated instances and simplify the geometry used in the preview.');
  const clipped=views.filter(v=>v.clipped), blank=views.filter(v=>!v.visible);
  metric('previewClippedViews',clipped.length,clipped,'Inspect the frame edges and check the initial pose against the rest bounds.');
  metric('previewBlankViews',blank.length,blank,'Inspect face orientation, material opacity and edge-on views.');
  const missing=views.filter(v=>!timerSupported || v.samples.length<minTimingSamples);
  if(missing.length) metric('previewGpuMs',null,missing,timerSupported?
    'Repeat on an idle GPU and inspect turntable/timings.jsonl for delayed queries.':
    'Use a device and backend with GPU timing enabled.');
  else peak('previewGpuMs','gpuMs','Inspect the slowest angles for overlapping geometry and expensive materials. Profile the model in the game.');
}

function median(values) {
  const sorted=values.slice().sort((a,b)=>a-b);
  return sorted.length?(sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])/2:null;
}

// Timestamps arrive late, in batches, and may be skipped. Join by renderer
// frame ID before assigning a measurement to a camera angle.
const timerSlots=[0,1,2,3].map(i=>[`preview.sources[${i}]`,`preview.times[${i}]`]);
export function orbitSamples(rows) {
  const times=new Map(), ids=new Set();
  const samples=Array.from({length:count},()=>[]);
  check(rows.length===frames,'Incomplete preview timing trace','RENDER_FAILED');
  for(const [i,{frame,state:s}] of rows.entries()) {
    const id=s?.['preview.render_frame'];
    check(frame===i+1 && s?.['preview.view']===i%count && Number.isSafeInteger(id) && !ids.has(id) &&
      s['cw.gpu.errors']===0,'Unexpected preview frame '+frame+'. Rebuild cwpreview.','RENDER_FAILED');
    ids.add(id);
    for(const [frameKey,timeKey] of timerSlots) {
      const source=s[frameKey],ms=s[timeKey];
      if(source===0) continue;
      check(source!==id && ids.has(source) && !times.has(source) && Number.isFinite(ms) && ms>=0,
        'Invalid preview timer batch. Rebuild cwpreview.','RENDER_FAILED',{frame,source});
      times.set(source,ms);
    }
  }
  for(const {state:s} of rows.slice(warmup,warmup+measured)) {
    const renderFrame=s['preview.render_frame'];
    if(times.has(renderFrame)) samples[s['preview.view']].push({renderFrame,gpuMs:times.get(renderFrame)});
  }
  return samples;
}

export function turntable(dir,build,model,gpu) {
  const exe=join(sdk?join(root,'bin'):build,process.platform==='win32'?'cwpreview.exe':'cwpreview');
  check(existsSync(exe),sdk?'This SDK lacks cwpreview':'Build cwpreview with ninja -C build/native cwpreview','MISSING_TOOL');
  const dest=join(dir,'turntable'),shot=join(dest,'orbit.png'),state=join(dest,'orbit.json');
  mkdirSync(dest);
  const edge=1080,size=360,cols=4;
  const trace=join(dest,'timings.jsonl');
  const capture=i=>warmup+measured-count+i+1;
  const missing=join(dest,'missing-programs.txt');
  const env={...assetHostEnv(),T3_MISSING_LOG:missing,CW_PAK:join(dir,'game.cwpak'),CW_PREVIEW_MODEL:model,CW_WORKERS:'0',
    CW_PREVIEW_STEPS:String(count),CW_STATE_TRACE:trace,
    CW_TRACE_FIELDS:'preview.view preview.render_frame cw.gpu.errors '+timerSlots.flat().join(' '),
    CW_CAPTURE_AT:Array.from({length:count},(_,i)=>capture(i)).join(',')};
  const run=spawnSync(process.execPath,[join(root,'tools/run-cart.mjs'),'--host','native','--app','cwpreview',
    '--exe',exe,'--assets',join(dir,'assets'),'--gpu',gpu,'--frames',String(frames),'--seed','1',
    '--shot',shot,'--state',state,'--log',join(dest,'render.log')],{env,encoding:'utf8',maxBuffer:8*1024*1024});
  if(run.status!==0 && existsSync(missing)) {
    const missingPrograms=[...new Set(readFileSync(missing,'utf8').split(/\r?\n/).filter(Boolean))];
    if(missingPrograms.length) check(false,'Preview failed with missing three.c shader states','RENDER_FAILED',
      {model,gpu,missingPrograms,programLog:missing,stderr:run.stderr?.slice(-900)});
  }
  check(run.status===0,run.error?.message||run.stderr?.slice(-900)||'Preview rendering failed','RENDER_FAILED');
  const sheet=Buffer.alloc(size*size*count*4);
  const views=[];
  const samples=orbitSamples(readFileSync(trace,'utf8').trim().split('\n').map(line=>JSON.parse(line)));
  for(let i=0;i<count;i++) {
    const base=shot+'.'+capture(i);
    const stats=read(base+'.json');
    check(stats['cw.gpu.api']===(gpu==='gl'?1:2) && stats['cw.gpu.errors']===0 && !stats['render.skipped'],
      'Invalid preview frame '+(i+1),'RENDER_FAILED');
    check(stats['preview.view']===i,'Wrong preview angle','RENDER_FAILED');
    const file='turntable/'+String(i*30).padStart(3,'0')+'.png';
    renameSync(base+'.png',join(dir,file));
    rmSync(base+'.passes.jsonl');
    rmSync(base+'.json');
    const {w,h,rgba}=readImage(join(dir,file));
    check(w===edge && h===edge,'Unexpected preview dimensions','RENDER_FAILED');
    let visible=0,clipped=false;
    for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
      const dst=((Math.floor(i/cols)*size+y)*cols*size+(i%cols)*size+x)*4;
      let r=0,g=0,b=0;
      for(let dy=0;dy<3;dy++) for(let dx=0;dx<3;dx++) {
        const src=((3*y+dy)*edge+3*x+dx)*4;
        r+=rgba[src];g+=rgba[src+1];b+=rgba[src+2];
        if(rgba[src]!==rgba[0] || rgba[src+1]!==rgba[1] || rgba[src+2]!==rgba[2]) {
          visible++;
          if(!x || !y || x===size-1 || y===size-1) clipped=true;
        }
      }
      sheet[dst]=Math.round(r/9);sheet[dst+1]=Math.round(g/9);sheet[dst+2]=Math.round(b/9);sheet[dst+3]=255;
    }
    views.push({degrees:i*30,file,sha256:sha(join(dir,file)),visible,clipped,renderFrame:stats['preview.render_frame'],
      calls:stats['preview.calls'],triangles:stats['preview.triangles']});
  }
  const final=read(state);
  check(final['cw.gpu.errors']===0,'GPU error while collecting timings','RENDER_FAILED');

  const load={textureBytes:final['preview.texture_bytes'],geometryBytes:final['preview.geometry_bytes'],
    resourceBytes:final['preview.resource_bytes'],fileBytes:final['preview.file_bytes'],
    readMs:final['preview.read_ms'],decodeMs:final['preview.decode_ms'],finishMs:final['preview.finish_ms']};
  check(Object.values(load).every(v=>Number.isFinite(v) && v>=0),'Missing preview resource statistics. Rebuild cwpreview.','RENDER_FAILED');
  load.accounting='gltf-owners-v1';
  const log=readFileSync(join(dest,'render.log'),'utf8');
  const ktx2Target=log.match(/textures: KTX2 transcodes to ([a-z0-9]+)/i)?.[1]??null;
  const adapter=log.match(/(?:WebGPU adapter|GL): ([^\r\n]+)/)?.[1]??null;
  const timerSupported=final['preview.gpu_supported']===1;
  rmSync(shot);
  for(const [i,view] of views.entries()) {
    view.samples=samples[i];
    view.gpuMs=median(view.samples.map(s=>s.gpuMs));
  }
  const times=views.map(v=>v.gpuMs).filter(Number.isFinite);
  const medianGpuMs=median(times);
  check(views.some(v=>v.visible>0),'All turntable frames were blank','RENDER_FAILED');
  const preview='turntable.png';
  writePng(join(dir,preview),cols*size,count/cols*size,sheet);
  return {model,gpu,adapter,ktx2Target,load,preview,timerSupported,minTimingSamples,warmupFrames:warmup,passes,medianGpuMs,timedViews:times.length,thumbnail:views[1].file,views};
}

// Verify the PNGs against the recorded digests before using them as evidence.
// The view paths come from the fixed orbit, never from the supplied report.
export function compareOrbit(summary,dir,against,limits={}) {
  const before=read(join(against,'assets.json'));
  const a=before.turntable,b=summary.turntable;
  check(before.version===1 && Array.isArray(a?.views) && a.views.length===count &&
    a.model===b.model && a.gpu===b.gpu && a.adapter===b.adapter &&
    Number.isSafeInteger(before.totals?.packBytes) && Number.isSafeInteger(a.load?.resourceBytes),
    'Expected a complete turntable of the same model, backend and adapter','INVALID_REFERENCE');
  const sameAccounting=a.load.accounting===b.load.accounting;
  const comparison={against,views:count,packBytesSaved:before.totals.packBytes-summary.totals.packBytes,
    resourceBytesSaved:sameAccounting?a.load.resourceBytes-b.load.resourceBytes:null,changedPixels:0,changes:[]};
  for(const [i,view] of b.views.entries()) {
    const prior=a.views[i],{degrees,file}=view;
    check(prior?.degrees===degrees && prior.file===file && typeof prior.sha256==='string',
      'Baseline view missing or unverified. Record a new baseline.','INVALID_REFERENCE',{degrees});
    const reference=join(against,file),actual=join(dir,file);
    for(const [path,digest] of [[reference,prior.sha256],[actual,view.sha256]])
      check(existsSync(path) && sha(path)===digest,'Turntable PNG changed or missing','ARTIFACT_CHANGED',{path,degrees});
    if(view.sha256===prior.sha256) continue;
    const p=readImage(reference),q=readImage(actual);
    check(p.w===q.w && p.h===q.h,'Turntable dimensions differ','INVALID_REFERENCE',{degrees});
    let left=p.w,top=p.h,right=-1,bottom=-1,changed=0,peak=0,hotspot;
    for(let offset=0;offset<p.rgba.length;offset+=4) {
      let delta=0;
      for(let c=0;c<4;c++) delta=Math.max(delta,Math.abs(p.rgba[offset+c]-q.rgba[offset+c]));
      if(!delta) continue;
      const x=offset/4%p.w,y=Math.floor(offset/4/p.w);
      if(delta>peak) { peak=delta; hotspot=[x,y]; }
      left=Math.min(left,x);
      top=Math.min(top,y);
      right=Math.max(right,x);
      bottom=Math.max(bottom,y);
      changed++;
    }
    if(!changed) continue;
    comparison.changedPixels+=changed;
    comparison.changes.push({degrees,reference,actual,changed,peak,hotspot,box:[left,top,right-left+1,bottom-top+1]});
  }
  // Compare like angles before taking peaks. A regression in a cheap view
  // can be hidden by the unchanged peak cost of a more expensive view.
  const growth=comparison.growth={};
  function compare(field,readValue,action,resource=false) {
    const rows=(resource?[b.load]:b.views).map((view,i)=>{
      const previous=readValue(resource?a.load:a.views[i],a),current=readValue(view,b);
      const delta=previous===null || current===null?null:current-previous;
      return {...(resource?{}:{degrees:view.degrees,file:view.file}),previous,current,delta};
    });
    const missing=rows.filter(v=>v.delta===null);
    const actual=missing.length?null:Math.max(...rows.map(v=>v.delta));
    growth[field]={actual,rows};
    if(!Object.hasOwn(limits,field) || (actual!==null && actual<=limits[field])) return;
    summary.violations.push({field,limit:limits[field],actual,path:b.model,
      ...(missing.length?{reason:'incompleteComparison'}:{}),
      views:resource?[]:rows.filter(v=>v.delta===null || v.delta>limits[field])});
    summary.repairs.push({field,path:b.model,action:missing.length?
      (resource?'Recapture both turntables with the same current cwpreview and SDK.':
        'Recapture both turntables with complete counts and GPU timers on the same adapter.'):action});
  }
  const integer=n=>Number.isSafeInteger(n) && n>=0?n:null;
  compare('previewCallsGrowth',v=>integer(v.calls),'Merge compatible primitives and compare draw calls at the affected angles.');
  compare('previewTrianglesGrowth',v=>integer(v.triangles),'Inspect added geometry and repeated instances at the affected angles.');
  compare('previewGpuMsGrowth',(v,orbit)=>{
    if(orbit.timerSupported!==true || !Array.isArray(v.samples) || v.samples.length<minTimingSamples ||
      !v.samples.every(s=>Number.isSafeInteger(s?.renderFrame) && s.renderFrame>0 && Number.isFinite(s.gpuMs) && s.gpuMs>=0) ||
      new Set(v.samples.map(s=>s.renderFrame)).size!==v.samples.length) return null;
    return median(v.samples.map(s=>s.gpuMs));
  },'Repeat on an idle GPU and check overlapping surfaces and material costs at the affected angles.');
  compare('previewResourceBytesGrowth',v=>sameAccounting?integer(v.resourceBytes):null,'Review added texture and mesh payloads.',true);
  compare('previewTextureBytesGrowth',v=>integer(v.textureBytes),'Inspect larger textures, extra views and fallback formats.',true);
  compare('previewGeometryBytesGrowth',v=>integer(v.geometryBytes),'Inspect added vertices, attributes and LOD indices.',true);
  return comparison;
}
