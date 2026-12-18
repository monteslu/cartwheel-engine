// Also run against a staged SDK by passing its root as the first argument.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {sections} from '../tools/lib/doc-source.mjs';

const cli=resolve(process.argv[2]??'.','tools/cw.mjs');
function run(ok,...args) {
  const r=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  assert.equal(r.status,ok?0:1,r.stderr+r.stdout);
  const data=JSON.parse(r.stdout);
  assert.equal(data.ok,ok);
  return data;
}
const docs=(...args)=>run(true,'docs',...args);
const caps=run(true,'capabilities').docs;
assert.equal(caps.version,1);
assert.equal(docs('cw_water_river_at').items[0].header,'cartwheel/water.h');
assert.equal(docs('cw_waves').items[0].kind,'type');
assert.equal(docs('CW_PROFILE_SCOPE').total,1);
assert.equal(docs('t3_object_add').items[0].header,'three.c/three.h');
assert.equal(docs('node:Buoyancy3D.drag_area').items[0].default,'vec3(0, 0, 0)');
const water=docs('node:Water3D').items[0];
assert.deepEqual(water.bases,['Node3D','Node']);
assert(water.properties.includes('position'));
assert.equal(docs('node:Water3D.position').items[0].owner,'Node3D');
assert.equal(docs('node:Water3D.uid').items[0].readonly,true);
assert.equal(docs('node:Weather3D.lightning').items[0].kind,'signal');
assert.equal(docs('node:Water3D.missing').total,0);
const hits=docs('search:waterfall spray');
assert.equal(hits.items[0].id,'water#waterfall-spray-and-mist');
assert.match(run(true,...hits.items[0].next.argv).text,/cw_waterfall/);
assert.match(docs('guide:input#actions-and-bindings').text,/cw_input_load_bindings/);
assert.equal(docs('search:unfindablexyz').total,0);
for(const query of ['search:water','cw_water_']) {
  let result=docs(query);
  const ids=new Set();
  assert(result.pages>1);
  for(let i=1;i<=result.pages;i++) {
    assert.equal(result.page,i);
    for(const item of result.items) ids.add(item.id??item.name);
    if(i===result.pages) break;
    assert.equal(result.items.length,caps.maxResults);
    result=run(true,...result.next.argv);
  }
  assert.equal(result.next,undefined);
  assert.equal(ids.size,result.total);
  assert.equal(run(false,'docs',query,'--page',String(result.pages+1)).pages,result.pages);
}
for(const [query,name] of [['cw_water_river_ta','cw_water_river_at'],['t3_objetc_add','t3_object_add'],
    ['node:Water3D.positon','position'],['node:Watter3D','Water3D'],['cw_wavxs','cw_waves']]) {
  const miss=docs(query);
  assert.equal(miss.total,0);
  assert(miss.suggestions.length<=caps.maxSuggestions);
  const suggestion=miss.suggestions.find(s=>s.name===name);
  assert.equal(run(true,...suggestion.next.argv).items[0].name,name);
}
const typo=run(false,'docs','guide:input#actions-and-bindngs');
assert.equal(typo.category,'missing');
assert.equal(typo.next.field,'suggestions');
assert.equal(run(true,...typo.suggestions[0].next.argv).id,'input#actions-and-bindings');
const all=sections('.');
assert.equal(all.length,new Set(all.map(s=>s.id)).size);
const expected=all.find(s=>s.text.length>caps.pageChars*2);
let page=docs('guide:'+expected.id),text=page.text;
assert(page.pages>1);
while (page.page<page.pages) {
  const current=page.page;
  page=run(true,...page.next.argv);
  assert.equal(page.page,current+1);
  assert(Array.from(page.text).length<=caps.pageChars);
  text+=page.text;
}
assert.equal(text,expected.text);
assert.equal(run(false,'docs','guide:../other').code,'DOC_NOT_FOUND');
for (const args of [['docs','guide:water','--page','0'],['docs','guide:water','--page','9999'],
    ['docs','node:Water3D','--page','1'],['docs','search:'],['capabilities','--page','1']])
  assert.equal(run(false,...args).code,'USAGE');
console.log('ok   API, inherited node properties, signals, section search and paged code examples');
