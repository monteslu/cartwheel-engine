// Build a sparse sRGB texture pyramid with a one-texel gutter on each side.
// Level zero is the full image. The final level is a single pinned tile.
import {closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {pngRows} from './lib/png-rows.mjs';
import {readImage} from './lib/png.mjs';

const linear=Float64Array.from({length:256},(_,i)=>{
  const s=i/255;
  return s<=0.04045?s/12.92:((s+0.055)/1.055)**2.4;
});
function srgb(v) {
  return Math.round(255*(v<=0.0031308?12.92*v:1.055*v**(1/2.4)-0.055));
}
function half(a,b) {
  const out=Buffer.allocUnsafe(a.length/2);
  for(let i=0;i<a.length;i+=8) {
    for(let c=0;c<3;c++) out[i/2+c]=srgb((linear[a[i+c]]+linear[a[i+c+4]]+
      linear[b[i+c]]+linear[b[i+c+4]])*0.25);
    out[i/2+3]=255;
  }
  return out;
}
function tile(rows,w,x,n) {
  const out=Buffer.allocUnsafe(4*(n+2)**2+4);
  let j=4,hash=2166136261;
  for(const row of rows) {
    for(let u=x-1;u<=x+n;u++) {
      const i=4*Math.min(w-1,Math.max(0,u));
      for(let c=0;c<4;c++) {
        out[j++]=row[i+c];
        hash=Math.imul(hash^row[i+c],16777619);
      }
    }
  }
  out.writeUInt32LE(hash>>>0);
  return out;
}
export const textureSizes=[32,64,128,256];
function dimensions(w,h,n) {
  if (!textureSizes.includes(n)) throw Error('Choose a tile size of 32, 64, 128 or 256');
  if (w!==h||!Number.isInteger(Math.log2(w/n))||w<n||w/n>256)
    throw Error('Expected a square image with 1 to 256 tiles per side in powers of two');
}
function pyramid(w,path,n) {
  const head=Buffer.alloc(12);
  head.write('CVT1');
  head.writeUInt32LE(w,4); head.writeUInt32LE(n,8);
  const result={path,pages:0,tileBytes:4*(n+2)**2};
  // A band needs one row above and below it. After writing it, keep
  // its last row and the lookahead row as the start of the next band.
  function level(width,mip) {
    const next=width>n?level(width/2,mip+1):null;
    let rows=[],y=0,band=0;
    return row=>{
      if(y===0) rows.push(row);
      if(next && y%2) next(half(rows.at(-1),row));
      rows.push(row);
      if(++y===width) rows.push(row);
      if(rows.length===n+2) {
        for(let x=0;x<width;x+=n) {
          const page=tile(rows,width,x,n);
          if(next) writeFileSync(path+'.'+mip+'.'+x/n+'.'+band+'.bin',page);
          else writeFileSync(path,Buffer.concat([head,page]));
          result.pages++;
        }
        rows=rows.slice(-2);
        band++;
      }
    };
  }
  return {push:level(w,0),result};
}
function opaque(row) {
  for(let i=3;i<row.length;i+=4) if(row[i]!==255) throw Error('Expected opaque sRGB pixels');
}
export function packTexture({w,h,rgba},out,n=128) {
  dimensions(w,h,n);
  if(rgba.length!==4*w*w) throw Error('Expected a square RGBA image');
  opaque(rgba);
  mkdirSync(out);
  const {push,result}=pyramid(w,join(out,'texture.bin'),n);
  for(let y=0;y<w;y++) push(rgba.subarray(y*w*4,(y+1)*w*4));
  return result;
}
function layout(w,h,n,limit) {
  dimensions(w,h,n);
  const levels=[],tileBytes=4*(n+2)**2;
  let pages=0;
  for(let size=w;size>=n;size/=2) {
    const count=(size/n)**2;
    levels.push({level:levels.length,width:size,pages:count});
    pages+=count;
  }
  // Each tile carries a four-byte checksum. Only the root has a CVT1 header.
  const totalBytes=pages*(tileBytes+4)+12;
  const plan={width:w,height:h,tileSize:n,levels,pages,tileBytes,totalBytes};
  if(totalBytes>limit) throw Object.assign(Error('Texture pages exceed the byte budget'),
    {code:'TEXTURE_BUDGET',details:{...plan,limit,overBytes:totalBytes-limit}});
  return plan;
}

export async function texturePages(src,out,n=128,limit) {
  if(out===undefined) {
    const {w,h}=await pngRows(src);
    return {...layout(w,h,n,limit),packed:false};
  }
  const target=resolve(out);
  function unused() {
    if(existsSync(target)) throw Object.assign(Error('Output directory exists: '+out),{code:'EEXIST',path:out,syscall:'mkdir'});
  }
  unused();
  const staging=mkdtempSync(join(dirname(target),'.cw-pages-'));
  let pack,plan;
  try {
    await pngRows(src,(w,h)=>{
      plan=layout(w,h,n,limit);
      pack=pyramid(w,join(staging,'texture.bin'),n);
      return row=>{ opaque(row); pack.push(row); };
    });
    if(pack.result.pages!==plan.pages) throw Error('Incomplete texture pyramid');
    unused();
    renameSync(staging,target);
    return {...plan,packed:true,path:join(out,'texture.bin')};
  } catch(error) {
    rmSync(staging,{recursive:true,force:true});
    throw error;
  }
}
export async function packTextureFile(src,out,n=128) {
  // Keep the existing P6 import path for small test captures.
  const sig=Buffer.alloc(2),fd=openSync(src,'r');
  try { readSync(fd,sig,0,2); } finally { closeSync(fd); }
  if(sig.toString()==='P6') return packTexture(readImage(src),out,n);
  const {path,pages,tileBytes}=await texturePages(src,out,n);
  return {path,pages,tileBytes};
}
if (process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [src,out,n='128',...rest]=process.argv.slice(2);
  if (!src||!out||rest.length) throw Error('Usage: node tools/texture-pages.mjs image.png NEW_DIR [tile_size]');
  console.log(JSON.stringify(await packTextureFile(src,out,Number(n))));
}
