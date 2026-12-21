// Synthetic usage and decisions test arithmetic only. No engine is executed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {plan as sweep,frame} from './agent-sign-fixture.mjs';
import {controlFixture} from './agent-control-fixture.mjs';
import {reference} from '../tools/lib/agent-regression.mjs';
import {surfaceAt} from '../tools/lib/agent-swim.mjs';
import {pairedScores} from '../tools/lib/paired-trials.mjs';
import {orderFor,scoreSensitivity,compareEngines} from '../tools/lib/agent-comparison.mjs';
import {writePng} from '../tools/lib/png.mjs';

{
  const engines=[{name:'a'},{name:'b'}];
  const observations=[[50,50],[33,34],[33,33],[80,110],[110,80],[100,10],[1,100],[300,300],[1,1]];
  const attempts=observations.flatMap(([ms,tokens],trial)=>engines.map(({name},index)=>({
    engine:name,trial,task:'test',promptHash:'fixed',accepted:trial!==8 || index===1,
    elapsedMs:index?100:ms,inputTokens:index?99:tokens-1,outputTokens:1,p95Ms:16
  })));
  const [pair]=compareEngines(engines,attempts);
  assert.equal(pair.both,8);
  assert.equal(pair.rightOnly,1);
  const left={lower:3,halfOrLess:3,thirdOrLess:1};
  const right={lower:1,halfOrLess:1,thirdOrLess:1};
  assert.deepEqual(pair.jointSavings,{left,right,tradeoff:2,tied:2});
  assert.deepEqual(compareEngines([...engines].reverse(),attempts)[0].jointSavings,
    {left:right,right:left,tradeoff:2,tied:2});
  const [split]=compareEngines(engines,attempts.filter(a=>[3,4].includes(a.trial)));
  assert.ok(split.medianLeftOverRight.tokens<1 && split.medianLeftOverRight.elapsedMs<1);
  assert.equal(split.jointSavings.left.lower,0);
}

{
  const tasks=[[90,10],[20,50],[0,30]].map((scores,task)=>({
    task,sides:scores.map((score,name)=>({name,score}))
  }));
  const [pair]=scoreSensitivity(tasks);
  assert.equal(pair.gap,20/3);
  assert.deepEqual(pair.without,[
    {task:0,gap:-30,orderChanged:true},
    {task:1,gap:25,orderChanged:false},
    {task:2,gap:25,orderChanged:false}
  ]);
}

{
  const row=(task,trial,accepted,elapsedMs)=>({task,trial,accepted,elapsedMs,
    points:{completion:accepted?25:0},inputTokens:elapsedMs,outputTokens:10});
  const pairs=['easy','hard'].flatMap(task=>[1,2,3].map(trial=>[
    row(task,trial,true,trial*100),row(task,trial,task==='easy',trial*50)]));
  const result=pairedScores(pairs);
  assert.equal(result.repeats,10000);
  assert.deepEqual(result,pairedScores([...pairs].reverse()));
  // Each draw keeps exactly three failures. Pairing preserves the time
  // ratio even when the individual observations vary by a factor of three.
  assert.deepEqual(result.scoreGap.interval95,[12.5,12.5]);
  assert.deepEqual(result.acceptanceGap.interval95,[.5,.5]);
  assert.deepEqual(result.msPerAccepted,{estimate:1,interval95:[1,1],undefinedSamples:0});
  assert.equal(result.tokensPerAccepted.estimate,210/220);
  const failed=pairedScores(pairs.slice(3));
  assert.deepEqual(failed.tokensPerAccepted,{estimate:null,interval95:null,undefinedSamples:10000});
  assert.equal(failed.msPerAccepted.estimate,null);
  assert.equal(failed.scoreGap.estimate,25);
}

