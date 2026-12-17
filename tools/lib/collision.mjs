// Bake the selected scene in model space. Matrices are glTF column-major.
import { collisionPreview } from './collision-preview.mjs';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from './playtest.mjs';

function valid(ok,message) { check(ok,message,'COLLISION_INVALID'); }
function vector(v,n) {
  valid(Array.isArray(v) && v.length===n && v.every(Number.isFinite),'Invalid collision transform');
  return v;
}
function local(node) {
  if (node.matrix!==undefined) {
    const m=vector(node.matrix,16);
    valid(!node.translation && !node.scale && !node.rotation && !m[3] && !m[7] && !m[11] && m[15]===1,
      'Expected affine matrix without TRS');
    return m;
  }
  const [x,y,z,w]=vector(node.rotation??[0,0,0,1],4);
  valid(Math.abs(x*x+y*y+z*z+w*w-1)<0.0001,'Invalid rotation quaternion');
  const [a,b,c]=vector(node.scale??[1,1,1],3);
  return [
    a*(1-2*(y*y+z*z)),2*a*(x*y+z*w),2*a*(x*z-y*w),0,
    2*b*(x*y-z*w),b*(1-2*(x*x+z*z)),2*b*(y*z+x*w),0,
    2*c*(x*z+y*w),2*c*(y*z-x*w),c*(1-2*(x*x+y*y)),0,
    ...vector(node.translation??[0,0,0],3),1
  ];
}
function multiply(a,b) {
  return b.map((_,i)=>{
    const row=i%4,col=i-row;
    return a[row]*b[col]+a[row+4]*b[col+1]+a[row+8]*b[col+2]+a[row+12]*b[col+3];
  });
}
function determinant(m) {
  return m[0]*(m[5]*m[10]-m[6]*m[9])-m[4]*(m[1]*m[10]-m[2]*m[9])+m[8]*(m[1]*m[6]-m[2]*m[5]);
}

export function bakeCollision(g,measure,model,lod,dir) {
  const scene=g.scenes?.[g.scene??0];
  valid(scene?.nodes?.length,'Collision needs a nonempty default scene');
  const vertices=[],indices=[],weld=new Map(),seen=new Set(),parts=[];
  const min=[Infinity,Infinity,Infinity],max=min.map(x=>-x);
  let dropped=0;
  function add(v) {
    const key=v.join(',');
    if (weld.has(key)) return weld.get(key);
    const index=weld.size;
    valid(index<4000000,'Collision vertex limit exceeded');
    weld.set(key,index);
    vertices.push(...v);
    for(let k=0;k<3;++k) {
      min[k]=Math.min(min[k],v[k]);
      max[k]=Math.max(max[k],v[k]);
    }
    return index;
  }
  function primitive(p,m,flip,node,mesh,primitive) {
    const mode=p.mode??4;
    if (mode<4) return;
    valid(mode<=6 && !p.targets?.length && !p.extensions?.KHR_draco_mesh_compression,
      'Unsupported collision primitive at node '+node);
    const levels=p.extras?.cw_lods??[];
    const level=Math.min(lod,levels.length);
    const surface=level ? {...p,mode:4,indices:levels[level-1].indices} : p;
    const n=g.accessors[p.attributes.POSITION].count;
    const count=surface.indices===undefined?n:g.accessors[surface.indices].count;
    const triangles=(surface.mode??4)===4 ? count/3 : Math.max(0,count-2);
    const first=indices.length/3, cache=new Map();
    function point(i,get) {
      if(cache.has(i)) return cache.get(i);
      const x=get(i,0),y=get(i,1),z=get(i,2);
      const v=[0,1,2].map(r=>Math.fround(m[r]*x+m[4+r]*y+m[8+r]*z+m[12+r]));
      valid(v.every(x=>Math.abs(x)<100000),'Collision vertex outside physics bounds at node '+node);
      cache.set(i,v);
      return v;
    }
    const quality=measure(surface,new Set(),n,count,triangles,true,(i,j,k,get)=>{
      const a=point(i,get),b=point(flip?k:j,get),c=point(flip?j:k,get);
      const f=Math.fround;
      const [u,v,w]=b.map((x,r)=>f(x-a[r])),[r,s,t]=c.map((x,r)=>f(x-a[r]));
      const nx=f(f(v*t)-f(w*s)),ny=f(f(w*r)-f(u*t)),nz=f(f(u*s)-f(v*r));
      // Match Box3D's minimum triangle area at one unit per meter.
      if (f(Math.sqrt(f(f(f(nx*nx)+f(ny*ny))+f(nz*nz))))<f(5e-7)) { dropped++; return; }
      valid(indices.length<12000000,'Collision triangle limit exceeded');
      indices.push(add(a),add(b),add(c));
    });
    dropped+=quality.degenerateTriangles;
    parts.push({node,mesh,primitive,level,first,triangles:indices.length/3-first});
  }
  const pending=scene.nodes.map(id=>[id,local({})]).reverse();
  while(pending.length) {
    const [id,parent]=pending.pop(), node=g.nodes?.[id];
    valid(Number.isInteger(id) && node && !seen.has(id),'Invalid or repeated scene node '+id);
    seen.add(id);
    valid(node.skin===undefined && !node.extensions?.EXT_mesh_gpu_instancing,'Unsupported skin or GPU instances at node '+id);
    const m=multiply(parent,local(node));
    if(node.mesh!==undefined) {
      const mesh=g.meshes?.[node.mesh], det=determinant(m);
      valid(mesh && Number.isFinite(det) && det!==0,'Invalid mesh or singular transform at node '+id);
      mesh.primitives.forEach((p,i)=>primitive(p,m,det<0,id,node.mesh,i));
    }
    for(let i=(node.children?.length??0)-1;i>=0;--i) pending.push([node.children[i],m]);
  }
  valid(indices.length,'No usable collision triangles');
  const data=Buffer.allocUnsafe(12+4*(vertices.length+indices.length));
  data.write('CWM1');
  data.writeUInt32LE(weld.size,4);
  data.writeUInt32LE(indices.length/3,8);
  let offset=12;
  for(const value of vertices) offset=data.writeFloatLE(value,offset);
  for(const index of indices) offset=data.writeUInt32LE(index,offset);
  const file='collision.cwm';
  writeFileSync(join(dir,file),data);
  const preview='collision.png';
  collisionPreview(join(dir,preview),vertices,indices);
  return {model,file,preview,lod,vertices:weld.size,triangles:indices.length/3,dropped,min,max,parts,
    bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
}
