// Keep the same lamp and receiver while changing only the ball height.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {auditPlan} from '../tools/lib/visual.mjs';
import {probe} from '../tools/lib/capture.mjs';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/shadow-contact-');
const plan=JSON.parse(readFileSync('tests/playtests/shadow-contact.json'));
const rule={name:'gold',node:'/root/Room/Gold',shadowReceiver:'/root/Room/Floor',maxShadowGap:3};
for(const raised of [false,true]) {
  const capture=raised?'raised':'ground';
  const file=dir+'/'+capture+'.json';
  const commands=plan.commands.replace('0, 0.7, 3.5',raised?'0, 1.35, 3.5':'0, 0.7, 3.5');
  writeFileSync(file,JSON.stringify({...plan,commands}));
  const base=dir+'/'+capture;
  const result=JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','capture',file,'--gpu','both',
    '--post','Room/Post','--views','caster_off','--caster','Room/Gold','--out',base],{encoding:'utf8'}));
  for(const backend of ['gl','webgpu']) {
    const audit=(region=rule)=>auditPlan({version:1,frames:[{frame:5,backend,capture}],regions:[region]},dir);
    const row=audit({...rule,maxShadowGap:200}).frames[0].regions[0];
    const {gap,pixel}=row.shadowContact;
    console.log(capture,backend,gap,pixel);
    assert.equal(row.box[1]<450,raised);
    const sample=probe(base,...pixel).backends[backend];
    assert.equal(sample.object.path,rule.shadowReceiver);
    assert.ok(Math.min(...sample.lightingDelta.caster_off)<=-8);
    if(raised) {
      assert.ok(gap>=60 && gap<=120);
      assert.throws(()=>audit(),e=>e.code==='VISUAL_REGRESSION' && e.details.issues[0].observed===gap);
    } else {
      assert.ok(gap<=3);
      assert.throws(()=>audit({...rule,node:rule.node+'2'}),{code:'INVALID_CAPTURE'});
      assert.throws(()=>audit({...rule,shadowReceiver:rule.node}),{code:'INVALID_REGION'});
      assert.throws(()=>audit({...rule,minShadowDelta:255}),e=>e.details.issues[0].reason==='no supported shadow');
    }
  }
  const off=result.images.find(i=>i.view==='caster_off' && i.backend==='gl');
  const original=readFileSync(base+'/capture.json');
  off.trace='other';
  writeFileSync(base+'/capture.json',JSON.stringify(result));
  assert.throws(()=>auditPlan({version:1,frames:[{frame:5,backend:'gl',capture}],regions:[rule]},dir),{code:'INVALID_CAPTURE'});
  writeFileSync(base+'/capture.json',original);
}

// The slab receives its own shadow with a positive depth bias. A negative
// bias should leave the visible floor unaffected by disabling its casting.
for(const bad of [false,true]) {
  const capture=bad?'acne':'clean';
  const file=dir+'/'+capture+'.json';
  const commands=plan.commands+';@2 set Room/Floor size vec3(9, 0.006, 13);@2 set Room/Floor position vec3(0, -0.003, 2)'+
    ';@2 set Room/Sun shadow_bias '+(bad?0.00014:-0.0004);
  const env={GI_NO_CEILING:'1',GI_SSGI:'0',GI_SSR:'0',GI_AA:'0',GI_SUN_FIT:'1'};
  writeFileSync(file,JSON.stringify({...plan,commands,env}));
  execFileSync(process.execPath,['tools/cw.mjs','capture',file,'--gpu','both','--post','Room/Post',
    '--views','caster_off','--caster','Room/Floor','--out',dir+'/'+capture]);
  for(const backend of ['gl','webgpu']) {
    const audit=maxSelfShadow=>auditPlan({version:1,frames:[{frame:5,backend,capture}],
      regions:[{name:'floor',node:rule.shadowReceiver,maxSelfShadow}]},dir);
    const {selfShadow,pixels}=audit(1).frames[0].regions[0];
    assert.equal(selfShadow.total,pixels);
    assert.ok(pixels>500000);
    console.log(capture,backend,selfShadow.fraction);
    if(bad) {
      assert.ok(selfShadow.fraction>.1);
      assert.throws(()=>audit(.01),e=>e.details.issues[0].issue==='possible shadow acne');
    } else {
      audit(.01);
      assert.throws(()=>audit(2),{code:'INVALID_REGION'});
    }
  }
}
