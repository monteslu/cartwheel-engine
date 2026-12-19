// Split a GLB scene or static primitive into spatial regions. The root contains
// every region's coarsest page. Finer pages have independent asset paths.
import {readFileSync,writeFileSync,mkdirSync,rmSync,openSync,writeSync,closeSync} from 'node:fs';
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

function pageSize({ix,buffers}) { return 16+ix.length*2+buffers.reduce((v,a)=>v+(a?.byteLength??0),0); }

function page({ix,buffers}) {
  const n=buffers[0].length/3;
  check(n<=65535,'Page exceeds 16-bit indices');
  const b=Buffer.alloc(pageSize({ix,buffers}));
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

// Select the median without sorting both halves. Three-way partitioning also
// gives the exact number of ties that must go left in source order.
function median(a,n) {
  const mid=n>>>1;
  let lo=0, hi=n;
  for(let pass=0;pass<32;pass++) {
    const x=a[lo],y=a[(lo+hi)>>>1],z=a[hi-1];
    const pivot=Math.max(Math.min(x,y),Math.min(Math.max(x,y),z));
    let lt=lo, gt=hi, i=lo;
    while(i<gt) {
      const v=a[i];
      if(v<pivot) {a[i++]=a[lt]; a[lt++]=v;}
      else if(v>pivot) {a[i]=a[--gt]; a[gt]=v;}
      else i++;
    }
    if(mid<lt) hi=lt;
    else if(mid>=gt) lo=gt;
    else return [pivot,mid-lt];
  }
  // Bound work on adversarial input.
  a.subarray(lo,hi).sort();
  let first=mid;
  while(first>lo&&a[first-1]===a[mid]) first--;
  return [a[mid],mid-first];
}

function centroid(ix,pos,i,k) {
  return pos[3*ix[i]+k]+pos[3*ix[i+1]+k]+pos[3*ix[i+2]+k];
}

function regionCount(n,limit) {
  let groups=1;
  while(groups*2*limit<=n) groups*=2;
  return groups+Math.min(groups,Math.max(0,n-groups*limit));
}

// Compare the median with cuts at either end of a triangle it intersects.
// Count vertices used on both sides, since simplification must retain seams.
// Each cut has two bits per vertex (left and right), reused at every depth.
function boundarySplit(ix,pos,axis,pivot,ties,limit,mask) {
  const n=ix.length/3,mid=n>>>1;
  let lo,hi;
  for(let i=0;i<ix.length;i+=3) {
    if(centroid(ix,pos,i,axis)!==pivot) continue;
    const a=pos[3*ix[i]+axis],b=pos[3*ix[i+1]+axis],c=pos[3*ix[i+2]+axis];
    lo=3*Math.min(a,b,c);
    hi=3*Math.max(a,b,c);
    break;
  }
  if(lo===hi) return [mid,pivot,ties];
  let low=0, high=0, left=ties;
  for(let i=0;i<ix.length;i+=3) {
    const v=centroid(ix,pos,i,axis);
    let bits=v<pivot || (v===pivot && left-- > 0) ? 1 : 2;
    if(v<lo) {low++;bits|=4;} else bits|=8;
    if(v<hi) {high++;bits|=16;} else bits|=32;
    mask[ix[i]]|=bits; mask[ix[i+1]]|=bits; mask[ix[i+2]]|=bits;
  }
  let shared=0,lower=0,upper=0;
  for(const id of ix) {
    const bits=mask[id];
    if(!bits) continue;
    mask[id]=0;
    if((bits&3)===3) shared++;
    if((bits&12)===12) lower++;
    if((bits&48)===48) upper++;
  }
  const pages=regionCount(n,limit);
  const valid=k=>k>0 && k<n && Math.abs(2*k-n)<=n*.05 &&
    regionCount(k,limit)+regionCount(n-k,limit)===pages;
  if(lower<shared && valid(low) && (lower<=upper || !valid(high))) return [low,lo,0];
  if(upper<shared && valid(high)) return [high,hi,0];
  return [mid,pivot,ties];
}

// Siblings own disjoint slices. Swap the source and destination at each depth.
function* regions(indices,pos,limit,mask,scratch,values) {
  const count=indices.length/3;
  if(count<=limit) {yield indices;return;}
  scratch??=new Uint32Array(indices.length);
  values??=new Float64Array(count);
  let axis=0, spread=-1;
  for(let k=0;k<3;k++) {
    let lo=Infinity,hi=-Infinity;
    for(let i=0;i<indices.length;i+=3) {
      const v=centroid(indices,pos,i,k);
      lo=Math.min(lo,v); hi=Math.max(hi,v);
    }
    if(hi-lo>spread) {axis=k; spread=hi-lo;}
  }
  for(let i=0;i<count;i++) values[i]=centroid(indices,pos,i*3,axis);
  let [pivot,ties]=median(values,count);
  let leftCount=count>>>1;
  if(mask) [leftCount,pivot,ties]=boundarySplit(indices,pos,axis,pivot,ties,limit,mask);
  const split=leftCount*3;
  let left=0,right=split;
  for(let i=0;i<indices.length;i+=3) {
    const v=centroid(indices,pos,i,axis);
    let dest;
    if(v<pivot||(v===pivot&&ties-- > 0)) {dest=left; left+=3;}
    else {dest=right; right+=3;}
    scratch[dest]=indices[i]; scratch[dest+1]=indices[i+1]; scratch[dest+2]=indices[i+2];
  }
  yield* regions(scratch.subarray(0,split),pos,limit,mask,indices.subarray(0,split),values);
  yield* regions(scratch.subarray(split),pos,limit,mask,indices.subarray(split),values);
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
    const a=new Float32Array(n*width);
    for(let i=0;i<n;i++) for(let k=0;k<width;k++) {
      a[i*width+k]=rgb&&k===3?1:get(i,k);
      check(Number.isFinite(a[i*width+k]),'Component exceeds float range');
    }
    return a;
  });
  const count=p.indices===undefined?n:g.accessors[p.indices]?.count;
  check(Number.isSafeInteger(count)&&count>0&&count%3===0,'Incomplete triangles');
  const get=p.indices===undefined?i=>i:read(p.indices,'SCALAR',count);
  const ix=new Uint32Array(count);
  for(let i=0;i<count;i++) {
    const v=get(i,0);
    check(Number.isInteger(v)&&v>=0&&v<n,'Invalid index');
    ix[i]=v;
  }
  return {attrs,ix};
}

