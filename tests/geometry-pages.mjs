import {execFileSync,spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {packGeometry} from '../tools/geometry-pages.mjs';
import {relief} from './lib/geometry-relief.mjs';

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
  const multi=run(0,'--scene','default','--partition','boundary','--triangles','70');
  assert.equal(multi.placedTriangles,plan.placedTriangles);
  assert.equal(multi.partition,'boundary');
  assert.equal(multi.draws,2*multi.regions);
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
  {
    // An odd number of columns forces a median cut through a row of quads.
    // Compare every oriented triangle with the input, including its normals.
    const grid=relief(125,63);
    writeFileSync(input,grid);
    const original=run(0);
    assert.deepEqual(run(0,'--partition','median'),original);
    assert.equal(run(1,'--partition','unknown').code,'USAGE');
    const fit=run(0,'--partition','boundary');
    assert.equal(fit.partition,'boundary');
    assert.equal(fit.regions,2);
    assert.equal(fit.regions,original.regions);
    assert(fit.rootBytes<original.rootBytes && fit.rootTriangles<original.rootTriangles);
    const cap=['--max-root-bytes',String(fit.rootBytes)];
    assert.equal(run(1,...cap).code,'GEOMETRY_BUDGET');
    const reduced=join(d,'reduced');
    const fitted=run(0,...cap,'--partition','boundary','--out',reduced);
    assert.deepEqual(fitted,{...fit,path:join(reduced,'geometry.bin')});
    const direct=join(d,'direct');
    execFileSync(process.execPath,['tools/geometry-pages.mjs',input,direct,'--partition','boundary']);
    assert.deepEqual(readdirSync(direct).sort(),readdirSync(reduced).sort());
    for(const name of readdirSync(direct))
      assert.deepEqual(readFileSync(join(direct,name)),readFileSync(join(reduced,name)));
    const root=readFileSync(fitted.path);
    assert.equal(root.length,fit.rootBytes);
    function vertices(b,base,n) {
      return Array.from({length:n},(_,i)=>[i,i+n].map(k=>
        b.toString('hex',base+12*k,base+12*(k+1))).join(''));
    }
    const base=28+grid.readUInt32LE(12),nv=126*64;
    const sourceVertices=vertices(grid,base,nv);
    const expected=[],actual=[],borders=[];
    for(let i=base+24*nv;i<grid.length;i+=12)
      expected.push([0,4,8].map(j=>sourceVertices[grid.readUInt32LE(i+j)]).join(''));
    let offset=12+2*(20+12*4);
    for(let i=0;i<2;i++){
      const fine=readFileSync(fitted.path+'.'+i+'.0.bin');
      const n=fine.readUInt32LE(8),ni=fine.readUInt32LE(12),v=vertices(fine,16,n);
      assert(ni<=8192*3);
      for(let k=16+24*n;k<fine.length;k+=6)
        actual.push([0,2,4].map(j=>v[fine.readUInt16LE(k+j)]).join(''));
      const coarse=root.readUInt32LE(offset+8);
      borders.push({fine:new Set(v),coarse:new Set(vertices(root,offset+16,coarse))});
      offset+=16+24*coarse+2*root.readUInt32LE(offset+12);
    }
    assert.equal(offset,root.length);
    assert.deepEqual(actual.sort(),expected.sort());
    const seam=[...borders[0].fine].filter(v=>borders[1].fine.has(v));
    assert.equal(seam.length,64);
    assert(seam.every(v=>borders.every(side=>side.coarse.has(v))));
    // With no slack, splitting along the seam would exceed the page cap.
    const tight={triangles:125*63,levels:1};
    const fallback=await packGeometry(grid,undefined,{...tight,partition:'boundary'});
    assert.equal(fallback.rootBytes,(await packGeometry(grid,undefined,tight)).rootBytes);
    assert.equal(fallback.regions,2);
    writeFileSync(input,glb());
  }
  // Odd counts and coincident centroids force median ties down both sides.
  const tied=glb(g=>{g.accessors[2].count-=3;});
  const start=28+tied.readUInt32LE(12);
  tied.fill(0,start,start+17*9*12);
  for(const triangles of [1,2,7,15,31,42,63,64,126,127]) {
    const predicted=await packGeometry(tied,undefined,{triangles,levels:1});
    const actual=await packGeometry(tied,join(d,'ties'+triangles),{triangles,levels:1});
    assert.equal(predicted.totalBytes,readFileSync(actual.path).length);
    assert.equal(actual.rootTriangles,127);
    const constrained=await packGeometry(tied,undefined,{triangles,levels:1,partition:'boundary'});
    assert.equal(constrained.rootBytes,predicted.rootBytes);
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
