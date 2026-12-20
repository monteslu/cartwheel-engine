import { createHash } from 'node:crypto';
import { cullingSample } from '../tools/lib/culling.mjs';
import { writePng } from "../tools/lib/png.mjs";
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { progressFields, progressFailure } from '../tools/lib/progress.mjs';
import { compiledDigest, replayFailure, openRun, record } from '../tools/lib/playtest.mjs';
import { controlEdits, records } from '../tools/lib/control-edits.mjs';
import { compilerDiagnostics } from '../tools/lib/compiler.mjs';

mkdirSync('out',{recursive:true});
const root=mkdtempSync(resolve('out/cli-'));
const sample=resolve('tests/playtests/jump.json');
const cw=resolve('tools/cw.mjs');
function run(ok,...args) {
  const r=spawnSync(process.execPath,[cw,...args],{cwd:root,encoding:'utf8',timeout:30000});
  assert.equal(r.status,ok?0:1,r.stderr+r.stdout);
  const data=JSON.parse(r.stdout);
  assert.equal(data.ok,ok);
  assert.equal(data.version,1);
  return data;
}
function save(file,value) {
  const path=join(root,file);
  writeFileSync(path,JSON.stringify(value));
  return path;
}
// Agents using the same build tree must serialize, even when the first
// replay rejects.
{
  const {withBuildLock}=await import('../tools/lib/build-lock.mjs');
  const tree=join(root,'shared');
  let active=0,waits=0;
  const enter=async i=>{
    assert.equal(++active,1);
    try {
      assert.equal(+readFileSync(tree+'.lock/pid','utf8'),process.pid);
      await new Promise(done=>setTimeout(done,10));
      if(i===0) throw Error('broken replay');
      return i;
    } finally { active--; }
  };
  const jobs=[0,1,2,3].map(i=>withBuildLock(tree,()=>enter(i),()=>waits++));
  const results=await Promise.allSettled(jobs);
  assert.equal(results[0].reason.message,'broken replay');
  assert.deepEqual(results.slice(1).map(r=>r.value),[1,2,3]);
  assert.equal(waits,3);
  assert.equal(active,0);
  // Release exactly between failed acquisition and watcher installation.
  mkdirSync(tree+'.lock');
  writeFileSync(tree+'.lock/pid',String(process.pid));
  const {rmSync}=await import('node:fs');
  assert.equal(await withBuildLock(tree,()=>enter(4),()=>rmSync(tree+'.lock',{recursive:true})),4);
}
const caps=run(true,'capabilities');
assert(caps.commands.branch);
{
  const option='--elapsed-budget-ms';
  for(const value of ['0','NaN','Infinity','-1']) {
    const invalid=run(false,'validate',sample,option+'='+value);
    assert.equal(invalid.code,'USAGE');
    assert.equal(invalid.option,'elapsed-budget-ms');
  }
  const budgetFile=save('elapsed.json',{version:1,commands:{validate:{'elapsed-budget-ms':'0.000001'}}});
  const slow=run(false,'validate',sample,'--config',budgetFile);
  assert.equal(slow.code,'ELAPSED_BUDGET_EXCEEDED');
  assert.equal(slow.category,'budget');
  assert.equal(slow.totalFrames,200);
  assert.equal(slow.elapsedBudget.scope,'process');
  assert(slow.elapsedBudget.elapsedMs>slow.elapsedBudget.limitMs);
  assert.equal(slow.elapsedBudget.met,false);
  assert.deepEqual(slow.next,{action:'inspect',field:'elapsedBudget'});
  const fast=run(true,'validate',sample,'--config',budgetFile,option,'60000');
  assert.equal(fast.elapsedBudget.met,true);
  assert.equal(fast.elapsedBudget.limitMs,60000);
  const missing=run(false,'validate','missing.json',option,'0.000001');
  assert.equal(missing.elapsedBudget.met,false);
  assert.notEqual(missing.code,slow.code);
  const created=run(false,'new','slow-project',option,'0.000001');
  assert.equal(created.code,slow.code);
  assert(readFileSync(join(root,'slow-project','project.cwproj')).length);
}
for(const alias of ['help','--help','-h']) {
  assert.deepEqual(run(true,alias),caps);
  assert.deepEqual(run(true,alias,'new'),run(true,'capabilities','new'));
}
for(const flag of ['--help','-h']) {
  assert.deepEqual(run(true,'publish',flag),run(true,'capabilities','publish'));
  assert.equal(run(false,'new','unwanted',flag).category,'usage');
}
assert.equal(run(false,'missing-command','--help').code,'USAGE');
assert.deepEqual(caps.capture.culling,{backend:'webgpu',view:'color',blocking:true});
{
  const counters={'render.triangle_cull_draws':2,'render.triangle_cull_tested':100,
    'render.meshlets_tested':6,'render.meshlets_hiz':4};
  const stats={ok:true,tested:100,kept:37,tiles:6,empty_tiles:2};
  assert.deepEqual(cullingSample(counters,stats,12),{active:true,draws:2,tested:100,
    meshlets:6,depthTested:4,kept:37,rejected:63,tiles:6,emptyTiles:2});
  const idle={'render.triangle_cull_draws':0,'render.triangle_cull_tested':0,
    'render.meshlets_tested':0,'render.meshlets_hiz':0};
  assert.deepEqual(cullingSample(idle,stats,13),{active:false,draws:0,tested:0,meshlets:0,depthTested:0});
  for(const bad of [{ok:false},{tested:99},{kept:101},{empty_tiles:7}])
    assert.throws(()=>cullingSample(counters,{...stats,...bad},12),{code:'VIEW_FAILED'});
}
assert.equal(caps.lookup,'capabilities [COMMAND]');
{
  const schema=caps.configuration.schema.properties.commands.properties;
  assert.equal(schema.validate.properties.jobs.type,'string');
  assert.equal(schema.simulate.properties.stdio,undefined);
  assert.equal(schema.publish,undefined);
  assert.equal(run(true,'capabilities','validate').configuration.pathBase,'cwd');
  save('batch-default.json',[{},{}]);
  const defaults={version:1,commands:{
    validate:{plan:sample,cases:'batch-default.json',jobs:'2',strict:false},
    assets:{optimize:true},simulate:{workers:'2'},dev:{plan:sample}
  }};
  const file=save('defaults.json',defaults);
  const result=run(true,'validate','--config',file);
  assert.equal(result.jobs,2);
  assert.equal(result.totalFrames,400);
  assert.deepEqual(result.configuration.applied,['plan','cases','jobs']);
  assert.equal(result.configuration.sha256,createHash('sha256').update(readFileSync(file)).digest('hex'));
  for(const command of ['dev','simulate']) {
    const reply=spawnSync(process.execPath,[cw,command,sample,'--config',file,'--stdio','--out',join(root,command+'-stream')],
      {input:'bad request\n',cwd:root,encoding:'utf8',timeout:10000});
    assert.equal(reply.status,0,reply.stderr);
    const response=JSON.parse(reply.stdout);
    assert.equal(response.ok,false);
    assert.equal(response.configuration.sha256,result.configuration.sha256);
  }
  defaults.commands.validate.plan='missing.json';
  save('defaults.json',defaults);
  const override=run(true,'validate',sample,'--config',file,'--jobs','1');
  assert.equal(override.jobs,1);
  assert.deepEqual(override.configuration.applied,['cases']);
  assert.equal(run(true,'validate','--plan',sample,'--config',file).jobs,2);
  assert.equal(run(false,'validate',sample,'--config',file,'--jobs','0').code,'USAGE');
  for(const bad of [{version:2,commands:{}},{version:1,commands:{assets:{optimize:true}}},
    ...[{strict:'true'},{cases:' '},{gpu:'gl'},{config:file},{jobs:2}].map(validate=>({version:1,commands:{validate}})),
    ...[{simulate:{stdio:true}},{publish:{}},{constructor:{}},{assets:{optimize:1}}].map(extra=>({version:1,commands:{validate:{},...extra}}))]) {
    const err=run(false,'validate',sample,'--config',save('bad.json',bad));
    assert.equal(err.code,'INVALID_CONFIG');
    assert.equal(err.category,'invalid');
  }
  assert.equal(run(false,'publish','unused','--config',file).code,'USAGE');
  console.log('ok   command defaults, digest, positional and flag precedence, reserved settings and type checks');
}
assert.equal(run(false,'capabilities','--schema').code,'USAGE');
assert.equal(run(false,'test','--schema').code,'USAGE');
for(const name of Object.keys(caps.commands)) {
  const info=run(true,'capabilities',name);
  assert.equal(info.subject,name);
  const {schemas}=run(true,'capabilities',name,'--schema');
  assert.equal(schemas.version,caps.protocol.version);
  assert.equal(schemas.response.properties.command.const,name);
  assert.deepEqual(schemas.response.then,caps.protocol.response.then);
  const {command,args,options}=schemas.input.properties;
  assert.equal(command.const,name);
  assert.equal(args.maxItems,info.positionals.split(' ').length);
  assert.equal(options.additionalProperties,false);
  assert.deepEqual(Object.keys(options.properties),Object.keys(info.options));
  for(const [key,spec] of Object.entries(options.properties)) {
    if(info.options[key]==='boolean') assert.equal(spec.const,true);
    else assert.equal(spec.type,'string');
  }
  if(info.options.workers) {
    assert.deepEqual(options.not.required,['jobs','workers']);
    const count=new RegExp(options.properties.workers.pattern);
    for(let i=0;i<=33;i++) assert.equal(count.test(String(i)),i>=1 && i<=32);
  }
  assert.equal(info.command,'capabilities');
  assert(Object.keys(info.details).length,name);
  assert.deepEqual(info.details,caps[name]);
  assert.equal(info.options['elapsed-budget-ms'],'string');
  assert.deepEqual(info.elapsedBudgetSpec,caps.protocol.elapsedBudget);
  assert(Object.values(info.options).every(t=>['string','boolean'].includes(t)));
  assert(!info.commands);
  for(const key of ['jobs','workers']) if(info.options[key]) {
    const error=run(false,name,'missing-plan','--'+key,'33');
    assert.equal(error.code,'USAGE');
    assert.equal(error.dir,undefined);
    assert.equal(error.option,key);
    assert.deepEqual(error.range,{min:1,max:32});
    assert.deepEqual(error.next.argv,['capabilities',name]);
  }
}
const testing=run(true,'capabilities','test');
assert.deepEqual(testing.plan,caps.plan);
assert.equal(testing.options['repair-input'],'boolean');
assert.equal(testing.options.jobs,'string');
assert.equal(testing.details.objective.defaultPlan,'explore.json');
for(const key of ['attempts','objective','workers']) assert.equal(testing.options[key],'string');
assert.equal(testing.options.gpu,undefined);
assert.equal(run(false,'capabilities','__proto__').code,'USAGE');
assert.equal(run(false,'test','nonexistent.json','--timeline').code,'USAGE');
for(const [key,...args] of [['out','--out=a','--out','b'],['jobs','--jobs='],['gpu','--gpu','gl'],
    ['diagnose','--diagnose','--diagnose']]) {
  const error=run(false,'test','nonexistent.json',...args);
  assert.equal(error.code,'USAGE');
  assert.equal(error.option,key);
  assert.deepEqual(error.next.argv,['capabilities','test']);
}
assert.deepEqual(caps.hotspots.region,caps.probe.region);
assert.deepEqual(caps.hotspots.anyView,['overdraw','light_count']);
assert.equal(caps.probe.region.size,64);
assert.equal(caps.protocol.version,1);
assert.equal(caps.protocol.response.properties.version.const,1);
for(const args of [['test','--bogus'],['inspect'],['simulate','--workers']]) {
  const error=run(false,...args);
  assert.deepEqual(error.next.argv,['capabilities',args[0]]);
  assert.equal(run(true,...error.next.argv).subject,args[0]);
}
for(const args of [['simluate'],['simluate','--help'],['help','simluate'],['simulate','--wokers=23']]) {
  const error=run(false,...args);
  const flag=args[0]==='simulate';
  assert.equal(error.option,flag?'wokers':undefined);
  assert.deepEqual(error.next,{action:'run',argv:['capabilities','simulate']});
  assert.deepEqual(error.suggestions,[{name:flag?'workers':'simulate',next:error.next}]);
}
const ambiguous=run(false,'rtest');
assert.deepEqual(ambiguous.next,{action:'inspect',field:'suggestions'});
assert.deepEqual(ambiguous.suggestions.map(s=>s.name),['retest','test']);
for(const {name,next} of ambiguous.suggestions) assert.deepEqual(next.argv,['capabilities',name]);
assert.deepEqual(run(false,'publsih','release').next.argv,['capabilities','publish']);
assert.equal(run(false,'inspect','--wokers').suggestions,undefined);
for (const args of [['unknown'],['--bogus']]) {
  const error=run(false,...args);
  assert.equal(error.command,args[0].startsWith('-')?'':args[0]);
  assert.equal(error.category,'usage');
  assert.deepEqual(error.next,{action:'run',argv:['capabilities']});
}
assert(run(true,'capabilities').predicates.includes('equalsField'));
// A cached non-host digest must never bypass the CPU-only executable check.
const stale=join(root,'stale');
writeFileSync(stale,'old build');
assert.equal(compiledDigest(stale).toString('hex'),createHash('sha256').update('old build').digest('hex'));
assert.throws(()=>compiledDigest(stale,true),{code:'UNSUPPORTED'});
const stalePlan=save('stale.json',{version:1,app:'stale',exe:stale,fields:['cw.tick'],frames:1});
assert.equal(run(false,'run',stalePlan).code,'UNSUPPORTED');
writeFileSync(stale,'CW_SIMULATE');
assert.equal(compiledDigest(stale,true).toString('hex'),createHash('sha256').update('CW_SIMULATE').digest('hex'));
writeFileSync(stale,'stale again after rebuild');
assert.throws(()=>compiledDigest(stale,true),{code:'UNSUPPORTED'});
for(const options of [['--culling'],['--views','occluder_off'],['--views','occluder_off','--occluder','Room/Box;quit'],
    ['--views','color','--occluder','Room/Box'],['--views','caster_off'],['--views','caster_off','--caster','Room/Box;quit'],
    ['--views','color','--caster','Room/Box'],['--views','light_off'],['--views','shadow_off','--light','Room/Lamp;quit'],
    ['--views','ssgi_off','--light','Room/Lamp'],['--at','violations']])
  assert.equal(run(false,'capture',sample,'--gpu','gl','--post','Root/Post',...options).code,'USAGE');
for (const commands of ['get a;get b;get c','@4 get a']) {
  const late=save('late.json',{version:1,app:'gi_room',frames:3,fields:['cw.tick'],commands});
  const error=run(false,'capture',late,'--gpu','gl','--post','Room/Post');
  assert.equal(error.code,'INVALID_PLAN');
  assert.equal(error.scheduled,4);
}
for (const at of ['2','3,3','9,4','3,','4.5','201']) {
  const result=run(false,'capture',sample,'--gpu','gl','--post','Root/Post','--at',at);
  assert.equal(result.code,'USAGE');
  assert.match(JSON.stringify(result),/--at requires increasing/);
}
for (const invalid of [{commands:'@1 why recent 1'},{commands:'@3'},{commands:'get x;'.repeat(33)},
    {limits:[{field:'cw.tick',min:1,below:1}]},{limits:[{field:'cw.tick',maxGain:-1}]}]) {
  const plan={version:1,app:'platformer3d',frames:2,fields:['cw.tick'],...invalid};
  assert.equal(run(false,'run',save('invalid-rule.json',plan)).code,'INVALID_PLAN');
}
const countdown={field:'remaining',within:2,delta:-2,when:{field:'paused',equals:0}};
for(const invalid of [{delta:0},{within:1.5},{within:0},{when:{field:'paused'}},{when:{field:'paused',atLeast:1,equals:1}},{duration:5}])
  assert.throws(()=>progressFields([{...countdown,...invalid}]),/Invalid progress/);
assert.deepEqual(progressFields([countdown]),['remaining','paused']);
const windows=[];
const step=(frame,remaining,paused=0)=>progressFailure({frame,tick:frame,state:{remaining,paused}},[countdown],windows);
assert(!step(1,10));
assert(!step(2,9));
assert(!step(3,8));
assert(!step(4,8));
assert(!step(5,8,1));
assert(!step(6,8));
assert(!step(7,7));
assert.deepEqual(step(8,8),{field:'remaining',op:'progress',within:2,delta:-2,from:6,baseline:8,actual:8,expected:6,frame:8,tick:8});
assert.equal(run(true,'docs','cw_water_river_at').items[0].header,'cartwheel/water.h');
const good=run(true,'test',sample,'--diagnose','--minimize');
assert.equal(good.review,undefined);
assert.equal(caps.test.maxTrials,128);
for(const args of [['run',sample,'--diagnose'],['test',sample,'--by-control'],
  ['test',sample,'--diagnose','--trials','3'],['test',sample,'--minimize','--trials','129']])
  assert.equal(run(false,...args).code,'USAGE');
