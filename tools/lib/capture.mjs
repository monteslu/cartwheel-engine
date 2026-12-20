// Re-render one verified playthrough with a different diagnostic pass each time.
// Keep the CPU trace and per-pass counters so an image cannot silently describe a different run.
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { renameSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, executable, read, record, root } from './playtest.mjs';
import { cullingSample } from './culling.mjs';
import { readBudget, measure } from './render-budget.mjs';
import { compare } from '../state-trace.mjs';
import { decodeImage, writePng } from './png.mjs';

// Replay a single lighting change and measure its displayed effect. This
// includes exposure and post-processing, so the deltas are not radiance.
const lightingViews=['light_off','shadow_off','ssgi_off','caster_off','bloom_off'];
function compareLight(dir,images,backend,control) {
  const base=images.find(i=>i.backend===backend && i.view==='color');
  const entry=images.find(i=>i.backend===backend && i.view===control.view);
  if(!entry) return; // Startup samples only have a color capture.
  const original=base?.settings?.[control.view];
  check(entry.trace===base?.trace && entry.frames===base.frames &&
    (control.value===false ? original===true : Number.isFinite(original) && original>0),
    'Expected an enabled lighting source in the color replay','VIEW_FAILED',{backend,control,original,frame:entry.frames});
  if(control.view==='caster_off') {
    base.caster=entry.caster='/root/'+control.target.split(' ')[0];
  }
  const {w,h,rgba:a}=checkedImage(dir,base), b=checkedImage(dir,entry).rgba;
  const diff=new Uint8Array(a.length);
  let peak=0,hotspot=null,changed=0,total=0;
  for(let i=0;i<a.length;i+=4) {
    let max=0;
    for(let c=0;c<3;c++) {
      const d=diff[i+c]=Math.abs(a[i+c]-b[i+c]);
      max=Math.max(d,max);
      total+=d;
    }
    diff[i+3]=255;
    if(max>=12) changed++;
    if(max>peak) {peak=max;hotspot=[i/4%w,Math.floor(i/4/w)];}
  }
  const shot=backend+'-'+control.view+'-difference.png';
  writePng(join(dir,shot),w,h,diff);
  entry.effect={target:control.target,original,disabled:control.value,shot,peak,hotspot,changed,
    fraction:changed/(w*h),meanAbsolute:total/(w*h*3),sha256:digest(readFileSync(join(dir,shot)))};
}

export const views=['color','depth','normals','world_normals','velocity','velocity_packed','ao','bloom','roughness','metalness','diffuse','object_id','lod','material_id','overdraw','light_count','occluder_off',...lightingViews];
export function decodeId(r,g,b) {
  return Math.imul(r | g<<8 | b<<16,0x8b2f51)&0xffffff;
}

function visibility({w,rgba},index) {
  check(Array.isArray(index?.meshes),'Missing object index','VIEW_FAILED');
  const owners=new Map(index.meshes.map(m=>[m.id,m]));
  const seen=new Map();
  for(let i=0;i<rgba.length;i+=4) {
    const id=decodeId(rgba[i],rgba[i+1],rgba[i+2]);
    if (!id) continue;
    const x=(i/4)%w,y=Math.floor(i/4/w);
    let entry=seen.get(id);
    if (!entry) seen.set(id,entry={id,...owners.get(id),pixels:0,box:[x,y,1,1]});
    entry.pixels++;
    const box=entry.box;
    if(x<box[0]) { box[2]+=box[0]-x; box[0]=x; }
    box[2]=Math.max(box[2],x-box[0]+1);
    box[3]=y-box[1]+1;
  }
  return [...seen.values()].sort((a,b)=>b.pixels-a.pixels || a.id-b.id);
}

// The eight mesh and procedural detail levels are stored in the owner
// index. Paint the exact ID mask so adjacent chunks can differ in level.
export const lodPalette=[[0,216,255],[35,240,121],[198,242,54],[255,190,28],
  [255,92,37],[250,57,137],[177,97,255],[67,92,255]];
function lodMap({w,h,rgba},objects) {
  const levels=lodPalette.map((rgb,level)=>({level,rgb,pixels:0}));
  const background={rgb:[0,0,0],pixels:0},unknown={rgb:[110,110,110],pixels:0};
  const owners=new Map();
  for(const {id,lod} of objects) {
    check(lod===undefined || (Number.isSafeInteger(lod) && levels[lod]),
      'Invalid mesh level','INVALID_CAPTURE',{id,lod});
    owners.set(id,levels[lod]??unknown);
  }
  const pixels=Buffer.allocUnsafe(w*h*4);
  for(let i=0;i<rgba.length;i+=4) {
    const id=decodeId(rgba[i],rgba[i+1],rgba[i+2]);
    const bucket=id?owners.get(id)??unknown:background;
    bucket.pixels++;
    pixels[i]=bucket.rgb[0];
    pixels[i+1]=bucket.rgb[1];
    pixels[i+2]=bucket.rgb[2];
    pixels[i+3]=255;
  }
  return {pixels,legend:{levels:levels.filter(l=>l.pixels),unknown,background}};
}

