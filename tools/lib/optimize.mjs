// Compare the clean, interleaved runs produced by tools/perf-frame.mjs.
// Never pool different scenes, hosts or backends into one score.
import { check, read } from './playtest.mjs';

const metrics=['wall','p95','p99','gpu_ms','sim','update','render','present','draws','tris'];
function median(values) {
  const v=values.slice().sort((a,b)=>a-b);
  return (v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2;
}
const round=x=>Math.round(x*10000)/10000;
export function optimize(file,against,limitsFile) {
  const report=read(file),limits=limitsFile?read(limitsFile):{};
  check(typeof against==='string' && against.length,'Choose the reference build with --against','USAGE');
  check(Array.isArray(report?.rows) && report.rows.length && Number.isSafeInteger(report.window) && report.window>0,
    'Expected a perf-frame report with a window and rows');
  check(Array.isArray(report.results) && report.results.every(r=>r && !r.error) &&
    report.results.filter(r=>r.mode==='clean').length===report.rows.length,'Failed or missing measurements','INCOMPLETE_REPORT');
  check(limits && typeof limits==='object' && !Array.isArray(limits) &&
    Object.entries(limits).every(([k,v])=>metrics.includes(k) && Number.isFinite(v) && v>=0),'Invalid performance limits');
  const groups=new Map(), builds=[];
  for (const row of report.rows) {
    check(row && ['app','host','gpu','build'].every(k=>typeof row[k]==='string' && row[k].length),'Invalid measurement labels');
    const key=JSON.stringify([row.app,row.host,row.gpu]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
    if (!builds.includes(row.build)) builds.push(row.build);
  }
  check(builds.length>=2 && builds.includes(against),'Expected the reference build and at least one alternative');
  const cases=[];
  for (const rows of groups.values()) {
    const {app,host,gpu}=rows[0],runs=rows.length/builds.length;
    check(Number.isInteger(runs) && runs>=3 && rows.every((r,i)=>r.build===builds[i%builds.length]),
      'Use at least three complete interleaved runs per build','INCOMPLETE_REPORT',{app,host,gpu});
    const perBuild=builds.map(build=>rows.filter(r=>r.build===build));
    const base=perBuild[builds.indexOf(against)];
    const measurements=perBuild.map(series=>{
      const stats={},violations=[];
      for (const key of metrics) {
        const valid=r=>Number.isFinite(r[key]) && r[key]>=0;
        if (!series.every(valid) || !base.every(valid)) {
          check(!['wall','p95','p99'].includes(key) && !(key in limits),'Missing required metric','INCOMPLETE_REPORT',{app,host,gpu,key});
          continue;
        }
        const values=series.map(r=>r[key]), deltas=values.map((v,i)=>v-base[i][key]);
        const value=round(median(values));
        stats[key]={median:value,pairedDelta:round(median(deltas)),fasterRuns:deltas.filter(v=>v<0).length};
        if (value>limits[key]) violations.push({key,value,limit:limits[key]});
      }
      return {build:series[0].build,stats,violations};
    });
    const eligible=measurements.filter(m=>!m.violations.length);
    eligible.sort((a,b)=>a.stats.p95.median-b.stats.p95.median || a.stats.p99.median-b.stats.p99.median ||
      Number(b.build===against)-Number(a.build===against));
    cases.push({app,host,gpu,runs,measurements,selected:eligible[0]?.build??null});
  }
  const summary={against,window:report.window,limits,cases};
  check(cases.every(c=>c.selected),'No eligible build in one or more cases','PERFORMANCE_BUDGET',summary);
  return summary;
}
