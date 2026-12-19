// Try storage settings in isolation. Only ship a smaller archive when
// model metadata and every decoded view agree with the baseline.
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {meshViews} from './mesh-audit.mjs';
import {check,read,sha} from './playtest.mjs';

const mesh={'mesh.compress':true,'mesh.exact_indices':true};
const archive={'pack.compress':'zstd','pack.level':19};
export const packProfiles={baseline:{},mesh,archive,combined:{...mesh,...archive}};

const codec='EXT_meshopt_compression';
export async function modelContent(bytes) {
  const g=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  const view=await meshViews(g,bytes);
  const hash=createHash('sha256');
  // cwpack emits one data buffer and an optional meshopt fallback.
  delete g.buffers;
  for(const key of ['extensionsUsed','extensionsRequired']) {
    if(!g[key]) continue;
    g[key]=g[key].filter(x=>x!==codec);
    if(!g[key].length) delete g[key];
  }
  const layouts=new Map();
  for(const a of g.accessors??[]) if(a.bufferView!==undefined) {
    const size=({5120:1,5121:1,5122:2,5123:2,5125:4,5126:4})[a.componentType];
    const width=({SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16})[a.type];
    const step=size*width;
    const previous=layouts.get(a.bufferView);
    layouts.set(a.bufferView,previous===undefined || previous===step?step:0);
  }
  for(const [i,v] of (g.bufferViews??[]).entries()) {
    hash.update(view(i));
    delete v.buffer;
    delete v.byteOffset;
    // The encoder makes a tightly packed vertex stride explicit.
    if(v.byteStride && v.byteStride===layouts.get(i)) delete v.byteStride;
    if(v.extensions?.[codec]) {
      delete v.extensions[codec];
      if(!Object.keys(v.extensions).length) delete v.extensions;
    }
  }
  return hash.update(JSON.stringify(g)).digest('hex');
}

async function inspect(dir,known) {
  const files=read(join(dir,'manifest.json')).files;
  const inputs=readFileSync(join(dir,'sources.txt'),'utf8').split(/\r?\n/).filter(Boolean)
    .map(path=>[path,sha(path)]);
  const raw=Object.create(null),content=Object.create(null);
  let assetBytes=0;
  for(const path of files) {
    const file=join(dir,'assets',path);
    assetBytes+=statSync(file).size;
    const digest=sha(file);
    raw[path]=digest;
    content[path]=known?.raw[path]===digest?known.content[path]:
      /\.gl(tf|b)$/i.test(path)?await modelContent(readFileSync(file)):digest;
  }
  const pak=join(dir,'game.cwpak');
  return {inputs,raw,content,assetBytes,packBytes:statSync(pak).size,sha256:sha(pak)};
}

export async function optimizePack(dir,pack,reviewed,limits={}) {
  const trials=[];
  let best,keep,baseline;
  try {
    for(const [profile,settings] of Object.entries(packProfiles)) {
      if(settings['mesh.compress'] && (reviewed || !Object.keys(baseline.raw).some(p=>/\.gl(tf|b)$/i.test(p)))) continue;
      const temp=mkdtempSync(join(dir,'trial-'));
      try {
        pack(temp,settings);
        const data=await inspect(temp,baseline);
        baseline??=data;
        check(isDeepStrictEqual(data.inputs,baseline.inputs),'Asset sources changed during optimization','ASSETS_CHANGED');
        const key=settings['mesh.compress']?'content':'raw';
        const changed=[...new Set([...Object.keys(baseline[key]),...Object.keys(data[key])])]
          .find(path=>baseline[key][path]!==data[key][path]);
        const equivalent=changed===undefined;
        const {packBytes,assetBytes,sha256}=data;
        const withinBudget=packBytes<=(limits.packBytes??Infinity) && assetBytes<=(limits.assetBytes??Infinity);
        const trial={profile,settings,packBytes,assetBytes,sha256,equivalent,changed,withinBudget};
        trials.push(trial);
        const improves=!best || (withinBudget!==best.withinBudget ? withinBudget : packBytes<best.packBytes);
        if(equivalent && assetBytes<=baseline.assetBytes && packBytes<=baseline.packBytes && improves) {
          if(keep) rmSync(keep,{recursive:true,force:true});
          best=trial;
          keep=temp;
        }
      } catch(error) {
        if(!baseline || error.code!=='PACK_FAILED') throw error;
        trials.push({profile,settings,code:error.code,message:error.message});
      } finally {
        if(temp!==keep) rmSync(temp,{recursive:true,force:true});
      }
    }
    for(const name of readdirSync(keep)) renameSync(join(keep,name),join(dir,name));
    return {profile:best.profile,packBytesSaved:baseline.packBytes-best.packBytes,
      assetBytesSaved:baseline.assetBytes-best.assetBytes,sha256:best.sha256,
      manifestLines:Object.entries(best.settings).map(([k,v])=>'set '+k+' '+v),trials};
  } finally {
    if(keep) rmSync(keep,{recursive:true,force:true});
  }
}
