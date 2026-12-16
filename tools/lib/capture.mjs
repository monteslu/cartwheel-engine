// Re-render one verified playthrough with a different diagnostic pass each time.
// Keep the CPU trace and per-pass counters so an image cannot silently describe a different run.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, executable, read, record, root } from './playtest.mjs';
import { compare } from '../state-trace.mjs';
import { readImage } from './png.mjs';

export const views=['color','depth','normals','world_normals','velocity','ao','bloom','roughness','metalness','diffuse'];
export const renderMetrics=['draw_calls','triangles','visible','frustum_culled','occlusion_culled',
  'reflection_captures','grid_updates','grid_deferred','lod_peak_px'];

export async function capture(p,dir,{gpu,post,limits,views:list='depth,world_normals,velocity'}) {
  check(['gl','webgpu','both'].includes(gpu),'Specify --gpu gl, webgpu or both','USAGE');
  const budget=limits===undefined?{}:read(limits), violations=[];
  check(limits===undefined || (budget && typeof budget==='object' && !Array.isArray(budget) &&
    Object.keys(budget).length && Object.entries(budget).every(([name,max])=>
      renderMetrics.includes(name) && Number.isFinite(max) && max>=0)),
    'Expected nonnegative maxima for '+renderMetrics.join(', '),'INVALID_LIMITS');
  const modes=[...new Set(['color',...list.split(',')])];
  check(!p.commands || p.commands.split(';').filter(Boolean).length<32 || modes.length===1,
    'Reserve one command slot for diagnostic views','USAGE');
  check(modes.every(v=>views.includes(v)),'Unknown view. Choose '+views.join(', '),'USAGE');
  check(p.frames>=3 && typeof post==='string' && /^[\w./-]+$/.test(post),
    'Use at least three frames and --post PATH to a PostProcess node','USAGE');
  const cpu=join(dir,'cpu');
  mkdirSync(cpu);
  const reference=await record(p,cpu);
  check(!reference.failure,'CPU assertion failed','ASSERTION_FAILED',{failure:reference.failure});
  const images=[];
  let size;
  for (const backend of gpu==='both'?['gl','webgpu']:[gpu]) {
    for (const view of modes) {
      const key=backend+'-'+view, base=join(dir,key), shot=base+'.png';
      const mode=view==='color'?'NONE':view.toUpperCase();
      const env={...process.env,...p.env,CW_WORKERS:'0',CW_SAVE_FILE:base+'.save',
        CW_TRACE_EVENTS:'1',CW_STATE_TRACE:base+'.jsonl',CW_TRACE_FIELDS:p.fields.join(' ')};
      const r=spawnSync(process.execPath,[join(root,'tools/run-cart.mjs'),'--host','native','--app',p.app,
        '--exe',executable(p),'--gpu',backend,'--frames',String(p.frames),'--seed',String(p.seed),
        '--input',join(cpu,'input.json'),'--start-cmds',[p.commands,view==='color'?'':'@3 set '+post+' debug_view '+mode].filter(Boolean).join(';'),
        '--end-cmds','get '+post+' debug_view;pipeline;perf render;perf peaks','--end-out',base+'.passes.jsonl',
        '--log',base+'.log','--shot',shot,'--state',base+'.json'],{env,encoding:'utf8',maxBuffer:8*1024*1024});
      check(r.status===0,r.error?.message || r.stderr?.slice(-900) || 'Render failed','RENDER_FAILED',{key});
      const [property,pipeline,work,peaks]=readFileSync(base+'.passes.jsonl','utf8').trim().split('\n').map(JSON.parse);
      check(property.value===mode && Array.isArray(pipeline?.passes),'Expected '+mode+' on '+post,'VIEW_FAILED',{key,property});
      const pass=name=>pipeline.passes.some(v=>v.name===name && v.ran);
      check(view==='color' || pass('debug_view'),'Diagnostic pass did not run','VIEW_FAILED',{key});
      if (view==='ao' || view==='bloom') check(pass(view==='ao'?'ssao':'bloom'),
        'Enable the source pass in the scene before capturing '+view,'VIEW_FAILED',{key});
      const state=read(base+'.json');
      if (['roughness','metalness','diffuse'].includes(view))
        check(pass('gi') && state['render.material_view_ready']===1,'Material buffer unavailable','VIEW_FAILED',{key});
      check(state['cw.gpu.api']===(backend==='gl'?1:2) && state['cw.simulation']===0 && state['cw.gpu.errors']===0 && !state['render.skipped'] &&
        state['cw.frame']===p.frames,'Unexpected graphics state','RENDER_FAILED',{key});
      const comparison=await compare(join(cpu,'trace.jsonl'),base+'.jsonl');
      check(comparison.match,'Gameplay changed during diagnostic capture','DIVERGED',{key,comparison});
      const {w,h}=readImage(shot);
      size??={w,h};
      check(w===size.w && h===size.h,'Render sizes differ','VIEW_FAILED',{key});
      // Older binaries treat unknown perf commands as timing queries.
      const complete=work?.frame===p.frames && work.rendered===true &&
        peaks?.rendered_frames===p.frames && peaks.last_frame===p.frames;
      if (view==='color' && limits!==undefined) {
        for (const [metric,limit] of Object.entries(budget)) {
          const peak=peaks?.metrics?.[metric];
          check(complete && Number.isFinite(work[metric]) && Number.isFinite(peak?.value) &&
            peak.value>=work[metric] && Number.isSafeInteger(peak.frame) && peak.frame>=1 && peak.frame<=p.frames &&
            Number.isSafeInteger(peak.tick) && peak.tick>=0,
            'Missing full replay render counters for '+metric,'INCOMPLETE_REPORT',{key,metric});
          if (peak.value>limit) violations.push({backend,metric,limit,...peak});
        }
      }
      images.push({backend,view,work:work?.rendered===true?work:null,peaks:peaks?.metrics?peaks:null,shot:key+'.png',passes:key+'.passes.jsonl',frames:comparison.frames,trace:comparison.sha256});
    }
  }
  const result={version:1,binary:reference.binary,size,images,budget,violations};
  writeFileSync(join(dir,'capture.json'),JSON.stringify(result,null,2)+'\n');
  check(!violations.length,'Replay exceeded render limits','RENDER_BUDGET',result);
  return result;
}

