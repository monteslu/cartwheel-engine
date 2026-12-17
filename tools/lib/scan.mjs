// Triangulated PLY reconstruction -> static GLB. Keep positions in double
// precision until the scan origin has been removed (survey coordinates).
import {readFileSync,statSync,writeFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {dimensions} from './texture-audit.mjs';
import {check} from './playtest.mjs';

export const scanSpec={usage:'MODEL.ply [--up y|z] [--scale METERS_PER_UNIT] [--texture IMAGE] [--out DIR]',
  formats:['ascii','binary_little_endian','binary_big_endian'],maxVertices:4000000,maxTriangles:8000000};
function valid(ok,message,details) { check(ok,message,'INVALID_SCAN',details); }
const types=new Map();
for(const [names,method,width] of [
  ['char int8','Int8',1],['uchar uint8','UInt8',1],['short int16','Int16',2],
  ['ushort uint16','UInt16',2],['int int32','Int32',4],['uint uint32','UInt32',4],
  ['float float32','Float',4],['double float64','Double',8]
]) for(const name of names.split(' ')) {
  const signed=method.startsWith('Int'),integer=method.includes('Int');
  const end=2**(width*8-Number(signed));
  types.set(name,{method,width,integer,min:signed?-end:0,max:end-1});
}

function parse(bytes) {
  const elements=[];
  let offset=0,format,textureHint=false;
  function line(limit) {
    const end=bytes.indexOf(10,offset);
    const next=end===-1?bytes.length:end;
    valid(next>offset && next-offset<=limit,'Missing or oversized PLY line',{offset});
    const result=bytes.toString('utf8',offset,next).trim().split(/\s+/);
    offset=next+Number(end!==-1);
    return result;
  }
  valid(line(16).join(' ')==='ply','Expected a PLY file');
  for(;;) {
    valid(offset<65536,'PLY header exceeds 64 KiB');
    const [key,...args]=line(8192);
    if(key==='end_header') { valid(!args.length,'Unexpected end_header fields'); break; }
    if(key==='comment'||key==='obj_info') {
      if(args[0]?.toLowerCase()==='texturefile') textureHint=true;
      continue;
    }
    if(key==='format') {
      valid(args.length===2 && !format && scanSpec.formats.includes(args[0]) && args[1]==='1.0','Expected PLY 1.0');
      format=args[0];
    } else if(key==='element') {
      const [name,n]=args;
      valid(args.length===2 && name===(elements.length===0?'vertex':elements.length===1?'face':'') &&
        /^\d+$/.test(n) && +n>0 && +n<=(name==='vertex'?scanSpec.maxVertices:scanSpec.maxTriangles),
        'Expected bounded vertex and triangle face elements in that order',{name,count:n});
      elements.push({count:+n,props:[]});
    } else {
      const props=elements.at(-1)?.props, list=args[0]==='list';
      const name=args.at(-1),type=types.get(args.at(-2)),size=list?types.get(args[1]):null;
      valid(key==='property' && props && props.length<64 && !props.some(p=>p.name===name) &&
        args.length===(list?4:2) && type && (!list || (elements.length===2 && size?.integer)),
        'Invalid or unsupported PLY property',{name});
      props.push({name,type,size});
    }
  }
  valid(format && elements.length===2,'Reconstruct a triangulated surface before importing a point cloud');
  const ascii=format==='ascii',order=format==='binary_big_endian'?'BE':'LE';
  const [vertices,faces]=elements;
  const names=vertices.props.map(p=>p.name);
  const indices=faces.props.find(p=>['vertex_indices','vertex_index'].includes(p.name));
  valid(indices?.size && indices.type.integer,'Missing triangle index list');
  const uvList=faces.props.find(p=>p.name==='texcoord');
  valid(!uvList || uvList.size,'Expected a list of face texture coordinates');
  const xyz=['x','y','z'],rgb=['red','green','blue'];
  valid(xyz.every(n=>names.includes(n)),'Missing vertex position');
  const colors=rgb.some(n=>names.includes(n));
  valid(!colors || rgb.every(n=>vertices.props.some(p=>p.name===n && p.type.method==='UInt8')),
    'Expected red, green and blue as unsigned bytes');
  const uv=[['texture_u','texture_v'],['u','v'],['s','t']].find(pair=>pair.every(n=>names.includes(n)));
  const minimum=elements.reduce((n,e)=>n+e.count*e.props.reduce((s,p)=>s+(ascii?1:(p.size??p.type).width),0),0);
  valid(minimum<=bytes.length-offset,'Truncated PLY payload');
  let fields,cursor;
  function number(type) {
    let n;
    if(ascii) {
      const token=fields[cursor++];
      valid(token && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token),'Invalid PLY number',{offset});
      n=Number(token);
    } else {
      valid(offset+type.width<=bytes.length,'Truncated PLY record',{offset});
      n=bytes['read'+type.method+(type.width===1?'':order)](offset);
      offset+=type.width;
    }
    valid(Number.isFinite(n) && (!type.integer || (Number.isInteger(n) && n>=type.min && n<=type.max)),
      'Out-of-range PLY number',{offset});
    return n;
  }
  const pos=new Float64Array(vertices.count*3),color=colors?new Uint8Array(vertices.count*3):null;
  const tex=uvList||uv?new Float32Array((uvList?faces.count*3:vertices.count)*2):null;
  const tri=new Uint32Array(faces.count*3);
  const row=Object.create(null);
  for(const element of elements) for(let i=0;i<element.count;i++) {
    if(ascii) { fields=line(16384); cursor=0; }
    for(const prop of element.props) {
      if(!prop.size) { row[prop.name]=number(prop.type); continue; }
      const count=number(prop.size);
      valid(prop===indices?count===3:prop===uvList && count===6,'Expected triangles and optional six-value texcoord lists',{face:i});
      for(let j=0;j<count;j++) {
        const n=number(prop.type);
        if(prop===indices) {
          valid(n>=0 && n<vertices.count,'Invalid vertex index',{face:i,index:n});
          tri[i*3+j]=n;
        } else tex[i*6+j]=n;
      }
    }
    if(ascii) valid(cursor===fields.length,'Extra PLY fields',{row:i});
    if(element===vertices) {
      for(let k=0;k<3;k++) {
        pos[i*3+k]=row[xyz[k]];
        if(color) color[i*3+k]=row[rgb[k]];
      }
      if(uv && !uvList) { tex[i*2]=row[uv[0]]; tex[i*2+1]=row[uv[1]]; }
    } else valid(!row.texnumber,'Multiple texture atlases require separate exports');
  }
  valid(offset===bytes.length || (ascii && !bytes.toString('utf8',offset).trim()),'Trailing PLY data');
  return {format,pos,tri,color,tex,corners:Boolean(uvList),textureHint};
}

