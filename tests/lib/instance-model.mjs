// Equivalent ordinary and EXT_mesh_gpu_instancing hierarchies, with a
// transformed parent and one existing child that must remain independent.
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

export function instanceModel(dir,{ordinary=false,rotation=5122,modify}={}) {
  const b=readFileSync('deps/three.c/test/assets/BoxTextured.glb');
  const end=20+b.readUInt32LE(12);
  const g=JSON.parse(b.toString('utf8',20,end));
  const base=b.subarray(end+8);
  const placements=[
    {translation:[-2,0,0],rotation:[0,0,0,1],scale:[1,2,1]},
    {translation:[0,0.5,0],rotation:[0,0,1,0],scale:[1,1,0.5]},
    {translation:[2,-0.5,0.5],rotation:[0,-1,0,0],scale:[1,1,2]}
  ];
  const parent={name:'Stand',translation:[3,2,1],children:[1]};
  g.nodes=[parent,{mesh:0,translation:[0,2,0],scale:[0.5,0.5,0.5]}];
  g.buffers=[{uri:'box.bin',byteLength:base.length}];
  writeFileSync(join(dir,'box.bin'),base);
  const ext='EXT_mesh_gpu_instancing';
  if(ordinary) {
    for(const p of placements) {
      parent.children.push(g.nodes.length);
      g.nodes.push({mesh:0,...p});
    }
  } else {
    const count=placements.length,byteStride=40,bytes=Buffer.alloc(count*byteStride);
    for(const [i,p] of placements.entries()) {
      const start=i*byteStride;
      [...p.translation,...p.scale].forEach((x,j)=>bytes.writeFloatLE(x,start+j*4));
      p.rotation.forEach((x,j)=>{
        const offset=start+24;
        if(rotation===5120) bytes.writeInt8(x<0?-128:x*127,offset+j);
        else if(rotation===5122) bytes.writeInt16LE(x<0?-32768:x*32767,offset+j*2);
        else bytes.writeFloatLE(x,offset+j*4);
      });
    }
    const view=g.bufferViews.length;
    g.buffers.push({uri:'transforms.bin',byteLength:bytes.length});
    g.bufferViews.push({buffer:1,byteLength:bytes.length,byteStride});
    const attributes={};
    for(const [key,byteOffset] of [['TRANSLATION',0],['SCALE',12],['ROTATION',24]]) {
      const q=key==='ROTATION';
      attributes[key]=g.accessors.length;
      g.accessors.push({bufferView:view,byteOffset,count,componentType:q?rotation:5126,type:q?'VEC4':'VEC3',
        ...(q&&rotation!==5126?{normalized:true}:{})});
    }
    g.extensionsUsed=[ext];
    g.extensionsRequired=[ext];
    parent.mesh=0;
    parent.extensions={[ext]:{attributes}};
    modify?.(g,attributes,bytes);
    writeFileSync(join(dir,'transforms.bin'),bytes);
  }
  writeFileSync(join(dir,'instances.gltf'),JSON.stringify(g));
}
