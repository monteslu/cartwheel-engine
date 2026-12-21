// Prepare or audit a reviewer-graded benchmark. Never execute submissions.
import {createHash,randomInt} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {inventory,starterHash,freeze,stage,separate} from './lib/agent-fixtures.mjs';
import {isDeepStrictEqual} from 'node:util';
import {auditReport,evidenceFile,inside} from './lib/agent-evidence.mjs';
import {compareEngines,orderFor,scoreSensitivity} from './lib/agent-comparison.mjs';
import {gradeOptimization} from './lib/agent-optimize.mjs';
import {gradeFeature,names as placements} from './lib/agent-feature.mjs';
import {gradeRender} from './lib/agent-render.mjs';
import {gradeArena} from './lib/agent-arena.mjs';
import {gradeWeb,checkLayout,ticks as webTicks} from './lib/agent-web.mjs';
import {gradeSwim,names as swimRoutes} from './lib/agent-swim.mjs';
import {boardTick,gradeBoardViews} from './lib/agent-board-views.mjs';
import {gradeTabletop} from './lib/agent-tabletop.mjs';
import {gradeDungeon,modes,validSeeds} from './lib/agent-dungeon.mjs';
import {gradeCollision,routes as shots} from './lib/agent-collision.mjs';
import {gradeRegression,routes} from './lib/agent-regression.mjs';
import {motionFiles,motionRegions,validateMotionChecks} from './lib/agent-motion.mjs';
import {decodeImage} from './lib/png.mjs';

const read=file=>JSON.parse(readFileSync(file));
const digest=v=>createHash('sha256').update(v).digest('hex');
const tasks=[...read(new URL('../tests/agent-tasks.json',import.meta.url)).filter(t=>['jump','race'].includes(t.task)),
  ...read(new URL('../tests/agent-extended.json',import.meta.url))];
const scheduleVersion=config=>config.motionChecks!==undefined?5:config.motion===undefined?3:4;
const weights={completion:25,time:15,tokens:15,visual:15,verification:10,runtime:10,interventions:5,deployment:5};
const visual=['Legible targets and text','Material and lighting quality','Stable motion without distracting repeats or flicker'];
const verification=['Agent supplied a repeatable success check','Agent demonstrated a failing control'];
const positive=n=>Number.isSafeInteger(n) && n>0;
const label=s=>typeof s==='string' && !!s.trim();
function check(ok,message) { if(!ok) throw Error(message); }
function trialCount({trialsPerTask=3}) {
  check(Number.isInteger(trialsPerTask) && trialsPerTask>=3 && trialsPerTask<=100,
    'Expected trialsPerTask to be an integer from 3 to 100');
  return trialsPerTask;
}
function budget({limitMs,tokenLimit,toolLimit},sessions) {
  const total={sessions,elapsedMs:sessions*limitMs,tokens:sessions*tokenLimit,tools:sessions*toolLimit};
  check(Object.values(total).every(Number.isSafeInteger),'Study budget exceeds safe integer range');
  return total;
}
function schedule(config,bundle) {
  motionFiles(config.motion);
  validateMotionChecks(config,tasks);
  const version=scheduleVersion(config);
  const trials=trialCount(config);
  const {engines,limitMs,tokenLimit,toolLimit,frameBudgetMs}=config;
  check(['model','machine','tools','cache','grading','fixtures'].every(k=>label(config[k])) &&
    [limitMs,tokenLimit,toolLimit].every(positive) && Number.isFinite(frameBudgetMs) && frameBudgetMs>0,
    'Missing protocol, fixture revision or budgets');
  check(Array.isArray(engines) && engines.length>=2 && engines.length<=7 &&
    engines.every(e=>label(e?.name) && label(e.revision)) &&
    new Set(engines.map(e=>e.name.trim().toLowerCase())).size===engines.length,
    'Specify two to seven distinct engines and their revisions');
  if(config.optimizationDevice!==undefined) {
    const pin=config.optimizationDevice;
    check(label(pin?.hardware) && Array.isArray(pin.renderers) &&
      pin.renderers.length===engines.length && pin.renderers.every(label),
      'Specify optimization hardware and one renderer per engine');
  }
  check(Array.isArray(config.dungeonSeeds) && config.dungeonSeeds.length===trials &&
    config.dungeonSeeds.every(validSeeds) && new Set(config.dungeonSeeds.flat()).size===3*trials,
    'Expected one group of three globally distinct dungeon seeds per trial');
  const protocol=digest(JSON.stringify({version,config,tasks,weights,visual,verification}));
  const attempts=[];
  for(const task of tasks) for(let trial=1;trial<=trials;trial++) {
    const order=orderFor(engines.length,attempts.length/engines.length,trials);
    for(const side of order) {
      const id=String(attempts.length+1).padStart(String(tasks.length*trials*engines.length).length,'0')+'-'+task.task+'-'+trial;
      const expected={id,protocol,engine:engines[side].name,revision:engines[side].revision,task:task.task,trial,promptHash:digest(task.prompt)};
      if(bundle) expected.starterHash=starterHash(bundle,expected);
      if(task.task==='tabletop') expected.boardTick=boardTick(trial);
      attempts.push({expected,side,prompt:task.prompt,checks:task.checks});
    }
  }
  return {version,config,weights,visual,verification,protocol,attempts};
}

