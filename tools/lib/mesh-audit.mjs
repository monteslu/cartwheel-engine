// Inspect the final GLB, including the exact meshoptimizer streams the game reads.
export const meshLimits=['degenerateTriangles','collapsedUvTriangles','invalidNormals','unmeasuredPrimitives',
  'degenerateLodTriangles','collapsedLodUvTriangles','invalidTangents','missingTangentFrames',
  'mixedTangentTriangles','mixedLodTangentTriangles'];
export const emptyMeshCounts=()=>Object.fromEntries(meshLimits.map(k=>[k,0]));

const types={
  5120:[1,'readInt8',127],5121:[1,'readUInt8',255],
  5122:[2,'readInt16LE',32767],5123:[2,'readUInt16LE',65535],
  5125:[4,'readUInt32LE',4294967295],5126:[4,'readFloatLE',1]
};
function requireData(ok,message) {
  if(!ok) throw Error(message);
}
const valid=n=>Number.isSafeInteger(n)&&n>=0;

export async function meshViews(g,bytes) {
  const start=28+bytes.readUInt32LE(12);
  const bin=bytes.subarray(start);
  const views=new Map();
  let decoder;
  if(g.bufferViews?.some(v=>v.extensions?.EXT_meshopt_compression)) {
    ({MeshoptDecoder:decoder}=await import('../../deps/meshoptimizer/js/meshopt_decoder.mjs'));
    await decoder.ready;
  }
  function view(i) {
    if(views.has(i)) return views.get(i);
    const v=g.bufferViews?.[i],ext=v?.extensions?.EXT_meshopt_compression;
    const src=ext??v,offset=src?.byteOffset??0;
    requireData(src?.buffer===0 && valid(offset) && valid(src.byteLength) &&
      offset+src.byteLength<=bin.length,'Invalid buffer view '+i);
    let data=bin.subarray(offset,offset+src.byteLength);
    if(ext) {
      requireData(valid(ext.count) && valid(ext.byteStride) && ext.byteStride>0 &&
        ext.count*ext.byteStride===v.byteLength,'Invalid compressed view '+i);
      const decoded=Buffer.alloc(v.byteLength);
      decoder.decodeGltfBuffer(decoded,ext.count,ext.byteStride,data,ext.mode,ext.filter);
      data=decoded;
    }
    views.set(i,data);
    return data;
  }
  return view;
}

export async function meshAccessors(g,bytes) {
  const view=await meshViews(g,bytes),accessors=new Map();
  function stream(i,type,components,count,offset=0,stride=0,normalized=false) {
    const [size,read,scale]=types[type]??[];
    const data=view(i),element=size*components;
    stride=stride||element;
    requireData(size && valid(offset) && valid(stride) && stride>=element &&
      offset+(count-1)*stride+element<=data.length,'Invalid stream in buffer view '+i);
    return (vertex,c)=>{
      const value=data[read](offset+stride*vertex+c*size);
      if(!Number.isFinite(value)) throw Error('Non-finite component in view '+i+' vertex '+vertex);
      return normalized ? Math.max(-1,value/scale) : value;
    };
  }
  function attribute(i,kind,count,{indices=true}={}) {
    const a=g.accessors?.[i];
    requireData(a?.type===kind && a.count===count && valid(count) && count>0,'Invalid '+kind+' accessor '+i);
    if(indices && kind==='SCALAR') requireData([5121,5123,5125].includes(a.componentType) && !a.normalized,'Invalid index accessor '+i);
    if(accessors.has(i)) return accessors.get(i);
    const components={MAT4:16,VEC4:4,VEC3:3,VEC2:2,SCALAR:1}[kind];
    let get=a.bufferView===undefined ? ()=>0 :
      stream(a.bufferView,a.componentType,components,count,a.byteOffset,g.bufferViews[a.bufferView].byteStride,a.normalized);
    if(a.sparse) {
      const {indices,values,count:n}=a.sparse;
      requireData(valid(n) && n>0 && n<=count && [5121,5123,5125].includes(indices.componentType),'Invalid sparse accessor '+i);
      const index=stream(indices.bufferView,indices.componentType,1,n,indices.byteOffset);
      const patch=stream(values.bufferView,a.componentType,components,n,values.byteOffset,0,a.normalized);
      const base=get,changed=new Map();
      let last=-1;
      for(let j=0;j<n;j++) {
        const k=index(j,0);
        requireData(k>last && k<count,'Invalid sparse index for accessor '+i);
        changed.set(k,j);
        last=k;
      }
      get=(j,c)=>changed.has(j)?patch(changed.get(j),c):base(j,c);
    }
    accessors.set(i,get);
    return get;
  }
  return attribute;
}

