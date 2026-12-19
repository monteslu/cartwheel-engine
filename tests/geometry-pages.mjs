import {execFileSync,spawnSync} from 'node:child_process';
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
  const source=relief(16,8);
  function glb(edit=()=>{}) {
    const end=20+source.readUInt32LE(12);
    const g=JSON.parse(source.toString('utf8',20,end));
    g.materials=[{name:'clay'},{name:'slate'}];
    g.accessors[2].count/=2;
    g.accessors.push({...g.accessors[2],byteOffset:g.accessors[2].count*4});
    const p=g.meshes[0].primitives[0];
    p.material=0;
    g.meshes[0].primitives.push({...p,indices:3,material:1});
    g.meshes.push({primitives:[{mode:1}]}); // unused by the default scene
    g.scene=1;
    g.scenes=[{nodes:[3]},{nodes:[0,2]}];
    g.nodes=[
      {translation:[-4,0,0],scale:[0.5,0.5,0.5],children:[1]},
      {mesh:0,translation:[0.5,0,0],scale:[0.8,1.5,1]},
      {mesh:0,matrix:[-0.35,0,0,0,0,-0.6,0,0,0,0,0.4,0,3.75,0,0,1]},
      {mesh:1}
    ];
    edit(g);
    const json=Buffer.from(JSON.stringify(g));
    const chunk=Buffer.alloc(Math.ceil(json.length/4)*4,32);
    json.copy(chunk);
    const bytes=Buffer.concat([source.subarray(0,20),chunk,source.subarray(end)]);
    bytes.writeUInt32LE(bytes.length,8);
    bytes.writeUInt32LE(chunk.length,12);
    return bytes;
  }
  const scene=join(d,'scene');
  const result=await packGeometry(glb(),scene,{scene:true});
  assert.equal(result.scene,1);
  assert.equal(result.triangles,256);
  assert.equal(result.placedTriangles,512);
  assert.equal(result.draws,4);
  assert.equal(result.regions,2);
  assert.deepEqual(result.parts.map(p=>p.material),[0,1]);
  assert.ok(result.pages>2);
  const explicit=join(d,'explicit');
  await packGeometry(glb(),explicit,{scene:1});
  const input=join(d,'source.glb'), cli=join(d,'cli');
  writeFileSync(input,glb());
  const output=execFileSync(process.execPath,['tools/geometry-pages.mjs',input,cli,'--scene','--levels','4']);
  assert.equal(JSON.parse(output).scene,1);
  function run(status,...args) {
    const child=spawnSync(process.execPath,['tools/cw.mjs','geometry',input,...args],{encoding:'utf8'});
    assert.equal(child.status,status,child.stderr+child.stdout);
    return JSON.parse(child.stdout);
  }
  const plan=run(0,'--scene','default');
  assert.equal(plan.path,undefined);
  const files=readdirSync(scene);
  const size=f=>readFileSync(join(scene,f)).length;
  assert.equal(plan.files,files.length);
  assert.equal(plan.totalBytes,files.reduce((n,f)=>n+size(f),0));
  assert.equal(plan.rootBytes,size('geometry.bin'));
  assert.equal(plan.sceneBytes,size('scene.json'));
  assert.equal(plan.largestDetailBytes,Math.max(...files.filter(f=>f.startsWith('geometry.bin.')).map(size)));
  const dest=join(d,'budgeted');
  const denied=run(1,'--scene','1','--out',dest,'--max-root-bytes',String(plan.rootBytes-2),'--max-bytes',String(plan.totalBytes-1));
  assert.equal(denied.code,'GEOMETRY_BUDGET');
  assert.deepEqual(denied.violations.map(v=>[v.key,v.overBytes]),[['totalBytes',1],['rootBytes',2]]);
  assert.ok(!readdirSync(d).includes('budgeted'));
  const packed=run(0,'--scene','1','--out',dest,'--max-root-bytes',String(plan.rootBytes),'--max-bytes',String(plan.totalBytes));
  assert.deepEqual(packed,{...plan,path:join(dest,'geometry.bin')});
  assert.equal(run(1,'--out',dest).code,'EEXIST');
  for(const f of files) assert.deepEqual(readFileSync(join(dest,f)),readFileSync(join(scene,f)));
  assert.equal(run(1,'--scene','default','--mesh','0').code,'USAGE');
  assert.equal(run(1,'--scene','0').code,'INVALID_GEOMETRY');
  assert.equal(run(1,'--levels','9').code,'USAGE');
  assert.equal(run(1,'--max-bytes','1.1').code,'USAGE');
  const single=run(0,'--primitive','1','--levels','1','--triangles','15');
  assert.equal(single.files,1);
  assert.equal(single.totalBytes,single.rootBytes);
  assert.equal(single.rootTriangles,128);
  // Odd counts and coincident centroids force median ties down both sides.
  const tied=glb(g=>{g.accessors[2].count-=3;});
  const start=28+tied.readUInt32LE(12);
  tied.fill(0,start,start+17*9*12);
  for(const triangles of [1,2,7,15,31,42,63,64,126,127]) {
    const predicted=await packGeometry(tied,undefined,{triangles,levels:1});
    const actual=await packGeometry(tied,join(d,'ties'+triangles),{triangles,levels:1});
    assert.equal(predicted.totalBytes,readFileSync(actual.path).length);
    assert.equal(actual.rootTriangles,127);
  }

  for (const f of readdirSync(scene)) {
    const bytes=readFileSync(join(scene,f));
    assert.ok(bytes.equals(readFileSync(join(explicit,f))));
    assert.ok(bytes.equals(readFileSync(join(cli,f))));
    if (f==='scene.json') continue;
    for (const folder of ['tests/unit/stream_assets','samples/geometry_stream/assets']) {
      const dest=join(folder,f.replace('geometry.bin','placed.bin'));
      if (process.argv.includes('--write')) writeFileSync(dest,bytes);
      else assert.ok(bytes.equals(readFileSync(dest)),dest);
    }
  }
  // Alternate banks in source order. Contiguous input chunks would all cross the camera.
  const field=join(d,'field');
  const bank=await packGeometry(glb(g=>{
    for(let i=1;i<=127;i++) for(const sign of [1,-1]) {
      g.scenes[1].nodes.push(g.nodes.length);
      g.nodes.push({mesh:0,translation:[sign*24*i,0,0]});
    }
  }),field,{scene:true});
  assert.equal(bank.draws,512);
  assert.equal(bank.detailBytes,result.detailBytes);
  for (const f of readdirSync(field)) {
    if (f==='scene.json') continue;
    for (const folder of ['tests/unit/stream_assets','samples/geometry_stream/assets']) {
      const dest=join(folder,f.replace('geometry.bin','field.bin'));
      const bytes=readFileSync(join(field,f));
      if (process.argv.includes('--write')) writeFileSync(dest,bytes);
      else assert.ok(bytes.equals(readFileSync(dest)),dest);
    }
  }
  // Two whole blocks and one trailing region. Independent meshes keep
  // the placement path separate from shared-copy instancing.
  const blocks=await packGeometry(glb(g=>{
    const p=g.meshes[0].primitives[0];
    g.accessors[p.indices].count=6;
    g.meshes=Array.from({length:33},()=>({primitives:[p]}));
    g.nodes=g.meshes.map((_,i)=>({mesh:i,translation:[Math.floor(i/16)*100,(i%16)*0.35,0]}));
    g.scenes=[{nodes:g.nodes.map((_,i)=>i)}];
    g.scene=0;
  }),join(d,'blocks'),{scene:true,levels:1});
  assert.equal(blocks.regions,33);
  const blockFile='tests/unit/stream_assets/blocks.bin';
  if(process.argv.includes('--write')) writeFileSync(blockFile,readFileSync(blocks.path));
  else assert.deepEqual(readFileSync(blockFile),readFileSync(blocks.path));
  const bad=join(d,'failed');
  await assert.rejects(packGeometry(glb(),bad,{scene:0}),/triangle primitive/);
  await assert.rejects(packGeometry(glb(),bad,{scene:true,mesh:0}),/Choose/);
  await assert.rejects(packGeometry(glb(g=>g.nodes[1].children=[0]),bad,{scene:true}),/cyclic/);
  await assert.rejects(packGeometry(glb(g=>g.nodes[2].skin=0),bad,{scene:true}),/skins/);
  await assert.rejects(packGeometry(glb(g=>g.animations=[{channels:[{target:{node:1}}]}]),bad,{scene:true}),/animated/);
  await assert.rejects(packGeometry(glb(g=>g.meshes[0].primitives[1].targets=[{}]),bad,{scene:true}),/static/);
  assert.ok(!readdirSync(d).includes('failed'),'partial output survived failure');
  const rotated=await packGeometry(glb(g=>{
    g.nodes[0].rotation=[0,0,Math.SQRT1_2,Math.SQRT1_2];
  }),bad,{scene:true});
  const root=readFileSync(rotated.path), m=16+2*(32+4*12);
  assert.ok(Math.abs(root.readFloatLE(m+4)-0.4)<1e-6);
  assert.equal(root.readFloatLE(m+48),-4);
  assert.equal(root.readFloatLE(m+52),0.25);
  console.log('ok   static scene hierarchy, shared placements, material slots, invalid inputs',result);
} finally {
  rmSync(d,{recursive:true});
}
