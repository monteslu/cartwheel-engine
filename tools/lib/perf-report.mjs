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
