// Trusted local CPU sessions. The modules are executable native code.
// Store immutable bytes by digest so two rebuilds can use the same path.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync } from 'node:fs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=file=>hash(readFileSync(file));
const fail=(code,message,details)=>{throw Object.assign(Error(message),{code,details});};

function files(root,dir='') {
  const entries=[];
  for (const item of readdirSync(join(root,dir),{withFileTypes:true})) {
    const path=join(dir,item.name);
    if (item.isDirectory()) entries.push(...files(root,path));
    else if (item.isFile()) entries.push(path);
    else fail('UNSUPPORTED','Expected regular loose asset: '+path);
  }
  return entries.sort();
}

export function iterationLog({dir,replay,host,env}) {
  const root=resolve(dir), manifest=join(root,'session.json'), receipt=manifest+'.sha256';
  const blob=id=>{
    if (typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id)) fail('ARTIFACT_CHANGED','Invalid blob name');
    return join(root,id);
  };
  const store=path=>{
    const bytes=readFileSync(path), id=hash(bytes);
    if (!existsSync(blob(id))) writeFileSync(blob(id),bytes,{flag:'wx'});
    return id;
  };
  const sources={};
  for (const key of ['CW_PAK','CW_INPUT','CW_ASSETS']) sources[key]=process.env[key] || env[key];
  if (!sources.CW_ASSETS && existsSync('assets')) sources.CW_ASSETS=resolve('assets');
  let data;
  if (replay) {
    if (!existsSync(manifest) || !existsSync(receipt)) fail('ARTIFACT_CHANGED','Missing session or receipt');
    const bytes=readFileSync(manifest);
    if (hash(bytes)!==readFileSync(receipt,'utf8').trim()) fail('ARTIFACT_CHANGED','Session receipt mismatch');
    data=JSON.parse(bytes);
    if (data.version!==1 || !data.entries?.length) fail('INVALID_SESSION','No recorded requests');
    if (digest(host)!==data.host) fail('HOST_CHANGED','Use the recorded cwhot build');
    const ids=new Set();
    for (const entry of data.entries) {
      if (entry.module) ids.add(entry.module);
      for (const id of Object.values(entry.start??{})) ids.add(id);
      for (const [path,id] of entry.assets??[]) {
        if (!path || path.split('/').some(p=>!p || p==='.' || p==='..')) fail('INVALID_SESSION','Invalid asset path');
        ids.add(id);
      }
    }
    for (const id of ids)
      if (!existsSync(blob(id)) || digest(blob(id))!==id) fail('ARTIFACT_CHANGED','Changed session file '+id);
  } else {
    if (sources.CW_ASSETS && root.startsWith(resolve(sources.CW_ASSETS)+'/'))
      fail('INVALID_SESSION','Keep session files outside the loose asset directory');
    mkdirSync(dirname(root),{recursive:true});
    mkdirSync(root);
    data={version:1,host:digest(host),seed:process.env.CW_SEED??'0',entries:[]};
  }
  // Keep game saves and loader scratch files out of the archive. Suppress
  // inherited test controls such as scheduled swaps and startup commands.
  const scratch=mkdtempSync(join(dirname(host),'iteration','session-'));
  for (const key of Object.keys(process.env)) if (key.startsWith('CW_') && !(key in env)) env[key]=undefined;
  Object.assign(env,{CW_SEED:data.seed,CW_SAVE_FILE:join(scratch,'save.bin'),CW_PAK:undefined,CW_INPUT:undefined,
    CW_ASSETS:join(scratch,'assets')});
  mkdirSync(env.CW_ASSETS);
  let current=new Map();
  return {
    entries:data.entries,
    stage(entry,path,start) {
      if (start) {
        if (!replay) {
          entry.start={};
          for (const key of ['CW_PAK','CW_INPUT']) if (sources[key]) entry.start[key]=store(sources[key]);
        }
        for (const key of ['CW_PAK','CW_INPUT']) env[key]=entry.start[key] && blob(entry.start[key]);
      }
      // Live reload of a scene reads the current loose file. Materialize
      // its exact version before each request, including deletions.
      if (!replay && sources.CW_ASSETS)
        entry.assets=files(sources.CW_ASSETS).map(name=>[name,store(join(sources.CW_ASSETS,name))]);
      const next=new Map(entry.assets);
      for (const name of current.keys()) if (!next.has(name)) rmSync(join(env.CW_ASSETS,name));
      for (const [name,id] of next) if (id!==current.get(name)) {
        const dest=join(env.CW_ASSETS,name);
        mkdirSync(dirname(dest),{recursive:true});
        copyFileSync(blob(id),dest);
      }
      current=next;
      if (!start && !entry.request.rebuild) return;
      if (!replay) entry.module=store(path);
      const target=join(scratch,entry.module+'.so');
      if (!existsSync(target)) copyFileSync(blob(entry.module),target);
      return target;
    },
    commit(entry,reply,index) {
      // Compiler time, loader time and temporary file names vary.
      const {buildMs,reload,...stable}=reply;
      if (reload) stable.reload=reload.error
        ? {error:reload.error.replaceAll(scratch,'<session>')}
        : {generation:reload.generation,new_types:reload.new_types};
      const outcome=JSON.parse(JSON.stringify(stable));
      if (replay) {
        if (!isDeepStrictEqual(outcome,entry.outcome))
          fail('DIVERGED','Live edit replay diverged',{index,expected:entry.outcome,actual:outcome});
      } else {
        data.entries.push({...entry,outcome});
        const text=JSON.stringify(data)+'\n';
        writeFileSync(manifest+'.tmp',text);
        renameSync(manifest+'.tmp',manifest);
        writeFileSync(receipt,hash(text)+'\n');
      }
    },
    close(){rmSync(scratch,{recursive:true,force:true});}
  };
}
