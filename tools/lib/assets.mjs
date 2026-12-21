// Inspect the bytes that will ship. The packer resolves roots, aliases,
// external buffers, retargeting and import settings before we count anything.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { auditProvenance } from './provenance.mjs';
import { checkOrbit, compareOrbit, growthLimits, previewLimits, turntable } from './turntable.mjs';
import { fitRig } from './rig.mjs';
import { bakeCollision } from './collision.mjs';
import { animationAudit, animationLimits, emptyAnimationCounts } from './animation-audit.mjs';
import { skinAudit, skinLimits, emptySkinCounts } from './skin-audit.mjs';
import { sceneCost, sceneLimits, emptySceneCounts } from './scene-cost.mjs';
import { meshAccessors, meshReader, meshLimits, emptyMeshCounts } from './mesh-audit.mjs';
import { materialSlots, textureAudit, textureLimits } from './texture-audit.mjs';
import { check, read, root, sdk, workspace } from './playtest.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const materialLimits = ['maskedOutPrimitives','zeroOpacityPrimitives'];

// glTF texture and vertex alpha can only reduce the base factor. Match the
// float precision of the loader before comparing against the shader cutoff.
function alphaRisk(material,index) {
  const mode=material?.alphaMode;
  if(mode!=='MASK' && mode!=='BLEND') return;
  const alpha=Math.fround(material.pbrMetallicRoughness?.baseColorFactor?.[3]??1);
  const cutoff=mode==='MASK'?Math.fround(material.alphaCutoff??0.5):undefined;
  if(mode==='MASK'?alpha<cutoff:alpha===0)
    return {field:mode==='MASK'?'maskedOutPrimitives':'zeroOpacityPrimitives',material:index,mode,alpha,cutoff};
}

const keys = ['packBytes','assetBytes','triangles','vertices','materials','meshBytes','duplicateBytes','missingNotices','missingLods',...textureLimits,...animationLimits,...skinLimits,...meshLimits,...materialLimits,...sceneLimits];

// Logical payload of unique mesh accessors after decompression. Keep this
// independent of interleaved padding, host allocations and GPU conversions.
function meshPayload(g,path,errors) {
  const seen=new Set(), bytes={attributes:0,morphs:0,indices:0,lodIndices:0};
  function add(id,role) {
    if (seen.has(id)) return;
    seen.add(id);
    const a=g.accessors?.[id];
    const width={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4}[a?.componentType];
    const components={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16}[a?.type];
    const size=width*components*a?.count;
    if(!Number.isSafeInteger(id) || id<0 || !Number.isSafeInteger(a?.count) ||
       !Number.isSafeInteger(size) || size<=0 || !Number.isSafeInteger(bytes[role]+size)) {
      errors.push({path,code:'MESH_ACCESSOR',detail:{id,role}});
      return;
    }
    bytes[role]+=size;
  }
  for(const mesh of g.meshes??[]) for(const p of mesh.primitives??[]) {
    for(const id of Object.values(p.attributes??{})) add(id,'attributes');
    for(const target of p.targets??[]) for(const id of Object.values(target)) add(id,'morphs');
    if (p.indices!==undefined) add(p.indices,'indices');
    for(const lod of p.extras?.cw_lods??[]) add(lod.indices,'lodIndices');
  }
  return {meshPayload:bytes,meshBytes:Object.values(bytes).reduce((a,b)=>a+b,0)};
}

async function geometry(bytes, path, errors, audit, select) {
  check(bytes.length >= 20 && bytes.toString('ascii',0,4)==='glTF' && bytes.readUInt32LE(4)===2 &&
    bytes.readUInt32LE(8)===bytes.length && bytes.toString('ascii',16,20)==='JSON', 'Invalid packed GLB '+path);
  const g = JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  audit.model(path,g,bytes);
  const accessors=await meshAccessors(g,bytes);
  const measure=await meshReader(g,bytes,accessors);
  select?.(g,measure);
  const positions = new Set();
  const result = {...emptyMeshCounts(),maskedOutPrimitives:0,zeroOpacityPrimitives:0,...animationAudit(g,accessors,path,errors),...skinAudit(g,accessors,path,errors),...meshPayload(g,path,errors),triangles:0,vertices:0,primitives:[],materials:g.materials?.length??0,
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
    const alpha=alphaRisk(material,p.material);
    if(alpha) result[alpha.field]++;
    result.primitives.push({mesh,primitive,mode,triangles,lods,quality,alphaRisk:alpha});
  }
  return Object.assign(result,sceneCost(g,result.primitives,path,errors));
}

