// The same street at its authored intensity and at full energy redistribution.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {probe} from '../tools/lib/capture.mjs';
import {auditPlan} from '../tools/lib/visual.mjs';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/bloom-impact-');
const plan=JSON.parse(readFileSync('tests/playtests/street.json'));
const rule={name:'street',box:[0,0,1920,1080],maxBloomSpread:.05,maxBloomWashout:.05};
const args=(name,command)=>{
  const file=dir+'/'+name+'.json';
  writeFileSync(file,JSON.stringify({...plan,commands:'@2 set Street/Post '+command}));
  return ['tools/cw.mjs','capture',file,'--post','Street/Post','--views','bloom_off',
    '--gpu','both','--at','5','--out',dir+'/'+name];
};
const controls={};
for(const strong of [false,true]) {
  const name=strong?'strong':'authored';
  const result=JSON.parse(execFileSync(process.execPath,args(name,'bloom_intensity '+(strong?1:.05)),{encoding:'utf8'}));
  for(const backend of ['gl','webgpu']) {
    const off=result.images.find(i=>i.backend===backend && i.view==='bloom_off');
    assert.equal(off.effect.target,'Street/Post bloom');
    if(!strong) controls[backend]=off.sha256;
    else assert.equal(off.sha256,controls[backend]);
    for(const frame of [5,8]) {
      const capture=name+(frame===5?'/frame-5':'');
      const audit=region=>auditPlan({version:1,frames:[{frame,capture,backend}],regions:[region]},dir);
      const {bloom}=audit({...rule,maxBloomSpread:1,maxBloomWashout:1}).frames[0].regions[0];
      assert.equal(bloom.pixels,1920*1080);
      assert.ok(bloom.edges>10000);
      console.log(name,backend,frame,bloom.spread,bloom.washout);
      if(strong) {
        assert.ok(bloom.spread>.1 && bloom.washout>.8);
        assert.throws(()=>audit(rule),e=>e.code==='VISUAL_REGRESSION' &&
          e.details.issues.map(i=>i.issue).join(',')==='excessive bloom spread,bloom contrast loss');
      } else {
        audit(rule);
        assert.ok(bloom.spread>0 && bloom.washout<.01);
      }
      if(frame===8) {
        const pixel=probe(result.dir,...bloom.hotspot).backends[backend];
        assert.ok(Math.max(...pixel.lightingDelta.bloom_off)>=bloom.peak-1);
        assert.throws(()=>audit({...rule,maxBloomWashout:-1}),{code:'INVALID_REGION'});
        assert.throws(()=>audit({...rule,box:[950,0,2,2]}),{code:'INVALID_REGION'});
      }
    }
  }
  const gl=()=>auditPlan({version:1,frames:[{frame:8,capture:name,backend:'gl'}],regions:[rule]},dir);
  const manifest=result.dir+'/capture.json';
  const original=readFileSync(manifest);
  const data=JSON.parse(original);
  const off=data.images.find(i=>i.backend==='gl' && i.view==='bloom_off');
  off.trace+='stale';
  writeFileSync(manifest,JSON.stringify(data));
  assert.throws(gl,{code:'INVALID_CAPTURE'});
  writeFileSync(manifest,original);
  const shot=readFileSync(result.dir+'/'+off.shot);
  appendFileSync(result.dir+'/'+off.shot,'changed');
  assert.throws(gl,{code:'ARTIFACT_CHANGED'});
  writeFileSync(result.dir+'/'+off.shot,shot);
}
const disabled=spawnSync(process.execPath,args('disabled','bloom false'),{encoding:'utf8'});
assert.equal(disabled.status,1);
assert.match(disabled.stdout,/BLOOM must run/);
