// Catch camera-only velocity on a moving mesh, without a golden image.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {auditPlan} from '../tools/lib/visual.mjs';

mkdirSync('out/gate',{recursive:true});
const root=mkdtempSync('out/gate/velocity-audit-');
const node='/root/Room/Gold';
for(const enabled of [1,0]) {
  const dir=root+'/'+enabled;
  execFileSync(process.execPath,['tools/cw.mjs','capture','tests/playtests/velocity-audit.json',
    '--gpu','both','--post','Room/Post','--views','object_id,velocity','--at','4,5,6','--out',dir],
    {env:{...process.env,CW_TEST_VELOCITY_OBJECTS:String(enabled)}});
  for(const backend of ['gl','webgpu']) {
    const frames=[4,5,6].map(frame=>({frame,backend,capture:frame===6?'.':'frame-'+frame}));
    const audit=(maxVelocityMismatch,series=frames)=>auditPlan({version:1,frames:series,
      regions:[{name:'ball',node,maxVelocityMismatch}]},dir);
    const measured=audit(1).frames.slice(1).map(f=>f.regions[0].velocity);
    for(const [i,m] of measured.entries()) {
      assert.equal(m.from,4+i);
      assert.ok(m.compared>50000);
      assert.ok(enabled ? m.fraction<.01 : m.fraction>.05);
      console.log(backend,enabled,m.from,m.misses,m.compared,m.fraction);
    }
    // Isolate appearance changes among pixels that passed the silhouette check.
    const color=(maxReprojectedChange,maxVelocityMismatch=1)=>auditPlan({version:1,frames,
      regions:[{name:'ball',node,maxVelocityMismatch,maxReprojectedChange}]},dir);
    const colored=color(1).frames.slice(1);
    for(const [i,f] of colored.entries()) {
      const m=f.regions[0].velocity;
      assert.equal(m.misses,measured[i].misses);
      assert.equal(m.color.compared,m.compared-m.misses);
      assert.ok(enabled ? m.color.fraction<.03 : m.color.fraction>.15);
      assert.equal(measured[i].color,undefined);
    }
    if(enabled) {
      color(.05);
      for(const value of [-.1,1.1,'0']) assert.throws(()=>color(value),{code:'INVALID_REGION'});
    } else {
      assert.throws(()=>color(.05),e=>{
        assert.equal(e.code,'VISUAL_REGRESSION');
        assert.deepEqual(e.details.issues.map(i=>i.frame),[5,6]);
        const first=e.details.issues[0],sample=first.samples[0];
        assert.equal(first.issue,'surface color changed after reprojection');
        assert.deepEqual(first.evidence[0].rgb,sample.rgb);
        assert.equal(Math.max(...sample.rgb.map((v,i)=>Math.abs(v-sample.matchedRgb[i]))),sample.delta);
        assert.ok(sample.delta>16);
        assert.deepEqual(first.probe.slice(-2),[String(sample.x),String(sample.y)]);
        return true;
      });
    }
    if(!enabled) {
      assert.throws(()=>audit(.02),e=>{
        assert.equal(e.code,'VISUAL_REGRESSION');
        assert.deepEqual(e.details.issues.map(i=>i.frame),[5,6]);
        const first=e.details.issues[0],s=first.samples[0];
        assert.equal(first.evidence[0].path,node);
        assert.notEqual(s.id,s.previousId);
        assert.deepEqual(first.probe.slice(-2),[String(s.x),String(s.y)]);
        const probe=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs',...first.probe]));
        assert.equal(probe.backends[backend].object.path,node);
        assert.equal(probe.backends[backend].objectId,s.id);
        return true;
      });
    } else {
      audit(.02);
      assert.throws(()=>audit(2),{code:'INVALID_REGION'});
      for(const last of [{...frames[1],cut:true},frames[2],{...frames[1],backend:backend==='gl'?'webgpu':'gl'}])
        assert.throws(()=>audit(.02,[frames[0],last]),{code:'MISSING_VELOCITY_WINDOW'});
    }
  }
  const file=dir+'/capture.json', manifest=JSON.parse(readFileSync(file));
  const velocity=manifest.images.find(i=>i.view==='velocity' && i.backend==='gl');
  const frames=[{frame:5,capture:'frame-5',backend:'gl'},{frame:6,capture:'.',backend:'gl'}];
  const check=()=>auditPlan({version:1,frames,regions:[{name:'ball',node,maxVelocityMismatch:1}]},dir);
  const original=velocity.sha256;
  try {
    velocity.sha256='bad';
    writeFileSync(file,JSON.stringify(manifest));
    assert.throws(check,{code:'ARTIFACT_CHANGED'});
    delete velocity.sha256;
    writeFileSync(file,JSON.stringify(manifest));
    assert.throws(check,{code:'INVALID_CAPTURE'});
  } finally {
    velocity.sha256=original;
    writeFileSync(file,JSON.stringify(manifest));
  }
}