// Point to individual packed resources. Never apply lossy changes automatically.
function repairs(inventory,textures,errors,violations) {
  const advice=[];
  const help={
    animationBytes:'Inspect clips and try animation.translation_error, animation.scale_error or animation.rotation_error_degrees on linear tracks.',
    unsupportedChannels:'Bake pointer animation into game logic or supported node tracks.',
    invalidRotations:'Normalize rotation keys and keep cubic derivatives separate.',
    unusedSkinJoints:'Check game code for bone indices before enabling mesh.compact_skin to drop unweighted slots.',
    invalidSkinWeights:'Fix negative or empty weights in the source. Use mesh.reduce_skin to normalize positive totals.',
    discardedSkinWeights:'Use mesh.reduce_skin to keep the strongest four influences and check the animated pose.',
    duplicateSkinJoints:'Use mesh.reduce_skin to combine repeated joint indices on each vertex.',
    meshBytes:'Inspect meshPayload. Remove unused morphs or reduce the base mesh. Compression alone keeps the decoded size.',
    materials:'Check for index-based lookups before trying mesh.prune_unused or mesh.merge_materials on this model.',
    missingLods:'Set mesh.lods on the source and check the resulting triangle counts and screen errors.',
    sceneTriangles:'Inspect geometry.scene.meshes by placed triangle count. Simplify frequently placed meshes or remove extra nodes.',
    maskedOutPrimitives:'Check baseColorFactor alpha against alphaCutoff. Raise the factor or lower the cutoff if this surface should show.',
    zeroOpacityPrimitives:'Check whether a runtime fade sets opacity. Otherwise raise baseColorFactor alpha on the blended material.',
    scenePrimitives:'Inspect primitive counts per placement and merge compatible primitives before export.',
    unsupportedInstanceNodes:'Set mesh.expand_instances true to convert EXT_mesh_gpu_instancing transforms to ordinary mesh nodes, or create instances in game code.',
    triangles:'Simplify the source geometry. Extra LODs leave the base triangle count unchanged.',
    vertices:'Check seams and duplicate vertices. Try mesh.deduplicate with mesh.optimize on meshes with normals.',
    invalidTangents:'Repair zero or nonfinite tangents at source. For skew alone try mesh.orthogonalize_tangents.',
    missingTangentFrames:'Export normals and tangents for the UV set used by the normal map.',
    collapsedUvTriangles:'Re-unwrap the affected triangles in the source UV set.',
    collapsedLodUvTriangles:'Try a higher mesh.lod_uv_weight for UV0 and inspect the simplified triangles.',
    degenerateTriangles:'Remove zero-area faces before importing the model.',
    degenerateLodTriangles:'Use a less aggressive mesh.lods ratio and verify the simplified faces.',
    invalidNormals:'Recalculate normalized vertex normals on the source mesh.',
    mixedTangentTriangles:'Split mirrored UV seams and rebuild tangent handedness.',
    mixedLodTangentTriangles:'Check mirrored UV seams and reduce simplification near the seam.',
    unmeasuredPrimitives:'Inspect the primitive data and export supported dense triangle streams.',
    duplicateBytes:'Replace duplicate references with a shared asset path.',
    missingNotices:'Add the source license as a same-stem .LICENSE.txt or .LICENSE.md file to the pack.',
    webgpuRgbaBytes:'Reduce image dimensions to fit the full RGBA8 mip chain on adapters without BC7.',
    webgpuBc7Bytes:'Check webgpu.bc7Format and fallback reasons. Pack large maps as KTX2 with mips and dimensions divisible by four.',
    bc7Fallbacks:'Enable texture.mips for singleLevel and resize unaligned images to multiples of four before encoding.',
    unmeasuredUploads:'Check image headers and use 2D PNG, JPEG or ETC1S/UASTC KTX2 for a WebGPU estimate.',
    textureEdge:'Resize the largest image dimension and inspect it at gameplay distance.',
    textureRgbaBytes:'Review dimensions, layers and mip chains. File compression alone keeps this RGBA footprint.',
    extraTextureViews:'Reuse UV channels and transforms across slots or bake the mapping into mesh UVs.',
    extraTextureRgbaBytes:'Reduce the size of images used with multiple UV transforms or channels.',
    collapsedTextureTransforms:'Inspect uses[].collapsedAxes and restore nonzero KHR_texture_transform scale on the affected material slots.',
    unsupportedUvSets:'Move material bindings to TEXCOORD_0 or TEXCOORD_1, including transform overrides.',
    unsupportedTextureSlots:'Inspect ignored extension slots and bake their effects into supported maps where possible.',
    unknownTextures:'Check the image header and convert unsupported formats to PNG, JPEG or KTX2 for measurement.',
    normalChannelConflicts:'Check normalChannelOverlap and uses in assets.json. Separate tangent-space normals from occlusion and metallic-roughness maps unless the atlas regions are distinct.',
    textureTransferConflicts:'Inspect the listed material uses. Separate color and linear data maps and set texture.color on each.',
    packBytes:'Inspect the largest unpacked sources and compare pack compression settings.',
    assetBytes:'Check the largest files for unneeded data and review compression settings.'
  };
  const review={
    SCENE_DATA:'Check default scene roots, child links and mesh references. Give each node a single parent.',
    ANIMATION_DATA:'Check the target, key times, interpolation and output shape for the listed channel.',
    SKIN_DATA:'Check the listed skin palette, inverse bind matrices and paired JOINTS and WEIGHTS streams.',
    INPUT_CHANGED:'Review the source or import settings and regenerate the input digest after approval.',
    INPUT_MISSING:'Review the new dependency and add it to the input inventory.',
    INPUT_UNUSED:'Review the removed dependency before deleting its record.',
    PROVENANCE_CHANGED:'Review the changed bytes and associated sources before updating the packed digest.',
    PROVENANCE_MISSING:'Review the new path in provenance.template.json and supply its sources and licenses.',
    PROVENANCE_UNUSED:'Restore the missing asset or remove the stale record after review.',
    NOTICE_MISSING:'Pack a nonempty notice and reference its exact packed path.'
  };
  for(const {code,path} of errors) if(Object.hasOwn(review,code))
    advice.push({field:code,path,action:review[code]});
  for(const e of errors) if(e.code==='SKIN_PALETTE')
    advice.push({field:e.code,path:e.path,skin:e.skin,action:e.weighted>e.limit?
      'Split the skinned model into meshes with separate skins of at most '+e.limit+' weighted joints.':
      'Try mesh.compact_skin to remove unweighted slots. Split shared meshes if the combined palette still exceeds '+e.limit+'.'});
  for(const e of errors) if(e.code==='MISSING_UV') {
    const uv=e.detail.attribute;
    advice.push({field:e.code,path:e.path,mesh:e.mesh,primitive:e.primitive,
      action:uv==='TEXCOORD_0'?'Restore UV0 or enable mesh.generate_uvs and rebake the texture for the new layout.':
        'Restore '+uv+' or correct the texture coordinate selection for '+e.detail.slot+'.'});
  }
  for(const {field} of violations) {
    if(!help[field]) continue;
    const candidates=[];
    for(const item of textureLimits.includes(field)?textures:inventory) {
      let amount;
      switch(field) {
        case 'assetBytes': case 'packBytes': amount=item.bytes; break;
        case 'duplicateBytes': amount=item.duplicateOf?item.bytes:0; break;
        case 'missingNotices': amount=Number(Boolean(item.geometry && !item.notice)); break;
        case 'extraTextureViews': case 'extraTextureRgbaBytes':
        case 'collapsedTextureTransforms': case 'unsupportedUvSets': case 'unsupportedTextureSlots': amount=item[field]; break;
        case 'webgpuRgbaBytes': amount=item.webgpu?.rgbaBytes; break;
        case 'webgpuBc7Bytes': amount=item.webgpu?.bc7Bytes; break;
        case 'bc7Fallbacks': amount=Number(Boolean(item.webgpu?.fallback.length)); break;
        case 'unmeasuredUploads': amount=Number(!item.webgpu); break;
        case 'textureRgbaBytes': amount=item.rgbaBytes; break;
        case 'textureEdge': amount=item.format?Math.max(item.width,item.height,item.depth??1):0; break;
        case 'unknownTextures': amount=Number(!item.format); break;
        case 'normalChannelConflicts': amount=Number(Boolean(item.normalChannelOverlap)); break;
        case 'textureTransferConflicts': amount=Number(Boolean(item.transferConflict)); break;
        default: amount=item.geometry?.[field];
      }
      if(!(amount>0)) continue;
      const contributor={path:item.path,amount};
      if(materialLimits.includes(field)) {
        const {mesh,primitive,alphaRisk}=item.geometry.primitives.find(p=>p.alphaRisk?.field===field);
        contributor.first={mesh,primitive,...alphaRisk};
      }
      if(field==='bc7Fallbacks') contributor.reasons=item.webgpu.fallback;
      if(field==='sceneTriangles' || field==='scenePrimitives') {
        const top=item.geometry.scene.meshes.reduce((a,b)=>a[field]>=b[field]?a:b);
        contributor.largestMesh={mesh:top.mesh,firstNode:top.firstNode,placements:top.placements,amount:top[field]};
      }
      if(field==='unsupportedInstanceNodes') contributor.firstNode=item.geometry.scene.firstUnsupportedInstanceNode;
      candidates.push(contributor);
    }
    candidates.sort((a,b)=>b.amount-a.amount);
    if(candidates.length) advice.push({field,action:help[field],contributors:candidates.slice(0,5)});
  }
  return advice;
}