function clean({pos,tri,tex,corners},up,scale) {
  const count=pos.length/3;
  const normals=new Float64Array(pos.length),used=new Uint8Array(count);
  let kept=0;
  for(let i=0;i<tri.length;i+=3) {
    const a=3*tri[i],b=3*tri[i+1],c=3*tri[i+2];
    const x=pos[b]-pos[a],y=pos[b+1]-pos[a+1],z=pos[b+2]-pos[a+2];
    const u=pos[c]-pos[a],v=pos[c+1]-pos[a+1],w=pos[c+2]-pos[a+2];
    const nx=y*w-z*v,ny=z*u-x*w,nz=x*v-y*u;
    if(nx===0 && ny===0 && nz===0) continue;
    for(let k=0;k<3;k++) {
      const id=tri[i+k];
      used[id]=1;
      normals[id*3]+=nx; normals[id*3+1]+=ny; normals[id*3+2]+=nz;
      tri[kept]=id;
      if(corners) {
        tex[kept*2]=tex[(i+k)*2];
        tex[kept*2+1]=tex[(i+k)*2+1];
      }
      kept++;
    }
  }
  valid(kept>0,'No nondegenerate triangles');
  const min=[Infinity,Infinity,Infinity],max=min.map(v=>-v);
  let referenced=0;
  for(let i=0;i<count;i++) if(used[i]) {
    referenced++;
    const length=Math.hypot(normals[3*i],normals[3*i+1],normals[3*i+2]);
    valid(length>0 && Number.isFinite(length),'Check triangle winding around this vertex',{vertex:i});
    for(let k=0;k<3;k++) {
      normals[i*3+k]/=length;
      min[k]=Math.min(min[k],pos[i*3+k]);
      max[k]=Math.max(max[k],pos[i*3+k]);
    }
  }
  const origin=min.map((v,k)=>k===(up==='z'?2:1)?v:v/2+max[k]/2);
  for(let i=0;i<count;i++) if(used[i]) {
    for(let k=0;k<3;k++) pos[3*i+k]=(pos[3*i+k]-origin[k])*scale;
    if(up==='z') for(const array of [pos,normals]) {
      const y=array[3*i+1];
      array[3*i+1]=array[3*i+2];
      array[3*i+2]=-y;
    }
  }
  // Split only UV seams. The normal is shared across the split.
  const first=new Int32Array(count).fill(-1);
  const capacity=corners?Math.min(kept,scanSpec.maxVertices):referenced;
  const next=corners?new Int32Array(capacity):null;
  const source=new Uint32Array(capacity);
  const uv=tex?new Float32Array(capacity*2):null;
  let vertices=0;
  for(let i=0;i<kept;i++) {
    const id=tri[i],j=2*(corners?i:id);
    let index=first[id];
    if(corners) {
      let steps=0;
      while(index!==-1 && (uv[2*index]!==tex[j] || uv[2*index+1]!==Math.fround(1-tex[j+1]))) {
        valid(++steps<=256,'Too many texture seams at a single vertex',{vertex:id});
        index=next[index];
      }
    }
    if(index===-1) {
      valid(vertices<capacity,'Vertex limit exceeded after splitting UV seams');
      index=vertices++;
      if(corners) next[index]=first[id];
      first[id]=index;
      source[index]=id;
      if(uv) {
        uv[index*2]=tex[j]; uv[index*2+1]=1-tex[j+1];
        valid(Number.isFinite(uv[index*2]) && Number.isFinite(uv[index*2+1]),'Invalid UV range');
      }
    }
    tri[i]=index;
  }
  return {origin,normals,source:source.subarray(0,vertices),uv:uv?.subarray(0,vertices*2),
    indices:tri.subarray(0,kept),unused:count-referenced,seamSplits:vertices-referenced};
}