for(let n=2;n<=7;n++) for(const trials of [3,4,5,10,99,100]) {
  const grid=()=>Array.from({length:n},()=>Array(n).fill(0));
  const positions=grid(),pairs=grid(),neighbors=grid();
  let perTask;
  for(let block=0;block<12*trials;block++) {
    if(block%trials===0) perTask=grid();
    const row=orderFor(n,block,trials);
    assert.deepEqual([...row].sort(),Array.from({length:n},(_,i)=>i));
    for(const [i,side] of row.entries()) {
      positions[side][i]++;
      for(const other of row.slice(i+1)) {
        pairs[side][other]++;
        perTask[side][other]++;
      }
      if(i>0) neighbors[row[i-1]][side]++;
    }
    if(trials>3 && (block+1)%trials===0)
      for(let i=0;i<n;i++) for(let j=0;j<i;j++)
        assert(Math.abs(perTask[i][j]-perTask[j][i])<=1);
  }
  for(let i=0;i<n;i++) for(let j=0;j<n;j++) {
    assert(Math.max(...positions[i])-Math.min(...positions[i])<=2);
    if(i===j) continue;
    assert.equal(pairs[i][j],6*trials);
    assert(Math.abs(neighbors[i][j]-12*trials/n)<1);
  }
}

const tmp=mkdtempSync(join(tmpdir(),'cw-many-'));
const dir=join(tmp,'study'),protocol=join(tmp,'protocol.json');
const write=(file,value)=>writeFileSync(file,JSON.stringify(value));
const runArena=target=>spawnSync(process.execPath,['tools/agent-arena.mjs','tests/agent-arena/adapter.json',target],
  {encoding:'utf8',timeout:70000});
const run=(...args)=>spawnSync(process.execPath,['tools/agent-benchmark.mjs',...args],{
  encoding:'utf8',maxBuffer:8<<20,timeout:30000,killSignal:'SIGKILL'});
