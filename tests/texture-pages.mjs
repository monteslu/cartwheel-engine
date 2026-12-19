import {spawnSync} from 'node:child_process';
import {deflateSync,crc32} from 'node:zlib';
import assert from 'node:assert/strict';
import {existsSync,statSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packTexture,packTextureFile} from '../tools/texture-pages.mjs';
// Use all five filters and split the deflate stream inside a scanline.
// The expected pixels come directly from the source, independent of PNG decoding.
function chunk(type,data) {
  const out=Buffer.alloc(12+data.length);
  out.writeUInt32BE(data.length);
  out.write(type,4);
  data.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}
function filtered(w,rgba,bpp,filter) {
  const stride=w*bpp;
  const raw=Buffer.alloc(w*(stride+1));
  let prev=Buffer.alloc(stride);
  for(let y=0;y<w;y++) {
    const row=Buffer.alloc(stride);
    const start=y*(stride+1), f=filter??y%5;
    raw[start]=f;
    for(let i=0;i<stride;i++) {
      const left=row[i-bpp]??0,up=prev[i],diag=prev[i-bpp]??0;
      const estimate=left+up-diag;
      const paeth=[left,up,diag].sort((a,b)=>Math.abs(a-estimate)-Math.abs(b-estimate))[0];
      const value=rgba[4*(y*w+Math.floor(i/bpp))+i%bpp];
      row[i]=value;
      raw[start+1+i]=value-([0,left,up,(left+up)>>1,paeth][f]??0);
    }
    prev=row;
  }
  const info=Buffer.alloc(13);
  info.writeUInt32BE(w); info.writeUInt32BE(w,4);
  info[8]=8; info[9]=bpp===4?6:2;
  const data=deflateSync(raw,{level:0});
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',info),
    chunk('IDAT',data.subarray(0,17)),chunk('IDAT',data.subarray(17)),chunk('IEND',Buffer.alloc(0))]);
}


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
  const file=join(dir,'image.png');
  for(const bpp of [3,4]) {
    writeFileSync(file,filtered(w,rgba,bpp));
    const dest=join(dir,'png-'+bpp);
    const result=await packTextureFile(file,dest,n);
    assert.equal(result.pages,pages);
    for(const f of readdirSync(target))
      assert.deepEqual(readFileSync(join(dest,f)),readFileSync(join(target,f)));
    await assert.rejects(packTextureFile(file,dest,n),{code:'EEXIST'});
  }
  function cli(status,...args) {
    const child=spawnSync(process.execPath,['tools/cw.mjs','texture',file,'--tile-size','32',...args],{encoding:'utf8'});
    assert.equal(child.status,status,child.stderr+child.stdout);
    return JSON.parse(child.stdout);
  }
  const predicted=cli(0);
  assert.equal(predicted.packed,false);
  assert.deepEqual(predicted.levels.map(level=>level.pages),[16,4,1]);
  const bytes=readdirSync(target).reduce((sum,f)=>sum+statSync(join(target,f)).size,0);
  assert.equal(predicted.totalBytes,bytes);
  const dest=join(dir,'command');
  const tooBig=cli(1,'--max-bytes',String(bytes-1),'--out',dest);
  assert.equal(tooBig.code,'TEXTURE_BUDGET');
  assert.equal(tooBig.overBytes,1);
  assert(!existsSync(dest));
  assert.equal(cli(1,'--max-bytes','0.25').code,'USAGE');
  const done=cli(0,'--max-bytes',String(bytes),'--out',dest);
  assert.equal(done.totalBytes,bytes);
  assert.equal(done.packed,true);
  assert.deepEqual(readFileSync(done.path),root);
  assert.equal(cli(1,'--out',dest).code,'EEXIST');
  const damaged=filtered(w,rgba,4);
  damaged[damaged.length-1]^=1;
  const alpha=Buffer.from(rgba);
  alpha[alpha.length-1]=0;
  const before=readdirSync(dir).sort();
  for(const [input,message] of [[damaged,/checksum/],[damaged.subarray(0,-12),/truncated/],
    [filtered(w,alpha,4),/opaque/],[filtered(w,rgba,3,5),/scanline/]]) {
    writeFileSync(file,input);
    await assert.rejects(packTextureFile(file,join(dir,'invalid'),n),message);
    assert.deepEqual(readdirSync(dir).sort(),before);
  }
  console.log('ok   streaming RGB and RGBA, five filters, split chunks and late error cleanup');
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
