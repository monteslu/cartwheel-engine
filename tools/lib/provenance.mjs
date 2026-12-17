// A reviewed inventory is separate from the pack. Resolve notice references
// only against the packed inventory, never against paths from the reviewer.
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,relative,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {check,sha} from './playtest.mjs';

export const provenanceSpec={
  version:1,template:'provenance.template.json',input:['path','sha256'],record:['path','sha256','sources'],
  source:['source','license'],optional:['attribution','notice']
};
const text=v=>typeof v==='string' && Boolean(v.trim());
const shape=(v,keys)=>v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).every(k=>keys.includes(k));

export function auditProvenance(dir,manifest,inventory,file,errors) {
  const spec=provenanceSpec;
  // Only open paths emitted by cwpack. The review file contains labels.
  const inputs=readFileSync(join(dir,'sources.txt'),'utf8').split(/\r?\n/).filter(Boolean)
    .map(name=>({path:relative(dirname(manifest),name).split(sep).join('/'),sha256:sha(name)}))
    .sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const template=inventory.map(({path,sha256,notice})=>({
    path,sha256,sources:[{source:'',license:'',...(notice?{notice}:{})}]
  }));
  writeFileSync(join(dir,spec.template),JSON.stringify({version:1,inputs,files:template},null,2)+'\n',{flag:'wx'});
  if(file===undefined) return {template:spec.template,checked:false};

  const bytes=readFileSync(file);
  const invalid=(ok,message,details)=>check(ok,message,'INVALID_PROVENANCE',details);
  let doc;
  try { doc=JSON.parse(bytes.toString('utf8')); }
  catch { invalid(false,'Expected JSON provenance records'); }
  invalid(shape(doc,['version','inputs','files']) && doc.version===1 && Array.isArray(doc.inputs) && Array.isArray(doc.files),
    'Expected provenance version 1 with inputs and files arrays');
  const expected=new Map();
  for(const [index,item] of doc.inputs.entries()) {
    invalid(shape(item,spec.input) && text(item.path) && typeof item.sha256==='string' &&
      /^[0-9a-f]{64}$/.test(item.sha256) && !expected.has(item.path),
      'Expected unique input path and sha256 at inputs['+index+']',{index});
    expected.set(item.path,item.sha256);
  }
  for(const {path,sha256} of inputs) {
    if(!expected.has(path)) errors.push({code:'INPUT_MISSING',path});
    else if(expected.get(path)!==sha256)
      errors.push({code:'INPUT_CHANGED',path,expected:expected.get(path),actual:sha256});
    expected.delete(path);
  }
  for(const path of expected.keys()) errors.push({code:'INPUT_UNUSED',path});
  const notices=new Map(),records=new Map(),packed=new Map(inventory.map(item=>[item.path,item]));
  for(const [index,row] of doc.files.entries()) {
    invalid(shape(row,spec.record) && text(row.path) && typeof row.sha256==='string' &&
      /^[0-9a-f]{64}$/.test(row.sha256) && Array.isArray(row.sources) && row.sources.length>0,
      'Expected path, packed sha256 and nonempty sources at files['+index+']',{index});
    const {path,sources}=row;
    invalid(!records.has(path),'Duplicate provenance record for '+path,{index,path});
    records.set(path,row);
    for(const [i,entry] of sources.entries()) {
      invalid(shape(entry,[...spec.source,...spec.optional]) && spec.source.every(k=>text(entry[k])) &&
        Object.values(entry).every(text),'Expected source and license at files['+index+'].sources['+i+']',{index,path});
      if(entry.notice!==undefined) {
        const notice=packed.get(entry.notice);
        if(notice && !notices.has(notice.path)) {
          const data=readFileSync(join(dir,'assets',notice.path));
          let valid=false;
          try { valid=!data.includes(0) && text(new TextDecoder('utf-8',{fatal:true}).decode(data)); }
          catch { /* Invalid UTF-8 cannot serve as a text notice. */ }
          notices.set(notice.path,valid);
        }
        if(!notice || entry.notice===path || !notices.get(notice.path))
          errors.push({code:'NOTICE_MISSING',path,notice:entry.notice});
      }
    }
    if(!packed.has(path)) errors.push({code:'PROVENANCE_UNUSED',path});
  }
  for(const item of inventory) {
    const row=records.get(item.path);
    if(!row) errors.push({code:'PROVENANCE_MISSING',path:item.path});
    else if(row.sha256!==item.sha256)
      errors.push({code:'PROVENANCE_CHANGED',path:item.path,expected:row.sha256,actual:item.sha256});
    else item.sources=row.sources;
  }
  return {template:spec.template,checked:true,inputs:inputs.length,records:records.size,
    sha256:createHash('sha256').update(bytes).digest('hex')};
}
