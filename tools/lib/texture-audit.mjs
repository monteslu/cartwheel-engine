// Inspect packed bytes. Import can turn a file named .png into a KTX2.
// RGBA8 is a comparable footprint, independent of the runtime transcode.
import { posix } from 'node:path';

const ktx2=Buffer.from('ab4b5458203230bb0d0a1a0a','hex');
const png=Buffer.from('89504e470d0a1a0a','hex');
export function dimensions(b) {
  if (b.length>=80 && b.subarray(0,12).equals(ktx2)) {
    const u=i=>b.readUInt32LE(i);
    const width=u(20), height=u(24)||1, depth=u(28)||1, layers=u(32)||1, faces=u(36);
    const levels=u(40)||1, dfd=u(48);
    if (![1,6].includes(faces) || levels>32 || b.length<80+24*levels ||
        dfd<80 || u(52)<16 || dfd+u(52)>b.length) return;
    const transfer=({1:'linear',2:'srgb'})[b[dfd+14]];
    const basis=({163:'etc1s',166:'uastc'})[b[dfd+12]];
    return {format:'ktx2',width,height,depth,layers,faces,levels,transfer,basis};
  }
  if (b.length>=24 && b.subarray(0,8).equals(png) && b.toString('ascii',12,16)==='IHDR')
    return {format:'png',width:b.readUInt32BE(16),height:b.readUInt32BE(20),levels:1};
  if (b[0]!==255 || b[1]!==216) return;
  // JPEG frame markers, including progressive scans. Skip EXIF and tables.
  for (let i=2;i+3<b.length;) {
    if (b[i++]!==255) return;
    while (b[i]===255) i++;
    const marker=b[i++];
    if (i+2>b.length || marker===218 || marker===217) return;
    const size=b.readUInt16BE(i);
    if (size<2 || i+size>b.length) return;
    if (marker>=192 && marker<=207 && ![196,200,204].includes(marker) && size>=8)
      return {format:'jpeg',width:b.readUInt16BE(i+5),height:b.readUInt16BE(i+3),levels:1};
    i+=size;
  }
}

// Model one upload per distinct packed image with the default mipmapped
// sampler. Match basis_glue.cpp, texture.c and three.c's WebGPU mip generator.
function webgpu(info) {
  const {width,height,format,levels}=info;
  const ktx=format==='ktx2';
  if(ktx && (!info.basis || info.depth!==1 || info.faces!==1 || info.layers!==1)) return;
  let rgbaBytes=0, blockBytes=0, count=0;
  for(let w=width,h=height;;w=Math.max(1,Math.floor(w/2)),h=Math.max(1,Math.floor(h/2))) {
    rgbaBytes+=w*h*4;
    // A BC7 level smaller than a block still occupies one whole block.
    if(count<Math.min(levels,16)) blockBytes+=Math.ceil(w/4)*Math.ceil(h/4)*16;
    count++;
    if(w===1 && h===1) break;
  }
  if(!Number.isSafeInteger(rgbaBytes) || levels>count) return;
  const fallback=[];
  if(ktx) {
    if(width%4 || height%4) fallback.push('unaligned');
    if(levels===1) fallback.push('singleLevel');
  }
  const compressed=ktx && !fallback.length;
  return {rgbaBytes,rgbaLevels:count,bc7Bytes:compressed?blockBytes:rgbaBytes,
    bc7Levels:compressed?Math.min(levels,16):count,bc7Format:compressed?'bc7':'rgba8',fallback};
}

export function materialSlots(material) {
  const coat=material?.extensions?.KHR_materials_clearcoat?.clearcoatNormalTexture;
  return [material,material?.pbrMetallicRoughness,coat?{clearcoatNormalTexture:coat}:undefined];
}
export const textureLimits=['webgpuRgbaBytes','webgpuBc7Bytes','bc7Fallbacks','unmeasuredUploads','textureEdge','textureRgbaBytes','unknownTextures','textureTransferConflicts','normalChannelConflicts',
  'extraTextureViews','extraTextureRgbaBytes','unsupportedUvSets','unsupportedTextureSlots','collapsedTextureTransforms'];
