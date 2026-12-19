// Read PNGs whose decoded image may exceed the runtime's buffer limit.
// Chunk payloads and inflated scanlines are bounded independently.
import {closeSync,openSync,readSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {crc32,createInflate} from 'node:zlib';
import {unfilterRow} from './png.mjs';

export async function pngRows(path,begin) {
  const fd=openSync(path,'r');
  function take(length) {
    const bytes=Buffer.allocUnsafe(length);
    for(let offset=0;offset<length;) {
      const n=readSync(fd,bytes,offset,length-offset);
      if(!n) throw Error(path+': truncated PNG');
      offset+=n;
    }
    return bytes;
  }
  try {
    const head=take(33);
    if(head.readBigUInt64BE()!==0x89504e470d0a1a0an || head.readUInt32BE(8)!==13 ||
       head.toString('latin1',12,16)!=='IHDR' || crc32(head.subarray(12,29))!==head.readUInt32BE(29))
      throw Error(path+': invalid PNG header');
    const w=head.readUInt32BE(16),h=head.readUInt32BE(20),type=head[25];
    if(head[24]!==8 || ![2,6].includes(type) || head[26] || head[27] || head[28])
      throw Error(path+': expected a non-interlaced 8-bit RGB or RGBA PNG');
    if(!begin) return {w,h};
    const push=begin(w,h);
    const bpp=type===6?4:3,stride=w*bpp;
    let compressed=0,ended=false;
    function* chunks() {
      let closed=false;
      for(;;) {
        const chunk=take(8),name=chunk.toString('latin1',4);
        let left=chunk.readUInt32BE(),crc=crc32(chunk.subarray(4));
        if(name==='tRNS') throw Error(path+': expected opaque pixels');
        if((name==='IDAT' && closed) || (name==='IEND' && left) ||
           (!(chunk[4]&32) && !['PLTE','IDAT','IEND'].includes(name)))
          throw Error(path+': invalid PNG chunk '+name);
        if(compressed && name!=='IDAT') closed=true;
        while(left) {
          const data=take(Math.min(left,65536));
          left-=data.length;
          crc=crc32(data,crc);
          if(name==='IDAT') {
            compressed+=data.length;
            yield data;
          }
        }
        if(take(4).readUInt32BE()!==crc) throw Error(path+': bad PNG checksum '+name);
        if(name==='IEND') {
          if(readSync(fd,Buffer.alloc(1),0,1)) throw Error(path+': trailing PNG data');
          ended=true;
          return;
        }
      }
    }
    const inflate=createInflate();
    await pipeline(chunks(),inflate,async stream=>{
      let prev=new Uint8Array(stride),used=0,y=0;
      const scan=Buffer.allocUnsafe(stride+1);
      for await(const block of stream) {
        for(let i=0;i<block.length;) {
          const size=Math.min(scan.length-used,block.length-i);
          block.copy(scan,used,i,i+size);
          used+=size;
          i+=size;
          if(used!==scan.length) continue;
          if(y++>=h || scan[0]>4) throw Error(path+': invalid PNG scanline');
          prev=unfilterRow(scan.subarray(1),prev,bpp,scan[0]);
          if(bpp===4) push(prev);
          else {
            const rgba=Buffer.alloc(4*w,255);
            for(let x=0;x<w;x++) for(let c=0;c<3;c++) rgba[4*x+c]=prev[3*x+c];
            push(rgba);
          }
          used=0;
        }
      }
      if(used || y!==h) throw Error(path+': incomplete PNG scanlines');
    });
    if(!ended || compressed!==inflate.bytesWritten) throw Error(path+': invalid PNG data length');
  } finally { closeSync(fd); }
}
