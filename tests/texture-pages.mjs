import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packTexture} from '../tools/texture-pages.mjs';

const dir=mkdtempSync(join(tmpdir(),'cw-texture-'));
try {
  const w=128,n=32,rgba=Buffer.alloc(4*w*w,255);
  for (let y=0;y<w;y++) for (let x=0;x<w;x++) {
    const i=4*(y*w+x);
    rgba[i]=x; rgba[i+1]=y; rgba[i+2]=(x+y)%2*255;
  }
  const src={w,h:w,rgba}, target=join(dir,'tiles');
  assert.throws(()=>packTexture({...src,h:w/2},target,n),/square/);
  rgba[3]=0;
  assert.throws(()=>packTexture(src,target,n),/opaque/);
  rgba[3]=255;
  const {path,pages,tileBytes}=packTexture(src,target,n);
  assert.equal(pages,21);
  assert.throws(()=>packTexture(src,target,n),/EEXIST/);
  const pixel=(t,x,y)=>Array.from(t.subarray(4+4*(y*(n+2)+x),8+4*(y*(n+2)+x)));
  for (let y=0;y<4;y++) for (let x=0;x<4;x++) {
    const t=readFileSync(path+'.0.'+x+'.'+y+'.bin');
    assert.equal(t.length,tileBytes+4);
    for (let v=0;v<n+2;v++) for (let u=0;u<n+2;u++) {
      const clamp=i=>Math.min(w-1,Math.max(0,i));
      const i=4*(clamp(y*n+v-1)*w+clamp(x*n+u-1));
      assert.deepEqual(pixel(t,u,v),Array.from(rgba.subarray(i,i+4)));
    }
  }
  const root=readFileSync(path);
  assert.equal(root.toString('ascii',0,4),'CVT1');
  assert.equal(root.length,tileBytes+16);
  assert.equal(pixel(root.subarray(12),1,1)[2],188);
  console.log('ok   texture pyramid, all four gutters, clamped corners, linear light and invalid inputs');
} finally { rmSync(dir,{recursive:true,force:true}); }

// A single continuous chart for comparing the tiled and single-page views.
const pixels=Buffer.alloc(128*128*4,255);
for(let y=0;y<128;y++) for(let x=0;x<128;x++) {
  const u=x-71,v=y-46;
  const a=Math.atan2(v,u),r=Math.hypot(u,v);
  const edge=40+Math.sin(3*a)*8+Math.cos(5*a)*3+Math.sin(11*a)*1.5;
  const c=r<11?[250,206,89]:r<edge?[175+Math.floor(u*0.7),54+Math.floor(r),28]:
    r<edge+1.2?[255,225,165]:[8+Math.floor(y/6),65+Math.floor(x*0.8),112+Math.floor(y*0.65)];
  pixels.set(c,4*(128*y+x));
}
const assetDir='samples/virtual_texture/assets';
for(const n of [32,128]) {
  const dst=join(assetDir,String(n));
  if (process.argv.includes('--write')) packTexture({w:128,h:128,rgba:pixels},dst,n);
  const temp=mkdtempSync(join(tmpdir(),'cw-chart-'));
  try {
    const folder=join(temp,'tiles');
    packTexture({w:128,h:128,rgba:pixels},folder,n);
    for(const f of readdirSync(folder)) assert.deepEqual(readFileSync(join(folder,f)),readFileSync(join(dst,f)));
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
