// Inspect the bytes that will ship. The packer resolves roots, aliases,
// external buffers, retargeting and import settings before we count anything.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fitRig } from './rig.mjs';
import { bakeCollision } from './collision.mjs';
import { meshReader, meshLimits, emptyMeshCounts } from './mesh-audit.mjs';
import { materialSlots, textureAudit, textureLimits } from './texture-audit.mjs';
import { check, read, root, sdk, workspace } from './playtest.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = ['packBytes','assetBytes','triangles','vertices','materials','duplicateBytes','missingNotices','missingLods',...textureLimits,...meshLimits];

async function geometry(bytes, path, errors, audit, select) {
  check(bytes.length >= 20 && bytes.toString('ascii',0,4)==='glTF' && bytes.readUInt32LE(4)===2 &&
    bytes.readUInt32LE(8)===bytes.length && bytes.toString('ascii',16,20)==='JSON', 'Invalid packed GLB '+path);
  const g = JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  audit.model(path,g,bytes);
  const measure=await meshReader(g,bytes);
  select?.(g,measure);
  const positions = new Set();
  const result = {...emptyMeshCounts(),triangles:0,vertices:0,primitives:[],materials:g.materials?.length??0,
    skins:g.skins?.length??0,animations:g.animations?.length??0,missingLods:0};
  for (const [mesh,m] of (g.meshes??[]).entries()) for (const [primitive,p] of m.primitives.entries()) {
    const fail = (code, detail) => errors.push({path,mesh,primitive,code,detail});
    const attrs = p.attributes;
    const count = i => g.accessors?.[i]?.count;
    const n = count(attrs.POSITION);
    if (!Number.isSafeInteger(n) || n<=0) { fail('POSITION','Missing positions'); continue; }
    if (!positions.has(attrs.POSITION)) result.vertices += n;
    positions.add(attrs.POSITION);
    for (const [name,index] of Object.entries(attrs))
      if (count(index)!==n) fail('ATTRIBUTE_COUNT',name);
    const material = g.materials?.[p.material];
    if (p.material!==undefined && !material) fail('MATERIAL',p.material);
    const uvSets=new Set();
    for (const slots of materialSlots(material)) {
      for (const [name,slot] of Object.entries(slots??{})) {
        if (!name.endsWith('Texture')) continue;
        const uv = 'TEXCOORD_'+(slot.extensions?.KHR_texture_transform?.texCoord??slot.texCoord??0);
        if (!Object.hasOwn(attrs,uv)) fail('MISSING_UV',{slot:name,attribute:uv});
        else uvSets.add(uv);
        const tex = g.textures?.[slot.index];
        const source = tex?.extensions?.KHR_texture_basisu?.source ?? tex?.extensions?.EXT_texture_webp?.source ?? tex?.source;
        if (!g.images?.[source]) fail('MISSING_IMAGE',name);
      }
    }
    const mode = p.mode??4, indices = p.indices===undefined?n:count(p.indices);
    if (!Number.isSafeInteger(indices) || indices<1 || (mode===4 && indices%3)) {
      fail('INDEX_COUNT',p.indices); continue;
    }
    const triangles = mode===4?indices/3:mode===5||mode===6?Math.max(0,indices-2):0;
    const lods = [];
    let previous = triangles;
    for (const lod of p.extras?.cw_lods??[]) {
      const size = count(lod.indices)/3;
      const level={triangles:size,error:lod.error};
      if (!Number.isInteger(size) || size<1 || size>=previous) fail('INVALID_LOD',lod.indices);
      else {
        try {
          level.quality=measure({...p,mode:4,indices:lod.indices},uvSets,n,size*3,size,true);
          result.mixedLodTangentTriangles+=level.quality.mixedTangentTriangles;
          result.degenerateLodTriangles+=level.quality.degenerateTriangles;
          result.collapsedLodUvTriangles+=level.quality.collapsedUvTriangles;
          result.unmeasuredPrimitives+=level.quality.unmeasuredPrimitives;
        } catch (error) {
          fail('LOD_DATA',{level:lods.length+1,message:error.message});
          result.unmeasuredPrimitives++;
        }
      }
      lods.push(level);
      previous = size;
    }
    if (mode===4 && triangles>=1000 && !lods.length) result.missingLods++;
    result.triangles += triangles;
    let quality;
    if (triangles) {
      try {
        quality=measure(p,uvSets,n,indices,triangles);
        for(const key of meshLimits) result[key]+=quality[key]??0;
      } catch (error) {
        fail('MESH_DATA',error.message);
        result.unmeasuredPrimitives++;
      }
    }
    result.primitives.push({mesh,primitive,mode,triangles,lods,quality});
  }
  return result;
}

