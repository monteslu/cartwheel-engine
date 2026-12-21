// Real confirmed snapshots from two peers, including repeated simulations.
// Run with the native net_arena built. No graphics or external relay needed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';

const dir=mkdtempSync(join(tmpdir(),'cw-desync-'));
function record(mode,opts={}) {
  const prefix=join(dir,mode);
  const run=spawnSync('build/native/samples/net_arena',[],{encoding:'utf8',timeout:30000,env:{
    ...process.env,CW_FRAMES:'800',CW_SIMULATE:'1',CW_WORKERS:'0',CW_ASSETS:resolve('samples/r2d_assets'),
    SDL_VIDEODRIVER:'dummy',SDL_AUDIODRIVER:'dummy',CW_NET_TRACE:prefix,CW_NET_DESYNC:'0',
    CW_NET_NO_ROLLBACK:'0',CW_NET_BYTES_PER_SECOND:'0',CW_NET_QUEUE_BYTES:'0',
    CW_NET_LATENCY_MS:'80',CW_NET_JITTER_MS:'40',CW_NET_LOSS:'0.1',...opts
  }});
  assert.equal(run.status,0,run.stderr);
  return ['A','B'].map(label=>prefix+'-'+label+'.jsonl');
}
function compare(code,...args) {
  const run=spawnSync(process.execPath,['tools/cw.mjs','desync',...args],{encoding:'utf8',timeout:30000});
  assert.equal(run.status,code?1:0,run.stderr+run.stdout);
  const r=JSON.parse(run.stdout);
  assert.equal(r.code,code);
  assert.equal(r.ok,!code);
  if(code==='DIVERGED') assert.deepEqual(r.next,{action:'inspect',field:'difference'});
  return r;
}
function pack(input,mode,used=false,ok=true) {
  const out=join(dir,mode);
  const run=spawnSync(process.execPath,['tools/cw.mjs','netreplay',input,'--out',out,...(used?['--used']:[])],
    {encoding:'utf8',timeout:30000});
  assert.equal(run.status,ok?0:1,run.stdout+run.stderr);
  const result=JSON.parse(run.stdout);
  if(!ok) {
    assert.equal(result.code,'INVALID_TRACE');
    assert(!existsSync(join(out,'game.cwr')));
    return;
  }
  assert.deepEqual([result.format,result.source,result.ticks,result.bytes],['CWR1',used?'used':'known',600,4828]);
  return {...result,replay:join(out,result.file)};
}
function play(input,mode,used=false) {
  const {replay,staleTicks}=pack(input,mode,used);
  const dump=join(dir,mode+'.json');
  const [actual]=record(mode+'-run',{CW_NET_REPLAY:replay,CW_DEBUG_DUMP:dump});
  const fields=JSON.parse(readFileSync(dump));
  assert.deepEqual([fields['net.done'],fields['net.a.checked'],fields['net.a.rollbacks']],[1,601,0]);
  return {actual,staleTicks,fields};
}
try {
  const [a,b]=record('healthy');
  const match=compare(undefined,a,b);
  assert.deepEqual([match.match,match.first,match.last,match.compared],[true,0,600,601]);
  writeFileSync(b+'.gz',gzipSync(readFileSync(b)));
  assert.equal(compare(undefined,a,b+'.gz').compared,601);
  const replay=play(b+'.gz','replay');
  assert.equal(replay.fields['net.match'],1);
  assert.equal(replay.staleTicks,0);
  assert(compare(undefined,a,replay.actual).match);
  const edit={tick:300,player:0,hex:'0000'};
  function branch(name,edits,ok=true,source=a) {
    const out=join(dir,name),file=out+'.json';
    writeFileSync(file,JSON.stringify(edits));
    const r=spawnSync(process.execPath,['tools/cw.mjs','netreplay',source,'--out',out,'--edits',file],
      {encoding:'utf8',timeout:30000});
    const result=JSON.parse(r.stdout);
    assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
    if(!ok) {
      assert.equal(result.code,'INVALID_EDITS');
      assert(!existsSync(join(out,'game.cwr'))&&!existsSync(join(out,'game.cwr.tmp')));
      return;
    }
    assert.equal(result.edits,edits.length);
    assert.equal(result.firstEdit,Math.min(...edits.map(e=>e.tick)));
    assert.equal(result.format,'CWB1');
    return join(out,result.file);
  }
  const variant=branch('variant',[edit]);
  const second={...edit,player:1,hex:'ff01'};
  assert.deepEqual(readFileSync(branch('both',[edit,second])),readFileSync(branch('reverse',[second,edit])));
  const originalBytes=JSON.parse(readFileSync(a,'utf8').split('\n')[301]).known[0];
  for(const [i,invalid] of [[],[edit,edit],[{...edit,tick:600}],[{...edit,player:2}],
      [{...edit,hex:originalBytes}],[{...edit,hex:'00'}],[{...edit,hex:'zzzz'}]].entries())
    branch('invalid-'+i,invalid,false);
  const dump=join(dir,'variant.json');
  const [played]=record('edited',{CW_NET_REPLAY:variant,CW_DEBUG_DUMP:dump});
  const diff=compare('DIVERGED',a,played).difference;
  assert.deepEqual([diff.inputTick,diff.tick,diff.reason,diff.inputs[0].player],[300,301,'input',0]);
  const fields=JSON.parse(readFileSync(dump));
  assert.deepEqual(['net.done','net.match','net.a.desyncs','net.a.checked','net.replay.first_edit','net.replay.first_difference']
    .map(k=>fields[k]),[1,0,0,301,300,301]);
  // Compare repeated seeks to fresh uninterrupted runs, including moving
  // bullets, spawns, despawns, reversals and the very first state.
  const history=file=>readFileSync(file,'utf8').trimEnd().split('\n').map(line=>JSON.parse(line).hash);
  const baseline=history(a),edited=history(played);
  const route=[600,303,0,49,599,122,550,2,430,300];
  const commands=[...route.map(t=>'net_seek '+t),'net_edit 300 0 -','net_seek 600',
    'net_edit 300 0 0000','net_seek 300','net_edit 300 0 0000','net_seek 600'];
  function interactive(input,commands) {
    const control=spawnSync('build/native/samples/net_arena',[],{encoding:'utf8',timeout:30000,env:{
      ...process.env,CW_FRAMES:'610',CW_SIMULATE:'1',CW_WORKERS:'0',CW_ASSETS:resolve('samples/r2d_assets'),
      SDL_VIDEODRIVER:'dummy',SDL_AUDIODRIVER:'dummy',CW_NET_REPLAY:input,CW_DEBUG_CMDS:commands.join(';'),CW_NET_TRACE:''
    }});
    assert.equal(control.status,0,control.stderr);
    const replies=control.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(replies.length,commands.length);
    return replies;
  }
  const replies=interactive(variant,commands);
  for(const [i,t] of route.entries()) {
    const r=replies[i];
    assert.equal(r.hash,edited[t]);
    assert.equal(r.desyncs,0);
    assert(r.steps<=60&&r.from+r.steps===t);
    assert.equal(r.firstDifference,t>300?301:-1);
  }
  assert.equal(replies[1].steps,3);
  assert.equal(replies.at(-6).checkpoints,6);
  assert.equal(replies.at(-5).hash,baseline[600]);
  assert.equal(replies.at(-5).checked,601);
  assert(replies.at(-4).error);
  assert.equal(replies.at(-1).hash,edited[600]);
  assert.equal(replies.at(-1).differentStates,fields['net.replay.different_states']);
  console.log('ok   compact branches, identical state prefixes, seek costs, edit invalidation and undo');
  const faulty=record('score',{CW_NET_DESYNC:'1'});
  const plan=JSON.parse(readFileSync('tests/playtests/netsearch.json'));
  function search(name,changes={},code) {
    const path=join(dir,name+'.json'),out=join(dir,name);
    writeFileSync(path,JSON.stringify({...plan,trace:'healthy-B.jsonl.gz',...changes}));
    const r=spawnSync(process.execPath,['tools/cw.mjs','netsearch',path,'--out',out],{encoding:'utf8',timeout:30000});
    assert.equal(r.status,code?1:0,r.stderr+r.stdout);
    const result=JSON.parse(r.stdout);
    assert.equal(result.code,code,r.stdout);
    return result;
  }
  const win=search('aim');
  assert.deepEqual([win.baseline,win.best.value,win.checked],[3,5,601]);
  assert.deepEqual(win.best.edits,[{tick:476,player:0,hex:'130b'},{tick:488,player:0,hex:'1708'}]);
  assert(win.trials<=plan.budget&&win.processes<win.trials);
  const again=record('aim-run',{CW_NET_REPLAY:join(win.dir,win.replay)});
  assert(compare(undefined,join(win.dir,'best/trace-A.jsonl'),again[0]).match);
  const miss=search('near',{budget:2,moves:[{player:0,ticks:[476],byte:1,set:[11,11,12,13]}]},'GOAL_NOT_REACHED');
  assert.deepEqual([miss.trials,miss.best.value,miss.next.field,miss.checked],[2,4,'best',601]);
  assert(existsSync(join(miss.dir,miss.branch)));
  const deadline={tick:538,field:'arena.scores',index:0,min:4};
  const guarded=search('guarded',{requirements:[deadline,
    {tick:450,field:'arena.deaths',index:0,max:0},{tick:538,field:'arena.scores',index:1,min:2,max:2}]});
  assert.deepEqual(guarded.best.edits,win.best.edits);
  assert.deepEqual(guarded.baselineChecks.map(c=>[c.tick,c.value,c.passed]),[[450,0,true],[538,3,false],[538,2,true]]);
  assert.deepEqual(guarded.best.checks.map(c=>c.value),[0,4,2]);
  assert.equal(guarded.best.violations,0);
  assert.equal(guarded.best.checks[0].hash,guarded.baselineChecks[0].hash);
  assert.notEqual(guarded.best.checks[1].hash,guarded.baselineChecks[1].hash);
  const cap=search('capped',{requirements:[{tick:600,field:'arena.scores',index:0,max:4}]},'GOAL_NOT_REACHED');
  assert.equal(cap.best.value,4);
  assert.equal(cap.best.violations,0);
  const attempts=JSON.parse(readFileSync(join(cap.dir,'search.json'))).attempts;
  assert(attempts.some(a=>a.value===5&&a.violations===1&&!a.checks[0].passed));
  const early=search('too-early',{requirements:[{...deadline,tick:537}]},'GOAL_NOT_REACHED');
  assert.equal(early.best.violations,1);
  assert.equal(early.best.checks[0].value,3);
  assert.equal(early.best.gain,2);
  for(const [i,r] of [{tick:601},{max:3},{index:2},{field:'arena.scores;quit'},{min:null},{through:590}].entries())
    search('invalid-check-'+i,{requirements:[{...deadline,...r}]},'INVALID_PLAN');
  console.log('ok   multiplayer state deadlines, constrained ranking and confirmed branch outcomes');
  search('bad-tick',{moves:[{player:0,ticks:[600],byte:0,xor:[16]}]},'INVALID_PLAN');
  search('bad-query',{goal:{field:'arena.scores;fields',improveBy:1}},'INVALID_PLAN');
  const divergence=search('diverged',{trace:faulty[1]},'DIVERGED');
  assert.equal(divergence.tick,301);
  assert.notEqual(divergence.actual,divergence.recorded);
  assert(divergence.state.desyncs>0);
  console.log('ok   verified single and paired aim changes, bounded near miss, invalid moves and baseline divergence');
  // An edit on input tick 360 must not conceal a score mismatch at
  // state 301, including after restoring the checkpoint at 360.
  const late=branch('late',[{tick:360,player:1,hex:'ffff'}],true,faulty[1]);
  const [end,prefix,restored,repeated]=interactive(late,['net_seek 600','net_seek 300','net_seek 360','net_seek 600']);
  assert.deepEqual([end.checked,end.desyncs,end.firstDifference],[361,60,361]);
  assert.deepEqual([prefix.checked,prefix.desyncs,prefix.firstDifference],[301,0,-1]);
  assert.deepEqual([restored.checked,restored.desyncs,restored.firstDifference],[361,60,-1]);
  assert.equal(repeated.desyncs,end.desyncs);
  assert.equal(repeated.hash,end.hash);
  const fixed=play(faulty[1],'fixed');
  assert.equal(fixed.fields['net.match'],0);
  assert(fixed.fields['net.a.desyncs']>0);
  assert(compare(undefined,faulty[0],fixed.actual).match);
  const score=compare('DIVERGED',...faulty).difference;
  assert.deepEqual(compare('DIVERGED',fixed.actual,faulty[1]).difference,score);
  assert.deepEqual([score.tick,score.inputTick,score.inputs,score.reason],[301,300,[],'state']);
  assert.equal(score.state.kind,'property');
  assert.deepEqual(score.state.left.path,['root','Arena','P0']);
  assert.deepEqual([score.state.left.owner,score.state.left.property,score.state.left.value,score.state.right.value],
    ['ArenaPlayer','score','0','1']);
  const predicted=record('stale',{CW_NET_NO_ROLLBACK:'1'});
  const stale=compare('DIVERGED',...predicted).difference;
  const corrected=play(predicted[0],'confirmed');
  assert(corrected.staleTicks>0 && corrected.fields['net.a.desyncs']>0);
  const applied=play(predicted[0],'applied',true);
  assert.equal(applied.staleTicks,corrected.staleTicks);
  assert.equal(applied.fields['net.match'],1);
  assert.equal(stale.reason,'prediction');
  assert(stale.inputs.some(i=>i.known[0]===i.known[1]&&i.used[0]!==i.used[1]));
  // Bots aim from predicted positions, so a different delay can change
  // scheduled decisions even when both peers agree within each game.
  const fast=record('fast',{CW_NET_LATENCY_MS:'0',CW_NET_JITTER_MS:'0',CW_NET_LOSS:'0'});
  assert(compare(undefined,...fast).match);
  const changed=compare('DIVERGED',a,fast[0]).difference;
  assert.equal(changed.reason,'input');
  assert(changed.inputs.some(i=>i.known[0]!==i.known[1]));
  const rows=readFileSync(a,'utf8').trimEnd().split('\n').slice(0,4).map(JSON.parse);
  const save=(name,list)=>{
    const path=join(dir,name);
    writeFileSync(path,list.map(r=>JSON.stringify(r)).join('\n')+'\n');
    return path;
  };
  const cut=save('cut',rows);
  pack(cut,'short',false,false);
  assert.equal(compare('INVALID_TRACE',cut,cut).expectedTick,4);
  assert.equal(compare('INVALID_TRACE',a,save('gap',[rows[0],rows[2]])).line,2);
  assert.equal(compare('INVALID_TRACE',a,save('bad',[{...rows[0],nodes:[null]}])).line,1);
  const window=rows.slice(1).map(r=>({...r,first:1,last:3}));
  const left=save('left',window);
  pack(left,'missing-start',false,false);
  compare('USAGE',left,left,'--used');
  assert.equal(compare('INVALID_TRACE',left,a).line,1);
  window[0].nodes[0].name='cosmetic label';
  assert.equal(compare(undefined,left,save('renamed',window)).compared,3);
  window[2].physics3d='0123456789abcdef';
  assert.equal(compare('DIVERGED',left,save('solver',window)).difference.state.kind,'physics3d');
  compare('USAGE',a,b,'--out',dir);
  console.log('ok   confirmed tick alignment, score, prediction, changed decisions, gzip and truncated traces');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
