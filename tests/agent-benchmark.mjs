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
  config.optimizationDevice={hardware:'fixture GPU',renderers:['gpu']};
  write(file,config);
  assert.match(run('init',join(root,'bad-pins'),file).stderr,/one renderer per engine/);
  config.optimizationDevice.renderers.push('different API');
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
  assert.equal(plan.version,3);
  const ticks=plan.attempts.filter(a=>a.expected.task==='tabletop').map(a=>a.expected.boardTick);
  assert.equal(new Set(ticks).size,3);
  for(let i=0;i<6;i+=2) {
    assert.equal(ticks[i],ticks[i+1]);
    assert.equal(board()[ticks[i]-1][4],1+(i/2)%2);
  }
  // Independent projection of a square board. The far side of the
  // grazing fixture is half as wide as the near side.
  const spec={tick:193,overhead:[[560,140],[1360,140],[1360,940],[560,940]],
    grazing:[[660,340],[1260,340],[1560,740],[360,740]]};
  const position='1111000200000020000002000';
  function pose(name,omit=-1) {
    const rgba=new Uint8Array(1920*1080*4).fill(255);
    const grazing=name.startsWith('grazing');
    if(!name.endsWith('-empty')) for(let y=0;y<1080;y++) {
      const t=grazing?(y-340)/400:(y-140)/800;
      if(t<0||t>=1) continue;
      const v=5*(grazing?2*t/(1+t):t);
      for(let x=0;x<1920;x++) {
        const u=5*((x-960)/(grazing?600*(1+t):800)+.5);
        if(u<0||u>=5) continue;
        const cell=5*Math.floor(v)+Math.floor(u);
        if(position[cell]!=='0' && cell!==omit && (u%1-.5)**2+(v%1-.5)**2<.08)
          rgba[(1920*y+x)*4+Number(position[cell])]=0;
      }
    }
    writePng(join(views,name+'.png'),1920,1080,rgba);
  }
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
      write(join(views,'views.json'),spec);
      for(const view of ['overhead','grazing']) {
        pose(view);
        pose(view+'-empty');
      }
      const preview=spawnSync(process.execPath,['tools/agent-tabletop.mjs','views',views],{encoding:'utf8'});
      assert.equal(preview.status,0,preview.stderr);
      assert.equal(JSON.parse(preview.stdout).grazing.cells.map(c=>c.owner).join(''),position);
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
        pixels.fill({start:0,middle:64,end:128}[name]);
        writePng(join(target,name+'.png'),1920,1080,pixels);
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
      if(i!==optimize) for(const name of ['start','middle','end']) writePng(join(target,name+'.png'),1920,1080,new Uint8Array(1920*1080*4));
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
    for(const motion of [null,{}, {radius:31,fps:60},{radius:1,fps:0},{radius:1.5,fps:60}])
      assert.match(initStudy({motion}).stderr,/Expected motion/);
    const result=initStudy({trialsPerTask:10,dungeonSeeds,motion:{radius:1,fps:30}});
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
    assert.equal(extended.version,4);
    const id=extended.attempts.find(a=>a.expected.task==='dungeon'&&a.expected.trial===10&&a.side===0).expected.id;
    const attempt=join(study,id),motion=join(attempt,'motion'),packet=join(root,'clips');
    mkdirSync(motion);
    cpSync(join(attempt,'start.png'),join(motion,'149.png'));
    assert.match(run('score',study,extended.protocol).stderr,/151.png/);
    cpSync(join(attempt,'end.png'),join(motion,'151.png'));
    assert.match(run('score',study,extended.protocol).stderr,/requires blind ratings/);
    const prepared=run('blind',study,packet);
    assert.equal(prepared.status,0,prepared.stderr);
    const {keyDigest,folder}=JSON.parse(prepared.stdout);
    const sheet=join(folder,'ratings.json'),results=JSON.parse(readFileSync(sheet));
    const [clip]=results.ratings;
    const viewer=join(folder,clip.code,'play.html');
    assert.match(readFileSync(viewer,'utf8'),/\["motion\/149.png","middle.png","motion\/151.png"\]/);
    Object.assign(clip,{motionReviewed:true,reason:'fixture',visual:JSON.parse(readFileSync(join(attempt,'grade.json'))).visual});
    write(sheet,results);
    const scored=run('score',study,extended.protocol,packet,keyDigest);
    assert.equal(scored.status,0,scored.stderr);
    const report=JSON.parse(scored.stdout);
    assert.equal(report.version,4);
    const published=join(root,'motion-report.json');
    write(published,report);
    const verify=['verify',study,extended.protocol,published];
    assert.match(run(...verify).stderr,/requires blind ratings/);
    const checked=run(...verify,packet,keyDigest);
    assert.equal(checked.status,0,checked.stderr);
    assert.equal(JSON.parse(checked.stdout).blindReview,true);
    assert.equal(JSON.parse(checked.stdout).accepted,1);
    const candidate=report.attempts.find(a=>a.id===id);
    assert.ok(candidate.hashes['motion/149.png']);
    assert.deepEqual(candidate.motion,{frames:3,distinct:1,longestHold:3});
    const audit=()=>run('ratings',study,packet,keyDigest);
    const publicFrame=join(folder,clip.code,'motion','151.png'),saved=readFileSync(publicFrame);
    writeFileSync(publicFrame,'changed');
    assert.match(audit().stderr,/Capture changed/);
    writeFileSync(publicFrame,saved);
    writeFileSync(viewer,'changed');
    assert.match(audit().stderr,/Motion viewer changed/);
    assert.deepEqual(report.sides.map(s=>[s.attempts,s.accepted,s.tokens]),[[120,1,12000],[120,0,12000]]);
    assert.equal(report.comparisons[0].paired.acceptanceGap.estimate,1/120);
    assert.equal(report.byTask.find(t=>t.task==='dungeon').sides[0].accepted,1);
    assert.equal(report.sensitivity[0].without.find(t=>t.task==='dungeon').gap,0);
    // A changing HUD alone must not qualify as motion on the playfield.
    const rule={name:'route',box:[80,30,20,10],minDelta:16,minPixels:100,minTransitions:1,maxHold:2};
    const presence={rgb:[255,255,255],tolerance:32,minPixels:150};
    const options={motion:{radius:1,fps:30},motionChecks:{dungeon:[{...rule,maxReturnPixels:99,presence}]}};
    for(const motionChecks of [null,{}, {unknown:[rule]},{dungeon:[]},{dungeon:[rule,rule]},
      ...[null,{},...[{rgb:[0,1]},{rgb:[0,1,256]},{rgb:[1.5,0,0]},{minPixels:0},{minPixels:201},
        {tolerance:-1},{tolerance:255},{extra:true}].map(change=>({...presence,...change}))]
        .map(presence=>({dungeon:[{...rule,presence}]})),
      ...[{box:[0,0,1921,1]},{box:[0,-1,2,3]},{minPixels:201},{minTransitions:3},{maxHold:0},
        {minDelta:0},{maxReturnPixels:-1},{maxReturnPixels:201},{maxReturnPixels:1.2},{minPixel:2},{name:' '}].map(change=>({dungeon:[{...rule,...change}]}))])
      assert.match(initStudy({...options,motionChecks}).stderr,/Invalid motionChecks/);
    assert.match(initStudy({motionChecks:options.motionChecks}).stderr,/requires motion/);
    rmSync(study,{recursive:true});
    const regional=initStudy({...options,trialsPerTask:10,dungeonSeeds});
    assert.equal(regional.status,0,regional.stderr);
    const v5=JSON.parse(readFileSync(join(study,'schedule.json')));
    assert.equal(v5.version,5);
    assert.notEqual(v5.protocol,extended.protocol);
    for(const {expected,checks} of v5.attempts) {
      const target=join(study,expected.id);
      if(expected.id===id) cpSync(join(dir,plan.attempts[dungeon].expected.id),target,{recursive:true});
      else {
        write(join(target,'grade.json'),{checks:checks.map(()=>false),reason:'fixture'});
        writeFileSync(join(target,'failure.log'),'fixture');
      }
      write(join(target,'usage.json'),{expected,session:expected.id,inputTokens:60,outputTokens:40,
        elapsedMs:100,tools:2,interventions:1});
    }
    mkdirSync(motion);
    const sample=(tick,value,alpha=255)=>{
      const pixels=Buffer.alloc(1920*1080*4,255);
      pixels.fill(tick,0,1920*4); // outside the region
      for(let y=30;y<35;y++) for(let x=80;x<100;x++)
        pixels.set([255-value,255,255,alpha],(y*1920+x)*4);
      writePng(tick===150?join(attempt,'middle.png'):join(motion,tick+'.png'),1920,1080,pixels);
    };
    sample(149,0);
    sample(150,15,0);
    sample(151,0);
    assert.match(run('score',study,v5.protocol).stderr,/opaque motion pixels/);
    for(const mode of ['hold','alternate','missing','advance']) {
      const advances=mode==='advance',moving=mode!=='hold';
      const missing=mode==='missing';
      sample(150,missing?48:moving?16:15);
      sample(151,advances||missing?32:0);
      assert.match(run('score',study,v5.protocol).stderr,/requires blind ratings/);
      const preflight=run('check-motion',settings,'dungeon',attempt);
      assert.equal(preflight.status,advances?0:1,preflight.stderr);
      const progress=JSON.parse(run('progress',study,v5.protocol).stdout);
      assert.deepEqual(progress.motionFailures,advances?[]:[id]);
      const reviewDir=join(root,'region-'+mode);
      const blind=run('blind',study,reviewDir);
      assert.equal(blind.status,0,blind.stderr);
      const {keyDigest,folder}=JSON.parse(blind.stdout);
      const sheet=join(folder,'ratings.json'),review=JSON.parse(readFileSync(sheet));
      Object.assign(review.ratings[0],{motionReviewed:true,reason:'fixture',visual:clip.visual});
      write(sheet,review);
      const result=run('score',study,v5.protocol,reviewDir,keyDigest);
      assert.equal(result.status,0,result.stderr);
      const scored=JSON.parse(result.stdout),trial=scored.attempts.find(a=>a.id===id);
      assert.deepEqual(JSON.parse(preflight.stdout).motion,trial.motion);
      assert.equal(trial.motion.distinct,3);
      assert.equal(trial.accepted,advances);
      assert.equal(trial.points.completion,advances?25:0);
      assert.deepEqual(trial.motion.regions,[{name:'route',changes:moving?[100,100]:[0,0],returns:[mode==='alternate'?100:0],
        matches:[200,missing?100:200,200],missingFrames:missing?[150]:[],
        transitions:moving?2:0,longestHold:moving?1:3,holdStart:149,passed:advances}]);
      assert.deepEqual(scored.byTask.find(t=>t.task==='dungeon').sides[0].motionFailures,advances?[]:[id]);
      assert.equal(scored.sides[0].accepted,Number(advances));
      assert.equal(scored.sides[0].tokens,12000);
      if(!advances) assert.equal(scored.sides[0].score,0);
      write(published,scored);
      const verify=()=>run('verify',study,v5.protocol,published,reviewDir,keyDigest);
      assert.equal(verify().status,0);
      if(missing) {
        trial.motion.regions[0].missingFrames=[];
        write(published,scored);
        assert.match(verify().stderr,/motion\/regions\/0\/missingFrames/);
        trial.motion.regions[0].missingFrames=[150];
      }
      trial.motion.regions[0].changes[1]++;
      write(published,scored);
      assert.match(verify().stderr,/motion\/regions\/0\/changes\/1/);
    }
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
    if(item.task==='tabletop') {
      assert.deepEqual(item.board,{overhead:'',grazing:''});
      item.board={overhead:position,grazing:position};
    } else assert.deepEqual(Object.keys(item),['code','task','visual','motionReviewed','reason']);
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
  const table=review.ratings.find(r=>r.task==='tabletop');
  const copy=join(folder,table.code,'tabletop','grazing.png');
  assert.deepEqual(readFileSync(copy),readFileSync(join(views,'grazing.png')));
  writeFileSync(copy,'swapped');
  assert.match(ratings().stderr,/Capture changed/);
  cpSync(join(views,'grazing.png'),copy);
  write(join(views,'views.json'),{...spec,tick:194});
  assert.match(ratings().stderr,/Board calibration changed/);
  write(join(views,'views.json'),spec);
  for(const wrong of ['?','2']) {
    table.board.grazing=wrong+position.slice(1);
    write(sheet,review);
    assert.match(run('score',dir,plan.protocol,packet,keyDigest).stderr,/disagrees with replay.*grazing cell 0/);
  }
  table.board.grazing=position;
  write(sheet,review);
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
  const published=join(root,'report.json');
  writeFileSync(published,result.stdout);
  const verified=run('verify',dir,plan.protocol,published);
  assert.equal(verified.status,0,verified.stderr);
  const receipt=JSON.parse(verified.stdout);
  assert.equal(receipt.reportSha256,createHash('sha256').update(result.stdout).digest('hex'));
  assert.equal(receipt.accepted,6);
  assert.equal(receipt.failed,66);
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
  for(const folder of [performance,join(performance,'..')]) {
    const middle=join(folder,'middle.png'),original=readFileSync(middle);
    cpSync(join(folder,'start.png'),middle);
    assert.match(score().stderr,/forest camera did not advance/);
    writeFileSync(middle,original);
  }
  const swappedRenderer=structuredClone(raw);
  for(const run of swappedRenderer.runs) run.device='different API';
  write(perfFile,swappedRenderer);
  assert.match(score().stderr,/Unexpected optimization renderer/);
  write(perfFile,raw);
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
  cpSync(join(views,'overhead.png'),join(views,'grazing.png'));
  assert.match(score().stderr,/Expected different tabletop views/);
  // Two distinct flat colors met the old image-difference requirement.
  const flat=Buffer.alloc(1920*1080*4);
  flat.fill(Buffer.from([50,120,90,255]));
  cpSync(join(views,'overhead-empty.png'),join(views,'overhead.png'));
  writePng(join(views,'grazing.png'),1920,1080,flat);
  assert.match(score().stderr,/overhead missing visible change/);
  pose('overhead');
  assert.match(score().stderr,/grazing empty cells changed too much/);
  flat.fill(Buffer.from([255,255,255,0]));
  writePng(join(views,'grazing.png'),1920,1080,flat);
  assert.match(score().stderr,/opaque board pixels/);
  pose('grazing',14);
  assert.match(score().stderr,/grazing missing visible change at cell 14 for player 2/);
  pose('grazing');
  for(const [edit,error] of [[{tick:194},/scheduled tabletop tick/],[{grazing:spec.overhead},/angle outside/],
    [{overhead:[...spec.overhead].reverse()},/convex and clockwise/]]) {
    write(join(views,'views.json'),{...spec,...edit});
    assert.match(score().stderr,error);
  }
  write(join(views,'views.json'),spec);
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
