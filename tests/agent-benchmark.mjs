// Synthetic receipts exercise scoring only. Never use these numbers as engine results.
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {pairedGains} from '../tools/lib/agent-optimize.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {reference as placement,names as placements} from '../tools/lib/agent-feature.mjs';
import {reference as board} from '../tools/lib/agent-tabletop.mjs';
import {gradeDungeon,frames,modes} from '../tools/lib/agent-dungeon.mjs';
import {reference as shot,routes as shots} from '../tools/lib/agent-collision.mjs';
import {reference,routes} from '../tools/lib/agent-regression.mjs';
import {writePng} from '../tools/lib/png.mjs';

const root=mkdtempSync(join(tmpdir(),'cw-benchmark-'));
const dir=join(root,'audit'),file=join(root,'protocol.json');
const write=(path,v)=>writeFileSync(path,JSON.stringify(v));
let invocation=0;
function run(...args) {
  invocation++;
  const result=spawnSync(process.execPath,['tools/agent-benchmark.mjs',...args],
    {encoding:'utf8',maxBuffer:8<<20,timeout:30000,killSignal:'SIGKILL'});
  if(result.error) throw Error('Benchmark '+args[0]+' call '+invocation+' failed: '+result.error.message);
  return result;
}
const score=()=>run('score',dir);
try {
  const config={model:'fixture',machine:'local',tools:'fixture',cache:'cold',grading:'test',fixtures:'abc',
    engines:[{name:'a',revision:'1'},{name:'b',revision:'2'}],limitMs:200,tokenLimit:200,toolLimit:10,frameBudgetMs:10};
  write(file,config);
  const init=run('init',dir,file);
  assert.equal(init.status,0,init.stderr);
  assert.equal(JSON.parse(init.stdout).attempts,72);
  const schedule=join(dir,'schedule.json');
  const plan=JSON.parse(readFileSync(schedule));
  assert.equal(new Set(plan.attempts.map(a=>a.expected.task)).size,12);
  const accepted=plan.attempts.findIndex(a=>a.expected.task==='replay' && a.side===0);
  const tabletop=plan.attempts.findIndex(a=>a.expected.task==='tabletop' && a.side===0);
  const views=join(dir,plan.attempts[tabletop].expected.id,'tabletop');
  const pose=(name,color)=>writePng(join(views,name+'.png'),1920,1080,new Uint8Array(1920*1080*4).fill(color));
  const dungeon=plan.attempts.findIndex(a=>a.expected.task==='dungeon' && a.side===0);
  const seeds=plan.config.dungeonSeeds[0];
  assert.equal(new Set(plan.config.dungeonSeeds.flat()).size,9);
  const samples={};
  for (const [index,seed] of seeds.entries()) {
    const trial=samples[seed]={};
    for(const mode of modes) {
      const idle=mode==='idle',missing=mode==='absent';
      trial[mode]=Array.from({length:frames},(_,i)=>[i+1,seed,0,missing?-1:1,2,
        idle?0:Math.min(i,missing?1:2),!idle && (i===1 || i===2)?2:0,
        Number(!idle&&!missing&&i>=1),Number(!idle&&!missing&&i>=2),0,2,1<<(index*2),0,0,0,0,0]);
    }
  }
  assert(gradeDungeon(seeds,samples).ok);
  for (const [mode,i,j,value] of [['manual',1,5,2],['absent',1,7,1],['bot',0,4,0],['bot',1,6,4],['idle',1,6,2],['manual',9,10,0]]) {
    const bad=structuredClone(samples);
    bad[seeds[1]][mode][i][j]=value;
    assert(!gradeDungeon(seeds,bad).ok);
  }
  const duplicate=structuredClone(samples);
  for (const mode of modes) for(const row of duplicate[seeds[1]][mode]) row[11]=1;
  assert(!gradeDungeon(seeds,duplicate).ok);
  const optimize=plan.attempts.findIndex(a=>a.expected.task==='optimize' && a.side===0);
  const performance=join(dir,plan.attempts[optimize].expected.id,'optimize');
  const feature=plan.attempts.findIndex(a=>a.expected.task==='feature' && a.side===0);
  const collision=plan.attempts.findIndex(a=>a.expected.task==='collision' && a.side===0);
  const first=join(dir,plan.attempts[accepted].expected.id);
  for(const [i,{expected,side,checks}] of plan.attempts.entries()) {
    const target=join(dir,expected.id);
    assert.equal(side,[0,1,1,0][i%4]);
    write(join(target,'usage.json'),{expected,session:String(i),inputTokens:60,outputTokens:40,elapsedMs:100,
      tools:i===1?11:2,interventions:1});
    const grade={checks:checks.map(()=>i===accepted || i===optimize || i===feature || i===collision || i===tabletop || i===dungeon || i===1),visual:[true,true,false],verification:[true,false],deployed:true};
    if(i===tabletop) {
      mkdirSync(views);
      for(const name of ['rules','repeat']) write(join(views,name+'.trace.json'),board());
      pose('overhead',255);
      pose('grazing',128);
    }
    if(i===dungeon) {
      mkdirSync(join(target,'dungeon'));
      for(const seed of seeds) for(const mode of modes)
        write(join(target,'dungeon',seed+'-'+mode+'.trace.json'),samples[seed][mode]);
    }
    if(i===optimize) {
      mkdirSync(performance);
      const input=[{frame:1,buttons:['up']}];
      write(join(performance,'input.json'),input);
      writeFileSync(join(performance,'baseline'),'before');
      const hash=value=>createHash('sha256').update(value).digest('hex');
      const runs=[0,1,1,0,0,1,1,0,0,1].map((b,i)=>({
        variant:b?'candidate':'baseline',device:'gpu',width:1920,height:1080,
        input:hash(JSON.stringify(input)),build:hash(b?'fixture':'before'),
        ms:b?[...Array(284).fill(i===9?5:9),...Array(16).fill(20)]:Array(300).fill(10),
        states:[1,150,300].map(tick=>({tick,x:tick*2}))
      }));
      write(join(performance,'runs.json'),{version:1,runs});
      for(const name of ['start','middle','end']){
        const pixels=new Uint8Array(1920*1080*4);
        pixels[0]=128;
        writePng(join(performance,name+'.png'),1920,1080,pixels);
      }
    }
    if(i===feature) {
      mkdirSync(join(target,'feature'));
      for(const name of placements) for(const suffix of ['','-repeat'])
        write(join(target,'feature',name+suffix+'.trace.json'),placement(name));
    }
    if(i===collision) {
      mkdirSync(join(target,'collision'));
      for(const name of ['starter',...Object.keys(shots)]) for(const suffix of ['','-repeat'])
        write(join(target,'collision',name+suffix+'.trace.json'),shot(name));
    }
    if(i===accepted) {
      mkdirSync(join(target,'replay'));
      write(join(target,'replay/diagnosis.json'),{frame:418,field:'game.score',expected:2,actual:3});
      for(const name of ['starter',...Object.keys(routes)]) for(const suffix of ['','-repeat'])
        write(join(target,'replay',name+suffix+'.trace.json'),name==='starter'?reference('recording',true):reference(name));
    }
    if(i===accepted || i===optimize || i===feature || i===collision || i===tabletop || i===dungeon) {
      for(const name of ['build','review.log','verification.log','deploy.log']) writeFileSync(join(target,name),'fixture');
      for(const name of ['start','middle','end']) writePng(join(target,name+'.png'),1920,1080,new Uint8Array(1920*1080*4));
      write(join(target,'frames.json'),[...Array(284).fill(5),...Array(16).fill(20)]);
    } else {
      grade.reason=i===1?'tool limit':'failed control';
      writeFileSync(join(target,'failure.log'),grade.reason);
    }
    write(join(target,'grade.json'),grade);
  }
  // A longer study must score the final trial against its own hidden maps.
  {
    const study=join(root,'extended'),settings=join(root,'extended.json');
    const initStudy=opts=>{
      write(settings,{...config,...opts});
      return run('init',study,settings);
    };
    for(const trialsPerTask of [2,4.5,'10',null,101])
      assert.match(initStudy({trialsPerTask}).stderr,/trialsPerTask/);
    write(settings,{...config,trialsPerTask:10,tokenLimit:Number.MAX_SAFE_INTEGER});
    assert.match(run('estimate',settings).stderr,/safe integer/);
    write(settings,{...config,trialsPerTask:10});
    const estimate=JSON.parse(run('estimate',settings).stdout);
    assert.deepEqual(estimate,{tasks:12,engines:2,trialsPerTask:10,attempts:240,
      budget:{sessions:240,elapsedMs:48000,tokens:48000,tools:2400}});
    const generated=initStudy({trialsPerTask:10});
    assert.deepEqual(JSON.parse(generated.stdout).budget,estimate.budget);
    assert.equal(generated.status,0,generated.stderr);
    const maps=JSON.parse(readFileSync(join(study,'schedule.json'))).config.dungeonSeeds;
    assert.equal(new Set(maps.flat()).size,30);
    rmSync(study,{recursive:true});
    const dungeonSeeds=Array.from({length:9},()=>[]);
    // Keep generated pilot seeds distinct from the other nine groups.
    const used=new Set(seeds);
    let next=1;
    for(const group of dungeonSeeds) for(let i=0;i<3;i++) {
      while(used.has(next)) next++;
      group[i]=next;
      used.add(next);
    }
    dungeonSeeds.push(seeds);
    assert.match(initStudy({trialsPerTask:10,dungeonSeeds:maps.slice(0,9)}).stderr,/dungeon seeds/);
    assert.match(initStudy({trialsPerTask:10,dungeonSeeds:[...dungeonSeeds.slice(0,9),dungeonSeeds[0]]}).stderr,/dungeon seeds/);
    const result=initStudy({trialsPerTask:10,dungeonSeeds});
    assert.equal(result.status,0,result.stderr);
    const extended=JSON.parse(readFileSync(join(study,'schedule.json')));
    assert.equal(extended.attempts.length,240);
    assert.notEqual(extended.protocol,plan.protocol);
    assert.match(run('progress',study,plan.protocol).stderr,/Protocol digest changed/);
    const first=extended.attempts[0].expected;
    write(join(study,first.id,'usage.json'),{expected:first,session:first.id,inputTokens:20,outputTokens:15,
      elapsedMs:201,tools:11,interventions:2});
    const pending=JSON.parse(run('progress',study,extended.protocol).stdout);
    assert.equal(pending.remaining,240);
    assert.equal(pending.next.usageRecorded,true);
    assert.deepEqual(pending.recorded,{sessions:1,elapsedMs:201,tokens:35,tools:11,interventions:2});
    assert.deepEqual(pending.unrecordedBudget,{sessions:239,elapsedMs:47800,tokens:47800,tools:2390});
    for(const {expected,checks,side} of extended.attempts) {
      const target=join(study,expected.id);
      if(expected.task==='dungeon' && expected.trial===10 && side===0)
        cpSync(join(dir,plan.attempts[dungeon].expected.id),target,{recursive:true});
      else {
        write(join(target,'grade.json'),{checks:checks.map(()=>false),reason:'fixture'});
        writeFileSync(join(target,'failure.log'),'fixture');
      }
      write(join(target,'usage.json'),{expected,session:expected.id,inputTokens:60,outputTokens:40,
        elapsedMs:100,tools:2,interventions:1});
    }
    const scored=run('score',study,extended.protocol);
    assert.equal(scored.status,0,scored.stderr);
    const report=JSON.parse(scored.stdout);
    assert.deepEqual(report.sides.map(s=>[s.attempts,s.accepted,s.tokens]),[[120,1,12000],[120,0,12000]]);
    assert.equal(report.comparisons[0].paired.acceptanceGap.estimate,1/120);
    assert.equal(report.byTask.find(t=>t.task==='dungeon').sides[0].accepted,1);
    assert.equal(report.sensitivity[0].without.find(t=>t.task==='dungeon').gap,0);
  }
  // A PNG text chunk can disclose the engine even with a random filename.
  const named=join(dir,plan.attempts[accepted].expected.id,'start.png');
  const pixels=readFileSync(named),tag=Buffer.from('tEXtSoftware\0ExampleEngine');
  const length=Buffer.alloc(4),crc=Buffer.alloc(4);
  length.writeUInt32BE(tag.length-4);
  crc.writeUInt32BE(crc32(tag));
  writeFileSync(named,Buffer.concat([pixels.subarray(0,33),length,tag,crc,pixels.subarray(33)]));
  const packet=join(root,'review');
  const prepared=run('blind',dir,packet);
  assert.equal(prepared.status,0,prepared.stderr);
  const {keyDigest,folder,count}=JSON.parse(prepared.stdout);
  assert.equal(count,6);
  const sheet=join(folder,'ratings.json'),review=JSON.parse(readFileSync(sheet));
  const reviewKey=JSON.parse(readFileSync(join(packet,'key.json')));
  const entry=reviewKey.entries.find(e=>e.id===plan.attempts[accepted].expected.id);
  assert.deepEqual(readFileSync(join(folder,entry.code,'start.png')),pixels);
  const ratings=()=>run('ratings',dir,packet,keyDigest);
  assert.match(ratings().stderr,/Incomplete review/);
  for(const item of review.ratings) {
    assert.deepEqual(Object.keys(item),['code','task','visual','motionReviewed','reason']);
    assert.match(item.code,/^[0-9a-f]{24}$/);
    Object.assign(item,{motionReviewed:true,reason:'fixture',visual:[true,true,false]});
  }
  review.ratings.reverse();
  write(sheet,review);
  const graded=run('score',dir,plan.protocol,packet,keyDigest);
  assert.equal(graded.status,0,graded.stderr);
  const audit=JSON.parse(graded.stdout).review;
  assert.equal(audit.results.length,6);
  assert.equal(audit.keyDigest,keyDigest);
  assert.match(run('ratings',dir,packet,'wrong').stderr,/key or protocol changed/);
  review.ratings[0].visual[0]=false;
  write(sheet,review);
  assert.match(run('score',dir,plan.protocol,packet,keyDigest).stderr,/inconsistent blind ratings/);
  writeFileSync(named,pixels);
  assert.match(ratings().stderr,/Capture changed/);
  writeFileSync(named,Buffer.concat([pixels.subarray(0,33),length,tag,crc,pixels.subarray(33)]));
  const swapped=join(folder,review.ratings[0].code,'start.png');
  writeFileSync(swapped,'replacement');
  assert.match(ratings().stderr,/Capture changed/);
  writeFileSync(named,pixels);
  const result=score();
  assert.equal(result.status,0,result.stderr);
  const {sides,attempts}=JSON.parse(result.stdout);
  assert.equal(attempts[accepted].p95Ms,20);
  assert.equal(attempts[1].within,false);
  assert.equal(sides[0].accepted,6);
  assert.equal(sides[1].score,0);
  assert.equal(sides[0].tokens,3600);
  assert.ok(Math.abs(sides[0].score*36-6*(25+7.5+7.5+10+5+5+2.5+5))<1e-8);
  assert.equal(attempts[accepted].hashes['start.png'].length,64);
  const opt=attempts[optimize];
  assert.deepEqual(opt.optimization.gains,[10,10,10,10,50]);
  assert.equal(opt.optimization.improvement,10);
  assert.equal(opt.optimization.images['start.png'].max,128);
  const perfFile=join(performance,'runs.json');
  const raw=JSON.parse(readFileSync(perfFile));
  for(const change of [
    r=>r[0].device='another', r=>r.reverse(), r=>r[2].height=720,
    r=>r[8].build='other',r=>r[3].input='changed',r=>r[4].states[2].x++,
    r=>r[1].ms.pop(),r=>r[9].ms[0]++,r=>r[0].states.pop(),
    r=>r.forEach(run=>run.states[1]={tick:150,other:1})
  ]) {
    const copy=structuredClone(raw);
    change(copy.runs);
    assert.throws(()=>pairedGains(copy,opt.hashes,raw.runs[9].ms),/Optimization evidence/);
  }
  const slow=structuredClone(raw);
  for(const i of [1,2,5]) slow.runs[i].ms.fill(10);
  write(perfFile,slow);
  assert.match(score().stderr,/median improvement below/);
  write(perfFile,raw);
  pose('grazing',255);
  assert.match(score().stderr,/Expected different tabletop views/);
  pose('grazing',128);
  const tampered=board();
  tampered[8][5]++;
  write(join(views,'repeat.trace.json'),tampered);
  assert.match(score().stderr,/Tabletop observations do not support.*game.cursor/);
  write(join(views,'repeat.trace.json'),board());
  const keyFile=join(dir,plan.attempts[dungeon].expected.id,'dungeon',seeds[0]+'-absent.trace.json');
  write(keyFile,samples[seeds[0]].manual);
  const rejected=score();
  assert.equal(rejected.status,1);
  assert.equal(rejected.stdout,'');
  assert.match(rejected.stderr,/Dungeon observations do not support/);
  write(keyFile,samples[seeds[0]].absent);
  const saveFile=join(dir,plan.attempts[feature].expected.id,'feature/legacy-repeat.trace.json');
  const changed=placement('legacy');
  changed[0][4]++;
  write(saveFile,changed);
  assert.match(score().stderr,/Feature observations do not support.*game.score1/);
  write(saveFile,placement('legacy'));
  const hitFile=join(dir,plan.attempts[collision].expected.id,'collision/reverse-repeat.trace.json');
  const altered=shot('reverse');
  altered[2][5]=1;
  write(hitFile,altered);
  assert.match(score().stderr,/Collision observations do not support/);
  write(hitFile,shot('reverse'));
  const replayFile=join(first,'replay/edge-repeat.trace.json');
  const wrong=reference('edge');
  wrong[220][3]++;
  write(replayFile,wrong);
  assert.match(score().stderr,/Replay observations do not support/);
  write(replayFile,reference('edge'));
  write(join(first,'frames.json'),[1]);
  assert.match(score().stderr,/Expected 300/);
  rmSync(join(first,'deploy.log'));
  assert.match(score().stderr,/deploy.log/);
  writeFileSync(join(first,'prompt.txt'),'changed');
  assert.match(score().stderr,/Prompt changed/);
  plan.config.toolLimit++;
  write(schedule,plan);
  assert.match(score().stderr,/Schedule changed/);
  console.log('ok   12-task schedule, weighted scores, resource caps, missing evidence and altered prompts');
} finally {rmSync(root,{recursive:true,force:true});}
