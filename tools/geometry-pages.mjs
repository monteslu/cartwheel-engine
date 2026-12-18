// Split a GLB scene or static primitive into spatial regions. The root contains
// every region's coarsest page. Finer pages have independent asset paths.
import {readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {MeshoptSimplifier as simplifier} from '../deps/meshoptimizer/js/meshopt_simplifier.js';
import {meshAccessors} from './lib/mesh-audit.mjs';

const slots = ['POSITION','NORMAL','TEXCOORD_0','TANGENT','COLOR_0','TEXCOORD_1'];
const widths = [3,3,2,4,4,2];
function check(ok,msg) { if (!ok) throw Error(msg); }
function hash(buf) {
  let h=2166136261;
  for (const byte of buf) h=Math.imul(h^byte,16777619);
  return h>>>0;
}

function compact(indices,attrs) {
  const map=new Map(), ids=[];
  const ix=indices.map(i=>{
    if (!map.has(i)) {map.set(i,ids.length); ids.push(i);}
    return map.get(i);
  });
  const buffers=attrs.map((a,s)=>{
    if (!a) return null;
    const n=widths[s], out=new Float32Array(n*ids.length);
    for (let j=0;j<ids.length;j++) for (let k=0;k<n;k++) out[j*n+k]=a[ids[j]*n+k];
    return out;
  });
  return {ix,buffers};
}

function page({ix,buffers}) {
  const n=buffers[0].length/3;
  check(n<=65535,'Page exceeds 16-bit indices');
  const b=Buffer.alloc(16+ix.length*2+buffers.reduce((v,a)=>v+(a?.byteLength??0),0));
  b.write('T3P1');
  b.writeUInt32LE(buffers.reduce((m,a,i)=>a?m|(1<<i):m,0),4);
  b.writeUInt32LE(n,8); b.writeUInt32LE(ix.length,12);
  let off=16;
  for (const a of buffers) if (a) for (const v of a) off=b.writeFloatLE(v,off);
  for (const i of ix) off=b.writeUInt16LE(i,off);
  return b;
}

function bounds(pos) {
  const lo=[Infinity,Infinity,Infinity],hi=lo.map(v=>-v);
  for (let i=0;i<pos.length;i++) {
    lo[i%3]=Math.min(lo[i%3],pos[i]);
    hi[i%3]=Math.max(hi[i%3],pos[i]);
  }
  const center=lo.map((v,i)=>Math.fround((v+hi[i])*0.5));
  const r=Math.hypot(...center.map((v,i)=>Math.max(hi[i]-v,v-lo[i])));
  return [...center,Math.fround(r*1.000001+1e-7)];
}

// Median splits by triangle centroid, retaining source order within a page.
function* regions(indices,pos,limit) {
  const count=indices.length/3;
  if (count<=limit) {yield indices;return;}
  const c=new Float64Array(count*3), lo=[Infinity,Infinity,Infinity],hi=lo.map(v=>-v);
  for (let i=0;i<indices.length;i+=3) for (let k=0;k<3;k++) {
    const v=c[i+k]=pos[3*indices[i]+k]+pos[3*indices[i+1]+k]+pos[3*indices[i+2]+k];
    lo[k]=Math.min(lo[k],v); hi[k]=Math.max(hi[k],v);
  }
  const ranges=hi.map((v,i)=>v-lo[i]), axis=ranges.indexOf(Math.max(...ranges));
  const ids=Uint32Array.from({length:count},(_,i)=>i);
  ids.sort((a,b)=>c[a*3+axis]-c[b*3+axis]||a-b);
  const mid=count>>>1;
  for (const side of [ids.subarray(0,mid),ids.subarray(mid)]) {
    side.sort();
    const sub=new Uint32Array(3*side.length);
    for (let j=0;j<side.length;j++) sub.set(indices.subarray(side[j]*3,side[j]*3+3),j*3);
    yield* regions(sub,pos,limit);
  }
}

function vector(value,n) {
  check(Array.isArray(value)&&value.length===n&&value.every(Number.isFinite),'Invalid node transform');
  return value;
}

// glTF stores column-major matrices. Keep the full affine product so a
// nonuniform parent scale followed by a child rotation survives import.
function local(node) {
  if (node.matrix!==undefined) {
    const m=vector(node.matrix,16);
    check(!node.translation&&!node.scale&&!node.rotation&&m[3]===0&&m[7]===0&&m[11]===0&&m[15]===1,'Invalid affine matrix');
    return m;
  }
  const [x,y,z,w]=vector(node.rotation??[0,0,0,1],4);
  const [a,b,c]=vector(node.scale??[1,1,1],3);
  check(Math.abs(Math.hypot(x,y,z,w)-1)<1e-4,'Invalid node quaternion');
  return [
    a*(1-2*(y*y+z*z)),a*2*(x*y+z*w),a*2*(x*z-y*w),0,
    b*2*(x*y-z*w),b*(1-2*(x*x+z*z)),b*2*(y*z+x*w),0,
    c*2*(x*z+y*w),c*2*(y*z-x*w),c*(1-2*(x*x+y*y)),0,
    ...vector(node.translation??[0,0,0],3),1
  ];
}

function multiply(a,b) {
  return b.map((_,i)=>{
    const r=i%4, k=i-r;
    return a[r]*b[k]+a[r+4]*b[k+1]+a[r+8]*b[k+2]+a[r+12]*b[k+3];
  });
}

function sceneParts(g,scene) {
  const roots=g.scenes?.[scene]?.nodes;
  check(Number.isSafeInteger(scene)&&Array.isArray(roots),'Missing GLB scene '+scene);
  const seen=new Set(), meshes=new Map(), matrices=[], parts=[];
  const stack=roots.map(id=>({id,parent:local({})})).reverse();
  while (stack.length) {
    const {id,parent}=stack.pop(), node=g.nodes?.[id];
    check(Number.isSafeInteger(id)&&node&&!seen.has(id),'Missing, cyclic or repeated node '+id);
    seen.add(id);
    check(node.skin===undefined&&!node.extensions?.EXT_mesh_gpu_instancing,'Bake skins and GPU instances before packing node '+id);
    const world=multiply(parent,local(node));
    check(world.every(v=>Number.isFinite(Math.fround(v))),'Transform overflow at node '+id);
    if (node.mesh!==undefined) {
      const mesh=node.mesh;
      check(Number.isSafeInteger(mesh)&&g.meshes?.[mesh]?.primitives?.length,'Invalid mesh on node '+id);
      if (!meshes.has(mesh)) meshes.set(mesh,[]);
      meshes.get(mesh).push({id,world});
    }
    const children=node.children??[];
    check(Array.isArray(children),'Invalid children at node '+id);
    for (let i=children.length-1;i>=0;i--) stack.push({id:children[i],parent:world});
  }
  for (const a of g.animations??[]) for (const channel of a.channels)
    check(!seen.has(channel.target.node),'Bake animated nodes before packing a static scene');
  for (const [mesh,nodes] of meshes) {
    const first=matrices.length;
    for (const node of nodes) matrices.push(node.world);
    for (const [primitive,p] of g.meshes[mesh].primitives.entries()) {
      check(p.material===undefined||(Number.isSafeInteger(p.material)&&g.materials?.[p.material]),'Invalid material index');
      parts.push({mesh,primitive,material:p.material??-1,first,copies:nodes.length});
    }
  }
  check(parts.length,'No meshes in scene');
  return {parts,matrices};
}

function readPrimitive(g,read,{mesh,primitive}) {
  const p=g.meshes?.[mesh]?.primitives?.[primitive];
  check(p&&(p.mode??4)===4&&!p.targets&&!p.extensions?.KHR_draco_mesh_compression,'Expected a static triangle primitive');
  for (const name of Object.keys(p.attributes)) check(slots.includes(name),'Unsupported attribute '+name);
  const n=g.accessors[p.attributes.POSITION]?.count;
  check(Number.isSafeInteger(n)&&n>0,'Missing positions');
  const attrs=slots.map((name,s)=>{
    const id=p.attributes[name];
    if (id===undefined) return null;
    const width=widths[s], rgb=s===4&&g.accessors[id].type==='VEC3';
    const get=read(id,'VEC'+(rgb?3:width),n);
    return Float32Array.from({length:n*width},(_,i)=>rgb&&i%4===3?1:get(Math.floor(i/width),i%width));
  });
  const count=p.indices===undefined?n:g.accessors[p.indices]?.count;
  check(Number.isSafeInteger(count)&&count>0&&count%3===0,'Incomplete triangles');
  const get=p.indices===undefined?i=>i:read(p.indices,'SCALAR',count);
  const ix=Uint32Array.from({length:count},(_,i)=>{const v=get(i,0);check(v<n,'Invalid index');return v;});
  return {attrs,ix};
}

export async function packGeometry(bytes,out,options={}) {
  const {mesh=0,primitive=0,triangles=8192,levels=4,scene}=options;
  check(Number.isInteger(triangles)&&triangles>=1&&triangles<=21845,'Use 1..21845 triangles per page');
  check(Number.isInteger(levels)&&levels>=1&&levels<=8,'Use 1..8 levels');
  check(bytes.length>=28&&bytes.toString('ascii',0,4)==='glTF'&&bytes.readUInt32LE(4)===2&&
    bytes.readUInt32LE(8)===bytes.length&&bytes.readUInt32LE(16)===0x4e4f534a,'Expected GLB 2.0');
  const g=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  const whole=scene!==undefined;
  check(!whole||(options.mesh===undefined&&options.primitive===undefined),'Choose --scene or one primitive');
  const index=scene===true ? g.scene??0 : scene;
  const {parts,matrices}=whole ? sceneParts(g,index) : {parts:[{mesh,primitive,copies:1}],matrices:[]};
  const read=await meshAccessors(g,bytes);
  await simplifier.ready;
  const records=[], roots=[];
  let detailBytes=0, pages=0, unique=0, placed=0, draws=0;
  const path=join(out,'geometry.bin');
  mkdirSync(out,{recursive:false});
  try {
    for (const item of parts) {
      const {attrs,ix}=readPrimitive(g,read,item);
      item.start=records.length;
      unique+=ix.length/3;
      placed+=ix.length/3*item.copies;
      for (const part of regions(ix,attrs[0],triangles)) {
        let local=compact(part,attrs), error=0;
        const record=Buffer.alloc(20+12*levels+(whole?12:0));
        if (whole) {
          record.writeUInt32LE(item.first,record.length-12);
          record.writeUInt32LE(item.copies,record.length-8);
          record.writeInt32LE(item.material,record.length-4);
        }
        bounds(local.buffers[0]).forEach((v,i)=>record.writeFloatLE(v,4*i));
        for (let l=0;l<levels;l++) {
          const b=page(local), at=20+l*12;
          record.writeFloatLE(error,at);
          record.writeUInt32LE(b.length,at+4);
          record.writeUInt32LE(hash(b),at+8);
          record.writeUInt32LE(l+1,16);
          pages++;
          const target=3*Math.max(1,Math.floor(local.ix.length/12));
          const [next,err]=l+1===levels?[local.ix,0]:simplifier.simplify(local.ix,local.buffers[0],3,target,1e30,['LockBorder','ErrorAbsolute']);
          if (!next.length||next.length>=local.ix.length) { roots.push(b); break; }
          writeFileSync(path+'.'+records.length+'.'+l+'.bin',b);
          detailBytes+=b.length;
          error+=err;
          local=compact(next,local.buffers);
        }
        records.push(record);
      }
      item.regions=records.length-item.start;
      draws+=item.regions*item.copies;
      check(draws<=1048576,'Too many placed regions');
    }
    const head=Buffer.alloc(whole?16:12);
    head.write(whole?'CWG2':'CWG1');
    head.writeUInt32LE(records.length,4); head.writeUInt32LE(levels,8);
    const transforms=Buffer.alloc(matrices.length*64);
    if (whole) head.writeUInt32LE(matrices.length,12);
    matrices.forEach((m,i)=>m.forEach((v,k)=>transforms.writeFloatLE(v,64*i+4*k)));
    const root=Buffer.concat([head,...records,transforms,...roots]);
    writeFileSync(path,root);
    const result={triangles:unique,regions:records.length,pages,rootBytes:root.length,detailBytes};
    if (whole) {
      Object.assign(result,{scene:index,placedTriangles:placed,draws,parts});
      writeFileSync(join(out,'scene.json'),JSON.stringify(result,null,2)+'\n');
    }
    return {path,...result};
  } catch (error) {
    rmSync(out,{recursive:true,force:true});
    throw error;
  }
}
if (process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [src,out,...args]=process.argv.slice(2);
  check(src&&out,'Usage: node tools/geometry-pages.mjs model.glb NEW_DIR [--scene [N] | --mesh N --primitive N] [--triangles N] [--levels N]');
  const opts={};
  for (let i=0;i<args.length;) {
    const flag=args[i++];
    if (flag==='--scene' && (args[i]===undefined || args[i].startsWith('--'))) {
      opts.scene=true;
      continue;
    }
    check(/^--(scene|mesh|primitive|triangles|levels)$/.test(flag)&&/^\d+$/.test(args[i]),'Invalid geometry option '+flag);
    opts[flag.slice(2)]=Number(args[i++]);
  }
  console.log(JSON.stringify(await packGeometry(readFileSync(src),out,opts)));
}
