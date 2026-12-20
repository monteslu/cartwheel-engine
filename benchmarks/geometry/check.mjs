// Cross-check paired native GL/WebGPU stress runs. Timing is descriptive.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const dir=process.argv[2]??fileURLToPath(new URL('.',import.meta.url));
function checkReports(millions,partition,folder=dir){
  const large=millions===200,frames=large?720:180;
  const reports=['gl','webgpu'].map(gpu=>{
    const file=join(folder,'geometry-unique-'+(large?'200m-':'')+(partition==='boundary'?'boundary-':'')+gpu+'.json');
    const r=JSON.parse(readFileSync(file));
    assert.equal(r.partition,partition);
    assert.equal(r.triangles,millions*1e6);
    assert.equal(r.frames,frames);
    assert.equal(r.measuredFrames,frames-30);
    assert(r.rootBytes>0 && r.totalBytes>r.rootBytes);
    assert(r.rootTriangles>0 && r.rootTriangles<r.triangles);
    assert.equal(r.regions,millions*128);
    assert.deepEqual(r.runs.map(row=>row.budget),[0,4194304]);
    for(const row of r.runs){
      const p=row.pages;
      assert.equal(row.gpu,gpu);
      assert.deepEqual([row.logicalWidth,row.logicalHeight],[960,540]);
      assert(row.width>0 && row.height>0);
      assert.deepEqual([row.width,row.height],[r.runs[0].width,r.runs[0].height]);
      assert.equal(p['pages.tick'],frames);
      assert.equal(p['pages.placements'],r.regions);
      assert.equal(p['pages.failures'],0);
      assert(p['pages.max_tests']>0 && p['pages.max_tests']<r.regions/10);
      assert(p['pages.max_submitted']>0 && p['pages.max_submitted']<r.triangles/50);
      assert.equal(row.peakDetailBytes,p['pages.max_bytes']);
      assert(p['pages.bytes']>=0 && p['pages.bytes']<=row.peakDetailBytes && row.peakDetailBytes<=row.budget);
      if(row.budget){
        assert(row.peakDetailBytes>0 && p['pages.installed']>0 && p['pages.evictions']>0);
        assert(p['pages.max_submitted']>r.runs[0].pages['pages.max_submitted']);
      }else{
        assert.equal(p['pages.triangles'],r.rootTriangles);
        assert.equal(p['pages.requests'],0);
      }
      for(const metric of [row.frameMs,row.wallMs,row.streamMs]){
        const ms=[metric.median,metric.p95,metric.p99,metric.max];
        assert(ms.every((v,i)=>Number.isFinite(v)&&v>0&&(!i||v>=ms[i-1])));
      }
      console.log(millions+'M',partition,gpu,row.budget,'peak',row.peakDetailBytes,'p95',row.wallMs.p95,'p99',row.wallMs.p99);
    }
    return r;
  });
  for(const k of ['rootBytes','totalBytes','rootTriangles','regions'])
    assert.equal(reports[0][k],reports[1][k],k);
  return reports;
}
for(const millions of [100,200]){
  const median=checkReports(millions,'median'),boundary=checkReports(millions,'boundary');
  for(const [i,r] of boundary.entries()){
    for(const k of ['rootBytes','rootTriangles','totalBytes'])
      assert(r[k]<median[i][k],millions+'M relief did not reduce '+k);
    for(const k of ['width','height']) assert.equal(r.runs[0][k],median[i].runs[0][k]);
  }
}

// Keep the new timing study separate from the earlier partition comparisons.
if(!process.argv[2]) for(const report of checkReports(200,'boundary',join(dir,'timed'))) {
  for(const row of report.runs) {
    const t=row.gpuMs;
    assert.equal(t.available,true);
    assert.equal(t.measured,report.measuredFrames);
    assert.equal(t.missing,0);
    const ms=[t.median,t.p95,t.p99,t.max];
    assert(ms.every((v,i)=>Number.isFinite(v)&&v>=0&&(!i||v>=ms[i-1])));
    assert.equal(t.slowest.gpuMs,t.max);
    assert(t.slowest.submitted>0 && t.slowest.submitted<=row.pages['pages.max_submitted']);
    assert(t.slowest.lag>0 && t.slowest.renderFrame+t.slowest.lag<=report.frames);
  }
}