// Approximate values from the displayed, quantized images. Keep the raw
// bytes alongside them so callers can distinguish clipping from real data.
export function probe(dir,x,y) {
  const {version,size:{w,h},images}=read(join(dir,'capture.json'));
  check(version===1 && Number.isSafeInteger(x) && Number.isSafeInteger(y) && x>=0 && y>=0 && x<w && y<h,
    'Expected integer pixel coordinates inside the capture','INVALID_PIXEL');
  const backends={};
  for (const {backend,shot,view} of images) {
    check(['gl','webgpu'].includes(backend) && views.includes(view) && shot===backend+'-'+view+'.png',
      'Unexpected capture manifest','INVALID_CAPTURE');
    const img=readImage(join(dir,shot));
    check(img.w===w && img.h===h,'Mismatched capture dimensions','INVALID_CAPTURE');
    const data=backends[backend]??={rgb:{}};
    const idx=4*(y*w+x);
    const rgb=data.rgb[view]=Array.from(img.rgba.slice(idx,idx+3));
    if (view==='world_normals' || view==='normals') {
      data[view==='world_normals'?'worldNormal':'viewNormal']=rgb.every(n=>n===0)?null:rgb.map(n=>2*n/255-1);
    }
    if (view==='depth') data.viewDepth=rgb[0]?4*(255/rgb[0]-1):null;
    if (view==='velocity') {
      data.velocityUV=rgb.slice(0,2).map(n=>(n/255-.5)/20);
      data.velocityAtLimit=rgb.slice(0,2).some(n=>n===0 || n===255);
    }
    if (view==='roughness' || view==='metalness') data[view]=rgb[0]/255;
    if (view==='diffuse') data.diffuseLinear=rgb.map(v=>v/255);
    if (view==='ao') data.visibility=rgb[0]/255;
  }
  for (const data of Object.values(backends)) if (data.worldNormal===null) data.viewDepth=null;
  return {x,y,backends};
}