async function measureMotion(config,task,dir,readFrame) {
  const clip=motionFiles(config.motion),pixels=new Set();
  const rules=config.motionChecks?.[task];
  const regions=rules && motionRegions(rules,150-config.motion.radius);
  let previous,held=0,longestHold=0;
  for(const file of clip) {
    const {rgba}=await readFrame(file);
    if(regions) {
      try { regions.add(rgba); }
      catch(error) { throw Error(error.message+' at '+join(dir,file)); }
    }
    const hash=digest(rgba);
    pixels.add(hash);
    held=hash===previous?held+1:1;
    longestHold=Math.max(longestHold,held);
    previous=hash;
  }
  return {frames:clip.length,distinct:pixels.size,longestHold,...(regions?{regions:regions.report()}:{})};
}

async function score(root,plan,progress) {
  const {version}=plan;
  const {limitMs,tokenLimit,toolLimit,frameBudgetMs,engines}=plan.config;
  const sessions=new Set(),attempts=[],pending=[];
  const recorded={sessions:0,elapsedMs:0,tokens:0,tools:0,interventions:0};
  for(const {expected,checks,side} of plan.attempts) {
    const dir=inside(root,expected.id);
    const hashes={};
    async function load(name) {
      const {digest,value}=await evidenceFile(dir,name,name.endsWith('.json'));
      hashes[name]=digest;
      return value;
    }
    await load('prompt.txt');
    check(hashes['prompt.txt']===expected.promptHash,'Prompt changed in '+dir);
    const waiting=progress && !existsSync(join(dir,'grade.json'));
    const usageRecorded=existsSync(join(dir,'usage.json'));
    const frozen=expected.starterHash!==undefined;
    const staged=frozen && existsSync(join(dir,'staged.json'));
    if(staged) check(isDeepStrictEqual(await load('staged.json'),expected),'Invalid staging record in '+dir);
    if(frozen && (!waiting || usageRecorded)) check(staged,'Unstaged attempt in '+dir);
    if(waiting) {
      pending.push({id:expected.id,engine:expected.engine,task:expected.task,trial:expected.trial,usageRecorded,...(frozen?{staged}:{})});
      if(!usageRecorded) continue;
    }
    const usage=await load('usage.json');
    const {session,inputTokens,outputTokens,elapsedMs,tools,interventions}=usage;
    const tokens=inputTokens+outputTokens;
    check(isDeepStrictEqual(usage.expected,expected) && label(session) && !sessions.has(session) &&
      [tools,interventions,inputTokens,outputTokens].every(v=>Number.isSafeInteger(v) && v>=0) &&
      Number.isSafeInteger(tokens) && positive(elapsedMs),'Invalid usage or reused session in '+dir);
    sessions.add(session);
    recorded.sessions++;
    for(const [key,value] of Object.entries({elapsedMs,tokens,tools,interventions})) {
      recorded[key]+=value;
      check(Number.isSafeInteger(recorded[key]),'Study usage exceeds safe integer range in '+dir);
    }
    if(waiting) continue;
    const grade=await load('grade.json');
    check(Array.isArray(grade.checks) && grade.checks.length===checks.length &&
      grade.checks.every(c=>typeof c==='boolean'),'Invalid rubric in '+dir);
    const within=elapsedMs<=limitMs && tokens<=tokenLimit && tools<=toolLimit;
    let accepted=within && grade.checks.every(Boolean);
    const points=Object.fromEntries(Object.keys(weights).map(k=>[k,0]));
    let p95Ms=null,optimization,boardViews,motion;
    if(accepted) {
      check(tokens>0,'Missing token usage in '+dir);
      for(const [key,list] of Object.entries({visual,verification}))
        check(Array.isArray(grade[key]) && grade[key].length===list.length && grade[key].every(v=>typeof v==='boolean'),
          'Invalid '+key+' ratings in '+dir);
      check(typeof grade.deployed==='boolean','Missing deployment result in '+dir);
      if(expected.task==='jump' || expected.task==='race') {
        const task=expected.task,report=await load(task+'/report.json');
        check(report?.task===task,'Wrong control report in '+dir);
        await auditReport(inside(dir,task),report,undefined,{
          engine:expected.engine,record:(name,hash)=>{hashes[task+'/'+name]=hash;}
        });
      }
      if(expected.task==='replay') {
        const observations={};
        for(const name of ['starter',...Object.keys(routes)]) for(const suffix of ['','-repeat']) {
          const key=name+suffix;
          observations[key]=await load('replay/'+key+'.trace.json');
        }
        const result=gradeRegression(await load('replay/diagnosis.json'),observations);
        check(result.ok && isDeepStrictEqual(result.checks,grade.checks),'Replay observations do not support acceptance in '+dir);
      }
      if(expected.task==='arena') {
        const result=gradeArena(await load('arena/rounds.json'));
        check(result.ok,'Arena observations do not support acceptance in '+dir+' '+JSON.stringify(result));
      }
      if(expected.task==='swim') {
        const traces={};
        for(const name of swimRoutes) traces[name]=await load('swim/'+name+'.trace.json');
        const result=gradeSwim(await load('swim/trial.json'),traces);
        check(result.ok,'Swimming observations do not support acceptance in '+dir+' '+JSON.stringify(result));
      }
      if(expected.task==='tabletop') {
        const result=gradeTabletop({rules:await load('tabletop/rules.trace.json'),
          repeat:await load('tabletop/repeat.trace.json')});
        check(result.ok,'Tabletop observations do not support acceptance in '+dir+' '+JSON.stringify(result));
        const spec=await load('tabletop/views.json');
        check(spec?.tick===expected.boardTick,'Expected scheduled tabletop tick '+expected.boardTick+' in '+dir);
        boardViews=await gradeBoardViews(spec,file=>readFrame('tabletop/'+file));
      }
      if(expected.task==='dungeon') {
        const seeds=plan.config.dungeonSeeds[expected.trial-1],runs={};
        for(const seed of seeds) {
          runs[seed]={};
          for(const mode of modes) runs[seed][mode]=await load('dungeon/'+seed+'-'+mode+'.trace.json');
        }
        const result=gradeDungeon(seeds,runs);
        check(result.ok && isDeepStrictEqual(result.checks,grade.checks),
          'Dungeon observations do not support acceptance in '+dir+' '+JSON.stringify(result.errors[0]));
      }
      if(expected.task==='feature') {
        const traces={};
        for(const name of placements) for(const suffix of ['','-repeat']) {
          const key=name+suffix;
          traces[key]=await load('feature/'+key+'.trace.json');
        }
        const result=gradeFeature(traces);
        check(result.ok,'Feature observations do not support acceptance in '+dir+' '+JSON.stringify(result));
      }
      if(expected.task==='collision') {
        const traces={};
        for(const name of ['starter',...Object.keys(shots)]) for(const suffix of ['','-repeat']) {
          const key=name+suffix;
          traces[key]=await load('collision/'+key+'.trace.json');
        }
        const result=gradeCollision(traces);
        check(result.ok && isDeepStrictEqual(result.checks,grade.checks),'Collision observations do not support acceptance in '+dir);
      }
      await load('build');
      await load('review.log');
      if(grade.verification.some(Boolean)) await load('verification.log');
      if(grade.deployed) await load('deploy.log');
      async function readFrame(file) {
        const img=decodeImage(await load(file),file,{maxPixels:1920*1080});
        check(img.w===1920 && img.h===1080,'Expected 1080p captures in '+dir);
        return img;
      }
      if(expected.task==='render') await gradeRender(await load('render/sweep.json'),readFrame);
      if(expected.task==='web') {
        const traces={};
        for(const key of ['native-recording','native-timeout','recording','reload','timeout'])
          traces[key]=await load('web/'+key+'.trace.json');
        const result=gradeWeb(traces,await load('web/network.json'));
        check(result.ok,'Browser observations do not support acceptance in '+dir+' '+JSON.stringify(result));
        for(const run of ['recording','reload']) for(const tick of webTicks)
          checkLayout(await readFrame('web/'+run+'-'+tick+'.png'),tick);
      }
      const captures={};
      for(const file of ['start.png','middle.png','end.png']) captures[file]=await readFrame(file);
      if(plan.config.motion) {
        motion=await measureMotion(plan.config,expected.task,dir,file=>captures[file]??readFrame(file));
        if(motion.regions) accepted=motion.regions.every(r=>r.passed);
      }
      const times=await load('frames.json');
      check(Array.isArray(times) && times.length===300 && times.every(t=>Number.isFinite(t) && t>0),'Expected 300 frame times in '+dir);
      if(expected.task==='optimize') {
        optimization=await gradeOptimization(load,hashes,times,captures,readFrame);
        const previous=attempts.find(a=>a.optimization);
        const renderer=plan.config.optimizationDevice?.renderers[side] ?? previous?.optimization.device;
        check(!renderer || optimization.device===renderer,'Unexpected optimization renderer in '+dir);
        check(!previous || hashes['optimize/input.json']===previous.hashes['optimize/input.json'],
          'Optimization input changed across attempts in '+dir);
      }
      p95Ms=times.sort((a,b)=>a-b)[284];
      const fraction=a=>a.filter(Boolean).length/a.length;
      const metrics={completion:1,time:1-elapsedMs/limitMs,tokens:1-tokens/tokenLimit,
        visual:fraction(grade.visual),verification:fraction(grade.verification),runtime:Math.min(1,frameBudgetMs/p95Ms),
        interventions:1/(1+interventions),deployment:Number(grade.deployed)};
      if(accepted) for(const key of Object.keys(weights)) points[key]=weights[key]*metrics[key];
    } else {
      check(label(grade.reason),'Document the failure in '+dir);
      await load('failure.log');
    }
    attempts.push({...expected,accepted,within,grade,elapsedMs,inputTokens,outputTokens,tools,interventions,p95Ms,optimization,boardViews,motion,points,hashes});
  }
  if(progress) return {version,protocol:plan.protocol,total:plan.attempts.length,
    recorded,unrecordedBudget:budget(plan.config,plan.attempts.length-recorded.sessions),
    ...(plan.config.motionChecks?{motionFailures:attempts.filter(a=>a.motion?.regions?.some(r=>!r.passed)).map(a=>a.id)}:{}),
    audited:attempts.length,remaining:pending.length,next:pending[0]??null,pending};
  function summarize(rows,checks) {
    const sides=engines.map(({name,revision})=>{
      const runs=rows.filter(a=>a.engine===name);
      const sum=metric=>runs.reduce((total,a)=>total+Number(metric(a)),0);
      const points=Object.fromEntries(Object.keys(weights).map(k=>[k,sum(a=>a.points[k])/runs.length]));
      const result={name,revision,accepted:sum(a=>a.accepted),elapsedMs:sum(a=>a.elapsedMs),
        tokens:sum(a=>a.inputTokens+a.outputTokens),interventions:sum(a=>a.interventions),
        points,attempts:runs.length,score:Object.values(points).reduce((total,n)=>total+n,0)};
      result.perAccepted=result.accepted?{elapsedMs:result.elapsedMs/result.accepted,
        tokens:result.tokens/result.accepted}:null;
      if(checks) {
        result.failedChecks=checks.map((check,i)=>({check,count:sum(a=>!a.grade.checks[i])}));
        result.overBudget={time:sum(a=>a.elapsedMs>limitMs),tokens:sum(a=>a.inputTokens+a.outputTokens>tokenLimit),
          tools:sum(a=>a.tools>toolLimit)};
        if(plan.config.motionChecks?.[rows[0].task])
          result.motionFailures=runs.filter(a=>a.motion?.regions?.some(r=>!r.passed)).map(a=>a.id);
        result.failures=runs.filter(a=>!a.accepted).map(a=>a.id);
      }
      return result;
    });
    return {sides,comparisons:compareEngines(engines,rows,{intervals:!checks})};
  }
  const byTask=tasks.map(({task,checks})=>({task,...summarize(attempts.filter(a=>a.task===task),checks)}));
  return {version,protocol:plan.protocol,config:plan.config,weights,...summarize(attempts),byTask,sensitivity:scoreSensitivity(byTask),attempts};
}

