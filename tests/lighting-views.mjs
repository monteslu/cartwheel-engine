// Use a scene with a shadowed point light and real SSGI. Compare values
// recomputed from the original images to the exported difference map.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {probe} from '../tools/lib/capture.mjs';
import {readImage} from '../tools/lib/png.mjs';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/lighting-views-');
const file='tests/playtests/lighting.json';
const args=['tools/cw.mjs','capture',file,'--gpu','both','--post','Room/Post','--views','light_off,shadow_off,ssgi_off'];
const result=JSON.parse(execFileSync(process.execPath,[...args,'--light','Room/Lamp','--at','4','--out',dir+'/shots'],{encoding:'utf8'}));
const counts={};
for(const path of ['','/frame-4']) {
  const base=result.dir+path;
  const {images}=JSON.parse(readFileSync(base+'/capture.json'));
  for(const backend of ['gl','webgpu']) {
    const chosen=images.filter(i=>i.backend===backend);
    assert.equal(chosen.length,4);
    assert.deepEqual(chosen[0].settings,{light_off:30,shadow_off:true,ssgi_off:true});
    for(const {view,trace,effect,settings} of chosen.slice(1)) {
      assert.equal(trace,chosen[0].trace);
      assert.equal(settings[view],view==='light_off'?0:false);
      assert.equal(effect.original,chosen[0].settings[view]);
      if(view==='shadow_off' && path) assert.ok(effect.peak>0); // Early shadow history can still be settling.
      else assert.ok(effect.changed>(view==='shadow_off'?50:100000),JSON.stringify(effect));
      const [x,y]=effect.hotspot;
      const map=readImage(base+'/'+effect.shot);
      const i=4*(y*map.w+x);
      assert.equal(Math.max(...map.rgba.slice(i,i+3)),effect.peak);
      if(!path) {
        const pixel=probe(base,x,y).backends[backend];
        const signed=pixel.lightingDelta[view];
        assert.deepEqual(signed,pixel.rgb.color.map((n,c)=>n-pixel.rgb[view][c]));
        assert.deepEqual(signed.map(Math.abs),Array.from(map.rgba.slice(i,i+3)));
        (counts[view]??=[]).push(effect.changed);
      }
    }
  }
}
for(const [view,[a,b]] of Object.entries(counts)) {
  console.log(view,a,b);
  assert.ok(Math.abs(a-b)<0.05*a);
}
const plan=JSON.parse(readFileSync(file));
plan.commands='quality medium';
writeFileSync(dir+'/disabled.json',JSON.stringify(plan));
const off=spawnSync(process.execPath,['tools/cw.mjs','capture',dir+'/disabled.json','--gpu','gl',
  '--post','Room/Post','--views','ssgi_off','--out',dir+'/disabled'],{encoding:'utf8'});
assert.notEqual(off.status,0);
assert.match(off.stdout+off.stderr,/SSGI must run/);
