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
  const faulty=record('score',{CW_NET_DESYNC:'1'});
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