// Compare the JSON data model. Ignore object key order and whitespace, but
// preserve trial order, exact numbers and every evidence digest.
function verifyReport(report,file) {
  const bytes=readFileSync(file);
  const published=JSON.parse(bytes);
  const actual=JSON.parse(JSON.stringify(report));
  function compare(a,b,path) {
    if(a===b) return;
    if(a && b && typeof a==='object' && typeof b==='object' && Array.isArray(a)===Array.isArray(b)) {
      if(Array.isArray(a)) check(a.length===b.length,'Report length mismatch at '+path);
      for(const key of new Set([...Object.keys(a),...Object.keys(b)])) {
        const child=path+'/'+key.replaceAll('~','~0').replaceAll('/','~1');
        check(Object.hasOwn(a,key) && Object.hasOwn(b,key),'Report field mismatch at '+child);
        compare(a[key],b[key],child);
      }
      return;
    }
    throw Error('Report value mismatch at '+(path||'/'));
  }
  // Prefer the underlying trial over a downstream difference in a ranking.
  check(Array.isArray(published?.attempts) && actual.attempts.length===published.attempts.length,
    'Report length mismatch at /attempts');
  for(const [index,attempt] of actual.attempts.entries()) {
    try { compare(attempt,published.attempts[index],'/attempts/'+index); }
    catch(error) { throw Error(error.message+' (attempt '+attempt.id+')'); }
  }
  delete actual.attempts;
  delete published.attempts;
  compare(actual,published,'');
  const accepted=report.attempts.filter(a=>a.accepted).length;
  return {verified:true,protocol:report.protocol,reportSha256:digest(bytes),
    frozen:!!report.bundle,blindReview:!!report.review,engines:report.sides.length,
    tasks:report.byTask.length,comparisons:report.comparisons.length,attempts:report.attempts.length,accepted,failed:report.attempts.length-accepted};
}

