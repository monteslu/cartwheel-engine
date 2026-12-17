import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {packGeometry} from '../tools/geometry-pages.mjs';

// Original relief surface, packed through the same GLB reader as a game.
function relief(nx,ny) {
  const pos=[], normal=[], ix=[];
  let state=463;
  const random=()=>((state=Math.imul(state,1664525)+1013904223>>>0)/4294967296);
  const bumps=Array.from({length:115},(_,i)=>[16*random()-8,8*random()-4,0.1+random()*0.76,(random()-0.4)*(i<15?1.3:0.43)]);
  function z(x,y) {
    let value=1.6*Math.exp(-0.4*((x+0.8*y)**2+0.4*y*y));
    for(const [a,b,r,h] of bumps) value+=h*Math.exp(-((x-a)**2+(y-b)**2)/(r*r));
    return value;
  }
  for(let j=0;j<=ny;j++) for(let i=0;i<=nx;i++) {
    const x=16*i/nx-8,y=8*j/ny-4;
    pos.push(x,y,z(x,y));
    const a=z(x-0.03,y)-z(x+0.03,y),b=z(x,y-0.03)-z(x,y+0.03),d=Math.hypot(a,b,0.06);
    normal.push(a/d,b/d,0.06/d);
    const k=j*(nx+1)+i;
    if(i<nx&&j<ny) ix.push(k,k+1,k+nx+1,k+1,k+nx+2,k+nx+1);
  }
  const bin=Buffer.alloc((pos.length+normal.length+ix.length)*4);
  let off=0;
  for(const v of [pos,normal]) for(const f of v) off=bin.writeFloatLE(f,off);
  for(const i of ix) off=bin.writeUInt32LE(i,off);
  const doc={asset:{version:'2.0'},buffers:[{byteLength:bin.length}],
    bufferViews:[pos,normal,ix].map((v,i)=>({buffer:0,byteOffset:i*pos.length*4,byteLength:v.length*4})),
    accessors:[pos,normal,ix].map((v,i)=>({bufferView:i,count:i===2?v.length:v.length/3,componentType:i===2?5125:5126,type:i===2?'SCALAR':'VEC3'})),
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1},indices:2}]}]};
  let json=JSON.stringify(doc);
  while(json.length%4) json+=' ';
  const b=Buffer.alloc(28+json.length+bin.length);
  b.write('glTF'); b.writeUInt32LE(2,4); b.writeUInt32LE(b.length,8); b.writeUInt32LE(json.length,12);
  b.write('JSON',16); b.write(json,20); b.writeUInt32LE(bin.length,20+json.length); b.write('BIN',24+json.length);
  bin.copy(b,28+json.length);
  return b;
}

const d=mkdtempSync(join(tmpdir(),'cw-pages-'));
try {
  for (const [target,n] of [['tests/unit/stream_assets',16],['samples/geometry_stream/assets',96]]) {
    const folder=join(d,String(n)), src=relief(n,n/2);
    const r=await packGeometry(src,folder,{triangles:n*n/4,levels:3});
    assert.equal(r.regions,4);
    assert.ok(r.pages>4);
    console.log(target,r);
    if(n===16) {
      const root=readFileSync(r.path);
      writeFileSync(join(folder,'bad.bin'),root.subarray(0,root.length-1));
      writeFileSync(join(folder,'corrupt.bin'),root);
      const damaged=readFileSync(r.path+'.0.0.bin');
      damaged[20]^=1;
      writeFileSync(join(folder,'corrupt.bin.0.0.bin'),damaged);
    }
    for (const f of readdirSync(folder)) {
      const content=readFileSync(join(folder,f));
      if(process.argv.includes('--write')) writeFileSync(join(target,f),content);
      else assert.ok(readFileSync(join(target,f)).equals(content),f);
    }
    await assert.rejects(packGeometry(src,folder),/EEXIST/);
    await assert.rejects(packGeometry(src,folder,{triangles:21846}),/triangles/);
  }
} finally {
  rmSync(d,{recursive:true});
}