const failedCases=save('review.json',[{},{input:[]},{input:[]}]);
const reviewed=run(false,'test',sample,'--cases',failedCases,'--jobs','3','--diagnose','--minimize');
assert.equal(reviewed.code,'ASSERTION_FAILED');
assert.equal(reviewed.failed,2);
assert.equal(reviewed.review.caseIndex,1);
assert.equal(reviewed.review.route.frame,168);
assert.equal(reviewed.review.passingCase,0);
assert.deepEqual(reviewed.review.route.comparison.differences['player.jumps'],[0,1]);
assert.equal(reviewed.review.diagnosis.comparison.firstDifference.frame,40);
const incompatible=run(false,'test',sample,'--cases',save('unrelated.json',[{assertions:[]},{input:[]}]),'--diagnose');
assert.equal(incompatible.review.passingCase,undefined);
assert.equal(incompatible.review.route.frame,168);
assert.deepEqual(reviewed.review.diagnosis.failure,reviewed.first.failure);
assert.deepEqual(JSON.parse(readFileSync(reviewed.report)).review,reviewed.review);
assert.deepEqual(run(false,...reviewed.next.argv).failure,reviewed.first.failure);
assert.equal(reviewed.review.reduction.retained,0);
assert.equal(caps.test.repairInput.maxTrials,64);
assert.equal(run(false,'test',sample,'--repair-input').code,'USAGE');
assert.equal(run(false,'test',sample,'--cases',failedCases,'--repair-input','--trials','65').code,'USAGE');
const variants=save('different-seed.json',[{seed:5},{input:[]},{}]);
const intervention=run(false,'test',sample,'--cases',variants,'--jobs','3','--diagnose',
  '--repair-input','--by-control','--save-removals');
assert.equal(intervention.code,'ASSERTION_FAILED');
assert.equal(intervention.review.passingCase,0);
const fixedInputs=intervention.review.inputRepair;
assert.equal(fixedInputs.passingCase,2);
assert.equal(fixedInputs.complete,true);
assert.deepEqual(fixedInputs.interventions.map(e=>[e.frame,e.control]),[[40,'buttons.start'],[168,'buttons.south']]);
assert.deepEqual(fixedInputs.controls.map(c=>c.failure),[intervention.first.failure,intervention.first.failure]);
assert.deepEqual(JSON.parse(readFileSync(intervention.report)).review.inputRepair,fixedInputs);
assert.equal(run(true,'run',fixedInputs.plan).last.state['player.jumps'],1);
for(const c of fixedInputs.controls) {
  const omitted=resolve(intervention.review.source,'input-repair',c.removal.run);
  assert.deepEqual(run(false,'replay',omitted).failure,intervention.first.failure);
}
const unrelated=save('no-control.json',[{seed:5},{input:[]},{assertions:[]}]);
const skipped=run(false,'test',sample,'--cases',unrelated,'--repair-input');
assert.equal(skipped.review.inputRepair.skipped,'NO_INPUT_CONTROL');
const limitedRepair=run(false,'test',sample,'--cases',failedCases,'--repair-input','--minimize',
  '--trials','1',...(process.platform==='linux'?['--timeline']:[]));
assert.equal(limitedRepair.review.inputRepair.trials,1);
assert.equal(limitedRepair.review.inputRepair.complete,false);
assert.equal(limitedRepair.review.reduction.retained,0);
assert.equal(good.last.state['player.jumps'],1);
if (process.platform==='linux') {
  const dev=run(true,'dev',sample);
  assert.equal(dev.mode,'module');
  assert.equal(dev.hashes['trace.jsonl'],good.hashes['trace.jsonl']);
  assert(run(true,'replay',dev.dir).comparison.match);
  assert(run(true,'verify',dev.dir).comparison.match);
  assert.equal(run(false,'test',sample,'--stdio').code,'USAGE');
  assert.equal(run(false,'test',sample,'--tcc').code,'USAGE');
  assert.equal(run(false,'dev',sample,'--tcc').code,'UNSUPPORTED');
  assert.equal(compilerDiagnostics('game.c:8: error: missing symbol')[0].line,8);
  const cases=save('dev-cases.json',[{},{input:[]},{}]);
  const batch=run(false,'dev',sample,'--cases',cases,'--jobs','2');
  assert.equal(batch.code,'ASSERTION_FAILED');
  assert.equal(batch.first.index,1);
  assert.equal(batch.failed,1);
  assert.equal(batch.first.failure.frame,168);
  const parity=run(false,'verify',batch.dir,'--jobs','2');
  assert.equal(parity.code,'ASSERTION_FAILED');
  assert.equal(parity.failed,1);
  assert(parity.results.every(r=>r.comparison.match));
  const rerun=run(false,'retest',batch.dir,'--jobs','2');
  assert.equal(rerun.code,'ASSERTION_FAILED');
  assert.equal(rerun.repaired,0);
  assert.equal(rerun.first.repair.previousFailure.frame,168);
  const rapid=run(false,'retest',parity.dir,'--dev','--jobs','2');
  assert.equal(rapid.code,'ASSERTION_FAILED');
  assert.equal(rapid.first.repair.previousFailure.frame,168);
  assert(rapid.results.every(r=>r.mode==='module' && r.comparison.match));
  assert.equal(run(false,'retest',rapid.first.dir,'--dev').failure.frame,168);
  assert.equal(batch.results[0].hashes['trace.jsonl'],good.hashes['trace.jsonl']);
  assert.deepEqual(batch.results[0].hashes,batch.results[2].hashes);
  assert.equal(run(false,'dev',sample,'--cases',cases,'--stdio').code,'USAGE');
  assert.equal(run(false,'dev',sample,'--jobs','2').code,'USAGE');
}
const nativeCases=save('native-cases.json',[{}, {seed:8}]);
const nativeBatch=run(true,'test',sample,'--cases',nativeCases,'--jobs','3');
assert.equal(nativeBatch.jobs,2);
assert.equal(nativeBatch.results[0].binary,good.binary);
const strictBatch=run(true,'verify',nativeBatch.dir,'--jobs','2','--decisions');
assert.equal(strictBatch.failed,0);
assert(strictBatch.results.every(r=>r.comparison.stateMatch && r.comparison.decisions.complete));
assert.equal(run(false,'run',sample,'--decisions').code,'USAGE');
assert.equal(run(false,'retest',nativeBatch.dir).code,'NO_FAILURE');
assert.equal(run(false,'test',sample,'--cases',nativeCases,'--jobs','33').code,'USAGE');
for(const frames of [1,2]) {
  const first=run(true,'run',save('first.json',{version:1,app:'platformer3d',frames,
    fields:['level.ticks'],input:[{frame:1,buttons:['start']}]}));
  const history=JSON.parse(readFileSync(join(first.dir,'events.json'),'utf8'));
  assert(history.events.some(e=>e.frame===0 && e.kind==='action' && e.subject==='start' && e.detail==='pressed'));
}
const controls=run(true,'actions',sample);
const jump=controls.controls.actions.find(a=>a.name==='jump');
assert.deepEqual(jump.choices[0].input,{keys:['k']});
assert(jump.choices.find(c=>c.binding==='key:space').alsoBound.includes('start'));
const other=run(true,'actions',sample,'--seat','1').controls;
assert.deepEqual(other.actions.find(a=>a.name==='jump').choices[0].input,{pad2:{buttons:['south']}});
assert.equal(run(false,'actions',sample,'--seat','8').code,'USAGE');
writeFileSync(join(controls.dir,'actions.json'),'{}');
assert.equal(run(false,'inspect',controls.dir,'1').code,'ARTIFACT_CHANGED');
assert.equal(run(true,'inspect',good.dir,168).state['level.ticks'],128);
assert.equal(run(true,'replay',good.dir,'--build-dir',resolve('build/native')).comparison.frames,200);
assert.equal(run(false,'retest',good.dir).code,'NO_FAILURE');
assert.equal(run(false,'test',sample,'--build-dir','x').code,'USAGE');
assert.equal(run(false,'replay',good.dir,'--build-dir','unknown').code,'NO_EXECUTABLE');
assert.equal(run(true,'verify',good.dir).comparison.match,true);
assert(run(true,'diagnose',good.dir).events.some(e=>e.detail==='ground jump'));
{
  const preview=(tail,...extra)=>run(true,'branch',good.dir,'167',save('preview.json',tail),'--dry-run',...extra);
  const miss=preview([]);
  assert.equal(miss.dir,undefined);
  const remote=join(root,'foreign');
  cpSync(good.dir,remote,{recursive:true});
  const file=join(remote,'plan.json'),report=join(remote,'report.json');
  save("foreign/plan.json",{...JSON.parse(readFileSync(file)),project:'/remote',build:'/remote/.cwbuild/sdk-linux-x64',exe:'/remote/game'});
  assert.equal(run(false,'branch',remote,167,'preview.json','--dry-run').code,'ARTIFACT_CHANGED');
  const data=JSON.parse(readFileSync(report));
  data.hashes['plan.json']=createHash('sha256').update(readFileSync(file)).digest('hex');
  save("foreign/report.json",data);
  assert.deepEqual(run(true,'branch',remote,167,'preview.json','--dry-run'),miss);
  assert.equal(miss.changedFrames,22);
  assert.equal(miss.lastFrame,189);
  assert.deepEqual(miss.held,{'axes.ly':{since:60,value:-1}});
  assert.deepEqual(miss.first,{frame:168,controls:[{key:'buttons.south',entry:null,reference:{value:true,since:168}}]});
  const same=[{frame:168,buttons:['south'],axes:{ly:-1}},{frame:190,axes:{ly:-1}}];
  assert.equal(preview(same).changedFrames,0);
  const impulse=preview([...same,{frame:191,axes:{ly:-1},text:'x',wheel:1}]);
  assert.equal(impulse.changedFrames,1);
  assert.equal(impulse.first.impulses.entry.wheel.y,1);
  assert.equal(impulse.first.impulses.entry.text,'x');
  assert.equal(preview([{frame:168}]).changedFrames,33);
  for(const event of [{frame:167},{frame:201},{frame:168,typo:true},{frame:168,buttons:['typo']}])
    for(const mode of [[],['--dry-run']])
      assert.equal(run(false,'branch',good.dir,167,save('preview.json',[event]),...mode).code,'INVALID_PLAN');
  assert.equal(run(false,'branch',good.dir,0,'preview.json','--dry-run','--out','invalid').code,'USAGE');
}
const bad=run(false,'branch',good.dir,'167',save('tail.json',[]));
assert.equal(bad.code,'ASSERTION_FAILED');
assert.deepEqual(bad.next,{action:'run',argv:['diagnose',bad.dir,'--offline']});
assert.equal(run(true,...bad.next.argv).observation.frame,168);
assert.equal(bad.comparison.frames,167);
assert.deepEqual(bad.failure,{field:'player.jumps',frame:168,tick:168,op:'equals',expected:1,actual:0});
assert.equal(run(true,'diagnose',bad.dir).observation.frame,168);
assert.equal(run(true,'capabilities','why').details.window.maxEventsPerRun,64);
for(const from of [0,201,'invalid','1.5'])
  assert.equal(run(false,'why',good.dir,200,'--from',from).code,'FRAME_NOT_FOUND');
// No new scripted inputs here. The press predates the window.
const heldRange=run(true,'why',bad.dir,189,'--against',good.dir,'--from',180);
assert.equal(heldRange.window.input.count,0);
assert.equal(heldRange.window.firstEvent.frame,181);
assert.equal(heldRange.window.firstEvent.before.kind,"transition");
assert.match(heldRange.window.firstEvent.before.detail,/ground -> fall/);
assert.deepEqual(heldRange.held,{'axes.ly':{value:-1,since:60}});
assert.deepEqual(heldRange.comparison.held,heldRange.window.input.referenceHeldAtStart);
assert.deepEqual(heldRange.window.input.heldDifferences,{
  count:10,first:{frame:180,controls:[{key:'buttons.south',entry:null,reference:{since:168,value:true}}]},
  lastFrame:189
});
assert.equal(run(true,'why',bad.dir,200,'--against',good.dir,'--from',180).window.input.heldDifferences.count,10);
const arc=run(true,'why',good.dir,200,'--from',168,'--field','player.jumps').window;
assert.equal(arc.input.count,2);
assert.equal(arc.input.first.frame,168);
assert.equal(arc.input.last.frame,190);
assert.deepEqual(Object.keys(arc.observations),['player.jumps']);
assert.equal(arc.observations['player.jumps'].first.previous,0);
assert(arc.recording.complete && !arc.recording.omitted);
assert(arc.recording.events.some(e=>e.kind==='decision' && e.detail==='ground jump'));
assert(arc.recording.events.some(e=>e.kind==='animation' && e.detail==='fall' && e.frame===190));
const divergence=run(true,'why',bad.dir,200,'--from',160,'--against',good.dir).window;
assert.equal(divergence.firstEvent.frame,168);
assert.equal(divergence.firstEvent.before,null);
assert.equal(divergence.firstEvent.after.detail,'pad:south');
assert.equal(divergence.input.first.reference.frame,168);
assert.equal(divergence.observations['player.jumps'].count,33);
const quiet=run(true,'why',good.dir,200,'--from',200).window;
assert.equal(quiet.recording.count,0);
assert.equal(quiet.observations['level.ticks'].count,1);
const whyJump=run(true,'why',bad.dir,168,'--against',good.dir);
const whyDelayed=run(true,'why',bad.dir,200,'--against',good.dir,'--field','player.jumps').history;
assert.equal(whyDelayed.recent[0].frame,168);
assert.equal(whyDelayed.routes.at(-1).frame,168);
assert.equal(whyDelayed.routes.at(-1).comparison.actions.find(a=>a.name==='jump').decisions[0].detail,'ground jump');
assert.equal(run(false,'why',good.dir,168,'--field','unknown').code,'MISSING_FIELD');
const moving=run(true,'why',good.dir,200,'--field','level.ticks').history;
assert.equal(moving.recent.length,8);
assert(moving.total>8);
assert.equal(whyJump.inputRecorded,false);
assert.equal(whyJump.comparison.inputRecorded,true);
assert.equal(whyJump.comparison.firstEvent.after.detail,'pad:south');
assert.deepEqual(whyJump.comparison.differences['player.jumps'],[0,1]);
assert.deepEqual(whyJump.comparison.changed['player.jumps'],[0,1]);
const action=whyJump.comparison.actions.find(a=>a.name==='jump');
assert.equal(action.seat,0);
assert.equal(action.bindings[0].devices[0],whyJump.comparison.firstEvent.after.id);
assert.equal(action.edges[0].edge,'pressed');
assert.equal(action.decisions[0].detail,'ground jump');
assert.equal(run(false,'why',controls.dir,1).code,'ARTIFACT_CHANGED');
assert.equal(run(false,'why',good.dir,0).code,'FRAME_NOT_FOUND');
assert.equal(run(false,'why',good.dir,201).code,'FRAME_NOT_FOUND');
assert.equal(run(false,'why',good.dir,168,'--out','changed').code,'USAGE');
const offline=(dir,...args)=>run(true,'diagnose',dir,'--offline',...args);
const diagnosis=offline(bad.dir,'--against',good.dir);
assert(diagnosis.offline && !diagnosis.dir);
assert.deepEqual(diagnosis.failure,bad.failure);
assert.equal(diagnosis.observation.frame,168);
const diagnosedWindow=run(true,...diagnosis.next.argv);
assert.deepEqual(diagnosedWindow.history.routes,whyDelayed.routes);
assert.equal(diagnosedWindow.window.from,168);
const categories=diagnosis.comparison.decisions.firstByKind;
assert.deepEqual(diagnosedWindow.window.firstByKind,categories);
for(const [kind,detail] of Object.entries({device:'pad:south',decision:'ground jump',physics:'left floor',animation:'jump'})) {
  assert.equal(categories[kind].frame,168);
  assert.equal(categories[kind].before,null);
  assert.equal(categories[kind].after.detail,detail);
}
assert.equal(categories.contact,undefined);
assert.equal(run(true,...offline(bad.dir).next.argv).history.total,0);
assert.equal(offline(good.dir).next,undefined);
assert.deepEqual(diagnosis.comparison.firstDifference.fields['player.jumps'],[0,1]);
assert.equal(diagnosis.comparison.firstInput.frame,168);
assert.equal(diagnosis.comparison.firstInput.before,null);
assert(diagnosis.comparison.history.atEdit.events.some(e=>e.detail==='ground jump'));
assert.equal(offline(good.dir).observation.frame,200);
assert.equal(run(false,'diagnose',bad.dir,'--offline','--against',bad.dir).code,'NO_PASS');
assert.equal(run(false,'diagnose',bad.dir,'--against',good.dir).code,'USAGE');
assert.equal(run(false,'diagnose',bad.dir,'--offline','--out','invalid').code,'USAGE');
assert.equal(run(false,'replay',bad.dir,'--offline').code,'USAGE');
// A proposed rule set is independent of the recorded verdict and cannot
// inject a plan or change inputs. The original receipt remains intact.
const beforeCheck=readFileSync(join(bad.dir,'report.json'));
{
  const jump={field:'player.jumps',equals:1}, idle={...jump,equals:0};
  const rules=[
    {op:'response',when:{field:'level.ticks',equals:127},then:jump,within:1},
    {op:'sequence',steps:[idle,jump],by:168},
    {op:'transitions',field:jump.field,allow:[[0,1]]},
    {op:'dwell',when:idle,min:167,max:167},
    {op:'cooldown',when:jump,spacing:30}
  ];
  const test=(ok,dir,temporal)=>run(ok,'check',dir,save('temporal.json',{temporal}));
  assert(test(true,good.dir,rules).offline);
  const pending=test(true,good.dir,[
    {...rules[0],when:jump,then:idle,within:40},
    {...rules[3],when:jump,min:40,max:50},
    {...rules[4],from:201}
  ]);
  assert.deepEqual(pending.pendingTemporal,[
    {rule:0,op:'response',trigger:168,by:208},
    {rule:1,op:'dwell',since:168,through:207},
    {rule:2,op:'cooldown',from:201}
  ]);
  const strictPending=run(false,'check',good.dir,join(root,'temporal.json'),'--strict');
  assert.equal(strictPending.code,'PENDING_TEMPORAL');
  assert.equal(strictPending.next.field,'pendingTemporal');
  assert.deepEqual(strictPending.pendingTemporal,pending.pendingTemporal);
  assert.equal(test(true,good.dir,[{...rules[2],from:168,allow:[]}]).pendingTemporal,undefined);
  assert.equal(test(false,good.dir,[{...rules[1],from:168}]).code,'INVALID_PLAN');
  assert.equal(test(false,bad.dir,rules).failure.trigger,167);
  assert.equal(test(false,bad.dir,[rules[1]]).failure.step,1);
  assert.equal(test(false,good.dir,[{...rules[2],allow:[]}]).failure.from,0);
  assert.equal(test(false,good.dir,[{...rules[3],min:168,max:200}]).failure.actual,167);
  assert.equal(test(false,bad.dir,[rules[3]]).failure.frame,168);
  assert.equal(test(false,good.dir,[{...rules[4],spacing:0}]).code,'INVALID_PLAN');
  assert.equal(test(false,good.dir,[{...rules[1],by:201}]).code,'INVALID_PLAN');
  const evaluate=(rule,values,windows=[])=>{
    const plan={assertions:[],temporal:[rule]};
    for(const [i,v] of values.entries()) {
      const failure=replayFailure({frame:i+1,tick:i+1,state:{'player.jumps':v,'level.ticks':0}},plan,windows);
      if(failure) return failure;
    }
  };
  assert.equal(evaluate(rules[4],[1,1,0,1]).actual,3);
  assert.equal(evaluate({...rules[4],spacing:3},[1,1,0,1]),undefined);
  assert.equal(evaluate({...rules[0],when:jump,within:2,then:rules[0].when},[1,0,1]).trigger,1);
  assert.equal(evaluate({...rules[1],steps:[jump,jump],by:2},[1,0]).step,1);
}
const noJump=save('no-jump.json',{assertions:[{frame:168,field:'player.jumps',equals:0}]});
const checked=run(true,'check',bad.dir,noJump);
assert(checked.offline && !checked.dir && checked.frames===200);
assert.equal(checked.trace,bad.hashes['trace.jsonl']);
const mismatchCheck=run(false,'check',good.dir,noJump);
assert.equal(mismatchCheck.code,'ASSERTION_FAILED');
assert.equal(mismatchCheck.failure.frame,168);
assert.equal(run(true,...mismatchCheck.next.argv).state['player.jumps'],1);
const stuck=run(false,'check',bad.dir,save('deadline.json',{
  progress:[{field:'player.jumps',from:167,within:1,delta:1}]}));