function model({pos,color},{source,normals,indices,uv},texture) {
  const n=source.length;
  const positions=new Float32Array(n*3),normal=new Float32Array(n*3);
  const linear=color && !texture?new Float32Array(n*3):null;
  const min=[Infinity,Infinity,Infinity],max=min.map(v=>-v);
  for(let i=0;i<n;i++) for(let k=0;k<3;k++) {
    const input=source[i]*3+k,out=i*3+k;
    positions[out]=pos[input];
    normal[out]=normals[input];
    valid(Number.isFinite(positions[out]),'Position outside glTF float range');
    min[k]=Math.min(min[k],positions[out]);
    max[k]=Math.max(max[k],positions[out]);
    if(linear) {
      const s=color[input]/255;
      linear[out]=s<=.04045?s/12.92:((s+.055)/1.055)**2.4;
    }
  }
  // Reject faces that only collapsed during conversion to float positions.
  for(let i=0;i<indices.length;i+=3) {
    const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2];
    const x=positions[b]-positions[a],y=positions[b+1]-positions[a+1],z=positions[b+2]-positions[a+2];
    const u=positions[c]-positions[a],v=positions[c+1]-positions[a+1],w=positions[c+2]-positions[a+2];
    valid(y*w!==z*v || z*u!==x*w || x*v!==y*u,'Float precision collapsed a face. Split the scan into smaller regions.',{triangle:i/3});
  }
  const bufferViews=[],accessors=[],parts=[];
  let length=0;
  function view(data) {
    const bytes=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
    const id=bufferViews.push({buffer:0,byteOffset:length,byteLength:bytes.length})-1;
    parts.push(bytes,Buffer.alloc((4-bytes.length%4)%4));
    length+=bytes.length+parts.at(-1).length;
    return id;
  }
  function attribute(data,type,count=n,componentType=5126) {
    return accessors.push({bufferView:view(data),componentType,count,type})-1;
  }
  const attributes={POSITION:attribute(positions,'VEC3'),NORMAL:attribute(normal,'VEC3')};
  Object.assign(accessors[0],{min,max});
  if(uv) attributes.TEXCOORD_0=attribute(uv,'VEC2');
  if(linear && !texture) attributes.COLOR_0=attribute(linear,'VEC3');
  const primitive={attributes,indices:attribute(indices,'SCALAR',indices.length,5125),material:0};
  const pbr={metallicFactor:0,roughnessFactor:1};
  const gltf={asset:{version:'2.0',generator:'Cartwheel Engine'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[primitive]}],materials:[{pbrMetallicRoughness:pbr}],accessors,bufferViews};
  if(texture) {
    gltf.images=[{bufferView:view(texture.data),mimeType:texture.mime}];
    gltf.textures=[{source:0}];
    pbr.baseColorTexture={index:0};
  }
  gltf.buffers=[{byteLength:length}];
  const json=Buffer.from(JSON.stringify(gltf));
  const padding=Buffer.alloc((4-json.length%4)%4,32);
  const header=Buffer.alloc(20),bin=Buffer.alloc(8),size=json.length+padding.length;
  header.write('glTF'); header.writeUInt32LE(2,4); header.writeUInt32LE(28+size+length,8);
  header.writeUInt32LE(size,12); header.write('JSON',16);
  bin.writeUInt32LE(length); bin.write('BIN',4);
  return {bytes:Buffer.concat([header,json,padding,bin,...parts]),min,max};
}

