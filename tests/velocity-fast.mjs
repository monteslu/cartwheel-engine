// A short move followed by a jump beyond the display view's +/-2.5%.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {auditPlan} from '../tools/lib/visual.mjs';
import {probe} from '../tools/lib/capture.mjs';

mkdirSync('out/gate',{recursive:true});
const root=mkdtempSync('out/gate/velocity-fast-');
const node='/root/Room/Gold';
for(const enabled of [1,0]) {
  const dir=root+'/'+enabled;
  execFileSync(process.execPath,['tools/cw.mjs','capture','tests/playtests/velocity-fast.json',
    '--gpu','both','--post','Room/Post','--views','object_id,velocity,velocity_packed','--at','4,5,6','--out',dir],
    {env:{...process.env,CW_TEST_VELOCITY_OBJECTS:String(enabled)}});
  for(const backend of ['gl','webgpu']) {
    const frames=[4,5,6].map(frame=>({frame,backend,capture:frame===6?'.':'frame-'+frame}));
    const audit=(maxVelocityMismatch,minVelocityCoverage,maxReprojectedChange)=>auditPlan({version:1,frames,
      regions:[{name:'ball',node,maxVelocityMismatch,minVelocityCoverage,maxReprojectedChange}]},dir);
    const result=audit(1,.99);
    for(const {frame,regions:[{box:[x,y,w,h],velocity}]} of result.frames) {
      const center=probe(dir+'/'+frames[frame-4].capture,Math.floor(x+w/2),Math.floor(y+h/2)).backends[backend];
      assert.equal(center.object.path,node);
      assert.equal(center.packedVelocityAtLimit,false);
      if(!enabled || frame===4) assert.deepEqual(center.packedVelocityUV,[0,0]);
      if(frame===4) continue;
      assert.equal(velocity.view,'velocity_packed');
      assert.equal(velocity.coverage,1);
      assert.ok(velocity.compared>50000);
      console.log(backend,enabled,frame,center.packedVelocityUV,velocity.fraction);
      if(!enabled) {
        assert.ok(velocity.fraction>(frame===5 ? .05 : .7));
      } else {
        assert.ok(velocity.fraction<.01);
        if(frame===5) {
          for(const [i,value] of center.packedVelocityUV.entries())
            assert.ok(Math.abs(value-center.velocityUV[i])<.0005);
        } else {
          assert.equal(center.velocityAtLimit,true);
          const [dx,dy]=center.packedVelocityUV;
          assert.ok(dx<-.13 && dx>-.16 && dy>.13 && dy<.16);
        }
      }
    }
    if(!enabled) {
      assert.throws(()=>audit(.02,.9),{code:'VISUAL_REGRESSION'});
      continue;
    }
    assert.throws(()=>audit(.02,1.01),{code:'INVALID_REGION'});
    assert.throws(()=>audit(undefined,.9),{code:'INVALID_REGION'});
    // The large jump changes lighting on the ball even though the vectors
    // still point inside the silhouette. Isolate this signal from missed IDs.
    assert.throws(()=>audit(.02,.9,.05),e=>{
      assert.equal(e.code,'VISUAL_REGRESSION');
      assert.equal(e.details.issues.length,1);
      const [issue]=e.details.issues;
      assert.equal(issue.frame,6);
      assert.equal(issue.issue,'surface color changed after reprojection');
      assert.ok(issue.observed>.1);
      assert.equal(issue.evidence[0].path,node);
      return true;
    });
    assert.throws(()=>audit(undefined,undefined,.05),{code:'INVALID_REGION'});
    // A low-speed frame must not mask a clipped frame later in the sequence.
    const file=dir+'/capture.json',original=readFileSync(file);
    const manifest=JSON.parse(original);
    manifest.images=manifest.images.filter(i=>i.view!=='velocity_packed');
    try {
      writeFileSync(file,JSON.stringify(manifest));
      assert.throws(()=>audit(.02,.9),e=>{
        assert.equal(e.code,'VISUAL_REGRESSION');
        const [issue]=e.details.issues;
        assert.equal(issue.frame,6);
        assert.equal(issue.observed,0);
        assert.equal(issue.view,'velocity');
        assert.ok(issue.clipped>50000);
        assert.equal(issue.evidence[0].path,node);
        return true;
      });
    } finally { writeFileSync(file,original); }
  }
}