async function main() {
  const [action,path,config,...extra]=process.argv.slice(2);
  if(action==='check-motion') {
    check(path && label(config) && extra.length===1 && label(extra[0]),
      'Usage: agent-benchmark.mjs check-motion CONFIG.json TASK CLIP_DIR');
    const settings=read(path),dir=realpathSync(extra[0]);
    motionFiles(settings.motion);
    validateMotionChecks(settings,tasks);
    check(settings.motionChecks && Object.hasOwn(settings.motionChecks,config),'No motionChecks for '+config);
    const motion=await measureMotion(settings,config,dir,async file=>{
      const {value}=await evidenceFile(dir,file,false);
      const image=decodeImage(value,file,{maxPixels:1920*1080});
      check(image.w===1920 && image.h===1080,'Expected 1080p captures in '+dir);
      return image;
    });
    const ok=motion.regions.every(r=>r.passed);
    console.log(JSON.stringify({version:1,task:config,ok,motion}));
    if(!ok) process.exitCode=1;
    return;
  }
  const verifying=action==='verify';
  const published=verifying?extra.shift():undefined;
  const scoring=verifying || action==='score';
  const review=action==='blind'||action==='ratings';
  const estimate=action==='estimate';
  const freezing=action==='freeze',staging=action==='stage';
  check((!verifying || (label(config) && label(published))) && ['verify','estimate','init','freeze','stage','progress','score','blind','ratings'].includes(action) && path &&
    (extra.length===((action==='ratings'||freezing||staging)?1:0) || (scoring&&config&&extra.length===2)) &&
    (!(action==='init'||review||freezing||staging)||config) && extra.every(label) && (!estimate||config===undefined||label(config)),
    'Usage: agent-benchmark.mjs check-motion CONFIG.json TASK CLIP_DIR | estimate CONFIG.json [BUNDLE] | init NEW_DIR CONFIG.json | freeze NEW_DIR CONFIG.json BUNDLE | stage DIR DIGEST NEW_WORKSPACE | progress DIR [DIGEST] | score DIR [DIGEST [REVIEW_DIR KEY_DIGEST]] | verify DIR DIGEST REPORT.json [REVIEW_DIR KEY_DIGEST] | blind DIR NEW_DIR | ratings DIR REVIEW_DIR KEY_DIGEST');
  if(action==='init' || estimate || freezing) {
    const settings=read(estimate?path:config);
    const source=freezing?extra[0]:estimate?config:undefined;
    const pinned=settings.fixtures;
    if(source) settings.fixtures='pending';
    else check(!pinned?.startsWith?.('tree-v1:'),'Use freeze to create a verified study');
    if (settings.dungeonSeeds===undefined) {
      const trials=trialCount(settings),seeds=new Set();
      while(seeds.size<3*trials) seeds.add(randomInt(1,0x80000000));
      const values=[...seeds];
      settings.dungeonSeeds=Array.from({length:trials},(_,i)=>values.slice(3*i,3*i+3));
    }
    let plan=schedule(settings),bundle;
    if(source) {
      if(freezing) separate(source,path);
      bundle=await inventory(source,settings.engines,tasks);
      settings.fixtures=bundle.summary.fixtures;
      check(pinned===undefined || pinned===settings.fixtures,'Expected the pinned fixture digest or omit fixtures');
      plan=schedule(settings,bundle);
    }
    const summary={trialsPerTask:trialCount(settings),tasks:tasks.length,engines:settings.engines.length,
      attempts:plan.attempts.length,budget:budget(settings,plan.attempts.length),...(bundle?{bundle:bundle.summary}:{})};
    if(estimate) {
      console.log(JSON.stringify(summary));
      return;
    }
    mkdirSync(path);
    if(bundle) await freeze(source,bundle,join(path,'fixtures'));
    writeFileSync(join(path,'schedule.json'),JSON.stringify(plan,null,2)+'\n',{flag:'wx'});
    for(const {expected,prompt} of plan.attempts) {
      const dir=join(path,expected.id);
      mkdirSync(dir);
      writeFileSync(join(dir,'prompt.txt'),prompt,{flag:'wx'});
    }
    console.log(JSON.stringify({protocol:plan.protocol,...summary}));
  } else {
    const root=realpathSync(path),plan=read(inside(root,'schedule.json'));
    check(plan.version===scheduleVersion(plan.config),'Use the original scorer revision for this schedule version');
    check(review || !config || config===plan.protocol,'Protocol digest changed');
    let bundle;
    if(plan.config.fixtures?.startsWith?.('tree-v1:')) {
      bundle=await inventory(join(root,'fixtures'),plan.config.engines,tasks);
      check(bundle.summary.fixtures===plan.config.fixtures,'Fixture bundle changed');
    }
    check(isDeepStrictEqual(plan,schedule(plan.config,bundle)),'Schedule changed');
    if(staging) {
      check(bundle,'Stage requires a frozen study');
      const {next}=await score(root,plan,true);
      check(next,'All attempts are graded');
      check(!next.staged && !next.usageRecorded,'Finish the existing attempt '+next.id);
      const attempt=plan.attempts.find(a=>a.expected.id===next.id);
      console.log(JSON.stringify(await stage(root,bundle,attempt,extra[0])));
      return;
    }
    if(review) {
      const {blind,ratings}=await import('./lib/agent-review.mjs');
      console.log(JSON.stringify(action==='blind'?await blind(root,plan,config):await ratings(root,plan,config,extra[0])));
      return;
    }
    const report=await score(root,plan,action==='progress');
    if(bundle) report.bundle=bundle.summary;
    if(scoring && plan.config.motion && report.attempts.some(a=>a.motion))
      check(extra.length===2,'Motion study requires blind ratings and key digest');
    if(extra.length) {
      const {ratings}=await import('./lib/agent-review.mjs');
      const reviewed=await ratings(root,plan,...extra);
      const byId=new Map(reviewed.results.map(r=>[r.id,r]));
      for(const attempt of report.attempts) if(attempt.accepted || attempt.motion) {
        const rating=byId.get(attempt.id);
        check(isDeepStrictEqual(attempt.grade.visual,rating?.visual),
          'Missing or inconsistent blind ratings for '+attempt.id);
        if(attempt.boardViews) for(const view of ['overhead','grazing']) {
          for(const {cell,owner} of attempt.boardViews[view].cells)
            check(rating.board[view][cell]===String(owner),
              'Blind reading disagrees with replay at '+attempt.id+' '+view+' cell '+cell);
        }
      }
      report.review=reviewed;
    }
    console.log(JSON.stringify(verifying?verifyReport(report,published):report));
  }
}

// Let Node drain its workers on invalid evidence. An uncaught rejection can
// hang Node 24 during shutdown while a V8 worker waits for collection.
main().catch(error=>{
  console.error(error);
  process.exitCode=1;
});