export async function assets(manifest, dir, limitsFile, nativeBuild=join(root,'build/native'),{collision:collisionModel,lod=0,ragdoll,parts=32}={}) {
  const limits = limitsFile===undefined ? {} : read(limitsFile);
  check(limits && typeof limits==='object' && !Array.isArray(limits),'Expected a limits object');
  for (const [key,value] of Object.entries(limits))
    check(keys.includes(key) && Number.isSafeInteger(value) && value>=0,'Invalid asset limit '+key);
  const tool = join(sdk?root:nativeBuild,(sdk?'bin/cwpack':'tools/cwpack/cwpack')+(process.platform==='win32'?'.exe':''));
  check(existsSync(tool),'Build cwpack with ninja -C build/native cwpack','MISSING_TOOL');
  const pak = join(dir,'game.cwpak');
  const run = spawnSync(tool,['--manifest',resolve(manifest),'--engine-root',root,'--out',dir,
    '--pak',pak,'--stats',join(dir,'imports.json'),'--cache',join(workspace,'out/asset-cache'),'-q'],
    {encoding:'utf8',maxBuffer:8*1024*1024});
  writeFileSync(join(dir,'pack.log'),(run.stdout??'')+(run.stderr??''));
  check(run.status===0,run.error?.message||run.stderr.trim().slice(-2048)||'cwpack failed','PACK_FAILED');
  const files = read(join(dir,'manifest.json')).files;
  const audit=textureAudit();
  let bake;
  const inventory = [], seen = new Map(), errors = [];
  const totals = {...emptyMeshCounts(),packBytes:statSync(pak).size,assetBytes:0,triangles:0,vertices:0,materials:0,duplicateBytes:0,missingNotices:0,missingLods:0};
  for (const path of files) {
    const bytes = readFileSync(join(dir,'assets',path));
    const sha256 = digest(bytes), item = {path,bytes:bytes.length,sha256};
    totals.assetBytes += bytes.length;
    if (seen.has(sha256)) {
      item.duplicateOf = seen.get(sha256);
      totals.duplicateBytes += bytes.length;
    } else seen.set(sha256,path);
    if (/\.gl(tf|b)$/i.test(path)) {
      item.geometry = await geometry(bytes,path,errors,audit,path===collisionModel ? (g,measure)=>{
        bake=()=>bakeCollision(g,measure,path,lod,dir);
      } : undefined);
      for (const key of ['vertices','triangles','materials','missingLods',...meshLimits]) totals[key] += item.geometry[key];
      const stem = path.replace(/\.[^.]+$/,'');
      item.notice = files.find(file=>[stem+'.LICENSE.md',stem+'.LICENSE.txt'].includes(file)
        && readFileSync(join(dir,'assets',file),'utf8').trim())??null;
      if (!item.notice) totals.missingNotices++;
    }
    if (/\.(png|jpe?g|ktx2|gif|webp|avif|tga|hdr|exr)$/i.test(path)) audit.add(path,bytes);
    inventory.push(item);
  }
  const textures=audit.report(totals);
  const violations = Object.entries(limits).filter(([k,v])=>totals[k]>v)
    .map(([field,limit])=>({field,limit,actual:totals[field]}));
  const summary = {totals,errors,violations,files:files.length};
  if(collisionModel!==undefined && !errors.length && !violations.length) {
    check(bake,'Expected a packed model path','COLLISION_INVALID');
    summary.collision=bake();
  }
  if(ragdoll!==undefined && !errors.length && !violations.length) {
    check(inventory.some(i=>i.path===ragdoll && i.geometry),'Expected a packed model path','RIG_INVALID');
    summary.ragdoll=fitRig(dir,nativeBuild,ragdoll,parts);
  }
  writeFileSync(join(dir,'assets.json'),JSON.stringify({version:1,...summary,limits,inventory,textures},null,2)+'\n');
  return summary;
}
