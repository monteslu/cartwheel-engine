// Build a sparse sRGB texture pyramid with a one-texel gutter on each side.
// Level zero is the full image. The final level is a single pinned tile.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readImage} from './lib/png.mjs';

const linear=Float64Array.from({length:256},(_,i)=>{
  const s=i/255;
  return s<=0.04045?s/12.92:((s+0.055)/1.055)**2.4;
});
function srgb(v) {
  return Math.round(255*(v<=0.0031308?12.92*v:1.055*v**(1/2.4)-0.055));
}
function half(src,w) {
  const out=Buffer.alloc(w*w);
  for (let y=0;y<w;y+=2) for (let x=0;x<w;x+=2) {
    const a=4*(y*w+x), b=a+4*w, j=y*w+2*x;
    for (let c=0;c<3;c++) out[j+c]=srgb((linear[src[a+c]]+linear[src[a+c+4]]+
      linear[src[b+c]]+linear[src[b+c+4]])*0.25);
    out[j+3]=255;
  }
  return out;
}
function tile(src,w,x,y,n) {
  const out=Buffer.alloc(4*(n+2)**2+4);
  let j=4,hash=2166136261;
  for (let v=y-1;v<=y+n;v++) {
    const row=Math.min(w-1,Math.max(0,v))*w;
    for (let u=x-1;u<=x+n;u++) {
      const i=4*(row+Math.min(w-1,Math.max(0,u)));
      for (let c=0;c<4;c++) {
        out[j++]=src[i+c];
        hash=Math.imul(hash^src[i+c],16777619);
      }
    }
  }
  out.writeUInt32LE(hash>>>0);
  return out;
}
export function packTexture({w,h,rgba},out,n=128) {
  if (![32,64,128,256].includes(n)) throw Error('Choose a tile size of 32, 64, 128 or 256');
  if (w!==h||!Number.isInteger(Math.log2(w/n))||w<n||w/n>256||rgba.length!==4*w*w)
    throw Error('Expected a square image with 1 to 256 tiles per side in powers of two');
  for (let i=3;i<rgba.length;i+=4) if(rgba[i]!==255) throw Error('Expected opaque sRGB pixels');
  mkdirSync(out);
  const path=join(out,'texture.bin'),head=Buffer.alloc(12);
  head.write('CVT1');
  head.writeUInt32LE(w,4); head.writeUInt32LE(n,8);
  let pages=0;
  for (let level=0;w>n;level++) {
    for (let y=0;y<w;y+=n) for(let x=0;x<w;x+=n) {
      writeFileSync(path+'.'+level+'.'+x/n+'.'+y/n+'.bin',tile(rgba,w,x,y,n));
      pages++;
    }
    rgba=half(rgba,w);
    w/=2;
  }
  writeFileSync(path,Buffer.concat([head,tile(rgba,n,0,0,n)]));
  return {path,pages:pages+1,tileBytes:4*(n+2)**2};
}
if (process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [src,out,n='128',...rest]=process.argv.slice(2);
  if (!src||!out||rest.length) throw Error('Usage: node tools/texture-pages.mjs image.png NEW_DIR [tile_size]');
  console.log(JSON.stringify(packTexture(readImage(src),out,Number(n))));
}
