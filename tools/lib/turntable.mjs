// Capture one orbit in a single game process so every view reuses the same
// packed resource and shader state. Retain full resolution PNGs for inspection.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { check, read, root, sdk } from './playtest.mjs';
import { assetHostEnv } from './asset-host.mjs';
import { readImage, writePng } from './png.mjs';

export function turntable(dir,build,model,gpu) {
  const exe=join(sdk?join(root,'bin'):build,process.platform==='win32'?'cwpreview.exe':'cwpreview');
  check(existsSync(exe),sdk?'This SDK lacks cwpreview':'Build cwpreview with ninja -C build/native cwpreview','MISSING_TOOL');
  const dest=join(dir,'turntable'),shot=join(dest,'orbit.png'),state=join(dest,'orbit.json');
  mkdirSync(dest);
  const count=12,edge=1080,size=360,cols=4;
  const env={...assetHostEnv(),CW_PAK:join(dir,'game.cwpak'),CW_PREVIEW_MODEL:model,CW_WORKERS:'0',
    CW_CAPTURE_AT:Array.from({length:count},(_,i)=>i+1).join(',')};
  const run=spawnSync(process.execPath,[join(root,'tools/run-cart.mjs'),'--host','native','--app','cwpreview',
    '--exe',exe,'--assets',join(dir,'assets'),'--gpu',gpu,'--frames',String(count+1),'--seed','1',
    '--shot',shot,'--state',state,'--log',join(dest,'render.log')],{env,encoding:'utf8',maxBuffer:8*1024*1024});
  check(run.status===0,run.error?.message||run.stderr?.slice(-900)||'Preview rendering failed','RENDER_FAILED');
  const sheet=Buffer.alloc(size*size*count*4);
  const views=[],timings=new Map();
  function collect(stats) {
    if(stats['preview.gpu_frame']>0 && stats['preview.gpu_ms']>=0)
      timings.set(stats['preview.gpu_frame'],stats['preview.gpu_ms']);
  }
  for(let i=0;i<count;i++) {
    const base=shot+'.'+(i+1);
    const stats=read(base+'.json');
    check(stats['cw.gpu.api']===(gpu==='gl'?1:2) && stats['cw.gpu.errors']===0 && !stats['render.skipped'],
      'Invalid preview frame '+(i+1),'RENDER_FAILED');
    collect(stats);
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
    views.push({degrees:i*30,file,visible,clipped,renderFrame:stats['preview.render_frame'],
      calls:stats['preview.calls'],triangles:stats['preview.triangles']});
  }
  const final=read(state);
  check(final['cw.gpu.errors']===0,'GPU error while collecting timings','RENDER_FAILED');
  collect(final);
  const timerSupported=final['preview.gpu_supported']===1;
  rmSync(shot);
  for(const view of views) view.gpuMs=timings.get(view.renderFrame)??null;
  const times=views.map(v=>v.gpuMs).filter(Number.isFinite).sort((a,b)=>a-b);
  const medianGpuMs=times.length?(times[(times.length-1)>>1]+times[times.length>>1])/2:null;
  check(views.some(v=>v.visible>0),'All turntable frames were blank','RENDER_FAILED');
  const preview='turntable.png';
  writePng(join(dir,preview),cols*size,count/cols*size,sheet);
  return {model,gpu,preview,timerSupported,medianGpuMs,timedViews:times.length,thumbnail:views[1].file,views};
}