assert.equal(stuck.failure.op,'progress');
assert.equal(stuck.observation.frame,168);
assert.equal(run(false,'check',good.dir,save('cap.json',{
  limits:[{field:'player.jumps',max:0}]})).failure.frame,168);
assert.deepEqual(run(false,'check',bad.dir,save('missing.json',{
  limits:[{field:'unrecorded',min:0}]})).missing,['unrecorded']);
for (const invalid of [{},{limits:[]},{input:[],limits:[{field:'player.jumps',min:0}]}])
  assert.equal(run(false,'check',good.dir,save('invalid-check.json',invalid)).code,'INVALID_PLAN');
assert.equal(run(false,'check',bad.dir,noJump,'--out','unused').code,'USAGE');
assert.deepEqual(readFileSync(join(bad.dir,'report.json')),beforeCheck);
const unchanged=run(false,'retest',bad.dir);
assert.equal(unchanged.code,'ASSERTION_FAILED');
assert.equal(unchanged.repair.fixed,false);
assert.deepEqual(unchanged.failure,bad.failure);
assert.equal(unchanged.comparison.match,true);
const altered=JSON.parse(readFileSync(join(unchanged.dir,'report.json')));
altered.failure.frame++;
writeFileSync(join(unchanged.dir,'report.json'),JSON.stringify(altered));
assert.equal(run(false,'diagnose',unchanged.dir,'--offline').code,'ARTIFACT_CHANGED');
assert.equal(run(false,'retest',unchanged.dir).code,'ARTIFACT_CHANGED');
assert.equal(run(false,'explain',bad.dir).code,'USAGE');
assert.equal(run(false,'explain',good.dir,'--against',good.dir).code,'NO_FAILURE');
assert.equal(run(false,'explain',bad.dir,'--against',bad.dir).code,'NO_PASS');
// A partial frame preserves held inputs but never repeats wheel/text impulses.
// Named and numeric aliases for a key have the same physical identity.
{
  const held={frame:1,buttons:['south'],keys:['enter','a'],axes:{rx:0.5},wheel:3,text:'old',
    mouse:{x:3,y:5,buttons:['right']},pad3:{buttons:['east'],axes:{ly:0.5}},
    touches:[{id:2,x:40,y:50}]};
  const after={frame:4,keys:[40,'b'],axes:{lx:1},wheel:{x:1,y:2},text:'next',
    mouse:{x:7,y:9,buttons:['left']},pad3:{buttons:['west'],axes:{ly:1}},
    touches:[{id:1,x:2,y:3}]};
  const edit={frame:4,before:null,after};
  const parts=controlEdits([held],[edit]);
  assert.deepEqual(records(parts),[edit]);
  const pick=(...ids)=>records(parts.filter(e=>ids.includes(e.control)))[0].after;
  const selected=pick('keys.a','buttons.south','mouse.y','mouse.buttons.left','pad3.axes.ly','touches.2','axes.rx');
  assert.deepEqual(selected,{frame:4,buttons:[],keys:['enter'],axes:{rx:0},
    mouse:{x:3,y:9,buttons:['right','left']},pad3:{buttons:['east'],axes:{ly:1}},touches:[]});
  assert.deepEqual(pick('wheel.x').wheel,{x:1});
  assert.deepEqual(pick('pad3.buttons.west').pad3.buttons,['east','west']);
  assert.deepEqual(pick('touches.1').touches,[...held.touches,after.touches[0]]);
  assert.equal(held.mouse.y,5);
  assert(!parts.some(p=>p.control==='keys.enter'||p.control==='keys.40'));
}
const why=run(true,'explain',bad.dir,'--against',good.dir);
assert.equal(why.initial,2);
assert.equal(why.retained,1);
assert(why.complete);
assert.deepEqual(why.edits,[{frame:168,before:null,after:{frame:168,buttons:['south'],axes:{ly:-1}}}]);
assert.deepEqual(why.controls,[{without:168,failure:bad.failure}]);
assert.deepEqual(why.firstDifference.fields,{'player.jumps':[0,1]});
assert.equal(why.onsets[0].frame,168);
assert(why.history.edited.events.some(e=>e.detail==='ground jump'));
assert.equal(why.history.edited.atEdit.recovered,false);
assert(why.history.edited.atEdit.events.some(e=>e.detail==='ground jump'));
assert.equal(run(true,'replay',why.dir).comparison.frames,200);
// Simultaneous inputs on one frame. Only the jump button is needed.
// The movement axis was held before frame 168 and must stay held.
const noisy=run(true,'branch',bad.dir,'167',save('noisy.json',[{
  frame:168,buttons:['l','south','r'],keys:['b','f7'],axes:{ly:-1,rx:0.6},
  pad2:{buttons:['south']},mouse:{x:34,y:57,buttons:['left']},wheel:2,text:'x',touches:[{id:2,x:1,y:1}]
}]));
assert.equal(run(false,'diagnose',bad.dir,'--by-control').code,'USAGE');
const isolated=run(true,'explain',bad.dir,'--against',noisy.dir,'--by-control');
assert.equal(isolated.initial,11);
assert.equal(isolated.retained,1);
assert(isolated.complete);
assert.deepEqual(isolated.edits,why.edits);
assert.deepEqual(isolated.interventions,[{frame:168,control:'buttons.south',from:false,to:true}]);
assert.deepEqual(isolated.controls,[{without:168,control:'buttons.south',failure:bad.failure}]);
assert.equal(run(true,'replay',isolated.dir).comparison.frames,200);
if(process.platform==='linux') {
  const fast=run(true,'explain',bad.dir,'--against',noisy.dir,'--by-control','--timeline');
  for(const key of ['edits','interventions','controls','onsets','firstDifference','trials','complete'])
    assert.deepEqual(fast[key],isolated[key]);
}
const short=run(true,'explain',bad.dir,'--against',noisy.dir,'--by-control','--trials','1');
assert(!short.complete && short.trials===1);
assert.equal(run(true,'replay',short.dir).comparison.frames,200);
console.log('ok   isolated a jump within a single multi-device input frame and verified the removal control');
// More than 64 events can hide the click even with zero ring evictions.
{
  function pointer(x,frame=120) {
    const input=[{frame:3,mouse:{x,y:37,buttons:['left']}},{frame:4,mouse:{x:80,y:37}}];
    for(let frame=6;frame<=100;frame++)
      input.push({frame,mouse:{x:180,y:37,buttons:frame%2?[]:['left']}});
    return save('pointer-'+x+'.json',{version:1,app:'ui_interact',frames:120,input,fields:['pressed'],
      assertions:[{frame,field:'pressed',equals:1}]});
  }
  const hit=run(true,'test',pointer(80)),miss=run(false,'run',pointer(180));
  const deviceTest=run(true,'run',save('device-edges.json',{version:1,app:'ui_interact',frames:4,fields:['pressed'],
    input:[{frame:1,keys:['q'],axes:{rx:1},touches:[{id:1,x:904,y:621}],wheel:1,
      mouse:{x:80,y:37,buttons:['left']}},{frame:3,axes:{rx:-1}}]}));
  const devices=frame=>run(true,'why',deviceTest.dir,frame).events.filter(e=>e.kind==='device').map(e=>e.detail);
  assert.deepEqual(devices(1),['key:q','mouse:left','wheel:up','slot 1','axis:rx+']);
  assert.deepEqual(devices(2),[]);
  assert.deepEqual(devices(3),['axis:rx-']);
  assert.equal(run(false,'why',good.dir,1,'--against',hit.dir).code,'INCOMPATIBLE_RUNS');
  const persistent=run(true,'why',deviceTest.dir,2).held;
  assert.deepEqual(Object.keys(persistent).sort(),['axes.rx','keys.20','mouse.buttons.left','mouse.x','mouse.y',
    'touches.1.down','touches.1.x','touches.1.y']);
  assert.deepEqual(run(true,'why',deviceTest.dir,4).held,{'axes.rx':{value:-1,since:3}});
  const heldDevices=(name,key)=>run(true,'run',save(name,{version:1,app:'ui_interact',frames:5,fields:['pressed'],
    input:[{frame:1,keys:['enter'],pad2:{buttons:['east'],axes:{lx:.5}},text:'test',wheel:2},
      {frame:2,keys:[key],pad2:{buttons:['east'],axes:{lx:.5}},touches:[{id:1,x:8,y:7}]},
      {frame:3,keys:[40],pad2:{},touches:[{id:1,x:9,y:7}]},{frame:5}]}));
  const named=heldDevices('named-held.json','return'),numbered=heldDevices('numeric-held.json',40);
  const alias=run(true,'why',named.dir,4,'--from',1,'--against',numbered.dir);
  assert.equal(alias.window.input.count,1);
  assert.equal(alias.window.input.heldDifferences.count,0);
  assert.deepEqual(alias.held,{'keys.40':{value:true,since:1},'pad2.connected':{value:true,since:1},
    'touches.1.down':{value:true,since:2},'touches.1.x':{value:9,since:3},'touches.1.y':{value:7,since:2}});
  assert.deepEqual(alias.window.input.heldAtStart['pad2.axes.lx'],{value:.5,since:1});
  assert.deepEqual(run(true,'why',named.dir,5).held,{});
  const whyClick=run(true,'why',miss.dir,120,'--against',hit.dir,'--field','pressed').history;
  assert.equal(whyClick.mode,'differences');
  assert.equal(whyClick.total,1);
  assert.equal(whyClick.recent[0].frame,4);
  assert.equal(whyClick.recent[0].through,120);
  assert.deepEqual(whyClick.inputRange,{first:3,last:3});
  assert.deepEqual(whyClick.routes.map(r=>r.frame),[3,4]);
  assert.equal(whyClick.routes[0].ui[0].path,'/root/Root/Check');
  assert.equal(whyClick.routes[0].comparison.ui[0].path,'/root/Root/Click');
  const laterClick=JSON.parse(readFileSync(pointer(180)));
  for(const e of laterClick.input) if(e.frame===6 || e.frame===7) e.mouse.x=80;
  const caughtUp=run(true,'run',save('later.json',laterClick));
  const rejoined=run(true,'why',caughtUp.dir,120,'--against',hit.dir,'--field','pressed');
  assert.deepEqual(rejoined.comparison.differences,{});
  const transient=run(true,'why',caughtUp.dir,120,'--from',3,'--against',hit.dir).window;
  assert.equal(transient.observations.pressed.count,3);
  assert.equal(transient.observations.pressed.last.frame,6);
  assert.deepEqual(rejoined.history.recent.map(e=>[e.frame,e.through]),[[4,6]]);
  assert.deepEqual(rejoined.history.inputRange,{first:3,last:3});
  const solo=run(true,'why',hit.dir,120,'--field','pressed').history;
  assert.deepEqual(solo.inputRange,{first:3,last:4});
  assert.equal(solo.recent[0].previous,0);
  assert.equal(solo.recent[0].value,1);
  assert.equal(run(true,'why',hit.dir,120,'--against',hit.dir,'--field','pressed').history.total,0);
  const route=run(true,'why',miss.dir,3,'--against',hit.dir);
  assert.equal(route.ui[0].result,'handled');
  assert.equal(route.ui[0].path,'/root/Root/Check');
  assert.equal(route.comparison.ui[0].path,'/root/Root/Click');
  assert.deepEqual(run(true,'why',hit.dir,4).changed.pressed,[0,1]);
  // Both pointer coordinates must change on the same frame. A separate
  // failed run should preserve the other coordinate of the repaired click.
  const outside=JSON.parse(readFileSync(pointer(180)));
  outside.input[0].mouse.y=220;
  const off=run(false,'run',save('outside.json',outside));
  const routed=await record(openRun(off.dir).plan,mkdtempSync(join(root,'routing-')),
    {reference:openRun(miss.dir),decisions:true});
  assert(routed.comparison.stateMatch && !routed.comparison.match);
  assert.equal(routed.comparison.decisions.firstDifference.frame,3);
  assert.equal(routed.comparison.decisions.firstDifference.before.subject,'/root/Root/Check');
  assert.equal(run(false,'diagnose',off.dir,'--save-removals').code,'USAGE');
  const pair=run(true,'explain',off.dir,'--against',hit.dir,'--by-control','--save-removals','--decisions');
  assert.deepEqual(pair.decisionReplay,{originals:2,repair:1,removals:2});
  assert(pair.complete);
  assert.deepEqual(pair.controls.map(c=>c.control),['mouse.x','mouse.y']);
  for (const [i,{without,removal,failure}] of pair.controls.entries()) {
    assert.equal(without,3);
    assert.equal(failure.frame,120);
    assert.equal(removal.decisions.firstDifference.frame,3);
    assert.equal(removal.firstDifference.frame,4);
    assert.deepEqual(removal.firstDifference.fields.pressed,[0,1]);
    const path=join(pair.dir,removal.run);
    const {mouse}=JSON.parse(readFileSync(join(path,'plan.json'))).input[0];
    assert.deepEqual([mouse.x,mouse.y],i?[80,220]:[180,37]);
    const evidence=offline(path,'--against',pair.dir);
    assert.deepEqual(evidence.failure,failure);
    assert.deepEqual(evidence.comparison.decisions,removal.decisions);
    const proof=run(true,...removal.why).window;
    assert.equal(proof.from,3);
    assert.equal(proof.through,120);
    assert.equal(proof.firstByKind.ui.frame,3);
    assert.equal(proof.firstByKind.ui.after.subject,'/root/Root/Click');
    assert.equal(proof.firstByKind.device,undefined);
    assert.deepEqual(proof.firstByKind,removal.decisions.firstByKind);
    assert.deepEqual(run(true,...evidence.next.argv).window.firstByKind,proof.firstByKind);
  }
  const why=run(true,'explain',miss.dir,'--against',hit.dir,'--by-control');
  assert.equal(why.failure.frame,120);
  assert.equal(why.firstDifference.frame,4);
  assert.deepEqual(why.interventions,[{frame:3,control:'mouse.x',from:180,to:80}]);
  for(const [side,widget] of [['failed','Check'],['edited','Click']]) {
    const {events,evicted,incomplete,atEdit}=why.history[side];
    assert.equal(events.length,24);
    assert.equal(evicted,0);
    assert(!incomplete && !atEdit.recovered && !atEdit.possiblyTruncated);
    assert.equal(atEdit.frame,3);
    assert.deepEqual(atEdit.events.map(e=>[e.frame,e.kind,e.subject]),
      [[2,'device','mouse'],...['focus','ui'].map(kind=>[2,kind,'/root/Root/'+widget])]);
  }
  const earlyHit=run(true,'run',pointer(80,5)),earlyMiss=run(false,'run',pointer(180,5));
  // Releasing a mouse button over a widget commits the click. A
  // frame deletion holds the button down and cannot reproduce it.
  const clicked=run(false,'run',save('click.json',{
    version:1,app:'ui_interact',frames:5,fields:['pressed'],
    input:[{frame:3,mouse:{x:80,y:37,buttons:['left','middle']}},
           {frame:4,mouse:{x:80,y:37},keys:['g']}],
    assertions:[{frame:5,field:'pressed',equals:0}]
  }));
  const click=run(true,'minimize',clicked.dir,'--by-control');
  assert(click.complete);
  const gesture=JSON.parse(readFileSync(click.plan)).input;
  assert.equal(gesture.length,2);
  assert.deepEqual(gesture[0].mouse.buttons,['left']);
  assert(!gesture[1].keys && !gesture[1].mouse?.buttons);
  assert.deepEqual(run(false,'run',click.plan).failure,clicked.failure);
  const originalReport=join(clicked.dir,'report.json');
  const edited=JSON.parse(readFileSync(originalReport));
  edited.failure.frame--;
  writeFileSync(originalReport,JSON.stringify(edited));
  assert.equal(run(false,'minimize',clicked.dir).code,'ARTIFACT_CHANGED');
  const saved=offline(earlyMiss.dir,'--against',earlyHit.dir);
  assert.equal(saved.comparison.firstDifference.frame,4);
  assert(saved.comparison.decisions.complete);
  assert.equal(saved.comparison.decisions.firstDifference.frame,3);
  assert.equal(saved.comparison.decisions.firstDifference.before.subject,'/root/Root/Check');
  assert.equal(saved.comparison.decisions.firstDifference.after.subject,'/root/Root/Click');
  assert.equal(saved.observation.frame,5);
  assert(!saved.incomplete && !saved.atEdit.possiblyTruncated && !saved.comparison.history.atEdit.possiblyTruncated);
  assert.deepEqual(saved.atEdit.events,why.history.failed.atEdit.events);
  assert.deepEqual(saved.comparison.history.atEdit.events,why.history.edited.atEdit.events);
  assert(saved.events.every(e=>e.frame<5));
  assert.equal(run(false,'diagnose',earlyMiss.dir,'--offline','--against',hit.dir).code,'INCOMPATIBLE_RUNS');
  const early=run(true,'explain',earlyMiss.dir,'--against',earlyHit.dir);
  for(const side of ['failed','edited']) {
    const h=early.history[side];
    assert(!h.incomplete && !h.atEdit.recovered);
    assert.deepEqual(h.atEdit.events,why.history[side].atEdit.events);
    assert(h.events.some(e=>e.frame===3 && e.kind==='ui'));
  }
  // Recreate a recording with only the old 64-event tail. No
  // decisions should be invented for a click outside the saved tail.
  const legacy=JSON.parse(readFileSync(join(earlyMiss.dir,'events.json')));
  const path=join(earlyMiss.dir,'events.json'), file=join(earlyMiss.dir,'report.json');
  // A different handler can leave all observed fields unchanged.
  const swapped=structuredClone(legacy);
  swapped.prefix.find(e=>e.kind==='ui').subject='/root/Root/Elsewhere';
  writeFileSync(path,JSON.stringify(swapped));
  const receiptWithSwap=JSON.parse(readFileSync(file));
  receiptWithSwap.hashes['events.json']=createHash('sha256').update(readFileSync(path)).digest('hex');
  writeFileSync(file,JSON.stringify(receiptWithSwap));
  const unstable=run(false,'explain',earlyMiss.dir,'--against',earlyHit.dir,'--decisions');
  assert.equal(unstable.code,'DIVERGED');
  assert(unstable.comparison.stateMatch);
  assert.equal(unstable.comparison.reason,'decision');
  delete legacy.prefix;
  writeFileSync(path,JSON.stringify(legacy));
  const report=JSON.parse(readFileSync(file));
  report.hashes['events.json']=createHash('sha256').update(readFileSync(path)).digest('hex');
  writeFileSync(file,JSON.stringify(report));
  const old=offline(earlyMiss.dir,'--against',earlyHit.dir);
  assert(old.incomplete && old.atEdit.possiblyTruncated && !old.comparison.decisions.complete);
  assert.equal(old.comparison.decisions.firstDifference,null);
  const incomplete=run(false,'explain',earlyMiss.dir,'--against',earlyHit.dir,'--decisions');
  assert.equal(incomplete.code,'DIVERGED');
  assert.equal(incomplete.comparison.reason,'incomplete-history');
  assert(run(true,'explain',earlyMiss.dir,'--against',earlyHit.dir).history.failed.atEdit.recovered);
  // The only changed click is after the prefix and before the final tail.
  function longClicks(x,frames=5300) {
    return save('long-'+x+'.json',{version:1,app:'ui_interact',frames,fields:['pressed'],
      assertions:[{frame:frames,field:'pressed',equals:1}],
      input:Array.from({length:frames},(_,i)=>({frame:i+1,mouse:{
        x:i===4800 || i===4801 ? x : 180,y:37,buttons:i%2?[]:['left']}}))});
  }
  for (const frames of [4159,4160]) {
    // Each pair of frames records a button press and two UI deliveries.
    // Add one unbound stick crossing to hit the exact tail boundary.
    const fixture=JSON.parse(readFileSync(longClicks(180,2772)));
    fixture.input[0].axes={rx:1};
    if (frames===4160) fixture.input[0].axes.ry=1;
    const edge=run(false,'run',save('boundary-'+frames+'.json',fixture));
    const saved=JSON.parse(readFileSync(join(edge.dir,'events.json')));
    assert.equal(saved.events.at(-1).id,frames);
    assert.equal(saved.stream,frames===4160 ? 1 : undefined);
    assert.equal(offline(edge.dir).missingEvents,0);
  }
  const many=run(false,'run',longClicks(180)),correct=run(true,'run',longClicks(80));
  const mid=run(true,'why',many.dir,4801,'--against',correct.dir);
  const delayedRoute=()=>run(true,'why',many.dir,5300,'--against',correct.dir,'--field','pressed').history;
  const delayed=delayedRoute();
  assert.deepEqual(delayed.inputRange,{first:4801,last:4802});
  assert.equal(delayed.routes[0].comparison.ui[0].path,'/root/Root/Click');
  assert(mid.complete && mid.comparison.complete);
  assert.equal(mid.ui[0].path,'/root/Root/Check');
  assert.equal(mid.comparison.ui[0].path,'/root/Root/Click');
  const interval=()=>run(true,'why',many.dir,5300,'--from',4700,'--against',correct.dir).window;
  const full=interval();
  assert.equal(full.recording.events.length,64);
  assert.equal(full.recording.count,full.recording.omitted+64);
  assert.equal(full.firstEvent.frame,4801);
  assert.equal(full.firstByKind.ui.frame,4801);
  assert.equal(full.firstByKind.device,undefined);
  assert.equal(full.firstEvent.after.subject,'/root/Root/Click');
  assert.equal(full.observations.pressed.first.frame,4802);
  const strict=run(true,'replay',correct.dir,'--decisions');
  assert.deepEqual(strict.comparison.decisions,{complete:true,firstDifference:null});
  const all=offline(many.dir,'--against',correct.dir);
  assert(!all.incomplete && all.missingEvents===0 && all.comparison.decisions.complete);
  assert.equal(all.comparison.decisions.firstDifference.frame,4801);
  assert.equal(all.atEdit.frame,4801);
  assert(all.atEdit.events.some(e=>e.subject==='/root/Root/Check'));
  assert(all.comparison.history.atEdit.events.some(e=>e.subject==='/root/Root/Click'));
  assert.equal(all.events.length,32);
  assert.equal(all.omitted+32,all.events.at(-1).id+1);
  const fixed=run(true,'explain',many.dir,'--against',correct.dir);
  assert(!fixed.history.failed.atEdit.recovered && !fixed.history.failed.incomplete);
  assert.deepEqual(fixed.history.failed.atEdit.events,all.atEdit.events);
  const stream=join(many.dir,'decisions.jsonl');
  const lines=readFileSync(stream,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(lines[0].id,4096);
  assert.equal(lines.at(-1).id+1,all.events[0].id-32);
  writeFileSync(stream,'{}\n');
  assert.equal(run(false,'diagnose',many.dir,'--offline').code,'ARTIFACT_CHANGED');
  // Older native hosts supplied a bounded prefix and a tail.
  const oldFile=join(many.dir,'events.json'),oldReport=join(many.dir,'report.json');
  const older=JSON.parse(readFileSync(oldFile)), receipt=JSON.parse(readFileSync(oldReport));
  assert.equal(older.stream,lines.length);
  delete older.stream;
  delete receipt.hashes['decisions.jsonl'];
  writeFileSync(oldFile,JSON.stringify(older));
  receipt.hashes['events.json']=createHash('sha256').update(readFileSync(oldFile)).digest('hex');
  writeFileSync(oldReport,JSON.stringify(receipt));
  const gap=run(false,'replay',many.dir,'--decisions');
  assert.equal(gap.code,'DIVERGED');
  assert.equal(gap.comparison.reason,'incomplete-history');
  assert(gap.comparison.stateMatch && !gap.comparison.decisions.complete);
  const lost=run(true,'why',many.dir,4801,'--against',correct.dir);
  const lostWindow=interval();
  assert(!lostWindow.recording.complete && lostWindow.comparison.complete);
  assert.equal(lostWindow.firstEvent,null);
  assert.equal(lostWindow.firstByKind,null);
  assert.equal(lostWindow.observations.pressed.first.frame,4802);
  assert(run(true,'why',many.dir,5300,'--from',5299).window.recording.complete);
  const missingRoute=delayedRoute().routes[0];
  assert.equal(missingRoute.complete,false);
  assert.equal(missingRoute.firstEvent,null);
  assert.equal(lost.complete,false);
  assert.equal(lost.comparison.firstEvent,null);
  const bounded=offline(many.dir,'--against',correct.dir);
  assert(bounded.incomplete && bounded.missingEvents===lines.length);
  assert(!bounded.comparison.decisions.complete && !bounded.comparison.decisions.firstDifference);
  console.log('ok   recovered the original and corrected pointer targets before a delayed failure');
}
const jumpPlan=JSON.parse(readFileSync(join(good.dir,'plan.json')));
const mismatch=run(true,'run',save('seed.json',{...jumpPlan,seed:8}));
assert.equal(run(false,'explain',bad.dir,'--against',mismatch.dir).code,'INCOMPATIBLE_RUNS');
// Jumping one frame early must be removed as well as restoring the missing input.
assert.deepEqual(offline(bad.dir,'--against',mismatch.dir).comparison.changedSettings,['seed']);
const early=run(false,'branch',good.dir,'166',save('early.json',[{frame:167,buttons:['south']}]));
const both=run(true,'explain',early.dir,'--against',good.dir);
assert(both.complete);
assert.deepEqual(both.edits.map(e=>e.frame),[167,168]);
assert.equal(both.edits[0].after,null);
assert.deepEqual(both.controls.map(c=>c.failure.frame),[167,168]);
assert.equal(both.firstDifference.frame,167);
if(process.platform==='linux') {
  const fast=run(true,'explain',early.dir,'--against',good.dir,'--timeline');
  assert.equal(fast.prefix,166);
  const limited=run(true,'explain',early.dir,'--against',good.dir,'--timeline',
    '--save-removals','--trials',String(both.trials-1));
  assert(!limited.complete);
  assert.equal(limited.controls.length,1);
  assert.equal(limited.controls[0].without,167);
  const {run:path,firstDifference}=limited.controls[0].removal;
  assert.equal(firstDifference.frame,167);
  assert.deepEqual(offline(join(limited.dir,path)).failure,both.controls[0].failure);
  for(const key of ['edits','controls','onsets','firstDifference','observation','trials','complete'])
    assert.deepEqual(fast[key],both[key]);
}
const partial=run(true,'explain',early.dir,'--against',good.dir,'--trials','1');
assert(!partial.complete);
assert.equal(partial.trials,1);
assert.equal(run(true,'replay',partial.dir).comparison.frames,200);
assert.equal(run(false,'explain',early.dir,'--against',good.dir,'--trials','0').code,'USAGE');
assert.equal(run(false,'explain',early.dir,'--against',good.dir,'--trials','65').code,'USAGE');
assert.equal(run(false,'diagnose',early.dir,'--trials','1').code,'USAGE');
const reduced=run(true,'minimize',bad.dir);
assert(reduced.retained>0 && reduced.retained<reduced.initial);
assert.deepEqual(run(false,'run',reduced.plan).failure,bad.failure);
assert.equal(run(true,'inspect',reduced.dir,168).state['level.ticks'],128);
// Isolate inputs from just a failing run, without a passing reference.
assert.equal(caps.minimize.maxTrials,128);
const clutter=JSON.parse(readFileSync(join(noisy.dir,'plan.json')));
clutter.assertions.at(-1).equals=0;
const jumping=run(false,'run',save('clutter.json',clutter));
assert.equal(jumping.failure.frame,168);
const small=run(true,'minimize',jumping.dir,'--by-control');
assert(small.complete);
assert.deepEqual(small.failure,jumping.failure);
assert.deepEqual(JSON.parse(readFileSync(small.plan)).input,[
  {frame:40,buttons:['start']},{frame:168,buttons:['south']}
]);
if(process.platform==='linux') {
  const quick=run(true,'minimize',jumping.dir,'--by-control','--timeline');
  for(const key of ['failure','trials','removedControls','complete','retained'])
    assert.deepEqual(quick[key],small[key]);
  assert.deepEqual(JSON.parse(readFileSync(quick.plan)),JSON.parse(readFileSync(small.plan)));
  assert.equal(quick.timeline.verifiedFrames,168);
  assert(quick.timeline.reusedFrames>0 && quick.timeline.peakCheckpoints<=caps.minimize.timeline.maxCheckpoints);
  assert.equal(quick.timeline.trialFrames+quick.timeline.reusedFrames,168*small.trials);
  assert.deepEqual(run(false,'run',quick.plan).failure,jumping.failure);
  const auto=run(false,'test',resolve(root,'clutter.json'),'--minimize','--timeline','--trials','1');
  assert.equal(auto.review.reduction.timeline.verifiedFrames,168);
  assert.equal(auto.review.reduction.trials,1);
  assert(!auto.review.reduction.complete);
}
const automatic=run(false,'test',resolve(root,'clutter.json'),'--diagnose','--minimize','--by-control');
assert.equal(automatic.code,'ASSERTION_FAILED');
assert.deepEqual(automatic.failure,jumping.failure);
assert.equal(automatic.review.route.actions.find(a=>a.name==='jump').decisions[0].detail,'ground jump');
assert.deepEqual(automatic.review.diagnosis,runDiagnosis(automatic.dir));
function runDiagnosis(dir) {
  const {command,version,ok,...report}=run(true,'diagnose',dir,'--offline');
  return report;
}
assert.deepEqual(JSON.parse(readFileSync(automatic.review.reduction.plan)).input,JSON.parse(readFileSync(small.plan)).input);
assert.deepEqual(run(false,...automatic.next.argv).failure,jumping.failure);
const shortReview=run(false,'test',resolve(root,'clutter.json'),'--minimize','--trials','1');
assert.equal(shortReview.review.reduction.trials,1);
assert.equal(shortReview.review.reduction.complete,false);
assert.deepEqual(run(false,...shortReview.next.argv).failure,jumping.failure);
assert(small.removedControls.some(e=>e.control==='keys.b'));
assert.deepEqual(run(false,'run',small.plan).failure,jumping.failure);
const limited=run(true,'minimize',jumping.dir,'--by-control','--trials','1');
assert(!limited.complete);
assert.equal(limited.trials,1);
assert.deepEqual(run(false,'run',limited.plan).failure,jumping.failure);
for(const n of ['0','129','1.5'])
  assert.equal(run(false,'minimize',jumping.dir,'--trials',n).code,'USAGE');
const repaired=run(true,'branch',bad.dir,'167',save('fix.json',[{frame:168,buttons:['south']}]));
assert.equal(repaired.last.state['player.jumps'],1);
assert.equal(run(false,'branch',bad.dir,'169','fix.json').code,'INVALID_PLAN');
const plan={version:1,app:'platformer3d',frames:10,assertions:[{frame:1,through:10,field:'cw.tick',atMost:4}]};
const pair={frame:1,through:10,field:'cw.tick',equalsField:'player.jumps'};
const pairPlan=extra=>save('pair.json',{...plan,assertions:[{...pair,...extra}]});
assert.deepEqual(run(false,'run',pairPlan({tolerance:4})).failure,
  {field:'cw.tick',frame:5,tick:5,op:'equalsField',expectedField:'player.jumps',expected:0,actual:5,tolerance:4});
assert.equal(run(false,'run',pairPlan({})).failure.frame,1);
assert.equal(run(true,'run',pairPlan({tolerance:10})).last.state['player.jumps'],0);
assert.equal(run(false,'run',pairPlan({equalsField:'missing.field'})).code,'MISSING_FIELD');
for(const invalid of [{equalsField:'cw.tick'},{equalsField:''},{equalsField:0},{equals:1},
  {tolerance:-1},{tolerance:null},{tolerance:'4'},{equalsField:undefined,equals:0,tolerance:1}])
  assert.equal(run(false,'run',pairPlan(invalid)).code,'INVALID_PLAN');
{
  for(const maxMismatchFrames of [null,-1,1.5,'2'])
    assert.equal(run(false,'run',pairPlan({maxMismatchFrames})).code,'INVALID_PLAN');
  const delayed=run(false,'run',pairPlan({tolerance:4,maxMismatchFrames:2}));
  assert.deepEqual(delayed.failure,{field:'cw.tick',frame:7,tick:7,op:'equalsField',expectedField:'player.jumps',
    expected:0,actual:7,tolerance:4,from:5,mismatchFrames:3,maxMismatchFrames:2});
  assert.deepEqual(run(true,'diagnose',delayed.dir).observation.state,{'cw.tick':7,'player.jumps':0});
  const drift=(...args)=>run(true,'drift',delayed.dir,'cw.tick','player.jumps',...args);
  const gaps=drift('--tolerance','4');
  assert.equal(gaps.first.frame,5);
  assert.equal(gaps.peak.gap,10);
  assert.equal(gaps.mismatchFrames,6);
  assert.equal(gaps.intervals,1);
  assert.equal(gaps.withinToleranceAtEnd,false);
  assert.deepEqual(gaps.longest,{from:5,through:10,frames:6,recoveredAt:null});
  const clear=drift('--tolerance','10');
  assert.equal(clear.first,null);
  assert.equal(clear.longest,null);
  assert.equal(clear.withinToleranceAtEnd,true);
  assert.equal(run(false,'drift',delayed.dir,'cw.tick','unknown').code,'MISSING_FIELD');
  assert.equal(run(false,'drift',delayed.dir,'cw.tick','cw.tick').code,'USAGE');
  assert.equal(run(false,'drift',delayed.dir,'cw.tick','player.jumps','--tolerance=NaN').code,'USAGE');
  assert.equal(run(false,'inspect',delayed.dir,'1','--tolerance','2').code,'USAGE');
  // Compare repeated intervals and ties after a checkpoint has been saved.
  const trace=[0,3,2,0,0,4,4,0,4,0].map((gap,i)=>JSON.stringify({
    frame:i+1,tick:i+1,state:{'cw.tick':i+1,'player.jumps':i+1+gap}
  })).join('\n')+'\n';
  const fixture=join(root,'drift-fixture');
  mkdirSync(fixture);
  const report=JSON.parse(readFileSync(join(delayed.dir,'report.json')));
  for(const name of ['plan.json','state.json','events.json'])
    writeFileSync(join(fixture,name),readFileSync(join(delayed.dir,name)));
  writeFileSync(join(fixture,'trace.jsonl'),trace);
  report.hashes['trace.jsonl']=createHash('sha256').update(trace).digest('hex');
  save('drift-fixture/report.json',report);
  const recorded=run(true,'drift',fixture,'cw.tick','player.jumps');
  assert.equal(recorded.intervals,3);
  assert.equal(recorded.mismatchFrames,5);
  assert.equal(recorded.peak.frame,6);
  assert.deepEqual(recorded.longest,{from:2,through:3,frames:2,recoveredAt:4});
  // A match resets the deadline. Progress and pair windows coexist.
  const windows=[],rules={assertions:[{...pair,maxMismatchFrames:2}],progress:[{field:'cw.tick',within:10,delta:1}]};
  const failures=[1,2,0,4,5,6].map((n,i)=>replayFailure(
    {frame:i+1,tick:i+1,state:{'cw.tick':i+1,'player.jumps':i+1-n}},rules,windows));
  assert.ok(failures.slice(0,5).every(v=>!v));
  assert.equal(failures[5].from,4);
  assert.throws(()=>replayFailure({frame:1,state:{'cw.tick':0,'player.jumps':'0'}},
    {assertions:[{...pair,tolerance:0,maxMismatchFrames:1}]},[]),{code:'INVALID_TRACE'});
}
save('cw.json',plan);
assert.equal(run(false,'run').failure.frame,5);
assert.equal(run(false,'run',save('invalid.json',{...plan,assertion:[]})).code,'INVALID_PLAN');
assert.equal(run(false,'run',save('invalid.json',{...plan,frames:9})).code,'INVALID_PLAN');
assert.equal(run(false,'build',save('missing.json',{...plan,app:'missing_cw_target'})).code,'BUILD_FAILED');
assert.match(compilerDiagnostics("main.c:5:14: error: did you mean 'cw_tick'?")[0].suggestion,/cw_tick/);
writeFileSync(join(good.dir,'trace.jsonl'),'');
assert.equal(run(false,'drift',good.dir,'player.jumps','level.ticks').code,'ARTIFACT_CHANGED');
assert.equal(run(false,'replay',good.dir).code,'ARTIFACT_CHANGED');
const conflict=run(false,'run',sample,'--out',good.dir);
assert.equal(conflict.code,'EEXIST');
assert.deepEqual(conflict.next,{action:'choose-path',path:good.dir});
console.log('ok   cw build, playback, branching, input explanations, diagnostics, reduction, assertions and artifact checks');

// One mesh with disconnected pixels surrounding another one. Its box
// spans the screen but the middle pixel must count only for the other ID.
{
  const dir=join(root,'rank');
  mkdirSync(dir);
  const meshes=[{id:1,path:'/outer'},{id:2,path:'/middle'}];
  const objects=meshes.map((m,i)=>({...m,pixels:i?1:2,box:i?[1,0,1,1]:[0,0,3,1]}));
  writeFileSync(join(dir,'gl-object_id.passes.jsonl'),JSON.stringify({meshes}));
  const images=[];
  function pass(view,rgb) {
    const shot='gl-'+view+'.png', file=join(dir,shot);
    writePng(file,3,1,Uint8Array.from(rgb.flatMap(v=>[v&255,(v>>8)&255,(v>>16)&255,255])));
    images.push({shot,view,backend:'gl',frames:1,trace:'a'.repeat(64),
      sha256:createHash('sha256').update(readFileSync(file)).digest('hex'),
      ...(view==='object_id'?{objects}:{})});
  }
  pass('color',[0,0,0]);
  pass('object_id',[1,2,1].map(n=>n*0x3779b1));
  pass('overdraw',[2,255,4].map(n=>n<<16));
  pass('light_count',[7,2,6].map(n=>n<<16));
  const manifest={version:1,size:{w:3,h:1},frames:1,backends:['gl'],images};
  save('rank/capture.json',manifest);
  const {extraLayers,lightCandidates}=run(true,'hotspots',dir).backends.gl;
  assert.deepEqual(extraLayers.top.map(r=>[r.id,r.total,r.hotspot]),[[2,254,[1,0]],[1,4,[2,0]]]);
  const point=run(true,'probe',dir,'2','0').backends.gl;
  assert.deepEqual(point.extraLayers,{...extraLayers.region,saturated:1});
  assert.deepEqual(point.lightCandidates,lightCandidates.region);
  assert.equal(extraLayers.saturated,1);
  assert.deepEqual(extraLayers.region,{box:[0,0,3,1],total:258,mean:86});
  assert.deepEqual(lightCandidates.region,{box:[0,0,3,1],total:15,mean:5});
  assert.equal(lightCandidates.top[0].mean,6.5);
  assert.equal(lightCandidates.total,15);
  images[2].trace='b'.repeat(64);
  save('rank/capture.json',manifest);
  assert.equal(run(false,'hotspots',dir).code,'INVALID_CAPTURE');
  images[2].trace=images[0].trace;
  images[1].objects[0].path='/different';
  save('rank/capture.json',manifest);
  assert.equal(run(false,'hotspots',dir).code,'ARTIFACT_CHANGED');
  // Only the inner pixel brightens. It must not affect the outer node.
  meshes[0].path=objects[0].path='/root/outer';
  meshes[1].path=objects[1].path='/root/middle';
  writeFileSync(join(dir,'gl-object_id.passes.jsonl'),JSON.stringify({meshes}));
  images.length=0;
  pass('color',[0,0xffffff,0]);
  pass('object_id',[1,2,1].map(n=>n*0x3779b1));
  const bloom=(node,checks={maxBloomSpread:0})=>save('glow.json',{version:1,
    frames:[{capture:'rank',frame:1,backend:'gl'}],regions:[{name:'glow',node,...checks}]});
  save('rank/capture.json',manifest);
  assert.equal(run(false,'visual',bloom('/root/outer')).code,'INVALID_CAPTURE');
  assert.equal(run(false,'visual',bloom('/root/outer',{maxLodLevel:1})).code,'MISSING_LOD');
  assert.equal(caps.capture.lod.source,'object_id');
  assert(caps.visual.lod.limits.includes('maxLodLevel'));
  meshes[0].lod=objects[0].lod=1;
  writeFileSync(join(dir,'gl-object_id.passes.jsonl'),JSON.stringify({meshes}));
  pass('lod',[0x79f023,0x6e6e6e,0x79f023]);
  const legend={levels:[{level:1,rgb:[35,240,121],pixels:2}],unknown:{rgb:[110,110,110],pixels:1},
    background:{rgb:[0,0,0],pixels:0}};
  Object.assign(images[2],{source:'gl-object_id.png',legend});
  save('rank/capture.json',manifest);
  const coarse=run(false,'visual',bloom('/root/outer',{maxLodLevel:0}));
  assert.equal(coarse.code,'VISUAL_REGRESSION');
  assert.deepEqual(coarse.next.argv,['probe',dir,'0','0']);
  assert.deepEqual(run(true,...coarse.next.argv).backends.gl.lod,{level:1,status:'known'});
  assert.deepEqual(run(true,'probe',dir,'1','0').backends.gl.lod,{level:null,status:'unknown'});
  legend.unknown.pixels=0;
  save('rank/capture.json',manifest);
  assert.equal(run(false,'probe',dir,'1','0').code,'ARTIFACT_CHANGED');
  legend.unknown.pixels=1;
  images.pop();
  pass('lod',[0x79f023,0x79f023,0x79f023]);
  Object.assign(images[2],{source:'gl-object_id.png',legend});
  save('rank/capture.json',manifest);
  assert.equal(run(false,'probe',dir,'1','0').code,'ARTIFACT_CHANGED');
  images.pop();
  pass('bloom_off',[0,0,0]);
  images[0].settings={bloom_off:true};
  images[2].settings={bloom_off:false};
  images[2].effect={target:'Street/Post bloom',original:true,disabled:false};
  save('rank/capture.json',manifest);
  const outer=run(true,'visual',bloom('/root/outer')).frames[0].regions[0].bloom;
  assert.equal(outer.spread,0);
  assert.equal(outer.pixels,2);
  const inner=run(false,'visual',bloom('/root/middle'));
  assert.deepEqual(inner.issues[0].hotspot,[1,0]);
  assert.equal(inner.issues[0].observed,1);
  assert.deepEqual(inner.next,{action:'run',argv:['probe',dir,'1','0']});
  assert.equal(run(true,...inner.next.argv).backends.gl.object.path,'/root/middle');
  assert.equal(run(false,'visual',bloom('/root/outer',{maxBloomWashout:0})).code,'INVALID_REGION');
  images[2].settings.bloom_off=true;
  save('rank/capture.json',manifest);
  assert.equal(run(false,'visual',bloom('/root/outer')).code,'INVALID_CAPTURE');
  console.log('ok   masked overdraw and light rankings, saturation, trace and mesh identity');
}

function pattern(file,fn) {
  const pixels=new Uint8Array(64*32*4);
  for(let i=0;i<64*32;i++) pixels.set([...fn(i%64,Math.floor(i/64)),255],4*i);
  writePng(join(root,file),64,32,pixels);
  return file;
}
const old=pattern('before.png',x=>x<32?[210,170,120]:[30,50,80]);
const next=pattern('after.png',x=>x>=32?[210,170,120]:[30,50,80]);
const trail=pattern('trail.png',x=>x>=32?[165,140,110]:[75,80,90]);
const blur=pattern('blur.png',x=>[30,50,80].map((v,i)=>v+[180,120,40][i]*Math.min(1,Math.max(0,(x-29)/6))));
const abrupt=pattern('pop.png',(x,y)=>y<8?[240,120,60]:x<32?[210,170,120]:[30,50,80]);
function visual(ok,actual,reference=next,cut=false) {
  return run(ok,'visual',save('visual.json',{version:1,regions:[{name:'HUD',box:[0,0,64,32]}],
    frames:[{frame:3,actual:old,reference:old},{frame:4,actual,reference,cut}]}));
}
assert.equal(visual(true,next).frames[1].regions[0].temporal.trail,0);
assert(visual(false,trail).issues.some(r=>r.issue==='possible ghosting'));
assert(visual(false,blur).issues.some(r=>r.issue==='sharpness loss'));
assert(visual(false,abrupt,old).issues.some(r=>r.issue==='unexpected abrupt change'));
assert.equal(visual(true,next,old,true).frames[1].regions[0].temporal,undefined);

{
  const flicker=pattern('flicker.png',(x,y)=>[210,170,(x>=11 && x<16 && y<8)?140:120]);
  const calm=pattern('calm.png',()=>[210,170,120]);
  const clips=pattern('clips.png',x=>x<16?[0,0,0]:x>=56?[255,255,255]:[80,90,100]);
  const region={name:'edges',box:[0,0,64,32],maxShimmer:0.01};
  const series=[calm,flicker,calm,flicker].map((actual,frame)=>({actual,frame}));
  const inspect=(ok,frames,rule=region)=>run(ok,'visual',save('shimmer.json',{version:1,regions:[rule],frames}));
  const hit=inspect(false,series);
  assert.equal(hit.issues[0].issue,'possible shimmer');
  assert.deepEqual(hit.issues[0].box,[11,0,5,8]);
  assert.equal(hit.frames[3].regions[0].shimmer.pixels,40);
  assert.equal(hit.issues[0].samples.length,8);
  assert.deepEqual(hit.issues[0].samples[0],[11,0]);
  const held={...region,flickerHold:2};
  const repeats=[calm,flicker,flicker,calm,calm,calm,flicker,flicker,calm].map((actual,frame)=>({actual,frame}));
  inspect(true,repeats);
  inspect(true,repeats,{...region,flickerHold:1});
  const delayed=inspect(false,repeats,held);
  assert.deepEqual(delayed.issues.map(({from,frame,box})=>[from,frame,box]),
    [[0,6,[11,0,5,8]],[2,8,[11,0,5,8]]]);
  assert.deepEqual(delayed.issues.map(i=>i.sequence.observations.map(p=>p.frame)),[[0,1,3,6],[2,3,6,8]]);
  assert.equal(delayed.issues[0].sequence.channel,'b');
  assert.equal(delayed.issues[0].sequence.delta,20);
  assert.equal(delayed.issues[1].sequence.delta,-20);
  const shifted=inspect(false,repeats.map(f=>({...f,reference:calm})),held);
  assert.equal(shifted.issues[0].sequence.observations[1].reference,calm);
  inspect(true,repeats.map(f=>({...f,reference:f.actual})),held);
  inspect(true,repeats.map(f=>({...f,cut:f.frame===4})),held);
  inspect(true,repeats.map(f=>({...f,frame:f.frame+(f.frame>=4?1:0)})),held);
  for(const flickerHold of [-1,.5,16,null])
    assert.equal(inspect(false,series,{...region,flickerHold}).code,'INVALID_REGION');
  assert.equal(inspect(false,series,{...held,maxShimmer:undefined}).code,'INVALID_REGION');
  const follow=series.map(f=>({...f,boxes:{edges:[f.frame,0,32,32]}}));
  const moving=inspect(false,follow).issues[0];
  assert.deepEqual(moving.box,[13,0,3,8]);
  assert.deepEqual(moving.sequence.observations.map(p=>p.x),[10,11,12,13]);
  inspect(true,series.map(f=>({...f,reference:f.actual})));
  inspect(true,series.map(f=>({...f,actual:f.frame<2?calm:flicker})));
  for(const edit of [{cut:true},{frame:6},{boxes:{edges:[0,0,32,32]}}])
    assert.equal(inspect(false,[...series.slice(0,3),{...series[3],...edit}]).code,'MISSING_SHIMMER_WINDOW');
  assert.equal(inspect(false,series,{...region,maxShimmer:-1}).code,'INVALID_REGION');
  const clipping=inspect(false,[{frame:1,actual:clips}],{name:'tones',box:region.box,maxCrushed:.2,maxHighlights:.1});
  assert.deepEqual(clipping.issues.map(x=>[x.issue,x.observed]),[['crushed blacks',.25],['clipped highlights',.125]]);
}

// Per-frame subject boxes share thresholds without needing a reference.
const subject={name:'runner',minContrast:90,minSharpness:80,minSaturation:45,maxClipped:0,margin:4,minHeight:.5};
function track(ok,actual,boxes={runner:[24,6,28,20]},rules=subject) {
  return run(ok,'visual',save('track.json',{version:1,regions:[rules],frames:[
    {frame:3,actual:old,boxes:{runner:[12,4,28,20]}},{frame:4,actual,boxes}]}));
}
const runner=track(true,next).frames[1].regions[0];
assert.deepEqual(runner.box,[24,6,28,20]);
assert.equal(runner.actual.margin,6);
assert.equal(runner.actual.height,.625);
assert.deepEqual(track(false,blur).issues.map(i=>i.issue),['soft detail']);
const grey=pattern('grey.png',()=>[255,255,255]);
assert.deepEqual(track(false,grey,{runner:[0,0,12,12]}).issues.map(i=>i.issue),
  ['low contrast','soft detail','low saturation','excess clipping','small subject','tight framing']);
for(const boxes of [{},{runner:null},{runner:[3,3,4,4],unknown:[1,1,4,4]}])
  assert.equal(track(false,next,boxes).code,'INVALID_REGION');
for(const change of [{maxClipped:2},{margin:1.5},{minSharpness:-1},{minHeight:null}])
  assert.equal(track(false,next,undefined,{...subject,...change}).code,'INVALID_REGION');

const city={name:'City',box:[12,4,40,16],marker:[54,10]};
function labels(ok,actual,items=[city],names=['City']) {
  return run(ok,'visual',save('labels.json',{version:1,expectedLabels:names,labels:[city],
    frames:[{frame:1,actual:next},{frame:2,actual,labels:items}]}));
}
assert(labels(true,next).frames[1].labels[0].contrastRatio>4.5);
assert(labels(false,blur).issues.some(i=>i.issue==='soft label' && i.frame===2));
assert(labels(false,trail).issues.some(i=>i.issue==='low label contrast'));
for(const [change,issue] of [[{marker:[31,10]},'covered marker'],[{marker:[0,31]},'detached marker'],
    [{marker:[64,9]},'offscreen marker'],[{box:[42,4,40,16]},'cropped label']]) {
  assert(labels(false,next,[{...city,...change}]).issues.some(i=>i.issue===issue));
}
assert.deepEqual(labels(false,next,[]).issues.map(i=>i.issue),['missing label']);
const collisions=labels(false,next,[city,{...city,name:'Town',box:[26,8,36,16],marker:[63,10]}]);
for(const issue of ['unexpected label','label overlap','covered marker'])
  assert(collisions.issues.some(i=>i.issue===issue && i.frame===2));
assert.equal(labels(false,next,[city,city]).code,'INVALID_REGION');
console.log('ok   label contrast, blur, per-frame names, bounds, overlap and marker placement');

// Use a non-power-of-two crop. The second motif repeats only along
// (-17,11), with exactly equal luma in both colours (54*61 == 183*18).
function texture(file,key) {
  const data=Buffer.alloc(171*125*4);
  for(let y=0;y<125;y++) for(let x=0;x<171;x++) {
    const i=4*(y*171+x),k=key(x,y);
    const bit=Math.sin(k*17.127)*13453;
    const bright=bit-Math.floor(bit)>.5;
    data.set(bright?[161,82,90,255]:[100,100,90,255],i);
  }
  writePng(join(root,file),171,125,data);
  return file;
}
const horizontal=texture('tile.png',(x,y)=>x%23+y*101);
const diagonal=texture('skew.png',(x,y)=>x*11+y*17);
const noise=texture('noise.png',(x,y)=>x+171*y);
const edge=texture('edge.png',x=>x<80?0:2);
const terrain=[{name:'terrain',box:[9,7,149,111],tiling:true}];
const scan=(ok,frames,regions=terrain)=>run(ok,'visual',save('scan.json',{version:1,regions,frames}));
const tiles=scan(false,[{frame:0,actual:horizontal},{frame:1,actual:diagonal,reference:diagonal}]);
assert.deepEqual(tiles.issues.map(i=>i.issue),['possible tiling','possible tiling']);
for(const [i,x,y] of [[0,23,0],[1,-17,11]]) {
  const {dx,dy,score}=tiles.frames[i].regions[0].repetition;
  assert.deepEqual([dx,dy],[x,y]);
  assert(score>.8);
}
scan(true,[{frame:0,actual:noise},{frame:1,actual:edge,reference:edge}]);
scan(false,[{frame:0,actual:noise}],[{name:'small',box:[0,0,20,20],tiling:true}]);
scan(false,[{frame:0,actual:noise}],[{name:'missing',box:[0,0,40,40]}]);
console.log('ok   matched movement, ghosting, blur, abrupt changes, camera cuts and texture repetition');

const rows=[1,2,3].flatMap(i=>['base','fast'].map(build=>({
  app:'arena',gpu:'gl',host:'native',build,wall:4,p95:(build==='base'?10:7)+i,p99:build==='base'?14:19
})));
function timings(series) {
  return {window:180,rows:series,results:series.map(({app,host,gpu,build,wall,p95,p99})=>({
    app:app+'_auto',host,gpu,build,end:300,first:120,last:299,mode:'clean',
    ...(host==='native'?{perf:{frames:180,frame:{avg:wall,p95,p99}}}:{frames:180,perf:{frames:180},wall:{avg:wall,p95,p99}})
  }))};
}
function optimize(ok,series,limits) {
  const report=save('perf.json',timings(series));
  return run(ok,'optimize',report,'--against','base','--limits',save('limits.json',limits));
}
const measured=timings(rows);
// One slow streak on an otherwise fast build. No median or p95 can
// expose it, and adjacent misses across a run boundary must stay separate.
for(const host of ['native','chromium']) {
  const raw=timings(rows.map(r=>({...r,host,wall:r.build==='base'?8:6,p95:r.build==='base'?8:6,p99:r.build==='base'?8:6})));
  for(const [i,r] of raw.results.entries()) {
    const measured=host==='native'?r.perf.frame:r.wall;
    const ms=r.intervals=Array(raw.window).fill(measured.avg);
    measured.p50=measured.max=measured.avg;
    if(i===1 || i===3) {
      const start=i===1?179:0;
      ms[start]=measured.max=42;
      if(i===3) ms[1]=measured.p99=raw.rows[i].p99=25;
      measured.avg=ms.reduce((sum,v)=>sum+v,0)/ms.length;
      raw.rows[i].wall=Math.round(measured.avg*100)/100;
      if(host==='chromium') measured.avg=raw.rows[i].wall;
    }
  }
  const compare=(ok,limits)=>run(ok,'optimize',save('stalls.json',raw),'--against','base',
    '--limits',save('stall-budget.json',limits));
  const strict=compare(true,{wall:16,peakFrameMs:40,maxConsecutiveOverBudget:1}).cases[0];
  assert.equal(strict.selected,'base');
  const fast=strict.measurements[1];
  assert.equal(compare(false,{maxBrowserGapMs:20}).code,'INCOMPLETE_REPORT');
  assert.equal(compare(false,{maxMissesPerFrame:1.1}).code,'INVALID_PLAN');
  assert.equal(compare(true,{wall:16,maxExcessMs:35,maxFrameSwingMs:36,maxMissesPerFrame:1,
    maxFrameRegressionMs:0}).cases[0].selected,'fast');
  raw.results[1].intervals.reverse();
  const paced=compare(true,{wall:16,maxExcessMs:34,maxFrameSwingMs:35,maxMissesPerFrame:1,
    maxFrameRegressionMs:33}).cases[0].measurements[1];
  assert.deepEqual(paced.pacing.misses[0],{frame:120,count:2});
  assert.deepEqual(paced.pacing.regressions,[{frame:120,ms:34,slowerRuns:2}]);
  assert.deepEqual(paced.pacing.excess,{run:2,ms:35});
  assert.equal(paced.pacing.swing.frame,121);
  assert.deepEqual(paced.violations.map(v=>v.key),
    ['maxMissesPerFrame','maxExcessMs','maxFrameSwingMs','maxFrameRegressionMs']);
  raw.results[1].intervals.reverse();
  assert.deepEqual(fast.stalls,{budgetMs:16,over:3,peak:{run:1,frame:299,ms:42},
    longest:{run:2,first:120,last:121,count:2},
    worstRun:{p95:{run:1,frame:120,ms:6},p99:{run:2,frame:121,ms:25}}});
  assert.equal(compare(true,{p99:16}).cases[0].selected,'fast');
  const worst=compare(true,{maxRunP99Ms:16}).cases[0];
  assert.equal(worst.selected,'base');
  assert.deepEqual(worst.measurements[1].violations,[{key:'maxRunP99Ms',value:25,limit:16,run:2,frame:121}]);
  assert.equal(compare(true,{maxRunP99Ms:25,maxRunP95Ms:6}).cases[0].selected,'fast');
  assert.equal(compare(false,{maxRunP95Ms:5.99}).code,'PERFORMANCE_BUDGET');
  assert.deepEqual(fast.violations.map(v=>v.key),['peakFrameMs','maxConsecutiveOverBudget']);
  assert.equal(compare(true,{peakFrameMs:42,maxConsecutiveOverBudget:2}).cases[0].selected,'fast');
  assert.equal(compare(false,{maxConsecutiveOverBudget:1.5}).code,'INVALID_PLAN');
  assert.equal(compare(false,{peakTargetBytes:1024}).code,'INCOMPLETE_REPORT');
  for(const [i,r] of raw.results.entries()) Object.assign(r.perf,{first:r.first,last:r.last,
    rendered_frames:r.perf.frames,target_peak:{frame:237,bytes:i===5?2048:1024}});
  const memory=compare(true,{peakTargetBytes:1024}).cases[0];
  assert.equal(memory.selected,'base');
  assert.deepEqual(memory.measurements[1].targetPeak,{run:3,frame:237,bytes:2048});
  assert.equal(memory.measurements[1].violations[0].key,'peakTargetBytes');
  assert.equal(compare(false,{peakAssetBytes:1024}).code,'INCOMPLETE_REPORT');
  assert.equal(compare(false,{peakAssetBytes:0.1}).code,'INVALID_PLAN');
  for(const [i,r] of raw.results.entries()) r.perf.asset_peak={frame:239,bytes:i===3?2050:1024,
    textures:i===3?1538:512,geometry:512};
  const assets=compare(true,{peakAssetBytes:1024}).cases[0];
  assert.equal(assets.selected,'base');
  assert.deepEqual(assets.measurements[1].assetPeak,{run:2,frame:239,bytes:2050,textures:1538,geometry:512});
  assert.deepEqual(assets.measurements[1].violations,[{key:'peakAssetBytes',value:2050,limit:1024,run:2,frame:239}]);
  assert.equal(compare(true,{peakAssetBytes:2050}).cases[0].selected,'fast');
  const largest=[{path:'tower.glb',bytes:1024,textures:512,geometry:512},
    ...['a','b','c'].map(name=>({path:name+'.png',bytes:300,textures:300,geometry:0}))];
  const goodPeak={...raw.results[3].perf.asset_peak,ownerCount:5,largest};
  raw.results[3].perf.asset_peak=goodPeak;
  const attributed=compare(true,{peakAssetBytes:1024}).cases[0].measurements[1].assetPeak;
  assert.deepEqual(attributed.largest,largest);
  assert.equal(attributed.otherBytes,126);
  assert.equal(attributed.bytesOver,1026);
  assert.equal(attributed.ownerCount,5);
  for(const edit of [{ownerCount:4},{ownerCount:200},{largest:largest.slice(0,3)},
      {largest:[largest[0],largest[2],largest[1],largest[3]]},
      {largest:[...largest.slice(0,3),largest[2]]},
      {largest:[{...largest[0],textures:511},...largest.slice(1)]},
      {largest:[{...largest[0],textures:511,geometry:513},...largest.slice(1)]}]){
    raw.results[3].perf.asset_peak={...goodPeak,...edit};
    assert.equal(compare(false,{}).code,'INCOMPLETE_REPORT');
  }
  for(const edit of [{textures:1},{frame:300},{geometry:-1,textures:2051},{bytes:NaN}]){
    raw.results[3].perf.asset_peak={...goodPeak,...edit};
    assert.equal(compare(false,{}).code,'INCOMPLETE_REPORT');
  }
  delete raw.results[3].perf.asset_peak;
  assert.equal(compare(false,{}).code,'INCOMPLETE_REPORT');
  for(const r of raw.results) delete r.perf.asset_peak;
  raw.results[5].perf.target_peak.frame=300;
  assert.equal(compare(false,{}).code,'INCOMPLETE_REPORT');
  raw.results[5].perf.target_peak.frame=237;
  raw.results[5].perf.rendered_frames--;
  assert.equal(compare(false,{}).code,'INCOMPLETE_REPORT');
  raw.results[5].perf.rendered_frames++;
  // The browser can have a long wall interval despite a short engine frame.
  for(const r of raw.results) {
    if(host==='chromium') r.hostCalls=r.intervals.map(()=>2);
    const max=Math.max(...r.intervals);
    const phases=Object.fromEntries(['input','sim','update','render','present','audio'].map(k=>[k,{ms:0}]));
    phases.present={ms:host==='native'?max-1:1,main_thread_ms:.25};
    r.perf.detail={frame_ms:host==='native'?max:4,phases,
      work:{frame:r.first+r.intervals.indexOf(max),tick:80,rendered:true,draw_calls:21}};
  }
  const explanation=compare(true,{}).cases[0].measurements[1].stalls.peak.explanation;
  assert.equal(explanation.phase,host==='native'?'present':'unmeasured');
  assert.equal(explanation.unmeasuredMs,host==='native'?1:3);
  assert.equal(explanation.work.frame,299);
  assert.equal(explanation.work.draw_calls,21);
  if(host==='chromium') {
    assert.equal(compare(true,{maxBrowserGapMs:39}).cases[0].selected,"base");
    assert.equal(compare(true,{maxBrowserGapMs:40}).cases[0].selected,"fast");
    assert.deepEqual(explanation.host,{callMs:2,betweenCallsMs:40});
    assert.match(explanation.suggestion,/browser scheduling/);
    raw.results[1].hostCalls[179]=43;
    assert.equal(compare(false,{}).field,'hostCalls');
    raw.results[1].hostCalls[179]=2;
  }
  const detail=raw.results[1].perf.detail;
  detail.work.frame--;
  assert.equal(compare(false,{}).field,'frame');
  detail.work.frame++;
  detail.phases.sim.ms=50;
  assert.equal(compare(false,{}).field,'phases');
  delete raw.results[1].perf.detail;
  assert.equal(compare(false,{}).field,'frame');
  for(const r of raw.results) delete r.perf.detail;
  raw.results[1].intervals[179]=6;
  assert.equal(compare(false,{}).code,'INCOMPLETE_REPORT');
  delete raw.results[1].intervals;
  assert.equal(compare(false,{peakFrameMs:25}).code,'INCOMPLETE_REPORT');
  assert.equal(compare(false,{maxRunP99Ms:25}).code,'INCOMPLETE_REPORT');
}
for(const r of measured.results) r.display={renderer:'AMD Radeon RX 7600 (RADV NAVI33)',view:[960,540,1920,1080,0,0],
  preset:4,mode:0,api:1,errors:0,skipped:0,simulation:0};
function targetRun(ok,data,target,...extra) {
  return run(ok,'optimize',save('target.json',data),'--against','base','--target',target,...extra);
}
const desktop=targetRun(true,measured,'rx7600','--limits',save('loose.json',{p95:95,wall:11}));
assert.deepEqual(desktop.limits,{p95:16.7,wall:11});
assert.equal(desktop.cases[0].display.preset,4);
assert.equal(desktop.target.model,'Radeon RX 7600');
assert.equal(targetRun(false,measured,'other').code,'USAGE');
assert.equal(targetRun(false,timings(rows),'rx7600').code,'TARGET_MISMATCH');
for(const change of [{renderer:'Radeon RX 7600M XT'},{renderer:'Radeon RX 7600 XT (RADV)'},{renderer:'llvmpipe'},
  {view:[960,540,1280,720,0,0]},{preset:3},{mode:2},{api:2},{errors:1},{simulation:1},{skipped:1}]) {
  const bad=structuredClone(measured);
  Object.assign(bad.results[3].display,change);
  const failure=targetRun(false,bad,'rx7600');
  assert.equal(failure.code,'TARGET_MISMATCH');
  assert.equal(failure.row,3);
  assert.equal(failure.next.field,'observed');
}
for(const [target,renderer,w,h] of [['rx7600mxt','AMD Radeon RX 7600M XT (RADV NAVI33)',1920,1080],
  ['steammachine','AMD Steam Machine (RADV NAVI33)',1920,1080],['780m','AMD Radeon 780M Graphics (RADV)',1600,900],['890m','AMD Radeon(TM) 890M',1920,1080]]) {
  const report=structuredClone(measured);
  for(const r of report.results) Object.assign(r.display,{renderer,view:[960,540,w,h,0,0]});
  assert.equal(targetRun(true,report,target).cases[0].selected,'fast');
}
const invalidGPU=structuredClone(measured);
// One choice must work on every GPU. Timing fixtures exercise selection,
// not hardware speed. Use relative paths from the manifest's own directory.
{
  const matrixDir=join(root,'hardware');
  mkdirSync(matrixDir);
  function report(name,renderer,w,h,preset,base,fast) {
    const data=timings(rows.map(r=>{
      const p95=r.build==='base'?base:fast;
      return {...r,p95,p99:p95+1};
    }));
    for(const r of data.results) r.display={...measured.results[0].display,renderer,view:[960,540,w,h,0,0],preset};
    for(const r of data.results) r.binarySha256=(r.build==='base'?'a':'b').repeat(64);
    save('hardware/'+name+'.json',data);
    return data;
  }
  const low=(a,b)=>report('low','AMD Radeon(TM) 610M Graphics (RADV)',1280,720,1,a,b);
  const high=(a,b)=>report('high','AMD Radeon RX 7900 XTX (RADV NAVI31)',2560,1440,4,a,b);
  const devices=[{target:'610m',report:'low.json'},{target:'rx7900xtx',report:'high.json'}];
  const matrix=(ok,targets=devices,...args)=>run(ok,'optimize',save('hardware/plan.json',{version:1,targets}),
    '--against','base','--matrix',...args);
  low(30,32);
  high(16.7,14);
  const winner=matrix(true);
  assert.equal(winner.selected,'fast');
  const requireMeasurements=(ok,requiredEvidence,targets=devices)=>run(ok,'optimize',
    save('hardware/requirements.json',{version:1,targets,requiredEvidence}),'--against','base','--matrix');
  assert.deepEqual(winner.evidence[0],{target:'610m',total:2,counts:{
    intervals:0,peakDetail:0,targetMemory:0,assetMemory:0,visual:0}});
  const all=run(true,'capabilities','optimize').details.matrix.requiredEvidence;
  const missing=requireMeasurements(false,all);
  assert.equal(missing.code,'INCOMPLETE_REPORT');
  assert.equal(missing.matrixTarget,'610m');
  assert.deepEqual(missing.first,{app:'arena',host:'native',gpu:'gl',build:'base',missing:all});
  assert.deepEqual(missing.next,{action:'inspect',field:'first'});
  for(const bad of [null,'visual',['visual','visual'],['unknown']])
    assert.equal(requireMeasurements(false,bad).code,'INVALID_PLAN');
  for(const {report} of devices) {
    const data=JSON.parse(readFileSync(join(matrixDir,report)));
    for(const [i,r] of data.results.entries()) {
      const value=r.perf.frame.p95;
      r.intervals=Array(180).fill(value);
      Object.assign(r.perf.frame,{avg:value,p50:value,p99:value,max:value});
      Object.assign(data.rows[i],{wall:value,p99:value});
      const phases=Object.fromEntries(['input','sim','update','render','present','audio'].map(k=>[k,{ms:0}]));
      phases.render.ms=value;
      r.perf.detail={frame_ms:value,phases,work:{frame:r.first,tick:120,rendered:true}};
      Object.assign(r.perf,{first:r.first,last:r.last,rendered_frames:180,
        target_peak:{frame:237,bytes:0}});
      if(report==='low.json'||r.build==='base') r.perf.asset_peak={frame:238,bytes:64,textures:32,geometry:32};
    }
    save('hardware/'+report,data);
  }
  const partial=requireMeasurements(false,['assetMemory']);
  assert.equal(partial.matrixTarget,'rx7900xtx');
  assert.equal(partial.first.build,'fast');
  assert.equal(partial.evidence[1].counts.assetMemory,1);
  const timed=requireMeasurements(true,['intervals','targetMemory','peakDetail']);
  assert.deepEqual(timed.evidence[0].counts,{intervals:2,peakDetail:2,targetMemory:2,assetMemory:2,visual:0});
  low(30,32);
  high(16.7,14);
  assert.equal(winner.candidates[1].worst.target,'610m');
  assert.equal(winner.candidates[1].worst.ratio,32/33.3);
  assert.deepEqual(winner.reports.map(r=>r.cases[0].selected),['base','fast']);
  assert.equal(matrix(true,devices,'--min-gain','5').selected,'base');
  assert.equal(matrix(false,devices,'--target','610m').code,'USAGE');
  assert.equal(matrix(false,[devices[0],devices[0]]).code,'INVALID_PLAN');
  assert.equal(matrix(false,[devices[0]]).code,'INVALID_PLAN');
  save('hardware/limits.json',{p99:32});
  assert.equal(matrix(true,[{...devices[0],limits:'limits.json'},devices[1]]).selected,'base');
  low(30,34);
  high(17,14);
  const disjoint=matrix(false);
  assert.equal(disjoint.code,'PERFORMANCE_BUDGET');
  assert.equal(disjoint.selected,null);
  assert.deepEqual(disjoint.violations.map(v=>[v.target,v.build,v.key]),[['rx7900xtx','base','p95'],['610m','fast','p95']]);
  low(40,39);
  assert.equal(matrix(false).reports[0].cases[0].selected,null);
  const changed=low(30,32);
  delete changed.results[0].binarySha256;
  save('hardware/low.json',changed);
  assert.equal(matrix(false).code,'INCOMPLETE_REPORT');
  changed.results[0].binarySha256='c'.repeat(64);
  save('hardware/low.json',changed);
  assert.equal(matrix(false).code,'BINARY_CHANGED');
  for(const r of changed.results) if(r.build==='base') r.binarySha256='c'.repeat(64);
  save('hardware/low.json',changed);
  assert.equal(matrix(false).code,'BINARY_CHANGED');
  const shifted=low(30,32);
  for(const r of shifted.results) { r.end++; r.first++; r.last++; }
  save('hardware/low.json',shifted);
  assert.equal(matrix(false).code,'INCOMPLETE_REPORT');
  low(30,32);
  report('high','AMD Radeon RX 7900 XT',2560,1440,4,16,14);
  assert.equal(matrix(false).matrixTarget,'rx7900xtx');
  report('high','AMD Radeon RX 7900 XTX',2560,1440,3,16,14);
  assert.equal(matrix(false).field,'preset');
  high(16,16);
  low(30,30);
  assert.equal(matrix(true).selected,'base');
  assert.equal(run(true,'capabilities','optimize').options.matrix,'boolean');
  const visualTargets=devices.map(d=>({...d,visual:d.target+'.json'}));
  function addViews(index,tick,small=false) {
    const {target,report,visual}=visualTargets[index];
    const data=JSON.parse(readFileSync(join(matrixDir,report)));
    const {renderer,view,preset}=data.results[0].display;
    const w=small?64:view[2],h=small?32:view[3];
    const frames=[];
    data.visual=[];
    data.stateFields=['cw.tick','cw.view','cw.quality','cw.quality_mode','cw.quality_rung','game.keys'];
    for(const frame of [299,300]) {
      const shots={};
      for(const build of ['base','fast']) {
        const name=shots[build]=target+'-'+frame+'-'+build+'.png';
        const path=join(matrixDir,name);
        writePng(path,w,h,new Uint8Array(w*h*4).fill(255));
        const state={'render.skipped':0,'cw.tick':frame,'cw.frame':frame,'cw.gpu.api':1,'cw.gpu.errors':0,'cw.simulation':0,
          'cw.view':view,'cw.quality':preset,'cw.quality_mode':0,'cw.quality_rung':0,'game.keys':tick};
        writeFileSync(path+'.json',JSON.stringify(state));
        const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
        data.visual.push({app:'arena',host:'native',gpu:'gl',build,frame,renderer,
          sha256:hash(path),stateSha256:hash(path+'.json')});
      }
      frames.push({frame,shots});
    }
    save('hardware/'+report,data);
    save('hardware/'+visual,{version:1,cases:[{app:'arena',host:'native',gpu:'gl',frames}]});
  }
  addViews(0,2);
  addViews(1,2);
  assert.equal(matrix(true,visualTargets).selected,'base');
  assert.equal(requireMeasurements(true,['visual'],visualTargets).evidence[1].counts.visual,2);
  addViews(0,3);
  assert.equal(matrix(false,visualTargets).field,'game.keys');
  addViews(0,2,true);
  assert.match(matrix(false,visualTargets).message,/Screenshot size/);
  console.log('ok   hardware matrix, worst relative p95, mismatched evidence and disjoint winners');
}
invalidGPU.results[2].display.errors=1;
assert.equal(run(false,'optimize',save('gpu-errors.json',invalidGPU),'--against','base').code,'INCOMPLETE_REPORT');
const fastest=optimize(true,rows,{}).cases[0];
assert.equal(fastest.selected,'fast');
assert.deepEqual(fastest.measurements[1].stats.p95,{median:9,pairedDelta:-3,fasterRuns:3});
assert.equal(optimize(true,rows,{p99:16}).cases[0].selected,'base');
assert.equal(optimize(false,rows,{p99:12}).code,'PERFORMANCE_BUDGET');
assert.equal(optimize(false,rows,{gpu_ms:10}).code,'INCOMPLETE_REPORT');
assert.equal(optimize(false,rows.slice(1),{}).code,'INCOMPLETE_REPORT');
assert.equal(optimize(false,rows,{unknown:1}).code,'INVALID_PLAN');
// Faster candidates must also preserve the reference scene.
const copy=pattern('copy.png',x=>x>=32?[210,170,120]:[30,50,80]);
const view={app:'arena',host:'native',gpu:'gl',labels:[city],expectedLabels:['City'],
  frames:[{frame:2,shots:{base:next,fast:copy}}]};
const timed=timings(rows);
assert.equal(optimize(true,rows.map(r=>({...r,host:'chromium'})),{}).cases[0].selected,'fast');
for(const change of [
  r=>r.rows[1].p95=0, r=>r.results[1].build='base', r=>r.results[2].end--,
  r=>r.results[0].perf.frames--, r=>r.results[1].first++, r=>r.results[0]={mode:'clean'}
]) {
  const report=structuredClone(timed);
  change(report);
  assert.equal(run(false,'optimize',save('tampered.json',report),'--against','base').code,'INCOMPLETE_REPORT');
}
function choose(ok,entry,report=timed,limits={}) {
  return run(ok,'optimize',save('times.json',report),'--against','base',
    '--visual',save('views.json',{version:1,cases:[entry]}),'--limits',save('max.json',limits));
}
const gain=(series,pct,limits={},ok=true)=>run(ok,'optimize',save('gain.json',timings(series)),
  '--against','base','--min-gain',String(pct),'--limits',save('max.json',limits));
assert.equal(gain(rows,20).cases[0].selected,'fast');
assert.equal(gain(rows,26).cases[0].selected,'base');
assert.equal(gain(rows,50,{p95:10}).cases[0].selected,'fast');
const unreliable=rows.map((r,i)=>({...r,p95:[10,11,13,1,14,15][i]}));
assert.equal(gain(unreliable,5).cases[0].selected,'base');
for(const pct of [0,101,'bogus']) assert.equal(gain(rows,pct,{},false).code,'USAGE');
const matched=choose(true,view).cases[0];
assert.equal(matched.selected,'fast');
const visualHashes=matched.measurements.flatMap(m=>m.visual.shots.map(s=>({...s,app:'arena',host:'native',gpu:'gl'})));
const recorded={...timed,visual:visualHashes};
assert.equal(choose(true,view,recorded).cases[0].selected,'fast');
assert.equal(run(false,'optimize',save('linked.json',recorded),'--against','base').code,'INCOMPLETE_VISUAL');
// Equal PNGs cannot hide a different game state or a lower quality setting.
{
  const fields=['cw.tick','cw.view','cw.quality','cw.quality_mode','cw.quality_rung','game.keys'];
  const report={...timed,stateFields:fields,visual:[]},entry={...view,frames:[]};
  const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
  for(const frame of [100,299,300]) {
    const shots={};
    for(const build of ['base','fast']) {
      const name=shots[build]=frame+'-'+build+'.png';
      writeFileSync(join(root,name),readFileSync(join(root,next)));
      const state=save(name+'.json',{'cw.frame':frame,'cw.tick':frame,'cw.gpu.api':1,'cw.gpu.errors':0,
        'cw.simulation':0,'cw.view':[64,32],'cw.quality':3,'cw.quality_mode':0,'cw.quality_rung':0,'game.keys':2});
      report.visual.push({app:'arena',host:'native',gpu:'gl',build,frame,
        sha256:digest(join(root,name)),stateSha256:digest(state)});
    }
    entry.frames.push({frame,shots});
  }
  assert.equal(choose(true,entry,report).cases[0].selected,'fast');
  const name='100-fast.png.json',state=JSON.parse(readFileSync(join(root,name)));
  const file=save(name,{...state,'game.keys':1});
  assert.equal(choose(false,entry,report).code,'ARTIFACT_CHANGED');
  report.visual[1].stateSha256=digest(file);
  const mismatch=choose(true,entry,report).cases[0];
  assert.equal(mismatch.selected,'base');
  assert.deepEqual(mismatch.measurements[1].visual.issues,[{issue:'state mismatch',frame:100,field:'game.keys',expected:2,observed:1}]);
  save(name,{...state,'cw.quality':1});
  report.visual[1].stateSha256=digest(file);
  assert.equal(choose(true,entry,report).cases[0].selected,'base');
  save(name,{...state,'game.keys':undefined});
  report.visual[1].stateSha256=digest(file);
  assert.equal(choose(false,entry,report).code,'INCOMPLETE_VISUAL');
  console.log('ok   raw native and Chromium timings, state hashes, quality and gameplay mismatches');
}
const soft={...view,frames:[{frame:2,shots:{base:next,fast:blur}}]};
assert.equal(choose(false,soft,recorded).code,'ARTIFACT_CHANGED');
const quality=choose(true,soft).cases[0];
assert.equal(quality.selected,'base');
assert(quality.measurements[1].visual.issues.some(i=>i.issue==='soft label'));
assert.equal(choose(false,soft,timed,{p95:10}).code,'OPTIMIZATION_FAILED');
const swapped={...view,regions:[{name:'player',box:[0,0,64,32],maxChanged:.01}],
  frames:[{frame:2,shots:{base:next,fast:old}}]};
const changed=choose(true,swapped).cases[0];
assert.equal(changed.selected,'base');
assert(changed.measurements[1].visual.issues.some(i=>i.issue==='changed pixels' && i.observed===1));
for(const bad of [{...view,gpu:'webgpu'}, {...view,frames:[]},
  {...view,frames:[{frame:1,shots:{base:next}}]}, {...view,frames:[{frame:1,shots:{base:next,fast:next}}]}])
  assert.equal(choose(false,bad).code,'INCOMPLETE_VISUAL');
assert.equal(choose(false,{...view,regions:[{name:'player',box:[0,0,64,32],maxChanged:2}]}).code,'INVALID_REGION');
const scenery={app:'arena',host:'native',gpu:'gl',regions:terrain,
  frames:[{frame:1,shots:{base:noise,fast:diagonal}}]};
const repeat=choose(true,scenery).cases[0];
assert.equal(repeat.selected,'base');
assert(repeat.measurements[1].visual.issues.some(i=>i.issue==='possible tiling'));
assert.equal(run(false,'visual','views.json','--visual','views.json').code,'USAGE');
console.log('ok   visual eligibility, screenshot integrity, region changes, text and tiling');
console.log('ok   paired performance comparisons, missing runs and budget limits');

// Check the first breach, a larger peak with ties, and multiple frames per
// fixed tick across a longer replay than the engine's timing ring.
{
  const {measure,renderMetrics}=await import('../tools/lib/render-budget.mjs');
  const frames=4,size={w:2,h:2},samples=[{frame:3,path:'frame-3'}];
  async function fixture(name,early,late,pixel=false,tested=100) {
    const dir=join(root,name);
    for(const sub of ['cpu','frame-3']) mkdirSync(join(dir,sub),{recursive:true});
    const cpu=[],color=[];
    for(let frame=1;frame<=frames;frame++) {
      const row={frame,tick:frame,state:{score:frame}};
      cpu.push(JSON.stringify(row));
      const work={frame,tick:frame,rendered:true,...Object.fromEntries(renderMetrics.map(k=>[k,0]))};
      color.push(JSON.stringify({...row,work}));
    }
    save(name+'/cpu/plan.json',{app:'test',seed:1,frames,input:[]});
    save(name+'/cpu/input.json',[]);
    writeFileSync(join(dir,'cpu/trace.jsonl'),cpu.join('\n'));
    writeFileSync(join(dir,'webgpu-color.jsonl'),color.join('\n'));
    const image={backend:'webgpu',view:'color',frames,peaks:{rendered_frames:frames,last_frame:frames,metrics:{}}};
    const {comparison,digest}=await measure(dir,image,{});
    for(const [frame,kept] of [[3,early],[4,late]]) {
      const folder=name+(frame===3?'/frame-3/':'/');
      const state={'cw.frame':frame,'render.triangle_cull_draws':1,'render.triangle_cull_tested':tested,
        'render.meshlets_tested':2,'render.meshlets_hiz':2};
      const stats={ok:true,tested,kept,tiles:2,empty_tiles:0};
      const shot='webgpu-color.png',passes='webgpu-color.passes.jsonl';
      const pixels=new Uint8Array(16).fill(255);
      if(frame===3 && pixel) pixels[8]=254;
      writePng(join(root,folder+shot),2,2,pixels);
      const sha256=createHash('sha256').update(readFileSync(join(root,folder+shot))).digest('hex');
      save(folder+'webgpu-color.json',state);
      const {work}=JSON.parse(color[frame-1]);
      writeFileSync(join(root,folder+passes),JSON.stringify(work)+'\n'+JSON.stringify(stats));
      save(folder+'capture.json',{version:1,size,binary:'test',backends:['webgpu'],frames:frame,
        ...(frame===frames?{samples}:{traceFrames:frames}),
        images:[{...image,work,frames:frame,trace:comparison.sha256,workSha256:digest,shot,passes,sha256,
          culling:cullingSample(state,stats,frame)}]});
    }
  }
  await fixture('before',80,80);
  await fixture('after',80,40);
  const compare=(ok,...args)=>run(ok,'budget','after','--against','before','--culling',...args);
  assert.deepEqual(caps.budget.culling,{backend:'webgpu',pixels:'exact',metric:'kept',offline:true});
  assert.equal(compare(true,'--min-gain','25').culling.saved,40);
  assert.equal(compare(false,'--min-gain','26').violations[0].minimum,42);
  assert.equal(compare(false,'--min-gain','0').code,'USAGE');
  assert.equal(run(false,'budget','after','--culling').code,'USAGE');
  assert.equal(run(false,'budget','after','--against','before','--min-gain','5').code,'USAGE');
  await fixture('after',80,80);
  assert.equal(compare(false).violations[0].metric,'saved');
  await fixture('after',81,40);
  assert.deepEqual(compare(false).violations,[{backend:'webgpu',metric:'kept',frame:3,value:81,limit:80}]);
  await fixture('after',80,40,true);
  const mismatch=compare(false);
  assert.equal(mismatch.code,'RENDER_BUDGET');
  assert.deepEqual(mismatch.violations[0].firstPixel,{x:0,y:1});
  assert.equal(mismatch.culling.samples[0].changedPixels,1);
  assert.deepEqual(mismatch.next.argv,['probe',join(root,'after/frame-3'),'0','1']);
  assert.deepEqual(run(true,...mismatch.next.argv).backends.webgpu.rgb.color,[254,255,255]);
  await fixture('after',80,40,false,101);
  assert.equal(compare(false).code,'UNPAIRED');
  await fixture('after',80,40);
  const passes=join(root,'after/frame-3/webgpu-color.passes.jsonl');
  const original=readFileSync(passes,'utf8');
  writeFileSync(passes,original.replace('"kept":80','"kept":79'));
  assert.equal(compare(false).code,'ARTIFACT_CHANGED');
  writeFileSync(passes,original.replace('"triangles":0','"triangles":1'));
  assert.equal(compare(false).code,'ARTIFACT_CHANGED');
  writeFileSync(join(root,'after/frame-3/webgpu-color.passes.jsonl'),'truncated');
  assert.equal(compare(false).code,'INVALID_CAPTURE');
  const file='after/capture.json';
  save(file,{...JSON.parse(readFileSync(join(root,file))),samples:[]});
  assert.equal(compare(false).code,'UNPAIRED');
  console.log('ok   paired culling readbacks, exact pixels, per-frame regressions and aggregate savings');
}
{
  const {measure,renderMetrics}=await import('../tools/lib/render-budget.mjs');
  const dir=join(root,'render');
  mkdirSync(join(dir,'cpu'),{recursive:true});
  const frames=2052;
  const cpu=[], color=[];
  for (let frame=1;frame<=frames;frame++) {
    const tick=Math.ceil(frame/2), row={frame,tick,state:{score:tick}};
    cpu.push(JSON.stringify(row));
    const work={frame,tick,rendered:true,...Object.fromEntries(renderMetrics.map(k=>[k,0]))};
    work.triangles=frame===2?150:frame>=2051?200:100;
    color.push(JSON.stringify({...row,work}));
  }
  writeFileSync(join(dir,'cpu/trace.jsonl'),cpu.join('\n'));
  writeFileSync(join(dir,'gl-color.jsonl'),color.join('\n'));
  const image={backend:'gl',view:'color',frames,peaks:{rendered_frames:frames,last_frame:frames,
    metrics:{triangles:{value:200,frame:2051,tick:1026}}}};
  const {comparison,digest}=await measure(dir,image,{});
  save('render/capture.json',{version:1,backends:['gl'],frames,size:{w:640,h:480},
    images:[{...image,trace:comparison.sha256,workSha256:digest}]});
  const budget=(ok,spec)=>run(ok,'budget',dir,'--limits',save('work.json',{triangles:spec}));
  const failure=budget(false,100);
  assert.equal(failure.code,'RENDER_BUDGET');
  assert.deepEqual(failure.violations,[{backend:'gl',metric:'triangles',limit:100,
    first:{frame:2,tick:1,value:150},frame:2051,tick:1026,value:200,over:3}]);
  assert(budget(true,{max:100,from:3,to:2050}).ok);
  for (const spec of [null,-1,{},[],{max:1,from:null},{max:1,to:2053},{max:1,to:2,from:3},{max:1,start:5}])
    assert.equal(budget(false,spec).code,'INVALID_LIMITS');
  // Same peaks, opposite movements, a direction reversal and a final increase.
  const ref=join(root,'baseline');
  mkdirSync(join(ref,'cpu'),{recursive:true});
  const reference=color.map((line,i)=>{
    const row=JSON.parse(line);
    row.work.triangles=({1:100,2:160,3:110,4:90,5:80,6:120,2052:140})[i+1]??row.work.triangles;
    return JSON.stringify(row);
  });
  writeFileSync(join(ref,'cpu/trace.jsonl'),cpu.join('\n'));
  writeFileSync(join(ref,'gl-color.jsonl'),reference.join('\n'));
  for (const name of ['baseline','render']) {
    save(name+'/cpu/plan.json',{app:'test',seed:1,frames,input:[]});
    save(name+'/cpu/input.json',[]);
  }
  const prior=await measure(ref,image,{});
  save('baseline/capture.json',{version:1,backends:['gl'],frames,size:{w:640,h:480},
    images:[{...image,trace:prior.comparison.sha256,workSha256:prior.digest}]});
  const diff=()=>run(true,'budget',dir,'--against',ref).differences.gl;
  const {metrics,changes}=diff();
  assert.deepEqual(metrics,renderMetrics);
  assert.equal(changes.length,1);
  const [{metric,increase,decrease}]=changes;
  assert.equal(metric,'triangles');
  assert.equal(increase.frames,3);
  assert.equal(increase.intervals,2);
  assert.deepEqual(increase.first,{frame:4,tick:2,baseline:90,candidate:100,delta:10});
  assert.deepEqual(increase.peak,{frame:2052,tick:1026,baseline:140,candidate:200,delta:60});
  assert.deepEqual(increase.longest,{from:4,through:5,frames:2,endedAt:6});
  assert.deepEqual(decrease.longest,{from:2,through:3,frames:2,endedAt:4});
  assert.equal(decrease.peak.frame,6);
  assert.equal(decrease.peak.delta,-20);
  assert.deepEqual(run(true,'budget',dir,'--against',dir).differences.gl.changes,[]);
  assert.equal(run(false,'budget',dir).code,'USAGE');
  save('baseline/cpu/input.json',[{frame:2}]);
  assert.equal(run(false,'budget',dir,'--against',ref).code,'UNPAIRED');
  save('baseline/cpu/input.json',[]);
  writeFileSync(join(ref,'gl-color.jsonl'),color.join('\n'));
  assert.equal(run(false,'budget',dir,'--against',ref).code,'INVALID_CAPTURE');
  const inconsistent=JSON.parse(color[0]);
  inconsistent.work.texture_bytes=42;
  writeFileSync(join(dir,'gl-color.jsonl'),[JSON.stringify(inconsistent),...color.slice(1)].join('\n'));
  await assert.rejects(measure(dir,image,{asset_bytes:0}),{code:'INCOMPLETE_REPORT'});
  const attachments=color.map(line=>{
    const row=JSON.parse(line);
    for(const field of ['texture_bytes','geometry_bytes','asset_bytes']) delete row.work[field];
    return JSON.stringify(row);
  });
  writeFileSync(join(dir,'gl-color.jsonl'),attachments.join('\n'));
  const oldTargets=await measure(dir,image,{triangles:200});
  assert(oldTargets.metrics.includes('target_bytes') && !oldTargets.metrics.includes('texture_bytes'));
  await assert.rejects(measure(dir,image,{asset_bytes:0}),{code:'INCOMPLETE_REPORT'});
  const lit=attachments.map(line=>{
    const row=JSON.parse(line);
    for (const field of ['target_bytes','target_excess_bytes','target_trim_bytes']) delete row.work[field];
    return JSON.stringify(row);
  });
  writeFileSync(join(dir,'gl-color.jsonl'),lit.join('\n'));
  const oldLit=await measure(dir,image,{triangles:200});
  assert(oldLit.digest && oldLit.metrics.includes('lights_dropped') && !oldLit.metrics.includes('target_bytes'));
  await assert.rejects(measure(dir,image,{target_bytes:100}),{code:'INCOMPLETE_REPORT'});
  const legacy=lit.map(line=>{
    const row=JSON.parse(line);
    for(const field of ['clustered_lights','lights_dropped','cluster_references','cluster_peak',
      'cluster_dropped','shadow_faces','shadow_cascades']) delete row.work[field];
    return JSON.stringify(row);
  });
  writeFileSync(join(dir,'gl-color.jsonl'),legacy.join('\n'));
  const oldWork=await measure(dir,image,{triangles:200});
  assert(oldWork.digest);
  assert(!oldWork.metrics.includes('lights_dropped'));
  writeFileSync(join(dir,'gl-color.jsonl'),[legacy[0],...color.slice(1)].join('\n'));
  await assert.rejects(measure(dir,image,{triangles:200}),{code:'INCOMPLETE_REPORT'});
  writeFileSync(join(dir,'gl-color.jsonl'),legacy.join('\n'));
  await assert.rejects(measure(dir,image,{cluster_dropped:0}),{code:'INCOMPLETE_REPORT'});
  writeFileSync(join(dir,'gl-color.jsonl'),color.slice(1).join('\n'));
  assert.equal(budget(false,200).code,'INVALID_CAPTURE');
}
console.log('ok   offline replay budgets, first exceedance, equal peaks, frame windows and incomplete evidence');


// An isolated peak loses to sustained work crossing both 64-pixel boundaries.
{
  const {densestRegion,regionAt}=await import('../tools/lib/capture.mjs');
  const w=132,h=129,rgba=new Uint8Array(w*h*4);
  const region=()=>densestRegion({w,h,rgba},1);
  assert.equal(region(),null);
  rgba[2]=255;
  for(let y=45;y<109;y++) for(let x=33;x<97;x++) rgba[(y*w+x)*4+2]=3;
  assert.deepEqual(regionAt({w,h,rgba},65,77,1),{...region(),saturated:0});
  assert.deepEqual(region(),{box:[33,45,64,64],total:8192,mean:2});
  rgba.fill(255);
  assert.deepEqual(region(),{box:[0,0,64,64],total:254*4096,mean:254});
  rgba.fill(0);
  rgba[rgba.length-2]=2;
  assert.deepEqual(regionAt({w,h,rgba},w-1,h-1,1),{...region(),saturated:0});
  assert.deepEqual(region(),{box:[68,65,64,64],total:1,mean:1/4096});
}