function load(file,limit) {
  const stat=statSync(file);
  valid(stat.isFile() && stat.size>0 && stat.size<=limit,'Expected a nonempty file within the import limit',{file,limit});
  return readFileSync(file);
}
const hash=data=>createHash('sha256').update(data).digest('hex');
export function scan(file,dir,{up='y',scale='1',texture}={}) {
  const bytes=load(file,512*1024*1024),mesh=parse(bytes);
  valid(!mesh.textureHint || texture,'Pass --texture explicitly for a PLY with TextureFile metadata');
  let image;
  if(texture) {
    valid(mesh.tex,'The texture requires vertex or face UVs');
    const data=load(texture,128*1024*1024);
    const info=dimensions(data);
    valid(['png','jpeg'].includes(info?.format) && info.width && info.height,'Expected a PNG or JPEG atlas');
    image={data,mime:'image/'+info.format,width:info.width,height:info.height};
  }
  const geometry=clean(mesh,up,Number(scale));
  const {bytes:glb,min,max}=model(mesh,geometry,image);
  const result={file:basename(file),sha256:hash(bytes),format:mesh.format,up,scale:Number(scale),
    origin:geometry.origin,min,max,vertices:geometry.source.length,triangles:geometry.indices.length/3,
    removedTriangles:(mesh.tri.length-geometry.indices.length)/3,unusedVertices:geometry.unused,
    seamSplits:geometry.seamSplits,appearance:image?'texture':mesh.color?'vertex':'plain',
    ...(image?{texture:{file:basename(texture),sha256:hash(image.data),width:image.width,height:image.height}}:{}),
    model:'scan.glb',modelSha256:hash(glb),roots:'roots.txt'};
  writeFileSync(join(dir,result.model),glb);
  writeFileSync(join(dir,result.roots),'set mesh.optimize true\nset mesh.compress true\nset mesh.lods 0.5 0.2\nscan.glb\n');
  writeFileSync(join(dir,'scan.json'),JSON.stringify(result,null,2)+'\n');
  return result;
}
