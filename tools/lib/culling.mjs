// Reconstruct a WebGPU color sample from the same inputs online and offline.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { check, read } from './playtest.mjs';
import { decodeImage } from './png.mjs';

// The readback describes the last compute dispatch, even on a later
// frame with no indirect draws. Never attribute it to an idle pass.
export function cullingSample(state,stats,frame) {
  const draws=state['render.triangle_cull_draws'],tested=state['render.triangle_cull_tested'];
  const meshlets=state['render.meshlets_tested'],depthTested=state['render.meshlets_hiz'];
  const count=n=>Number.isSafeInteger(n) && n>=0;
  check([draws,tested,meshlets,depthTested].every(count) && depthTested<=meshlets,
    'Missing or inconsistent culling counters','VIEW_FAILED',{frame});
  if(!draws) return {active:false,draws,tested,meshlets,depthTested};
  check(stats?.ok===true && stats.tested===tested && tested>0 && count(stats.kept) &&
    stats.kept<=tested && count(stats.tiles) && count(stats.empty_tiles) && stats.empty_tiles<=stats.tiles,
    'Triangle readback does not match the scene pass','VIEW_FAILED',{frame,tested,stats});
  return {active:true,draws,tested,meshlets,depthTested,kept:stats.kept,rejected:tested-stats.kept,
    tiles:stats.tiles,emptyTiles:stats.empty_tiles};
}

// The caller has already verified both complete gameplay and render traces.
function sample(dir,root,frame,work) {
  try {
    return loadSample(dir,root,frame,work);
  } catch(error) {
    if(error.details) throw error;
    check(false,'Unreadable culling sample','INVALID_CAPTURE',{dir,frame,reason:error.message});
  }
}

function loadSample(dir,root,frame,work) {
  const final=frame===root.frames;
  const path=final?dir:join(dir,'frame-'+frame);
  const manifest=final?root:read(join(path,'capture.json'));
  const colors=manifest.images?.filter(i=>i.backend==='webgpu' && i.view==='color');
  const entry=colors?.[0];
  const trace=root.images.find(i=>i.backend==='webgpu' && i.view==='color').trace;
  check(manifest.version===1 && manifest.frames===frame && (final || manifest.traceFrames===root.frames) &&
    manifest.binary===root.binary && isDeepStrictEqual(manifest.size,root.size) &&
    isDeepStrictEqual(manifest.backends,root.backends) && colors?.length===1 && entry.frames===frame &&
    entry.trace===trace && entry.shot==='webgpu-color.png' && entry.passes==='webgpu-color.passes.jsonl' &&
    entry.culling && entry.sha256,'Expected a matching WebGPU --culling capture','INVALID_CAPTURE',{dir,frame});
  const state=read(join(path,'webgpu-color.json'));
  const replies=readFileSync(join(path,entry.passes),'utf8').trim().split('\n').map(JSON.parse);
  const recorded=replies.filter(r=>r?.rendered===true);
  check(recorded.length===1 && isDeepStrictEqual(recorded[0],work) && isDeepStrictEqual(entry.work,work),
    'Render counters differ from the full trace','ARTIFACT_CHANGED',{dir,frame});
  const stats=cullingSample(state,replies.at(-1),frame);
  check(state['cw.frame']===frame && isDeepStrictEqual(stats,entry.culling),
    'Culling record differs from saved frame or GPU response','ARTIFACT_CHANGED',{dir,frame});
  const file=join(path,entry.shot),bytes=readFileSync(file);
  check(createHash('sha256').update(bytes).digest('hex')===entry.sha256,
    'Capture image changed','ARTIFACT_CHANGED',{dir,frame});
  const {w,h,rgba}=decodeImage(bytes,file);
  check(w===root.size.w && h===root.size.h,'Unexpected image size','RESOLUTION',{dir,frame});
  return {stats,rgba};
}

export function compareCulling(dir,data,against,base,minGain,violations,sampledWork) {
  const list=data.samples??[];
  check(data.backends.includes('webgpu') && Array.isArray(list) && isDeepStrictEqual(list,base.samples??[]) &&
    list.every((s,i)=>Number.isSafeInteger(s?.frame) && s.frame>(i?list[i-1].frame:0) &&
      s.frame<data.frames && s.path==='frame-'+s.frame),
    'Use the same WebGPU sample frames for both captures','UNPAIRED');
  const samples=[];
  let baseline=0,candidate=0;
  for(const frame of [...list.map(s=>s.frame),data.frames]) {
    const pair=sampledWork.get(frame);
    const before=sample(against,base,frame,pair.before),after=sample(dir,data,frame,pair.after);
    const a=before.stats,b=after.stats;
    check(a.active===b.active && a.tested===b.tested,'Different triangle workloads','UNPAIRED',
      {frame,baseline:a,candidate:b});
    let changedPixels=0,firstPixel;
    for(let i=0;i<before.rgba.length;i+=4) {
      if(before.rgba[i]===after.rgba[i] && before.rgba[i+1]===after.rgba[i+1] &&
         before.rgba[i+2]===after.rgba[i+2] && before.rgba[i+3]===after.rgba[i+3]) continue;
      changedPixels++;
      firstPixel??={x:(i/4)%data.size.w,y:Math.floor(i/4/data.size.w)};
    }
    const saved=a.active?a.kept-b.kept:0;
    samples.push({frame,tested:a.tested,baseline:a.kept,candidate:b.kept,saved,changedPixels,firstPixel});
    if(changedPixels) violations.push({backend:'webgpu',metric:'changedPixels',frame,value:changedPixels,limit:0,firstPixel});
    if(saved<0) violations.push({backend:'webgpu',metric:'kept',frame,value:b.kept,limit:a.kept});
    baseline+=a.kept??0;
    candidate+=b.kept??0;
  }
  check(baseline>0 && Number.isSafeInteger(baseline) && Number.isSafeInteger(candidate),
    'Expected a measurable baseline with surviving triangles','INCOMPLETE_REPORT');
  const saved=baseline-candidate,gainPercent=100*saved/baseline;
  if(saved<=0 || (minGain!==undefined && gainPercent<minGain))
    violations.push({backend:'webgpu',metric:'saved',value:saved,minimum:minGain===undefined?1:Math.ceil(baseline*minGain/100)});
  return {dir,baseline,candidate,saved,gainPercent,minGain,samples};
}