export async function meshReader(g,bytes,shared) {
  const attribute=shared??await meshAccessors(g,bytes);
  return (p,uvSets,vertices,count,triangles,lod=false,emit)=>{
    const counts={degenerateTriangles:0,collapsedUvTriangles:0,unmeasuredPrimitives:0},first={};
    counts.mixedTangentTriangles=0;
    if(!lod) Object.assign(counts,{invalidNormals:0,invalidTangents:0,missingTangentFrames:0});
    if(p.extensions?.KHR_draco_mesh_compression) return {...counts,unmeasuredPrimitives:1};
    const attrs=p.attributes,position=attribute(attrs.POSITION,'VEC3',vertices);
    const index=p.indices===undefined ? i=>i : attribute(p.indices,'SCALAR',count);
    const uv=[...uvSets].map(name=>[name,attribute(attrs[name],'VEC2',vertices)]);
    const tangent=!emit && attrs.TANGENT!==undefined ? attribute(attrs.TANGENT,'VEC4',vertices) : null;
    const normal=!lod && attrs.NORMAL!==undefined ? attribute(attrs.NORMAL,'VEC3',vertices) : null;
    if(!lod) {
      const material=g.materials?.[p.material];
      const mapped=material?.normalTexture || material?.extensions?.KHR_materials_clearcoat?.clearcoatNormalTexture;
      if(mapped && (!normal || !tangent)) counts.missingTangentFrames=1;
    }
    if(normal) {
      for(let i=0;i<vertices;i++) {
        const len2=normal(i,0)**2+normal(i,1)**2+normal(i,2)**2;
        if(Math.abs(len2-1)>.05) {
          counts.invalidNormals++;
          first.invalidNormal??=i;
        }
      }
    }
    if(tangent && !lod) {
      for(let i=0;i<vertices;i++) {
        const x=tangent(i,0),y=tangent(i,1),z=tangent(i,2),w=tangent(i,3);
        const length2=x*x+y*y+z*z;
        const dot=normal ? normal(i,0)*x+normal(i,1)*y+normal(i,2)*z : null;
        if(Math.abs(length2-1)>.05 || Math.abs(w)!==1 || (normal && Math.abs(dot)>.05)) {
          counts.invalidTangents++;
          first.invalidTangent??={vertex:i,length2,dot,handedness:w};
        }
      }
    }
    const at=i=>{
      const vertex=index(i,0);
      if(vertex>=vertices) throw Error('Index '+i+' references missing vertex '+vertex);
      return vertex;
    };
    for(let t=0;t<triangles;t++) {
      const i=p.mode===5||p.mode===6?t:3*t;
      const a=at(p.mode===6?0:i),b=at(i+1),c=at(i+2);
      const x=position(a,0),y=position(a,1),z=position(a,2);
      const u=position(b,0)-x,v=position(b,1)-y,w=position(b,2)-z;
      const r=position(c,0)-x,s=position(c,1)-y,q=position(c,2)-z;
      if(v*q===w*s && w*r===u*q && u*s===v*r) {
        counts.degenerateTriangles++;
        first.degenerateTriangle??=t;
        continue;
      }
      if(tangent) {
        const wa=tangent(a,3),wb=tangent(b,3),wc=tangent(c,3);
        if((wa===-1 || wb===-1 || wc===-1) && (wa===1 || wb===1 || wc===1)) {
          counts.mixedTangentTriangles++;
          first.mixedTangent??={triangle:t,vertices:[a,b,c],handedness:[wa,wb,wc]};
        }
      }
      if(emit) {
        if(p.mode===5 && t%2) emit(b,a,c,position);
        else emit(a,b,c,position);
      }
      for(const [name,get] of uv) {
        const x=get(a,0),y=get(a,1);
        if((get(b,0)-x)*(get(c,1)-y)===(get(b,1)-y)*(get(c,0)-x)) {
          counts.collapsedUvTriangles++;
          first.collapsedUv??={triangle:t,attribute:name};
          break;
        }
      }
    }
    return {...counts,first};
  };
}