function saveLod(dir,images,backend) {
  const entry=images.find(i=>i.backend===backend && i.view==='object_id');
  const mask=checkedImage(dir,entry);
  const {pixels,legend}=lodMap(mask,entry.objects);
  const shot=backend+'-lod.png',path=join(dir,shot);
  writePng(path,mask.w,mask.h,pixels);
  images.push({backend,view:'lod',frames:entry.frames,trace:entry.trace,shot,
    sha256:digest(readFileSync(path)),source:entry.shot,legend});
}

// One material can be bound to multiple slots, on the same mesh or
// different meshes. Keep every binding and count the pixels only once.
function materialVisibility(image,index) {
  check(Array.isArray(index?.meshes),'Missing material index','VIEW_FAILED');
  const materials=new Map();
  for(const mesh of index.meshes) {
    check(Array.isArray(mesh.materials),'Missing material slots','VIEW_FAILED');
    mesh.materials.forEach((m,slot)=>{
      if(!m) return;
      let entry=materials.get(m.id);
      if(!entry) materials.set(m.id,entry={...m,bindings:[]});
      entry.bindings.push({objectId:mesh.id,uid:mesh.uid,path:mesh.path,slot});
    });
  }
  return visibility(image,{meshes:[...materials.values()]});
}

// The blue byte is an additive fragment count, saturated at 255.
export function coverage(image,[x,y,width,height]=[0,0,image.w,image.h]) {
  let fragments=0,covered=0,saturated=0,peak=0,hotspot=null;
  for(let row=y;row<y+height;row++) for(let col=x;col<x+width;col++) {
    const n=image.rgba[4*(row*image.w+col)+2];
    fragments+=n;
    if(n) covered++;
    if(n===255) saturated++;
    if(n>peak) { peak=n; hotspot=[col,row]; }
  }
  return {fragments,covered,saturated,peak,hotspot,mean:fragments/(width*height)};
}

