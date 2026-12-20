// Run the real CLI with no project, compiler, assets or graphics host.
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {actionInputs,discoveredInputs} from '../tools/lib/action-inputs.mjs';
import {nativeInput} from '../tools/lib/input-script.mjs';

const cwd=mkdtempSync(join(tmpdir(),'cw-review-')),cli=resolve('tools/cw.mjs');
function run(ok,...args) {
  const r=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8'});
  assert.equal(r.status,ok?0:1,r.stderr+r.stdout);
  const result=JSON.parse(r.stdout);
  assert.equal(result.ok,ok);
  assert.equal(result.dir,undefined);
  return result;
}
function save(name,value) {writeFileSync(join(cwd,name),JSON.stringify(value));}
try {
  const caps=run(true,'capabilities');
  assert.equal(caps.commands.validate,'PLAN');
  assert.equal(caps.validate.version,1);
  assert.equal(caps.plan.selector.base,0);
  const indexed={version:1,app:'fighter_test',frames:200,
    assertions:[{field:'sim.hp[1]',atMost:890,frame:187}],limits:[{field:'sim.hp[0]',min:920}]};
  save('indexed.json',indexed);
  assert.deepEqual(run(true,'validate','indexed.json').cases[0].fields,['sim.hp[1]','sim.hp[0]']);
  for(const field of ['sim.hp[-1]','sim.hp[00]','sim.hp[1][0]','sim.hp[]','sim.hp[4294967295]','sim.hp[1];quit']) {
    save('bad-index.json',{...indexed,fields:[field]});
    assert.equal(run(false,'validate','bad-index.json').code,'INVALID_PLAN');
  }
  assert(caps.validate.schema.required.includes('cases'));
  rmSync(join(cwd,'indexed.json'));
  rmSync(join(cwd,'bad-index.json'));
  const input=[{frame:1,axes:{rt:1},pad3:{axes:{ly:-1,rx:1}}},{frame:10},{frame:11,axes:{'x/y~':1}}];
  assert.equal(nativeInput(input.slice(0,1)),'0 0 0 0 0 0 0 1 p2=0,0,-1\n');
  save('route.json',input);
  const plan={version:1,app:'not_built',frames:10,commands:'@10 go;@11 stop',input:'route.json',
    env:{PASSWORD:'never emitted'},assertions:[{frame:3,field:'score',equals:2}]};
  save('cw.json',plan);
  const summary=run(true,'validate');
  assert(!JSON.stringify(summary).includes('never emitted'));
  assert.deepEqual(summary.cases,[{index:0,frames:10,seed:1,fields:['score'],assertions:1,inputs:3,activeInputs:2}]);
  assert.deepEqual(summary.warnings,[
    {code:'UNUSED_AXIS',index:0,frame:1,path:'/input/0/pad3/axes/rx'},
    {code:'INPUT_AFTER_END',index:0,frame:11,path:'/input/2/frame'},
    {code:'UNUSED_AXIS',index:0,frame:11,path:'/input/2/axes/x~1y~0'},
    {code:'COMMAND_AFTER_END',index:0,frame:11,path:'/commands/1'}
  ]);
  const strict=run(false,'validate','--strict','--plan','cw.json');
  assert.equal(strict.code,'PLAN_WARNINGS');
  assert.equal(strict.category,'invalid');
  assert.deepEqual(strict.next,{action:'inspect',field:'warnings'});
  save('cases.json',[{input:[],frames:12},{seed:0}]);
  const batch=run(true,'validate','cw.json','--cases','cases.json','--jobs','32');
  assert.equal(batch.jobs,2);
  assert.equal(batch.totalFrames,22);
  assert.equal(batch.cases[1].seed,0);
  assert.equal(batch.warningCount,4);
  assert(batch.warnings.every(w=>w.index===1));
  save('cases.json',[{}, {frames:1}]);
  assert.equal(run(false,'validate','--cases','cases.json').caseIndex,1);
  save('cases.json',[{input:[],frames:12}]);
  assert.equal(run(true,'validate','--cases','cases.json','--strict').warningCount,0);
  save('cases.json',Array(100).fill({}));
  const large=run(true,'validate','--cases','cases.json');
  assert.equal(large.warningCount,400);
  assert.equal(large.warnings.length,caps.validate.maxWarnings);
  for (const args of [['--jobs','2'],['--out','run'],['--cases','cases.json','--jobs','33']])
    assert.equal(run(false,'validate',...args).code,'USAGE');
  assert.deepEqual(readdirSync(cwd).sort(),['cases.json','cw.json','route.json']);
  assert.equal(caps.explore.validate.version,1);
  assert(caps.explore.validate.schema.required.includes('availableFrames'));
  const review=(ok,...args)=>run(ok,'explore','search.json','--validate',...args);
  const search={app:'unbuilt',start:90,depth:1,budget:16,actions:[{frames:50}],
    goal:{sequence:[{all:[{field:'x',equals:1}]},{frames:60,all:[{field:'x',equals:2}]}]}};
  const scene={region:'World/Grid',body:'Player One',target:[42,-5]};
  const when={field:'x',equals:1};
  const later={op:'cooldown',when,spacing:5,from:201};
  save('indexed.json',{...indexed,temporal:[later]});
  assert.deepEqual(run(true,'validate','indexed.json').warnings,
    [{code:'RULE_AFTER_END',index:0,frame:201,path:'/temporal/0/from'}]);
  assert.equal(run(false,'validate','indexed.json','--strict').code,'PLAN_WARNINGS');
  rmSync(join(cwd,'indexed.json'));
  save('search.json',{...search,depth:4,budget:2,goal:{field:'x',equals:1},
    temporal:[later,{op:'sequence',steps:[when],by:190},{op:'sequence',steps:[when],by:189}]});
  assert.deepEqual(review(true).warnings,[
    {code:'SHORT_RULE_WINDOW',path:'/temporal/0/from',shortfall:12},
    {code:'SHORT_RULE_WINDOW',path:'/temporal/1/by',shortfall:1}
  ]);
  assert.equal(review(false,'--strict').code,'PLAN_WARNINGS');
  const node={...scene,target:'World/Guard'};
  const watched={...search,navigation:{distance:scene},goal:{sequence:[scene,node,scene].map(distance=>({
    distance,all:[{field:'room.east',equals:1}]
  }))}};
  save('search.json',watched);
  assert.deepEqual(review(true).fields.sort(),['cw.nav_distance[0]','cw.nav_distance[1]','room.east']);
  assert.equal(caps.explore.navigation.maxDestinations,4);
  assert.deepEqual(caps.explore.navigation.targetDimensions,[2,3]);
  save('search.json',{...search,navigation:{distance:{...scene,target:[8,1.2,-8]}}});
  assert(review(true).fields.includes('cw.nav_distance[0]'));
  const reach={...scene,within:0};
  assert.equal(caps.explore.goal.reach.within,50);
  save('search.json',{...search,goal:{reach,frames:3,all:[{field:'score',atLeast:2}]}});
  assert.deepEqual(review(true).fields.sort(),['cw.nav_distance[0]','score']);
  for (const goal of [{reach:null},{reach:scene},{reach:{...scene,within:-1}},
    {reach:{...scene,within:'5'}},{reach:{...reach,extra:true}},{reach,distance:'other'},
    {reach,all:{}},{reach,frames:0},{reach,sequence:[]}]) {
    save('search.json',{...search,goal});
    assert.equal(review(false).code,'INVALID_PLAN');
  }
  for(const bad of [{body:'a;set'},{region:''},{target:'é'.repeat(128)},{target:[1e100,1]},
    {target:[1]},{target:[1,'1']},{point:[0,1]}]) {
    save('search.json',{...search,navigation:{distance:{...scene,...bad}}});
    assert.equal(review(false).code,'INVALID_PLAN');
  }
  save('search.json',{...watched,commands:'nav_watch 0 off'});
  assert.equal(review(false).code,'INVALID_PLAN');
  save('search.json',{...watched,goal:{sequence:[1,2,3,4,5].map(x=>({
    distance:{...scene,target:[x,1]},all:[{field:'x',equals:1}]}))}});
  assert.equal(review(false).code,'INVALID_PLAN');
  save('search.json',search);
  const miss=review(true);
  assert.deepEqual([miss.requiredFrames,miss.availableFrames],[61,50]);
  assert.deepEqual(miss.warnings,[{code:'SHORT_SEARCH',path:'/goal/sequence',shortfall:11}]);
  assert.equal(review(false,'--strict').code,'PLAN_WARNINGS');
  save('search.json',{...search,actions:[{frames:10},{frames:80}],depth:3});
  const capped=review(true,'--timeline','--jobs','8','--attempts','3');
  assert.equal(capped.availableFrames,90);
  assert.equal(capped.jobs,2);
  assert.equal(caps.explore.workers.single,'linux-timeline');
  for (const flag of caps.explore.workers.flags) {
    assert.deepEqual(review(true,flag,'8','--attempts','3'),capped);
    for (const count of ['0','33']) assert.equal(review(false,flag,count).code,'USAGE');
  }
  assert.equal(capped.warningCount,0);
  assert.equal(review(true,'--attempts','1').availableFrames,10);
  save('search.json',{...search,coverage:{x:1},recovery:{depth:2,budget:2}});
  assert.equal(review(true,'--strict').availableFrames,150);
  save('search.json',{...search,goal:{sequence:[{all:[
    {field:'x',atMost:1},{field:'x',atLeast:2},{field:'y',equals:3},{field:'y',differs:3}
  ]}]}});
  assert.deepEqual(review(true).warnings.map(w=>[w.code,w.field]),[['CONFLICTING_GOAL','x'],['CONFLICTING_GOAL','y']]);
  for(const args of [['--out','unused'],['--diagnose'],['--minimize'],['--by-control']])
    assert.equal(review(false,...args).code,'USAGE');
  save('search.json',{...search,actions:[{frames:10},{frames:2,hold:3}]});
  assert.equal(review(false,'--attempts','1').code,'INVALID_PLAN');
  assert.equal(run(false,'explore','search.json','--out','retry/search').code,'INVALID_PLAN');
  assert.deepEqual(readdirSync(cwd).sort(),['cases.json','cw.json','route.json','search.json']);
  assert.deepEqual(caps.explore.discover.seats,[0,7]);
  const discovered={...search,actions:undefined,controls:'actions.json',discover:{frames:64}};
  const key={choices:[{input:{keys:['k']}},{input:{keys:['space']}}]};
  save('actions.json',{actions:[key,key,{choices:[]},{choices:[{input:{buttons:['start']}}]}]});
  save('search.json',discovered);
  assert.equal(review(true).actions,2);
  save('search.json',{...discovered,discover:{frames:64,pairs:true}});
  assert.equal(review(true).actions,3);
  const shared=actionInputs({devices:1,pads:2,actions:[
    {name:'launch',bindings:['key:enter']},{name:'confirm',bindings:['key:return']},
    {name:'dash',bindings:['pad:south']},{name:'left',bindings:['axis:lx-']},
    {name:'right',bindings:['axis:lx+']},{name:'up',bindings:['axis:ly-']}]});
  const pairs=discoveredInputs(shared.actions,true);
  assert.equal(pairs.length,5+10-1);
  assert.deepEqual(pairs[5],{keys:['enter'],pad2:{buttons:['south']}});
  assert.deepEqual(pairs[9],{pad2:{buttons:['south'],axes:{lx:-1}}});
  assert.deepEqual(pairs.at(-1),{pad2:{axes:{lx:1,ly:-1}}});
  assert.equal(discoveredInputs(['up','down'].map(k=>({choices:[{input:{buttons:[k]}}]})),true).length,2);
  assert.equal(caps.explore.discover.maxPairInputs,64);
  assert.throws(()=>discoveredInputs(Array.from({length:65},(_,i)=>({choices:[{input:{keys:[i]}}]})),true),/64/);
  save('search.json',{...discovered,controls:undefined,discover:{seat:1,frames:64}});
  const offline=review(true);
  assert.equal(offline.actions,null);
  assert.deepEqual(offline.discovery,{seat:1,live:true,frames:89});
  assert.equal(offline.availableFrames,64);
  for (const bad of [{discover:{frames:1,pairs:1}},{discover:{frames:1,seat:0}},
    {controls:undefined,discover:{seat:8,frames:12}},{controls:undefined,discover:{seat:-1,frames:12}},{actions:search.actions},{discover:{frames:1,hold:2}},{discover:{frames:1,key:'a'}}]) {
    save('search.json',{...discovered,...bad});
    assert.equal(review(false).code,'INVALID_PLAN');
  }
  save('search.json',discovered);
  save('actions.json',{actions:[{choices:[]}]});
  assert.equal(review(false).code,'INVALID_PLAN');
  console.log('ok   search validation, attempt bounds, stage timing, contradictory fields and no output');
  console.log('ok   offline replay validation, cases, ignored controls and strict warnings');
} finally {rmSync(cwd,{recursive:true,force:true});}