export function textureAudit() {
  const images=new Map(), references=[];
  function add(path,bytes) {
    if (images.has(path)) return;
    const info=dimensions(bytes);
    const item={path,bytes:bytes.length,uses:[]};
    images.set(path,item);
    if (!info || !info.width || !info.height) return;
    const {width,height,depth=1,faces=1,layers=1,levels}=info;
    const size=(n,i)=>Math.max(1,Math.floor(n/2**i));
    let rgbaBytes=0;
    for(let i=0;i<levels;i++)
      rgbaBytes+=4*size(width,i)*size(height,i)*size(depth,i)*faces*layers;
    if(Number.isSafeInteger(rgbaBytes)) Object.assign(item,info,{rgbaBytes});
  }
  function model(path,g,bytes) {
    const bin=28+bytes.readUInt32LE(12);
    const ids=(g.images??[]).map((im,index)=>{
      const id=path+'#image:'+index;
      if (typeof im.uri==='string') {
        if (im.uri.startsWith('data:')) {
          const at=im.uri.indexOf(',');
          add(id,at>=0 && im.uri.slice(0,at).endsWith(';base64')?Buffer.from(im.uri.slice(at+1),'base64'):Buffer.alloc(0));
          return id;
        }
        let uri=im.uri;
        try {uri=decodeURIComponent(uri);} catch {}
        return posix.join(posix.dirname(path),uri);
      }
      const view=g.bufferViews?.[im.bufferView];
      const start=bin+(view?.byteOffset??0), end=start+view?.byteLength;
      add(id,view?.buffer===0 && start>=bin && end<=bytes.length ? bytes.subarray(start,end) : Buffer.alloc(0));
      return id;
    });
    // Collect references independently of file iteration order. A single
    // external image can be shared by models in different directories.
    for (const [material,m] of (g.materials??[]).entries()) {
      const groups=materialSlots(m).map(group=>[null,group]);
      for(const [extension,group] of Object.entries(m.extensions??{}))
        if(extension.startsWith('KHR_materials_')) groups.push([extension,group]);
      for (const [extension,group] of groups) {
        for (const [slot,ref] of Object.entries(group??{})) {
          if (!slot.endsWith('Texture') ||
              (extension==='KHR_materials_clearcoat' && slot==='clearcoatNormalTexture')) continue;
          const tex=g.textures?.[ref?.index];
          const source=tex?.extensions?.KHR_texture_basisu?.source ?? tex?.extensions?.EXT_texture_webp?.source ?? tex?.source;
          if (!ids[source]) continue;
          const transfer=['baseColorTexture','emissiveTexture'].includes(slot)?'srgb':'linear';
          const x=ref.extensions?.KHR_texture_transform??{};
          const use={model:path,material,slot,texture:ref.index,texCoord:x.texCoord??ref.texCoord??0,
            offset:x.offset??[0,0],scale:x.scale??[1,1],rotation:x.rotation??0};
          if(extension) Object.assign(use,{extension,ignored:true});
          else use.transfer=transfer;
          references.push({id:ids[source],use});
        }
      }
    }
  }
  function report(totals) {
    for(const {id,use} of references) {
      if (!images.has(id)) images.set(id,{path:id,uses:[]});
      images.get(id).uses.push(use);
    }
    for (const k of textureLimits) totals[k]=0;
    const textures=Array.from(images.values());
    for(const item of textures) {
      if (!item.format) totals.unknownTextures++;
      else {
        totals.textureEdge=Math.max(totals.textureEdge,item.width,item.height,item.depth??1);
        totals.textureRgbaBytes+=item.rgbaBytes;
      }
      item.webgpu=item.format?webgpu(item):undefined;
      if(!item.webgpu) totals.unmeasuredUploads++;
      else {
        totals.webgpuRgbaBytes+=item.webgpu.rgbaBytes;
        totals.webgpuBc7Bytes+=item.webgpu.bc7Bytes;
        if(item.webgpu.fallback.length) totals.bc7Fallbacks++;
      }
      const transfers=new Set(), views=new Map();
      item.collapsedTextureTransforms=item.unsupportedTextureSlots=item.unsupportedUvSets=item.extraTextureViews=0;
      for(const u of item.uses) {
        if(u.ignored) { item.unsupportedTextureSlots++; continue; }
        transfers.add(u.transfer);
        if(u.texCoord!==0 && u.texCoord!==1) item.unsupportedUvSets++;
        // Offset and rotation cannot restore an axis lost to zero scale.
        // Test each slot, since two views of one image can differ.
        const axes=['u','v'].filter((_,i)=>Math.fround(u.scale[i])===0);
        if(axes.length) {
          u.collapsedAxes=axes;
          item.collapsedTextureTransforms++;
        }
        const key=JSON.stringify([u.model,u.texture]);
        if(!views.has(key)) views.set(key,new Set());
        // Match the loader's float32 transform and channel fallback.
        views.get(key).add(JSON.stringify([u.texCoord===1,...u.offset.map(Math.fround),
          ...u.scale.map(Math.fround),Math.fround(u.rotation)]));
      }
      for(const set of views.values()) item.extraTextureViews+=set.size-1;
      item.extraTextureRgbaBytes=item.extraTextureViews*(item.rgbaBytes??0);
      for(const k of ['unsupportedTextureSlots','unsupportedUvSets','collapsedTextureTransforms','extraTextureViews','extraTextureRgbaBytes'])
        totals[k]+=item[k];
      // Normal XYZ consumes RGB. Occlusion and metallic-roughness can
      // share an ORM image with each other, but overlap a normal map.
      const slots=new Set(item.uses.filter(u=>!u.ignored).map(u=>u.slot));
      if (slots.has('normalTexture') || slots.has('clearcoatNormalTexture')) {
        const overlaps=[];
        if (slots.has('occlusionTexture')) overlaps.push('r');
        if (slots.has('metallicRoughnessTexture')) overlaps.push('g','b');
        if (overlaps.length) {
          item.normalChannelOverlap=overlaps;
          totals.normalChannelConflicts++;
        }
      }
      if (item.transfer) transfers.add(item.transfer);
      if(transfers.size>1) {
        item.transferConflict=true;
        totals.textureTransferConflicts++;
      }
    }
    if (![totals.textureRgbaBytes,totals.extraTextureRgbaBytes,totals.webgpuRgbaBytes,totals.webgpuBc7Bytes].every(Number.isSafeInteger)) throw Error('Texture footprint exceeds integer precision');
    return textures.sort((a,b)=>(b.rgbaBytes??0)-(a.rgbaBytes??0));
  }
  return {add,model,report};
}