export function lightCount(image,box) {
  const {fragments,covered,peak,hotspot,mean}=coverage(image,box);
  return {candidates:fragments,covered,peak,hotspot,mean};
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function checkedImage(dir,entry) {
  const path=join(dir,entry.shot), bytes=readFileSync(path);
  check(entry.sha256===undefined || digest(bytes)===entry.sha256,'Capture image changed','ARTIFACT_CHANGED',{path});
  return decodeImage(bytes,path);
}

export function saveMissingPrograms(base,pipeline) {
  if(typeof pipeline?.missing_states!=='string') return;
  const states=[...new Set(pipeline.missing_states.split('\n').map(v=>v.trim()).filter(Boolean))];
  if(!states.length) return;
  const file=base+'.missing.txt';
  writeFileSync(file,states.join('\n')+'\n');
  return {file,count:states.length,first:states[0]};
}

function inspectView(base,backend,view,mode,post,frame,settings,occluder,readback) {
  const key=backend+'-'+view;
  const replies=readFileSync(base+'.passes.jsonl','utf8').trim().split('\n').map(JSON.parse);
  const property=post?replies.shift():undefined;
  const [pipeline,work,peaks,...extra]=replies;
  const index=extra[0];
  const blocker=mode==='OBJECT_ID' && occluder ? '/root/'+occluder : undefined;
  if(blocker) check(extra[1]?.type==='bool' && extra[1].value===String(view==='object_id'),
    'Expected a visible occluder in the original and a hidden one in the control','VIEW_FAILED',{key,frame,blocker});
  const values=settings.length?Object.fromEntries(settings.map(({view},i)=>{
    const {value,type}=extra[i]??{};
    check(view==='light_off' ? type==='float' && value!=='' && Number.isFinite(Number(value)) :
      type==='bool' && ['true','false'].includes(value),'Invalid lighting setting','VIEW_FAILED',{key,frame,view,type,value});
    return [view,type==='float'?Number(value):value==='true'];
  })):undefined;
  if(lightingViews.includes(view)) check(values?.[view]===settings[0].value,
    'Lighting override did not hold','VIEW_FAILED',{key,frame,settings,values});
  check((!post || property?.value===mode) && Array.isArray(pipeline?.passes),'Expected '+mode+' on '+post,'VIEW_FAILED',{key,frame,property});
  const pass=name=>pipeline.passes.some(v=>v.name===name && v.ran);
  for(const source of ['ssgi','bloom']) if(settings.some(s=>s.view===source+'_off'))
    check(pass(source)===(view==='color'),source.toUpperCase()+
      ' must run in the original image and stop in the control. Check the quality preset.','VIEW_FAILED',{key,frame});
  check(mode==='NONE' || pass('debug_view'),'Diagnostic pass did not run','VIEW_FAILED',{key,frame});
  if(view==='velocity_packed') check(pass('velocity'),'Velocity pass unavailable','VIEW_FAILED',{key,frame});
  if (view==='ao' || view==='bloom') check(pass(view==='ao'?'ssao':'bloom'),
    'Enable the source pass in the scene before capturing '+view,'VIEW_FAILED',{key,frame});
  const state=read(base+'.json');
  if(!post) check(!pass('debug_view'),'Expected an unmodified color view','VIEW_FAILED',{key,frame});
  if(readback) check(pass('scene') && work?.rendered && work.frame===frame,
    'Expected a scene pass for triangle readback','VIEW_FAILED',{key,frame});
  if (['roughness','metalness','diffuse','object_id','occluder_off','material_id','overdraw'].includes(view))
    check(pass('gi') && state['render.material_view_ready']===1,'Material buffer unavailable','VIEW_FAILED',{key,frame});
  if(view==='light_count') check(state['render.light_count_ready']===1,
    'Use one camera with an active clustered light grid','VIEW_FAILED',{key,frame});
  if(state['cw.three.undrawn']) {
    // Keep the failed view unusable. Supply the exact states to the
    // table generator without rerunning a survey in a different view.
    const programs=saveMissingPrograms(base,pipeline);
    check(false,'No shader for one or more draw states','VIEW_FAILED',
      {key,frame,undrawn:state['cw.three.undrawn'],log:key+'.log',programs});
  }
  check(state['cw.gpu.api']===(backend==='gl'?1:2) && state['cw.simulation']===0 && state['cw.gpu.errors']===0 && !state['render.skipped'] &&
    state['cw.frame']===frame,'Unexpected graphics state','RENDER_FAILED',{key,frame});
  const bytes=readFileSync(base+'.png'), image=decodeImage(bytes,base+'.png');
  const objects=mode==='OBJECT_ID'?visibility(image,index):undefined;
  const materials=view==='material_id'?materialVisibility(image,index):undefined;
  const lights=view==='light_count'?lightCount(image):undefined;
  if(lights) check(index?.mode==='CLUSTERED' && lights.peak<=index.max_in_cluster,
    'Light map exceeds the active cluster grid','VIEW_FAILED',{key,frame,lights,index});
  return {w:image.w,h:image.h,backend,view,blocker,settings:values,objects,materials,frames:frame,sha256:digest(bytes),
    meshIndexSha256:objects && index.visibility===1 ? digest(JSON.stringify(index)) : undefined,
    culling:readback?cullingSample(state,extra.at(-1),frame):undefined,
    overdraw:view==='overdraw'?coverage(image):undefined,
    lightCount:lights,lighting:lights?index:undefined,
    work:work?.rendered===true?work:null,peaks:peaks?.metrics?peaks:null,shot:key+'.png',passes:key+'.passes.jsonl'};
}

export async function capture(p,dir,{gpu,labels,post,light,caster,occluder,limits,at,culling=false,views:list=culling?'color':'depth,world_normals,velocity'}) {
  check(['gl','webgpu','both'].includes(gpu),'Specify --gpu gl, webgpu or both','USAGE');
  check(!culling || gpu!=='gl','Use --culling with --gpu webgpu or both','USAGE');
  if (labels!==undefined) return captureLabels(p,dir,gpu,read(labels));
  const budget=limits===undefined?{}:readBudget(limits,p.frames), violations=[];
  const backends=gpu==='both'?['gl','webgpu']:[gpu];
  const modes=[...new Set(['color',...list.split(',')])];
  const unmask=modes.includes('occluder_off');
  check(unmask ? typeof occluder==='string' && /^(?:[\w-]+\/)*[\w-]+$/.test(occluder) : occluder===undefined,
    'Use --occluder PATH with occluder_off (relative to the scene tree root)','USAGE');
  if((modes.includes('caster_off') || unmask || modes.includes('lod')) && !modes.includes('object_id')) modes.push('object_id');
  const commands=p.commands?.split(';').filter(Boolean)??[];
  for(const [i,command] of commands.entries()) {
    const scheduled=command.startsWith('@')?parseInt(command.slice(1),10):i+2;
    check(scheduled<=p.frames,'Scene command falls after the capture. Use @N to select an earlier frame.',
      'INVALID_PLAN',{command,scheduled,frames:p.frames});
  }
  check(!unmask || commands.length<=30,'Reserve two command slots for occluder_off','USAGE');
  check(commands.length<32 || modes.length===1,
    'Reserve one command slot for diagnostic views','USAGE');
  check(modes.every(v=>views.includes(v)),'Unknown view. Choose '+views.join(', '),'USAGE');
  check(p.frames>=3 && ((culling && modes.length===1 && post===undefined) || (typeof post==='string' && /^[\w./-]+$/.test(post))),
    'Use at least three frames and --post PATH to a PostProcess node','USAGE');
  const needsLight=modes.includes('light_off') || modes.includes('shadow_off');
  check(needsLight ? typeof light==='string' && /^[\w./-]+$/.test(light) : light===undefined,
    'Use --light PATH with light_off or shadow_off','USAGE');
  check(modes.includes('caster_off') ? typeof caster==='string' && /^(?:[\w-]+\/)*[\w-]+$/.test(caster) : caster===undefined,
    'Use --caster PATH with caster_off (relative to the scene tree root)','USAGE');
  const controls=modes.filter(v=>lightingViews.includes(v)).map(view=>({
    view,target:view==='caster_off'?caster+' cast_shadow':view==='ssgi_off'?post+' ssgi':view==='bloom_off'?post+' bloom':light+(view==='light_off'?' energy':' shadow'),
    value:view==='light_off'?0:false
  }));
  const automatic=at==='violations';
  check(!automatic || limits!==undefined,'--at violations requires --limits FILE','USAGE');
  const requested=at===undefined || automatic?[]:at.split(',').map(Number);
  check(at===undefined || automatic || (/^[1-9]\d*(,[1-9]\d*)*$/.test(at) &&
    requested.every((n,i)=>n>=3 && n<=p.frames && (!i || n>requested[i-1]))),
    '--at requires increasing frame numbers from 3 through the end of the plan or violations','USAGE');
  const cpu=join(dir,'cpu');
  mkdirSync(cpu);
  const reference=await record(p,cpu);
  check(!reference.failure,'CPU assertion failed','ASSERTION_FAILED',{failure:reference.failure});
  const images=[];
  let size;
  async function render(backend,view,samples,repeat=false) {
    const key=backend+'-'+view, base=join(dir,key), shot=base+'.png';
    const control=controls.find(c=>c.view===view);
    const settings=view==='color'?controls:control?[control]:[];
    const mode=view==='color' || control?'NONE':view==='occluder_off'?'OBJECT_ID':view.toUpperCase();
    const command=control?'@3 set '+control.target+' '+control.value:view==='color'?'':'@3 set '+post+' debug_view '+mode+
      (view==='occluder_off'?';@3 set '+occluder+' visible false':'');
    const meshIds=';mesh_ids'+(unmask?';get '+occluder+' visible':'');
    const readback=culling && view==='color' && backend==='webgpu';
    const inspect=settings.map(c=>';get '+c.target).join('');
    const env={...process.env,...p.env,CW_WORKERS:'0',CW_SAVE_FILE:base+(repeat?'.repeat.save':'.save'),
      CW_CAPTURE_AT:samples.map(s=>s.frame).join(','),CW_TRACE_EVENTS:'1',CW_TRACE_RENDER:view==='color'?'1':'0',CW_STATE_TRACE:base+'.jsonl',CW_TRACE_FIELDS:p.fields.join(' ')};
    const r=spawnSync(process.execPath,[join(root,'tools/run-cart.mjs'),'--host','native','--app',p.app,
      '--exe',executable(p),'--gpu',backend,'--frames',String(p.frames),'--seed',String(p.seed),
      '--input',join(cpu,'input.json'),'--start-cmds',[p.commands,command].filter(Boolean).join(';'),
      '--end-cmds',(post?'get '+post+' debug_view;':'')+'pipeline;perf render;perf peaks'+(mode==='OBJECT_ID'?meshIds:view==='material_id'?';mesh_ids materials':view==='light_count'?';lighting':inspect)+
        (readback?';pipeline_test triangle_cull_stats':''),'--end-out',base+'.passes.jsonl',
      '--log',base+'.log','--shot',shot,'--state',base+'.json'],{env,encoding:'utf8',maxBuffer:8*1024*1024});
    check(r.status===0,r.error?.message || r.stderr?.slice(-900) || 'Render failed','RENDER_FAILED',{key});
    const selected=[];
    for (const sample of samples) {
      const dest=join(dir,sample.path,key);
      for(const ext of ['.passes.jsonl','.json','.png']) {
        const source=shot+'.'+sample.frame+ext;
        check(existsSync(source),'Intermediate capture missing. Rebuild the native game.','VIEW_FAILED',{key,frame:sample.frame});
        renameSync(source,dest+ext);
      }
      selected.push(inspectView(dest,backend,view,mode,post,sample.frame,settings,occluder,readback));
    }
    const final=inspectView(base,backend,view,mode,post,p.frames,settings,occluder,readback);
    const {peaks}=final;
    const measured=view==='color'?await measure(dir,{backend,frames:p.frames,peaks},budget):null;
    const comparison=measured?.comparison??await compare(join(cpu,'trace.jsonl'),base+'.jsonl');
    check(comparison.match,'Gameplay changed during diagnostic capture','DIVERGED',{key,comparison});
    function describe({w,h,...image}) {
      size??={w,h};
      check(w===size.w && h===size.h,'Render sizes differ','VIEW_FAILED',{key,frame:image.frames});
      return {...image,trace:comparison.sha256};
    }
    selected.forEach((item,i)=>samples[i].images.push(describe(item)));
    return {image:{...describe(final),workSha256:measured?.digest},measured};
  }

  // Discover the union across renderers before scheduling any diagnostic
  // pass. Reuse the color run when only the final frame is needed.
  const scans=new Map();
  if (automatic) {
    const frames=new Set();
    for (const backend of backends) {
      const scan=await render(backend,'color',[]);
      scans.set(backend,scan);
      for (const issue of scan.measured.violations) {
        frames.add(issue.first.frame);
        frames.add(issue.frame);
      }
    }
    requested.push(...[...frames].sort((a,b)=>a-b));
  }
  const samples=requested.filter(n=>n<p.frames).map(frame=>({frame,path:'frame-'+frame,images:[]}));
  for (const sample of samples) mkdirSync(join(dir,sample.path));
  // Debug views are activated at frame 3. Startup evidence is color only.
  const diagnostic=samples.filter(s=>s.frame>=3);
  for (const backend of backends) {
    for (const view of modes) {
      if(view==='lod') continue;
      const scan=view==='color' && scans.get(backend);
      const pass=scan && !samples.length ? scan :
        await render(backend,view,view==='color'?samples:diagnostic,!!scan);
      if (scan) check(scan.measured.digest===pass.measured.digest,
        'Rendering work changed while recapturing budget violations','DIVERGED',{backend});
      if (pass.measured) violations.push(...pass.measured.violations);
      images.push(pass.image);
    }
  }
  if(modes.includes('lod')) for(const backend of backends) {
    saveLod(dir,images,backend);
    for(const sample of diagnostic) saveLod(join(dir,sample.path),sample.images,backend);
  }
  for(const backend of backends) for(const c of controls) {
    compareLight(dir,images,backend,c);
    for(const sample of diagnostic) compareLight(join(dir,sample.path),sample.images,backend,c);
  }
  const result={version:1,binary:reference.binary,size,images,budget,violations,backends,frames:p.frames};
  if (automatic) result.violationFrames=requested;
  if (samples.length) {
    result.samples=samples.map(({frame,path})=>({frame,path}));
    for(const {frame,path,images} of samples)
      writeFileSync(join(dir,path,'capture.json'),JSON.stringify({
        version:1,binary:reference.binary,size,images,backends,frames:frame,traceFrames:p.frames
      },null,2)+'\n');
  }
  writeFileSync(join(dir,'capture.json'),JSON.stringify(result,null,2)+'\n');
  check(!violations.length,'Replay exceeded render limits','RENDER_BUDGET',result);
  return result;
}

function checkedMaterials(dir,{backend,materials:expected},img) {
  const lines=readFileSync(join(dir,backend+'-material_id.passes.jsonl'),'utf8').trim().split('\n');
  const materials=materialVisibility(img,JSON.parse(lines.at(-1)));
  check(JSON.stringify(materials)===JSON.stringify(expected),'Material mask or index changed','ARTIFACT_CHANGED',{backend});
  return materials;
}

// Derive visible pixels from the mask itself, never from caller-supplied boxes.
export function subjectCapture(dir,backend,frame,includeLighting=false,includeVelocity=false) {
  const manifest=read(join(dir,'capture.json'));
  const entries=manifest.images?.filter(i=>i.backend===backend);
  check(entries && new Set(entries.map(i=>i.view)).size===entries.length,
    'Missing or duplicate capture entries','INVALID_CAPTURE',{frame,backend});
  const find=view=>entries.find(i=>i.view===view);
  const bloom=find('bloom_off');
  const color=find('color'), ids=find('object_id'), layers=find('overdraw'), lights=find('light_count');
  check(['gl','webgpu'].includes(backend) && manifest.version===1 && manifest.frames===frame &&
    color?.shot===backend+'-color.png' && color.frames===frame && color.trace && (ids || layers || lights || bloom),
    'Expected color with an object ID, overdraw, light count or bloom control capture','INVALID_CAPTURE',{frame,backend});
  const image=checkedImage(dir,color);
  check(image.w===manifest.size?.w && image.h===manifest.size?.h,'Color resolution differs','RESOLUTION',{frame,backend});
  function matching(entry) {
    check(entry.shot===backend+'-'+entry.view+'.png' && entry.frames===frame && entry.trace===color.trace,
      'Diagnostic frame or trace differs','INVALID_CAPTURE',{frame,backend,view:entry.view});
    const result=checkedImage(dir,entry);
    check(result.w===image.w && result.h===image.h,'Diagnostic resolution differs','RESOLUTION',{frame,backend});
    return result;
  }
  const clear=find('occluder_off');
  if(clear || ids?.blocker) check(ids?.sha256 && clear?.sha256 && color.sha256 &&
    /^\/root\/(?:[\w-]+\/)*[\w-]+$/.test(ids.blocker) && ids.blocker===clear.blocker,
    'Expected paired object IDs with the same occluder','INVALID_CAPTURE',{frame,backend});
  let inventory;
  function objectMask(entry) {
    const image=matching(entry);
    const lines=readFileSync(join(dir,backend+'-'+entry.view+'.passes.jsonl'),'utf8').trim().split('\n');
    if(clear) {
      const flag=JSON.parse(lines.pop());
      check(flag.type==='bool' && flag.value===String(entry===ids),'Occluder visibility changed',
        'INVALID_CAPTURE',{frame,backend});
    }
    const index=JSON.parse(lines.at(-1));
    // The visible rows alone cannot authenticate a change to a hidden mesh.
    if(entry.meshIndexSha256!==undefined || index.visibility===1) {
      check(index.visibility===1 && digest(JSON.stringify(index))===entry.meshIndexSha256,
        'Mesh visibility index changed','ARTIFACT_CHANGED',{frame,backend,view:entry.view});
      if(entry===ids) inventory=index.meshes;
    }
    const objects=visibility(image,index);
    check(isDeepStrictEqual(objects,entry.objects),'Object mask or index changed','ARTIFACT_CHANGED',{frame,backend});
    return image;
  }
  const mask=ids && objectMask(ids),objects=ids?.objects;
  let velocity;
  if(includeVelocity) {
    const entry=find('velocity_packed')??find('velocity');
    check(mask && ids.sha256 && entry?.sha256,'Capture object_id with velocity or velocity_packed','INVALID_CAPTURE',{frame,backend});
    velocity={...matching(entry),view:entry.view};
  }
  const level=find('lod');
  let lod;
  if(level) {
    check(mask && level.source===ids.shot && level.sha256 && ids.sha256,
      'Missing LOD source mask','INVALID_CAPTURE',{frame,backend});
    lod=matching(level);
    const {pixels,legend}=lodMap(mask,objects);
    check(pixels.equals(lod.rgba) && isDeepStrictEqual(legend,level.legend),
      'LOD view or legend differs from the mesh index','ARTIFACT_CHANGED',{frame,backend});
  }
  const unblocked=clear && {mask:objectMask(clear),objects:clear.objects,blocker:clear.blocker};
  const entry=find('material_id'),materialMask=entry && matching(entry);
  const materials=entry && checkedMaterials(dir,entry,materialMask);
  const off=find('caster_off');
  let caster,casterOff;
  if(off) {
    const match=/^([\w/-]+) cast_shadow$/.exec(off.effect?.target);
    check(match && color.caster==='/root/'+match[1] && off.caster===color.caster &&
      color.settings?.caster_off===true && off.settings?.caster_off===false &&
      off.effect.original===true && off.effect.disabled===false && off.sha256 && color.sha256 && ids?.sha256,
      'Expected a verified caster control with object IDs','INVALID_CAPTURE',{frame,backend});
    caster='/root/'+match[1];
    casterOff=matching(off);
  }
  let bloomOff;
  if(bloom) {
    check(/^[\w./-]+ bloom$/.test(bloom.effect?.target) &&
      color.settings?.bloom_off===true && bloom.settings?.bloom_off===false &&
      bloom.effect.original===true && bloom.effect.disabled===false && bloom.sha256 && color.sha256,
      'Expected a verified bloom control','INVALID_CAPTURE',{frame,backend});
    bloomOff=matching(bloom);
  }
  const controls=[];
  if(includeLighting) {
    for(const entry of entries) if(lightingViews.includes(entry.view)) {
      const {view,effect}=entry;
      const property={light_off:'energy',shadow_off:'shadow',ssgi_off:'ssgi',caster_off:'cast_shadow',bloom_off:'bloom'}[view];
      const original=color.settings?.[view],disabled=view==='light_off'?0:false;
      check(effect && /^[\w./-]+ \w+$/.test(effect.target) && effect.target.endsWith(' '+property) &&
        (view==='light_off'?Number.isFinite(original) && original>0:original===true) &&
        entry.settings?.[view]===disabled && effect.original===original && effect.disabled===disabled,
        'Expected a verified lighting control','INVALID_CAPTURE',{frame,backend,view});
      controls.push({view,target:effect.target,image:view==='bloom_off'?bloomOff:view==='caster_off'?casterOff:matching(entry)});
    }
  }
  return {image,backend,trace:color.trace,controls,objects,inventory,mask,velocity,lod,unblocked,materials,materialMask,caster,casterOff,bloomOff,overdraw:layers && matching(layers),lightCount:lights && matching(lights),...manifest.size};
}

// A shared material can also appear outside this subtree, even inside
// its bounding box. Intersect both masks before evaluating map bindings.
export function materialCoverage({mask,materialMask,materials,w,h},objects,name) {
  const ids=new Set(objects.map(o=>o.id));
  const byId=new Map(materials.map(m=>[m.id,m]));
  const a=mask.rgba,b=materialMask.rgba;
  const hotspots={},meshPixels=new Map();
  let pixels=0,missingMap=0,missingNormalMap=0,left=w,top=h,right=0,bottom=0;
  for(let i=0;i<a.length;i+=4) {
    const id=decodeId(a[i],a[i+1],a[i+2]);
    if(!ids.has(id)) continue;
    const m=byId.get(decodeId(b[i],b[i+1],b[i+2]));
    if(name!==undefined && m?.name!==name) continue;
    pixels++;
    const x=i/4%w,y=Math.floor(i/4/w);
    if(!meshPixels.has(id)) meshPixels.set(id,[x,y]);
    if(!m?.map) { missingMap++; hotspots.missingMap??=[x,y]; }
    if(!m?.normalMap) { missingNormalMap++; hotspots.missingNormalMap??=[x,y]; }
    left=Math.min(left,x); top=Math.min(top,y);
    right=Math.max(right,x); bottom=Math.max(bottom,y);
  }
  return {pixels,missingMap,missingNormalMap,hotspots,meshPixels,box:pixels?[left,top,right-left+1,bottom-top+1]:null};
}

export const regionSize=64;

// Center the window on the requested pixel, sliding it in from an edge.
// Count the same work as hotspots even if no object mask was requested.
export function regionAt({w,h,rgba},x,y,baseline) {
  const width=Math.min(regionSize,w),height=Math.min(regionSize,h);
  const left=Math.max(0,Math.min(x-regionSize/2,w-width));
  const top=Math.max(0,Math.min(y-regionSize/2,h-height));
  let total=0,saturated=0;
  for(let j=top;j<top+height;j++) for(let i=left;i<left+width;i++) {
    const count=rgba[(j*w+i)*4+2];
    total+=Math.max(0,count-baseline);
    if(count===255) saturated++;
  }
  return {box:[left,top,width,height],total,mean:total/(width*height),...(baseline?{saturated}:{})};
}

// Scan every origin, including patches that straddle a tile or mesh edge.
// Column sums cover at most 64 rows of 8-bit counts.
export function densestRegion({w,h,rgba},baseline) {
  const width=Math.min(regionSize,w),height=Math.min(regionSize,h);
  const columns=new Uint16Array(w);
  let best=0,box;
  for(let y=0;y<h;y++) {
    let sum=0;
    for(let x=0;x<w;x++) {
      const i=(y*w+x)*4+2;
      columns[x]+=Math.max(0,rgba[i]-baseline);
      if(y>=height) columns[x]-=Math.max(0,rgba[i-height*w*4]-baseline);
      sum+=columns[x];
      if(x>=width) sum-=columns[x-width];
      if(y>=height-1 && x>=width-1 && sum>best) {
        best=sum;
        box=[x+1-width,y+1-height,width,height];
      }
    }
  }
  return best ? {box,total:best,mean:best/(width*height)} : null;
}

// Group screen work by the nearest opaque surface. An occluded layer can
// contribute overdraw, so this is a location, not a cost assigned to a draw.
export function hotspots(dir) {
  const {frames,backends,images}=read(join(dir,'capture.json'));
  check(Number.isSafeInteger(frames) && frames>0 && Array.isArray(backends) && backends.length &&
    new Set(backends).size===backends.length && Array.isArray(images) && images.every(i=>backends.includes(i?.backend)),'Expected a diagnostic capture','INVALID_CAPTURE');
  const result={};
  for (const backend of backends) {
    const passes=images.filter(i=>i.backend===backend &&
      ['color','object_id','overdraw','light_count'].includes(i.view));
    check(new Set(passes.map(i=>i.view)).size===passes.length &&
      passes.every(i=>/^[a-f0-9]{64}$/.test(i.sha256)),'Missing hash or duplicate diagnostic pass','INVALID_CAPTURE');
    const {mask,objects,overdraw,lightCount}=subjectCapture(dir,backend,frames);
    check(mask && (overdraw || lightCount),'Capture object_id and overdraw or light_count together','INVALID_CAPTURE');
    const ranks={};
    for (const [metric,map] of [['extraLayers',overdraw],['lightCandidates',lightCount]]) {
      if (!map) continue;
      const byId=new Map(objects.map(o=>[o.id,{...o,total:0,peak:0,hotspot:null}]));
      let total=0,background=0,saturated=0;
      for(let i=0;i<mask.rgba.length;i+=4) {
        const count=map.rgba[i+2];
        if(metric==='extraLayers' && count===255) saturated++;
        const n=metric==='extraLayers' ? Math.max(0,count-1) : count;
        if(!n) continue;
        total+=n;
        const id=decodeId(mask.rgba[i],mask.rgba[i+1],mask.rgba[i+2]);
        if(!id) { background+=n; continue; }
        const row=byId.get(id);
        row.total+=n;
        if(n>row.peak) {
          row.peak=n;
          row.hotspot=[i/4%mask.w,Math.floor(i/4/mask.w)];
        }
      }
      const ranked=[...byId.values()].filter(r=>r.total)
        .sort((a,b)=>b.total-a.total || a.id-b.id);
      const top=ranked.slice(0,8).map(r=>({...r,mean:r.total/r.pixels}));
      const other=total-background-top.reduce((n,r)=>n+r.total,0);
      const region=densestRegion(map,map===overdraw?1:0);
      ranks[metric]={total,background,other,top,region,...(map===overdraw?{saturated}:{})};
    }
    result[backend]=ranks;
  }
  return {frames,backends:result};
}

// Approximate values from the displayed, quantized images. Keep the raw
// bytes alongside them so callers can distinguish clipping from real data.
export function probe(dir,x,y) {
  const {version,frames,size:{w,h},images}=read(join(dir,'capture.json'));
  check(version===1 && Number.isSafeInteger(x) && Number.isSafeInteger(y) && x>=0 && y>=0 && x<w && y<h,
    'Expected integer pixel coordinates inside the capture','INVALID_PIXEL');
  const backends={};
  // Verify paired replay settings and ID indexes before naming a hidden
  // object. Reuse the decoded frames when probing this pair.
  const verified=new Map();
  for(const {backend,view,blocker,meshIndexSha256} of images) if(meshIndexSha256!==undefined || view==='occluder_off' || blocker || view==='bloom_off' || view==='lod') {
    if(verified.has(backend)) continue;
    const c=subjectCapture(dir,backend,frames);
    verified.set(backend,{color:c.image,object_id:c.mask,lod:c.lod,occluder_off:c.unblocked?.mask,bloom_off:c.bloomOff});
  }
  for (const entry of images) {
    const {backend,shot,view,objects}=entry;
    check(['gl','webgpu'].includes(backend) && views.includes(view) && shot===backend+'-'+view+'.png',
      'Unexpected capture manifest','INVALID_CAPTURE');
    const img=verified.get(backend)?.[view]??checkedImage(dir,entry);
    check(img.w===w && img.h===h,'Mismatched capture dimensions','INVALID_CAPTURE');
    const data=backends[backend]??={rgb:{}};
    const idx=4*(y*w+x);
    const rgb=data.rgb[view]=Array.from(img.rgba.slice(idx,idx+3));
    if (view==='world_normals' || view==='normals') {
      data[view==='world_normals'?'worldNormal':'viewNormal']=rgb.every(n=>n===0)?null:rgb.map(n=>2*n/255-1);
    }
    if (view==='depth') data.viewDepth=rgb[0]?4*(255/rgb[0]-1):null;
    if(view==='velocity_packed') {
      const codes=[rgb[0]+(rgb[2]&15)*256,rgb[1]+(rgb[2]>>4)*256];
      data.packedVelocityUV=codes.map(n=>(n-2048)/2047);
      data.packedVelocityAtLimit=codes.some(n=>n===0 || n===4095);
    }
    if (view==='velocity') {
      data.velocityUV=rgb.slice(0,2).map(n=>(n/255-.5)/20);
      data.velocityAtLimit=rgb.slice(0,2).some(n=>n===0 || n===255);
    }
    if (view==='roughness' || view==='metalness') data[view]=rgb[0]/255;
    if (view==='light_count') {
      data.lightCount=rgb[2];
      data.lightCandidates=regionAt(img,x,y,0);
    }
    if (view==='overdraw') {
      data.overdraw=rgb[2];
      data.extraLayers=regionAt(img,x,y,1);
    }
    if (view==='material_id') {
      const materials=checkedMaterials(dir,entry,img);
      data.materialId=decodeId(...rgb);
      data.material=materials.find(m=>m.id===data.materialId)??null;
    }
    if(view==='occluder_off') {
      const id=decodeId(...rgb);
      data.revealed=objects.find(o=>o.id===id)??null;
      data.occluder=entry.blocker;
    }
    if (view==='object_id') {
      data.objectId=decodeId(...rgb);
      data.object=objects.find(o=>o.id===data.objectId)??null;
    }
    if (view==='diffuse') data.diffuseLinear=rgb.map(v=>v/255);
    if (view==='ao') data.visibility=rgb[0]/255;
  }
  for (const data of Object.values(backends)) {
    if(data.rgb.lod) data.lod={level:data.object?.lod??null,
      status:!data.objectId?'background':data.object?.lod===undefined?'unknown':'known'};
    for(const view of lightingViews) if(data.rgb[view]) {
      check(data.rgb.color,'Missing original color','INVALID_CAPTURE');
      (data.lightingDelta??={})[view]=data.rgb.color.map((v,i)=>v-data.rgb[view][i]);
    }
    if (data.worldNormal===null) data.viewDepth=null;
    if (data.objectId && data.material?.bindings)
      data.materialSlots=data.material.bindings.filter(b=>b.objectId===data.objectId).map(b=>b.slot);
  }
  return {x,y,backends};
}

// Text overlays can be rendered by a pure 2D game with no post node.
// Verify each pass against the same CPU replay before writing a visual plan.
async function captureLabels(p,dir,gpu,spec) {
  check(p.frames>=2,'Text controls need at least two frames','INVALID_PLAN');
  const text=Array.isArray(spec?.labels) && spec.labels.length>0;
  check((text || spec?.labels===undefined) &&
    (spec?.markers===undefined || (Array.isArray(spec.markers) && spec.markers.length)) &&
    (text || spec?.markers), 'Supply label boxes or markers in the labels file','INVALID_REGION');
  const cpu=join(dir,'cpu');
  mkdirSync(cpu);
  const reference=await record(p,cpu);
  check(!reference.failure,'CPU assertion failed','ASSERTION_FAILED',{failure:reference.failure});
  const audits=[];
  let size;
  for (const backend of gpu==='both'?['gl','webgpu']:[gpu]) {
    const pair={frame:p.frames,ink:text?{}:undefined};
    for (const fill of text?['color','black','white']:['color']) {
      const key=backend+'-'+fill,base=join(dir,key);
      const env={...process.env,...p.env,CW_WORKERS:'0',CW_SAVE_FILE:base+'.save',
        CW_TEST_TEXT_INK:fill,CW_STATE_TRACE:base+'.jsonl',CW_TRACE_FIELDS:p.fields.join(' '),CW_TRACE_EVENTS:'1'};
      delete env.CW_SIMULATE;
      const r=spawnSync(process.execPath,[join(root,'tools/run-cart.mjs'),'--host','native','--app',p.app,
        '--exe',executable(p),'--gpu',backend,'--frames',String(p.frames),'--seed',String(p.seed),
        '--input',join(cpu,'input.json'),'--start-cmds',p.commands??'','--log',base+'.log',
        '--shot',base+'.png','--state',base+'.json'],{env,encoding:'utf8',maxBuffer:8*1024*1024});
      check(r.status===0,r.error?.message||r.stderr?.slice(-900)||'Render failed','RENDER_FAILED',{key});
      const state=read(base+'.json');
      check(state['cw.frame']===p.frames && state['cw.gpu.api']===(backend==='gl'?1:2) &&
        state['cw.simulation']===0 && state['cw.gpu.errors']===0 && !state['render.skipped'] &&
        !state['cw.three.missing'] && !state['cw.three.undrawn'],'Invalid text capture','VIEW_FAILED',{key});
      const comparison=await compare(join(cpu,'trace.jsonl'),base+'.jsonl');
      check(comparison.match,'Gameplay changed during text capture','DIVERGED',{key,comparison});
      const {w,h}=decodeImage(readFileSync(base+'.png'),key);
      size??={w,h};
      check(w===size.w && h===size.h,'Render sizes differ','VIEW_FAILED',{key});
      if (fill==='color') pair.actual=key+'.png';
      else pair.ink[fill]=key+'.png';
    }
    const file=join(dir,backend+'-labels.json');
    writeFileSync(file,JSON.stringify({version:1,labels:spec.labels,markers:spec.markers,expectedLabels:spec.expectedLabels,frames:[pair]},null,2)+'\n');
    audits.push({backend,file,next:{action:'run',argv:['visual',file]}});
  }
  return {...size,audits};
}