export async function packGeometry(bytes,out,options={}) {
  const {mesh=0,primitive=0,triangles=8192,levels=4,scene,partition='median'}=options;
  check(['median','boundary'].includes(partition),'Expected median or boundary partition');
  check(Number.isInteger(triangles)&&triangles>=1&&triangles<=21845,'Use 1..21845 triangles per page');
  check(Number.isInteger(levels)&&levels>=1&&levels<=8,'Use 1..8 levels');
  check(bytes.length>=28&&bytes.toString('ascii',0,4)==='glTF'&&bytes.readUInt32LE(4)===2&&
    bytes.readUInt32LE(8)===bytes.length&&bytes.readUInt32LE(16)===0x4e4f534a,'Expected GLB 2.0');
  const g=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  const whole=scene!==undefined;
  check(!whole||(options.mesh===undefined&&options.primitive===undefined),'Choose --scene or one primitive');
  const index=scene===true ? g.scene??0 : scene;
  const {parts,matrices}=whole ? sceneParts(g,index) : {parts:[{mesh,primitive,copies:1}],matrices:[]};
  const head=Buffer.alloc(whole?16:12), stride=20+12*levels+(whole?12:0);
  let count=0, draws=0;
  // At the last complete depth only groups larger than the limit split again.
  for(const item of parts) {
    const p=g.meshes?.[item.mesh]?.primitives?.[item.primitive];
    check(p&&(p.mode??4)===4,'Expected a static triangle primitive');
    const n=g.accessors[p.indices===undefined?p.attributes.POSITION:p.indices]?.count/3;
    check(Number.isSafeInteger(n)&&n>0,'Incomplete triangles');
    item.start=count;
    item.regions=regionCount(n,triangles);
    count+=item.regions;
    draws+=item.regions*item.copies;
    check(draws<=1048576,'Too many placed regions');
  }
  const read=await meshAccessors(g,bytes);
  await simplifier.ready;
  const writing=out!==undefined, path=writing?join(out,'geometry.bin'):undefined;
  let fd, rootBytes=head.length+stride*count+matrices.length*64;
  let detailBytes=0, pages=0, unique=0, placed=0, region=0, largestDetailBytes=0, rootTriangles=0;
  function writeAt(b,offset) {
    for(let i=0;i<b.length;) {
      const n=writeSync(fd,b,i,b.length-i,offset+i);
      check(n>0,'Short geometry write');
      i+=n;
    }
  }
  if(writing) mkdirSync(out,{recursive:false});
  try {
    if(writing) {
      fd=openSync(path,'wx');
      head.write(whole?'CWG2':'CWG1');
      head.writeUInt32LE(count,4); head.writeUInt32LE(levels,8);
      if(whole) head.writeUInt32LE(matrices.length,12);
      writeAt(head,0);
      const transform=Buffer.alloc(64);
      matrices.forEach((m,i)=>{
        m.forEach((v,k)=>transform.writeFloatLE(v,4*k));
        writeAt(transform,head.length+stride*count+i*64);
      });
    }
    for(const item of parts) {
      const {attrs,ix}=readPrimitive(g,read,item);
      unique+=ix.length/3;
      placed+=ix.length/3*item.copies;
      const mask=partition==='boundary' && ix.length>triangles*3 ? new Uint8Array(attrs[0].length/3) : null;
      for(const part of regions(ix,attrs[0],triangles,mask)) {
        let local=compact(part,attrs), error=0;
        const record=writing?Buffer.alloc(stride):null;
        if(record&&whole) {
          record.writeUInt32LE(item.first,stride-12);
          record.writeUInt32LE(item.copies,stride-8);
          record.writeInt32LE(item.material,stride-4);
        }
        if(record) bounds(local.buffers[0]).forEach((v,i)=>record.writeFloatLE(v,4*i));
        for(let l=0;l<levels;l++) {
          const size=pageSize(local), b=writing?page(local):null;
          if(record) {
            const at=20+l*12;
            record.writeFloatLE(error,at);
            record.writeUInt32LE(size,at+4);
            record.writeUInt32LE(hash(b),at+8);
            record.writeUInt32LE(l+1,16);
          }
          pages++;
          const target=3*Math.max(1,Math.floor(local.ix.length/12));
          const [next,err]=l+1===levels?[local.ix,0]:simplifier.simplify(local.ix,local.buffers[0],3,target,1e30,['LockBorder','ErrorAbsolute']);
          if(!next.length||next.length>=local.ix.length) {
            if(writing) writeAt(b,rootBytes);
            rootBytes+=size;
            rootTriangles+=local.ix.length/3;
            break;
          }
          if(writing) writeFileSync(path+'.'+region+'.'+l+'.bin',b);
          detailBytes+=size;
          largestDetailBytes=Math.max(largestDetailBytes,size);
          error+=err;
          local=compact(next,local.buffers);
        }
        if(record) writeAt(record,head.length+region*stride);
        region++;
      }
      check(region===item.start+item.regions,'Geometry region count mismatch');
    }
    const result={triangles:unique,regions:count,pages,rootBytes,detailBytes};
    let sceneBytes=0;
    if(whole) {
      Object.assign(result,{scene:index,placedTriangles:placed,draws,parts});
      const json=JSON.stringify(result,null,2)+'\n';
      sceneBytes=Buffer.byteLength(json);
      if(writing) writeFileSync(join(out,'scene.json'),json);
    }
    if(writing) {const file=fd; fd=undefined; closeSync(file);}
    return {path,...result,...(partition==='boundary'?{partition}:{}),sceneBytes,totalBytes:rootBytes+detailBytes+sceneBytes,
      files:1+pages-count+Number(whole),largestDetailBytes,rootTriangles};
  } catch(error) {
    try {if(fd!==undefined) closeSync(fd);}
    finally {if(writing) rmSync(out,{recursive:true,force:true});}
    throw error;
  }
}

if (process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [src,out,...args]=process.argv.slice(2);
  check(src&&out,'Usage: node tools/geometry-pages.mjs model.glb NEW_DIR [--scene [N] | --mesh N --primitive N] [--triangles N] [--levels N] [--partition median|boundary]');
  const opts={};
  for (let i=0;i<args.length;) {
    const flag=args[i++];
    if (flag==='--partition') {
      check(['median','boundary'].includes(args[i]),'Expected median or boundary partition');
      opts.partition=args[i++];
      continue;
    }
    if (flag==='--scene' && (args[i]===undefined || args[i].startsWith('--'))) {
      opts.scene=true;
      continue;
    }
    check(/^--(scene|mesh|primitive|triangles|levels)$/.test(flag)&&/^\d+$/.test(args[i]),'Invalid geometry option '+flag);
    opts[flag.slice(2)]=Number(args[i++]);
  }
  console.log(JSON.stringify(await packGeometry(readFileSync(src),out,opts)));
}