export async function assets(manifest, dir, limitsFile, nativeBuild=join(root,'build/native'),{provenance:records,preview,against,gpu="gl",collision:collisionModel,lod=0,ragdoll,parts=32,optimize=false}={}) {
  const limits = limitsFile===undefined ? {} : read(limitsFile);
  check(limits && typeof limits==='object' && !Array.isArray(limits),'Expected a limits object');
  for (const [key,value] of Object.entries(limits)) {
    const rendered=previewLimits.includes(key);
    check(!growthLimits.includes(key) || against,key+' requires --against DIR','USAGE');
    check(!rendered || preview!==undefined,key+' requires --turntable MODEL','USAGE');
    check((keys.includes(key) || rendered) && value>=0 &&
      ((key==='previewGpuMs' || key==='previewGpuMsGrowth')?Number.isFinite(value):Number.isSafeInteger(value)),'Invalid asset limit '+key);
  }
  const tool = join(sdk?root:nativeBuild,(sdk?'bin/cwpack':'tools/cwpack/cwpack')+(process.platform==='win32'?'.exe':''));
  check(existsSync(tool),'Build cwpack with ninja -C build/native cwpack','MISSING_TOOL');
  const pak = join(dir,'game.cwpak');
  function pack(dest,settings={}) {
    const args=Object.entries(settings).flatMap(([k,v])=>['--set',k+'='+v]);
    const run = spawnSync(tool,['--manifest',resolve(manifest),'--engine-root',root,'--out',dest,
      '--pak',join(dest,'game.cwpak'),'--stats',join(dest,'imports.json'),'--cache',join(workspace,'out/asset-cache'),'-q',...args],
      {encoding:'utf8',maxBuffer:8*1024*1024});
    writeFileSync(join(dest,'pack.log'),(run.stdout??'')+(run.stderr??''));
    check(run.status===0,run.error?.message||run.stderr.trim().slice(-2048)||'cwpack failed','PACK_FAILED');
  }
  let optimization;
  if(optimize) optimization=await (await import('./pack-optimization.mjs')).optimizePack(dir,pack,records!==undefined,limits);
  else pack(dir);
  const files = read(join(dir,'manifest.json')).files;
  const audit=textureAudit();
  let bake;
  const inventory = [], seen = new Map(), errors = [];
  const totals = {...emptySceneCounts(),...emptyMeshCounts(),maskedOutPrimitives:0,zeroOpacityPrimitives:0,...emptyAnimationCounts(),...emptySkinCounts(),packBytes:statSync(pak).size,assetBytes:0,triangles:0,vertices:0,materials:0,meshBytes:0,duplicateBytes:0,missingNotices:0,missingLods:0};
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
      for (const key of ['vertices','triangles','materials','meshBytes','missingLods',...animationLimits,...skinLimits,...meshLimits,...materialLimits,...sceneLimits]) totals[key] += item.geometry[key];
      const stem = path.replace(/\.[^.]+$/,'');
      item.notice = files.find(file=>[stem+'.LICENSE.md',stem+'.LICENSE.txt'].includes(file)
        && readFileSync(join(dir,'assets',file),'utf8').trim())??null;
      if (!item.notice) totals.missingNotices++;
    }
    if (/\.(png|jpe?g|ktx2|gif|webp|avif|tga|hdr|exr)$/i.test(path)) audit.add(path,bytes);
    inventory.push(item);
  }
  const provenance=auditProvenance(dir,manifest,inventory,records,errors);
  const textures=audit.report(totals);
  const violations = Object.entries(limits).filter(([k,v])=>keys.includes(k) && totals[k]>v)
    .map(([field,limit])=>({field,limit,actual:totals[field]}));
  const summary = {optimization,provenance,totals,errors,violations,files:files.length,repairs:repairs(inventory,textures,errors,violations)};
  const {pruned}=read(join(dir,'imports.json'));
  if(pruned) summary.pruned=pruned;
  if(collisionModel!==undefined && !errors.length && !violations.length) {
    check(bake,'Expected a packed model path','COLLISION_INVALID');
    summary.collision=bake();
  }
  if(ragdoll!==undefined && !errors.length && !violations.length) {
    check(inventory.some(i=>i.path===ragdoll && i.geometry),'Expected a packed model path','RIG_INVALID');
    summary.ragdoll=fitRig(dir,nativeBuild,ragdoll,parts);
  }
  if(preview!==undefined && !errors.length && !violations.length) {
    check(inventory.some(i=>i.path===preview && i.geometry),'Expected a packed model path','PREVIEW_INVALID');
    summary.turntable=turntable(dir,nativeBuild,preview,gpu);
    checkOrbit(summary.turntable,limits,summary);
    if(against) summary.comparison=compareOrbit(summary,dir,against,limits);
  }
  writeFileSync(join(dir,'assets.json'),JSON.stringify({version:1,...summary,limits,inventory,textures},null,2)+'\n');
  return summary;
}
