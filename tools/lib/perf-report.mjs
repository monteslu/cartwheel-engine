// Shared by the profiler and the offline comparison. Preserve profiler rounding.
export const r2 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 100) / 100);
export function row(r) {
  const p = r.perf || {};
  const a = (k) => (p[k] ? r2(p[k].avg) : null);
  const wall = r.host === 'native' ? a('frame') : r.wall && r.wall.avg;
  return { app: r.app.replace(/_auto$/, ''), host: r.host, gpu: r.gpu, build: r.build, wall, p95: r.host === 'native' ? (p.frame ? r2(p.frame.p95) : null) : r.wall && r.wall.p95,
    p99: r.host === 'native' ? (p.frame?.p99 != null ? r2(p.frame.p99) : null) : r.wall?.p99,
    frame_cpu: r.frame_cpu ? r.frame_cpu.avg : null, input: a('input'), sim: a('sim'), update: a('update'), render: a('render'),
    present: a('present'), audio: a('audio'), gpu_ms: r.gpu_ms != null ? r2(r.gpu_ms) : null, draws: p.draw_calls ?? null, tris: p.triangles ?? null };
}

export const stateKeys=['cw.tick','cw.view','cw.quality','cw.quality_mode','cw.quality_rung'];
export function validState(state,gpu,frame,fields) {
  return state?.['cw.frame']===frame && state['cw.gpu.api']===(gpu==='gl'?1:2) &&
    state['cw.gpu.errors']===0 && !state['render.skipped'] && state['cw.simulation']===0 &&
    fields.every(field=>Object.hasOwn(state,field));
}

// Keep variants separate even when the driver reports the same PCI device.
export const targets={
  '610m':{model:'Radeon 610M',width:1280,height:720,ms:33.3},
  '780m':{model:'Radeon 780M',width:1600,height:900,ms:16.7},
  '890m':{model:'Radeon 890M',width:1920,height:1080,ms:16.7},
  steammachine:{model:'AMD Steam Machine',width:1920,height:1080,preset:4,ms:16.7},
  rx7600:{model:'Radeon RX 7600',width:1920,height:1080,preset:4,ms:16.7},
  rx7900xtx:{model:'Radeon RX 7900 XTX',width:2560,height:1440,preset:4,ms:16.7},
  rx7600mxt:{model:'Radeon RX 7600M XT',width:1920,height:1080,preset:4,ms:16.7}
};

export function display(renderer,state) {
  return {renderer,view:state?.['cw.view'],preset:state?.['cw.quality'],mode:state?.['cw.quality_mode'],
    api:state?.['cw.gpu.api'],errors:state?.['cw.gpu.errors'],simulation:state?.['cw.simulation'],skipped:state?.['render.skipped']};
}

export function mismatch(profile,gpu,d) {
  const name=d?.renderer;
  if(typeof name!=='string'||/software|swiftshader|llvmpipe/i.test(name)) return 'renderer';
  // The GL name can be wrapped by ANGLE. The suffix after the model
  // identifies the driver. Do not silently accept XT or mobile variants.
  const model=name.replace(/\(TM\)/gi,'').replace(/\s+/g,' ').trim();
  if(!new RegExp('\\b'+profile.model+'(?: Graphics)?(?= *[(,]|$)','i').test(model)) return 'renderer';
  if(!Array.isArray(d.view)||d.view.length!==6||!d.view.every(Number.isSafeInteger)||d.view[2]!==profile.width||d.view[3]!==profile.height) return 'view';
  if(!Number.isInteger(d.preset)||d.preset<0||d.preset>4||d.mode!==0||
     (profile.preset!==undefined&&d.preset!==profile.preset)) return 'preset';
  return renderIssue(gpu,d);
}

export function renderIssue(gpu,d) {
  if(!d||!['gl','webgpu'].includes(gpu)||d.api!==(gpu==='gl'?1:2)) return 'api';
  if(d.errors!==0||d.simulation!==0||(d.skipped??0)!==0) return 'render';
  return null;
}
