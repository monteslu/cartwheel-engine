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
    return {format:'ktx2',width,height,depth,layers,faces,levels,transfer};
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

export function materialSlots(material) {
  const coat=material?.extensions?.KHR_materials_clearcoat?.clearcoatNormalTexture;
  return [material,material?.pbrMetallicRoughness,coat?{clearcoatNormalTexture:coat}:undefined];
}
export const textureLimits=['textureEdge','textureRgbaBytes','unknownTextures','textureTransferConflicts'];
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
      for (const group of materialSlots(m)) {
        for (const [slot,ref] of Object.entries(group??{})) {
          if (!slot.endsWith('Texture')) continue;
          const tex=g.textures?.[ref?.index];
          const source=tex?.extensions?.KHR_texture_basisu?.source ?? tex?.extensions?.EXT_texture_webp?.source ?? tex?.source;
          if (!ids[source]) continue;
          const transfer=['baseColorTexture','emissiveTexture'].includes(slot)?'srgb':'linear';
          references.push({id:ids[source],use:{model:path,material,slot,transfer}});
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
      const transfers=new Set(item.uses.map(u=>u.transfer));
      if (item.transfer) transfers.add(item.transfer);
      if(transfers.size>1) {
        item.transferConflict=true;
        totals.textureTransferConflicts++;
      }
    }
    if (!Number.isSafeInteger(totals.textureRgbaBytes)) throw Error('Texture footprint exceeds integer precision');
    return textures.sort((a,b)=>(b.rgbaBytes??0)-(a.rgbaBytes??0));
  }
  return {add,model,report};
}