try {
  const engines=Array.from({length:7},(_,i)=>({name:'fixture'+i,revision:String(i)}));
  const base={machine:'lab',model:'example',tools:'fixed',cache:'warm',grading:'test',fixtures:'fixture',
    limitMs:1000,tokenLimit:500,toolLimit:5,frameBudgetMs:16};
  for(const invalid of [engines.slice(0,1),[...engines,{name:'extra',revision:'8'}],
    [...engines.slice(0,6),{name:' FIXTURE2 ',revision:'other'}]]) {
    write(protocol,{...base,engines:invalid});
    assert.match(run('init',dir,protocol).stderr,/distinct engines/);
  }
  write(protocol,{...base,engines});
  const res=run('init',dir,protocol);
  assert.equal(res.status,0,res.stderr);
  const {attempts,protocol:digest}=JSON.parse(readFileSync(join(dir,'schedule.json')));
  assert.equal(attempts.length,252);
  const progress=()=>{
    const result=run('progress',dir,digest);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.match(run('score',dir,'wrong').stderr,/Protocol digest changed/);
  const initial=progress();
  assert.equal(initial.remaining,252);
  assert.equal(initial.next.id,attempts[0].expected.id);
  assert.equal(initial.next.usageRecorded,false);
  assert(!('sides' in initial));
  assert.notEqual(run('score',dir).status,0);
  const png=join(tmp,'test.png');
  writePng(png,1920,1080,new Uint8Array(1920*1080*4));
  for(let i=0;i<attempts.length;i+=7) {
    const group=attempts.slice(i,i+7);
    assert.equal(new Set(group.map(a=>a.expected.engine)).size,7);
    assert.equal(new Set(group.map(a=>a.expected.promptHash)).size,1);
    assert.equal(new Set(group.map(a=>a.expected.trial)).size,1);
    for(const {expected,side,checks} of group) {
      const path=join(dir,expected.id),trial=expected.trial;
      assert.equal(expected.engine,engines[side].name);
      // Engines 0 and 1 pass three trials. Engine 6
      // matches 0 twice with unequal ratios. Two isolated trials test the shared jump and race controls.
      const control=trial===1 && (expected.task==='jump'&&side===3 || expected.task==='race'&&side===4);
      const arena=expected.task==='arena'&&side===5&&trial===1;
      const render=expected.task==='render'&&side===5&&trial===1;
      const accepted=control || arena || render || expected.task==='web'&&side===2&&trial===1 || expected.task==='swim' && (side===0||side===1||side===6&&trial>1);
      if(accepted&&expected.task==='swim') {
        const target=join(path,'swim');
        mkdirSync(target);
        write(join(target,'trial.json'),{dive:40,release:120});
        for(const name of ['route','repeat','reverse','surface','dry']) {
          const forward=name==='route'||name==='repeat';
          let depth=0;
          const rows=Array.from({length:420},(_,i)=>{
            const t=i+1;
            const x=name==='dry'?-1000:-1000+50*(Math.min(i,170)-Math.min(Math.max(t-240,0),170));
            const surface=surfaceAt(x,t);
            const held=forward?t>=40&&t<120:name==='reverse'&&t>=230&&t<330;
            depth=Math.min(1500,Math.max(0,depth+(held?50:-50)));
            return [t,x,x<0?0:surface-depth,surface,Number(x>=0),Number(forward&&t>=101)];
          });
          write(join(target,name+'.trace.json'),rows);
        }
      }
      if(accepted&&expected.task==='web') {
        const target=join(path,'web');
        mkdirSync(target);
        const requests=['recording','reload','timeout'].map(run=>({
          run,path:'/index.html',document:true,sha256:'a'.repeat(64),method:'GET'}));
        write(join(target,'network.json'),{version:1,requests,errors:[]});
        for(const key of ['native-recording','native-timeout','recording','reload','timeout'])
          write(join(target,key+'.trace.json'),reference(key.endsWith('timeout')?'timeout':'recording'));
        for(const tick of [1,310,620]) {
          const pixels=Buffer.alloc(1920*1080*4,Buffer.from([16,32,56,255]));
          const x=reference('recording')[tick-1][1]*3;
          for(let y=492;y<597;y++) for(let i=0;i<1920;i++) {
            const offset=(y*1920+i)*4;
            if(y>=588) pixels.set([87,117,143],offset);
            if([576,1344].some(p=>Math.hypot(i-p,y-540)<24)) pixels.set([255,205,54],offset);
            if(y<588&&i>=x-48&&i<x+48) pixels.set([39,236,213],offset);
          }
          const file=join(target,'recording-'+tick+'.png');
          writePng(file,1920,1080,pixels);
          copyFileSync(file,join(target,'reload-'+tick+'.png'));
        }
      }
      if(render) {
        mkdirSync(join(path,'render'));
        write(join(path,'render/sweep.json'),sweep);
        for(const range of ['near','far']) for(let i=0;i<3;i++)
          for(const type of ['reference','before','after']) {
            const file='render/'+range+'-'+i+'-'+type+'.png';
            writePng(join(path,file),1920,1080,frame(file).rgba);
          }
      }
      if(arena) {
        const target=join(path,'arena');
        const check=runArena(target);
        assert.equal(check.status,0,check.stderr);
      }
      if(control) {
        const target=join(path,expected.task);
        mkdirSync(target);
        write(join(target,'report.json'),controlFixture(target,expected.task,expected.engine));
      }
      const excess=expected.task==='swim' && side===2 && trial===1;
      write(join(path,'usage.json'),{expected,session:expected.id,inputTokens:50,outputTokens:excess?451:side===6?150:50,
        elapsedMs:excess?1001:side===6?100:100*trial,tools:excess?6:1,interventions:0});
      if(i===7 && expected.id===group[0].expected.id) {
        const partial=progress();
        assert.equal(partial.audited,7);
        assert.equal(partial.next.id,expected.id);
        assert.equal(partial.next.usageRecorded,true);
      }
      const grade={checks:checks.map(()=>accepted||excess)};
      if(accepted) {
        Object.assign(grade,{visual:[true,true,true],verification:[true,true],deployed:false});
        for(const f of ['build','review.log','verification.log']) writeFileSync(join(path,f),'example');
        for(const f of ['start','middle','end']) copyFileSync(png,join(path,f+'.png'));
        write(join(path,'frames.json'),Array(300).fill(side===6?12:6));
      } else {
        grade.reason='fixture failure';
        writeFileSync(join(path,'failure.log'),grade.reason);
      }
      write(join(path,'grade.json'),grade);
    }
  }
  assert.equal(progress().next,null);
  const result=run('score',dir,digest);
  assert.equal(result.status,0,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.comparisons.length,21);
  const publicReport=join(tmp,'published.json');
  // JSON key order and indentation may change on export.
  write(publicReport,Object.fromEntries(Object.entries(report).reverse()));
  const verified=run('verify',dir,digest,publicReport);
  assert.equal(verified.status,0,verified.stderr);
  const receipt=JSON.parse(verified.stdout);
  assert.equal(receipt.comparisons,21);
  assert.equal(receipt.attempts,252);
  assert.equal(receipt.accepted,13);
  assert.equal(receipt.failed,239);
  assert.deepEqual(report.sides.map(s=>s.attempts),Array(7).fill(36));
  assert.deepEqual(report.sides.map(s=>s.accepted),[3,3,1,1,1,2,2]);
  assert.equal(report.sides[6].tokens,7200);
  assert.equal(report.sides[6].score,2*(25+13.5+9+15+10+10+5)/36);
  for(const {left,right,paired} of report.comparisons) {
    const [a,b]=[left,right].map(name=>report.sides.find(s=>s.name===name));
    assert.equal(paired.repeats,10000);
    assert.ok(Math.abs(paired.scoreGap.estimate-(a.score-b.score))<1e-10);
    assert.equal(paired.acceptanceGap.estimate,(a.accepted-b.accepted)/36);
    assert.equal(paired.msPerAccepted.estimate,a.perAccepted.elapsedMs/b.perAccepted.elapsedMs);
    assert.equal(paired.tokensPerAccepted.estimate,a.perAccepted.tokens/b.perAccepted.tokens);
  }
  const {paired,...summary}=report.comparisons.find(p=>p.left==='fixture0'&&p.right==='fixture6');
  assert.equal(report.sides[6].perAccepted.tokens,3600);
  assert(paired.tokensPerAccepted.undefinedSamples>0);
  assert.equal(paired.tokensPerAccepted.interval95,null);
  assert.equal(report.byTask.find(t=>t.task==='jump').sides[6].perAccepted,null);
  assert.deepEqual(summary,{
    left:'fixture0',right:'fixture6',both:2,leftOnly:1,rightOnly:0,neither:33,
    jointSavings:{left:{lower:0,halfOrLess:0,thirdOrLess:0},right:{lower:0,halfOrLess:0,thirdOrLess:0},tradeoff:2,tied:0},
    medianLeftOverRight:{elapsedMs:2.5,tokens:.5,p95Ms:.5}});
  assert.equal(report.byTask.length,12);
  assert.equal(report.sensitivity.length,21);
  for(const pair of report.sensitivity) {
    const score=name=>report.sides.find(s=>s.name===name).score;
    assert.ok(Math.abs(pair.gap-(score(pair.left)-score(pair.right)))<1e-10);
    assert.equal(pair.without.length,12);
    for(const {task,gap} of pair.without) {
      const average=name=>report.attempts.filter(a=>a.engine===name && a.task!==task)
        .reduce((sum,a)=>sum+Object.values(a.points).reduce((a,b)=>a+b,0),0)/33;
      assert.ok(Math.abs(gap-(average(pair.left)-average(pair.right)))<1e-10);
    }
  }
  const single=report.sensitivity.find(p=>p.left==='fixture0'&&p.right==='fixture6');
  assert.deepEqual(single.without.filter(row=>row.orderChanged).map(row=>row.task),['swim']);
  const swim=report.byTask.find(t=>t.task==='swim');
  assert.equal(swim.comparisons.length,21);
  assert.deepEqual(swim.comparisons.find(p=>p.left==='fixture0'&&p.right==='fixture6'),
    {...summary,neither:0});
  assert.ok(Math.abs(swim.sides[6].score-report.sides[6].score*12)<1e-10);
  assert.deepEqual(swim.sides[2].overBudget,{time:1,tokens:1,tools:1});
  assert.deepEqual(swim.sides[2].failedChecks.map(c=>c.count),[2,2,2,2]);
  assert.deepEqual(swim.sides[2].failures,report.attempts.filter(a=>a.task==='swim'&&a.engine==='fixture2').map(a=>a.id));
  assert.equal(report.byTask.find(t=>t.task==='jump').comparisons[0].medianLeftOverRight.tokens,null);
  const disjoint=report.comparisons.find(p=>p.left==='fixture5'&&p.right==='fixture6');
  assert.equal(disjoint.rightOnly,2);
  assert.equal(disjoint.medianLeftOverRight.elapsedMs,null);
  for(const [task,name] of [['jump','route.trace.json'],['race','hold-7.trace.json']]) {
    const attempt=report.attempts.find(a=>a.task===task&&a.accepted);
    assert.equal(attempt.hashes[task+'/'+name].length,64);
    const target=join(dir,attempt.id,task);
    const file=join(target,name),original=readFileSync(file);
    write(file,[]);
    assert.match(run('progress',dir).stderr,/Trace checksum mismatch/);
    writeFileSync(file,original);
    const summary=join(target,'report.json'),data=JSON.parse(readFileSync(summary));
    write(summary,{...data,engine:'fixture5'});
    assert.match(run('score',dir).stderr,/Incompatible grader report/);
    write(summary,data);
  }
  const sign=report.attempts.find(a=>a.task==='render'&&a.accepted);
  assert.equal(sign.hashes['render/far-2-after.png'].length,64);
  const far=join(dir,sign.id,'render/far-1-');
  copyFileSync(far+'before.png',far+'after.png');
  assert.match(run('score',dir).stderr,/Repaired sign differs/);
  copyFileSync(far+'reference.png',far+'after.png');
  const arenaFile=join(dir,report.attempts.find(a=>a.task==='arena'&&a.accepted).id,'arena/rounds.json');
  const rounds=JSON.parse(readFileSync(arenaFile));
  rounds.rounds[3].online.push(4);
  write(arenaFile,rounds);
  assert.match(run('progress',dir).stderr,/Incorrect online players/);
  rounds.rounds[3].online.pop();
  write(arenaFile,rounds);
  const web=join(dir,report.attempts.find(a=>a.task==='web'&&a.accepted).id,'web');
  const log=join(web,'network.json'),network=JSON.parse(readFileSync(log));
  write(log,{...network,errors:['Unexpected request']});
  assert.match(run('progress',dir).stderr,/Unexpected request/);
  write(log,network);
  copyFileSync(png,join(web,'reload-310.png'));
  assert.match(run('score',dir).stderr,/Pickup layout changed/);
  copyFileSync(join(web,'recording-310.png'),join(web,'reload-310.png'));
  const swimmer=report.attempts.find(a=>a.task==='swim'&&a.accepted);
  const reverse=join(dir,swimmer.id,'swim/reverse.trace.json');
  const rows=JSON.parse(readFileSync(reverse));
  rows[309][5]=1;
  write(reverse,rows);
  assert.match(run('progress',dir).stderr,/Swimming observations.*reverse.*310.*game.gate/);
  rows[309][5]=0;
  write(reverse,rows);
  rmSync(join(dir,attempts[0].expected.id,'failure.log'));
  assert.match(run('progress',dir).stderr,/failure.log/);
  console.log('ok   balanced schedules for 2–7 engines and all 21 paired reports');
} finally {rmSync(tmp,{recursive:true,force:true});}
