// Same executable on both sides. Exercise evidence collection and the
// comparison contract without making a speed claim on a shared host.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,symlinkSync,unlinkSync} from 'node:fs';
import {resolve} from 'node:path';
import {optimize} from '../tools/lib/optimize.mjs';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/perf-frame-');
const builds=['base','copy'].map(name=>dir+'/'+name);
const created=[];
try {
  for(const build of builds) {
    symlinkSync(resolve('build'),build,'dir');
    created.push(build);
  }
  for(const host of ['native','chromium']) {
    const file=dir+'/'+host+'.json',views=dir+'/views';
    const args=['tools/perf-frame.mjs','--hosts',host,'--apps','water_open_sea','--gpus','gl,webgpu',
      '--quality','ultra','--window','24','--end','40','--runs','3','--builds',builds.join(','),'--json',file];
    if(host==='native') args.push('--visual-dir',views,'--visual-at','12,24,40','--match-state','water.tick');
    const run=spawnSync(process.execPath,args,{encoding:'utf8'});
    assert.equal(run.status,0,run.stderr);
    const report=JSON.parse(readFileSync(file));
    assert.equal(report.results.length,12);
    for(const r of report.results) {
      assert.deepEqual([r.first,r.last,r.perf.frames],[16,39,24]);
      if(host==='chromium') assert.equal(r.frames,24);
      assert.equal(r.display.errors,0);
      assert.equal(r.display.preset,4);
      assert.equal(r.intervals.length,24);
      assert.deepEqual([r.perf.first,r.perf.last,r.perf.rendered_frames],[16,39,24]);
      assert(r.perf.target_peak.bytes>0);
      assert.equal(r.perf.detail.work.frame,r.first+r.intervals.indexOf(Math.max(...r.intervals)));
      assert.equal(r.perf.detail.work.rendered,true);
      assert(r.perf.detail.phases.render.ms>=0);
      assert.equal(r.display.mode,0);
      assert.equal(r.display.api,r.gpu==='gl'?1:2);
      assert(r.display.renderer);
      assert.deepEqual(r.display.view.slice(2,4),[1920,1080]);
    }
    const summary=optimize(file,'base',undefined,host==='native'?views+'/visual.json':undefined);
    assert.deepEqual(summary.cases.map(c=>c.gpu),['gl','webgpu']);
    for(const c of summary.cases) for(const m of c.measurements) {
      assert(m.stalls.peak.frame>=16 && m.stalls.peak.frame<=39);
      const detail=m.stalls.peak.explanation;
      assert.equal(detail.work.frame,m.stalls.peak.frame);
      assert(detail.phase && detail.suggestion);
      if(host==='chromium') {
        const {callMs,betweenCallsMs}=detail.host;
        assert(callMs>=0 && betweenCallsMs>=0);
        assert(Math.abs(callMs+betweenCallsMs-m.stalls.peak.ms)<1e-7);
      } else assert.equal(detail.host,undefined);
      assert(m.targetPeak.frame>=16 && m.targetPeak.frame<=39);
      assert(m.targetPeak.bytes>0);
      assert(m.stalls.peak.run>=1 && m.stalls.peak.run<=3);
    }
    if(host==='native') {
      assert(summary.stateFields.includes('water.tick'));
      for(const c of summary.cases) for(const m of c.measurements) {
        assert.deepEqual(m.visual.issues,[]);
        assert.deepEqual(m.visual.shots.map(s=>s.frame),[12,24,39,40]);
      }
    }
    console.log('ok   '+host+' GL and WebGPU, frames 16 through 39, three paired runs per backend');
  }
} finally {
  for(const path of created) unlinkSync(path);
}
