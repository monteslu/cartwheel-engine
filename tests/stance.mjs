// Check the production walk and a broken retarget before isolating platform math.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stance} from '../tools/lib/stance.mjs';

const root=mkdtempSync(join(tmpdir(),'cw-stance-'));
function cw(success,...args) {
  const r=spawnSync(process.execPath,['tools/cw.mjs',...args],{encoding:'utf8',timeout:30000});
  assert.equal(r.status,success?0:1,r.stderr+r.stdout);
  const data=JSON.parse(r.stdout);
  assert.equal(data.ok,success);
  return data;
}
try {
  const config='tests/stance/runner.json',plan='tests/playtests/stance.json';
  const control=join(root,'control.json');
  writeFileSync(control,JSON.stringify({...JSON.parse(readFileSync(plan)),env:{RETARGET_NO_PLANT:'1'}}));
  const clean=cw(true,'run',plan,'--out',join(root,'clean'));
  const broken=cw(true,'run',control,'--out',join(root,'broken'));
  assert.equal(clean.last.state.feet_ok,1);
  assert.equal(broken.last.state.feet_ok,0);
  const grade=cw(true,'stance',clean.dir,config);
  assert.equal(grade.traceSha256,clean.hashes['trace.jsonl']);
  assert.deepEqual(grade.feet.map(f=>f.stances),[7,8]);
  assert.ok(grade.feet.every(f=>f.worst.slide<0.005 && !f.failed));
  const bad=cw(false,'stance',broken.dir,config);
  const inferred='tests/stance/clearance.json';
  assert.deepEqual(cw(true,'stance',clean.dir,inferred).feet,grade.feet);
  assert.deepEqual(cw(false,'stance',broken.dir,inferred).first,bad.first);
  assert.equal(bad.code,'STANCE_BUDGET');
  assert.equal(bad.first.name,'right');
  assert.equal(bad.first.frame,7);
  assert.equal(cw(true,...bad.next.argv).frame,7);
  assert.ok(bad.feet.every(f=>f.failed===f.stances && f.worst.slide>.68));
  appendFileSync(join(root,'clean','trace.jsonl'),' ');
  assert.equal(cw(false,'stance',clean.dir,config).code,'ARTIFACT_CHANGED');

  const foot={name:'ankle',contact:'plant',x:'x',z:'z'};
  const deck={...foot,supportX:'a',supportZ:'b',yaw:'angle'};
  async function measure(states,spec=foot,maxSlide=0,frames=states.length) {
    const trace=join(root,'trace.jsonl');
    writeFileSync(trace,states.map(([plant,x,z,a,b,angle],i)=>JSON.stringify({
      frame:i+1,tick:i+1,state:{plant,x,z,a,b,angle}})).join('\n'));
    return stance({trace,dir:root,plan:{frames,fields:['x','z','plant','a','b','angle']},
      report:{hashes:{}}},{version:1,maxSlide,feet:[spec]});
  }
  const height={name:'sole',x:'x',z:'z',clearance:'plant',plantBelow:0,releaseAbove:.02,segment:'a'};
  const inferredSteps=await measure([[-.01,0,0,0],[.01,0,0,0],[.02,0,0,0],[.03,2,2,0],
    [.01,4,4,0],[0,5,5,0],[0,5,5,0],[0,20,20,1],[0,20,20,1]],height);
  assert.equal(inferredSteps.feet[0].stances,3);
  assert.equal(inferredSteps.feet[0].plantedFrames,7);
  await assert.rejects(measure([[0,0,0,0],[.01,.2,0,0]],height),{code:'STANCE_BUDGET'});
  await assert.rejects(measure([[0,0,0,0]],{...height,releaseAbove:-1}),{code:'INVALID_PLAN'});
  await assert.rejects(measure([[0,0,0,0]],{...height,contact:'plant'}),{code:'INVALID_PLAN'});
  const ride=[[1,2,0,0,0,0],[1,5,5,5,7,Math.PI/2],[1,1,4,3,4,Math.PI]];
  await measure(ride,deck,1e-9);
  await assert.rejects(measure(ride),{code:'STANCE_BUDGET'});
  // A switch in support ID, airborne motion and a teleport each start a new interval.
  const hops=await measure([[1,0,0],[1,0,0],[2,9,9],[2,9,9],[0,5,2],[1,1,1],[1,1,1]]);
  assert.equal(hops.feet[0].stances,3);
  await assert.rejects(measure([[1,0,0],[1,3,4],[1,0,0]],foot,5),
    e=>e.code==='STANCE_BUDGET' && e.details.first.frame===3 && e.details.first.slide===10);
  await assert.rejects(measure([[0,0,0],[1,0,0],[0,0,0]]),{code:'INSUFFICIENT_STANCES'});
  await assert.rejects(measure([[1,0,0],[1,0,0]],foot,0,3),{code:'INCOMPLETE_RUN'});
  await assert.rejects(measure([[1,0,0]],{...foot,z:'missing'}),{code:'MISSING_FIELD'});
  await assert.rejects(measure([[1,0,0]],{...foot,supportX:'a'}),{code:'INVALID_PLAN'});
  await assert.rejects(measure([[1,0,0],[1,null,0]]),{code:'INVALID_TRACE'});
  await assert.rejects(measure([[.5,0,0]]),{code:'INVALID_TRACE'});
  console.log('ok   runner stance, foot planting disabled, moving support, resets and invalid evidence');
} finally {rmSync(root,{recursive:true,force:true});}
