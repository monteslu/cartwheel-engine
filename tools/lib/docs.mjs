import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {parseHeader} from '../gen-api.mjs';
import {sections} from './doc-source.mjs';
import {check,read,root,sdk} from './playtest.mjs';

export const docsSpec={version:1,offline:true,usage:'SYMBOL [--page N] | node:TYPE[.MEMBER] | search:WORDS [--page N] | guide:ID [--page N]',
  maxSuggestions:5,
  pageChars:4000,maxResults:10};
const next=query=>({action:'run',argv:['docs',query]});
const lower=s=>s.toLowerCase();

function resultPage(term,page,all) {
  const size=docsSpec.maxResults, pages=Math.max(1,Math.ceil(all.length/size));
  check(page<=pages,'Page outside these results','USAGE',{pages});
  const result={total:all.length,items:all.slice((page-1)*size,page*size),page,pages};
  if(page<pages) result.next={action:'run',argv:['docs',term,'--page',String(page+1)]};
  return result;
}

// A single insertion, deletion, substitution or adjacent transposition.
// Never treat a near match as a successful lookup.
function nearby(a,b) {
  if(Math.abs(a.length-b.length)>1) return false;
  if(a.length>b.length) return nearby(b,a);
  let i=0;
  while(i<a.length && a[i]===b[i]) i++;
  if(a.length<b.length) return a.slice(i)===b.slice(i+1);
  return i<a.length && (a.slice(i+1)===b.slice(i+1) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2)));
}

function suggestions(query,names,prefix='') {
  const key=lower(query);
  if(key.length<3 || key.length>256) return {};
  const matches=[...new Set(names)].filter(name=>nearby(key,lower(name))).sort();
  return matches.length?{suggestions:matches.slice(0,docsSpec.maxSuggestions)
    .map(name=>({name,next:next(prefix+name)}))}:{};
}

function node(query) {
  const types=read(join(root,'docs/nodes.json')).types;
  const [name,member,...extra]=query.split('.');
  const type=types.find(t=>lower(t.name)===lower(name));
  if (extra.length || member==='') return {total:0,items:[]};
  if (!type) return {total:0,items:[],...suggestions(name,types.map(t=>t.name),'node:')};
  const bases=[],properties=new Map(),signals=new Map();
  for (let t=type;t;t=types.find(parent=>parent.name===t.parent)) {
    check(!bases.includes(t.name),'Cyclic node hierarchy','INVALID_DOCS');
    bases.push(t.name);
    for (const p of t.properties) if (!properties.has(p.name)) properties.set(p.name,{...p,owner:t.name});
    for (const signal of t.signals) if (!signals.has(signal)) signals.set(signal,t.name);
  }
  if (!member) return {total:1,items:[{name:type.name,doc:type.doc,bases:bases.slice(1),
    properties:[...properties.keys()],signals:[...signals.keys()]}]};
  const items=[];
  for (const p of properties.values()) if (lower(p.name)===lower(member)) items.push({kind:'property',...p});
  for (const [signal,owner] of signals) if (lower(signal)===lower(member)) items.push({kind:'signal',name:signal,owner});
  if(!items.length) return {total:0,items,...suggestions(member,
    [...properties.keys(),...signals.keys()],'node:'+type.name+'.')};
  return {total:items.length,items};
}

function guides() {
  return sdk?read(join(root,'docs/sections.json')):sections(root);
}

function search(query,page) {
  const words=[...new Set(lower(query).trim().split(/\s+/))];
  check(words[0] && words.length<=16 && query.length<=256,'Use 1..16 search terms within 256 characters','USAGE');
  const hits=[];
  for (const {text,id,title,file,line} of guides()) {
    const heading=lower(title),body=lower(text);
    if (!words.every(w=>heading.includes(w)||body.includes(w))) continue;
    const score=words.filter(w=>heading.includes(w)).length+(heading.includes(words.join(' '))?2:0);
    const at=Math.max(0,body.indexOf(words.find(w=>!heading.includes(w))??words[0])-64);
    hits.push({score,item:{id,title,file,line,excerpt:text.slice(at,at+220),next:next('guide:'+id)}});
  }
  hits.sort((a,b)=>b.score-a.score);
  return resultPage('search:'+query,page,hits.map(h=>h.item));
}

function guide(query,page) {
  const all=guides(),i=all.findIndex(s=>s.id===query);
  if(i<0) check(false,'Unknown section. Use docs search:WORDS to find a guide ID.','DOC_NOT_FOUND',
    suggestions(query,all.map(s=>s.id),'guide:'));
  const {text,...entry}=all[i],chars=Array.from(text);
  const pages=Math.max(1,Math.ceil(chars.length/docsSpec.pageChars));
  check(page<=pages,'Page outside this section','USAGE',{pages});
  const result={...entry,page,pages,text:chars.slice((page-1)*docsSpec.pageChars,page*docsSpec.pageChars).join('')};
  if (page<pages) result.next={action:'run',argv:['docs','guide:'+query,'--page',String(page+1)]};
  else if (all[i+1]?.file===entry.file) result.next=next('guide:'+all[i+1].id);
  return result;
}

export function docs(term,page) {
  page=Number(page??1);
  if (term.startsWith('guide:')) return guide(term.slice(6),page);
  if (term.startsWith('search:')) return search(term.slice(7),page);
  if (term.startsWith('node:')) return node(term.slice(5));
  const key=lower(term);
  const headers=read(join(root,'docs/api.json')).headers;
  if (key.startsWith('t3_')) {
    const dir=join(!sdk && process.env.CW_THREE_DIR || join(root,'deps/three.c'),'include');
    check(existsSync(join(dir,'three.h')),'Fetch three.c to look up t3_ symbols','ENOENT');
    headers.push(parseHeader('three.h',dir,'three.c'));
  }
  const results=headers.flatMap(h=>h.functions.filter(f=>lower(f.name).includes(key))
    .map(({name,signature,doc})=>({name,signature,doc,header:h.header})));
  for (const h of headers) {
    for (const t of h.types) if (lower(t.name)===key)
      results.push({kind:'type',name:t.name,signature:t.decl,doc:t.doc,header:h.header});
    for (const m of h.macros) if (lower(m.name.split('(')[0])===key)
      results.push({kind:'macro',name:m.name,doc:m.doc,header:h.header});
  }
  // Conditional declarations can repeat a macro in the same header.
  const unique=[...new Map(results.map(r=>[JSON.stringify(r),r])).values()];
  unique.sort((a,b)=>Number(lower(b.name.split('(')[0])===key)-Number(lower(a.name.split('(')[0])===key) ||
    a.name.length-b.name.length);
  const found=resultPage(term,page,unique);
  if(!found.total) Object.assign(found,suggestions(key,headers.flatMap(h=>
    [...h.functions,...h.types,...h.macros].map(item=>item.name.split('(')[0]))));
  return found;
}
