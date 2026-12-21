// Only the bundled loopback drivers run here. Plans contain data, never shell commands.
import {spawnSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {check,read,root,sha} from './playtest.mjs';

const integer=(minimum,maximum,value)=>({type:'integer',minimum,maximum,default:value});
const flag={type:'boolean',default:false};
const grouped={encoding:{enum:['plain','batch','compact'],default:'compact'}};
const udpLimits=['wallConfirmationP95Ms','wallConfirmationP99Ms','startLagP99Ms'];
const network={latencyMs:integer(0,200,55),jitterMs:integer(0,200,45),
  duplicatePercent:integer(0,100,5),networkSeed:integer(1,2147483640,712)};
const defaults=Object.fromEntries(Object.entries(network).map(([k,v])=>[k,v.default]));
const conditions=s=>Object.fromEntries(Object.keys(network).map(k=>[k,s[k]]));
const options={
  rollback:{transport:{enum:['loopback','udp'],default:'loopback'},players:integer(2,8),rounds:integer(720,3600),lossPercent:integer(0,20,10),delayTicks:integer(0,4,0),maxPredictionTicks:integer(8,48,16),...network},
  arena:{players:integer(2,1024),rounds:integer(8,256)},
  authority:{players:integer(2,1024),rounds:integer(1,1000),workers:integer(1,16,1),
    ratePerPlayer:integer(0,120,0),...grouped},
  world:{players:integer(2,5000),rounds:integer(1,100),spectators:integer(0,4998,0),
    inputsPerSecond:integer(0,Number.MAX_SAFE_INTEGER,0),dense:flag,delta:flag,recover:flag,...grouped}
};
const common=['relayCpuMs','clientCpuMs','relayMiB','clientMiB','outputMBps'];
const metrics={
  rollback:[...udpLimits,'meshCpuMs','peakMiB','outputMBps','advanceP95Ms','advanceP99Ms','localApplyP95Ms','localApplyP99Ms','confirmationP95Ms',
    'confirmationP99Ms','predictionP99Ticks','maxDepth','stalls','resimTicks','rollbackMs','saveMs'],
  arena:['moveP95Ms','moveP99Ms','ruleP95Ms','ruleP99Ms','ackP95Ms','ackP99Ms','syncP95Ms','syncP99Ms','relayCores'],
  authority:['ruleP95Ms','ruleP99Ms','ackP95Ms','ackP99Ms','lastRecipientP95Ms','lastRecipientP99Ms',
    'roundP95Ms','ageP95Ms','ageP99Ms','sendLagP95Ms','sendLagP99Ms','superseded','relayCores'],
  world:['lastRecipientP95Ms','lastRecipientP99Ms','relayCores','recoveryMs']
};
const limitNames=kind=>kind==='rollback'?metrics[kind]:[...common,...metrics[kind]];
const required=['version','workload','players','rounds'];
export const spec={
  version:1,defaultPlan:'netbench.json',report:'netbench.json',
  usage:'[PLAN] [--tune DELAY/WINDOW,...] [--dry-run | --out DIR] [--against DIR [--offline]]',
  aggregation:'median of trials, limits enforced per trial',
  tuning:'Rollback only. Try 1–16 distinct delay/window pairs. Prefer lowest delay then smallest window passing all limits and verification checks in every trial.',
  constraints:{rollback:'Live runs require a desktop SDK or source target bench_rollback. Virtual loopback or paced localhost UDP at 60 Hz. One-way latency plus up to jitterMs extra per packet. Seed increments per peer.',
    authority:'workers <= players, paced duration <= 90 s. age and send lag percentiles require pacing, roundP95Ms requires unpaced rounds.',
    world:'players plus spectators <= 5000 (dense <= 512), paced duration < 65 s. recoveryMs requires recover.'},
  schema:{$schema:'https://json-schema.org/draft/2020-12/schema',oneOf:Object.entries(options).map(([kind,fields])=>({
    type:'object',additionalProperties:false,required,
    properties:{version:{const:1},workload:{const:kind},...fields,trials:integer(1,20,1),
      limits:{type:'object',additionalProperties:false,
        properties:Object.fromEntries(limitNames(kind).map(key=>[key,{type:'number',minimum:0}]))}}
  }))}
};
const object=v=>v && typeof v==='object' && !Array.isArray(v);
function plan(value){
  const fields=spec.schema.oneOf.find(v=>v.properties.workload.const===value?.workload)?.properties;
  check(object(value) && fields,'Expected a rollback, arena, authority or world plan');
  for(const key of Object.keys(value)) check(Object.hasOwn(fields,key),'Unknown netbench field '+key);
  const normalized={};
  for(const [key,field] of Object.entries(fields)){
    if(key==='limits') continue;
    const v=Object.hasOwn(value,key)?value[key]:field.default;
    check(field.const!==undefined?v===field.const:field.enum?field.enum.includes(v):
      field.type==='boolean'?typeof v==='boolean':Number.isSafeInteger(v) && v>=field.minimum && v<=field.maximum,
      'Invalid netbench '+key,'INVALID_PLAN',{field:key,expected:field});
    normalized[key]=v;
  }
  const {players,workers,rounds,spectators,ratePerPlayer,inputsPerSecond,dense}=normalized;
  if(workers){
    check(workers<=players,'Each worker needs a player');
    check(!ratePerPlayer || rounds/ratePerPlayer<=90,'Authority pacing exceeds 90 seconds');
  }
  if(spectators!==undefined){
    check(players+spectators<=(dense?512:5000),'Too many world connections');
    check(!inputsPerSecond || players*rounds/inputsPerSecond<65,'World pacing must be under 65 seconds');
  }
  const limits=value.limits===undefined?{}:value.limits;
  check(object(limits),'Expected a limits object');
  for(const [key,bound] of Object.entries(limits)){
    check(Object.hasOwn(fields.limits.properties,key) && Number.isFinite(bound) && bound>=0,'Invalid limit '+key);
    if(['ageP95Ms','ageP99Ms','sendLagP95Ms','sendLagP99Ms'].includes(key)) check(ratePerPlayer>0,key+' requires ratePerPlayer');
    if(udpLimits.includes(key)) check(normalized.transport==='udp',key+' requires UDP');
    if(key==='roundP95Ms') check(!ratePerPlayer,'roundP95Ms requires unpaced rounds');
    if(key==='recoveryMs') check(normalized.recover,'recoveryMs requires recover');
  }
  return {settings:normalized,limits};
}

function invocation(s){
  const args=['tools/bench-'+s.workload+'.mjs',String(s.players),String(s.rounds)];
  if(s.workload==='rollback'){
    args.push(String(s.lossPercent),String(s.delayTicks));
    const profile=conditions(s);
    if(s.maxPredictionTicks!==16 || !isDeepStrictEqual(profile,defaults))
      args.push(s.transport,...Object.values(profile).map(String),String(s.maxPredictionTicks));
    else if(s.transport==='udp') args.push('udp');
  }
  if(s.workload==='world'){
    args.push(String(s.inputsPerSecond),'--spectators',String(s.spectators));
    for(const name of ['dense','delta','recover']) if(s[name]) args.push('--'+name);
  }
  if(s.workload==='authority'){
    args.push('--workers',String(s.workers));
    if(s.ratePerPlayer) args.push('--rate',String(s.ratePerPlayer));
  }
  if(s.encoding && s.encoding!=='plain') args.push('--'+s.encoding);
  return args;
}

// Recompute counts and budgets from the per-peer receipt on every read.
// The mesh has no server and its virtual seconds need not equal wall time.
function rollbackNumbers(s,r,valid,legacy,oldWindow) {
  valid(oldWindow ? !Object.hasOwn(r,'maxPredictionTicks') : r.maxPredictionTicks===s.maxPredictionTicks);
  valid(legacy ? !Object.hasOwn(r,'conditions') : isDeepStrictEqual(r.conditions,conditions(s)));
  valid((r.transport===undefined?'loopback':r.transport)===s.transport);
  valid(r.hz===60 && r.lossPercent===s.lossPercent && r.delayTicks===s.delayTicks &&
    Array.isArray(r.peers) && r.peers.length===s.players && Number.isSafeInteger(r.peakRssBytes) && r.peakRssBytes>0);
  const nonnegative=n=>Number.isFinite(n) && n>=0;
  const count=n=>Number.isSafeInteger(n) && n>=0;
  const peers=r.peers;
  const failures=[];
  for(const [peer,p] of peers.entries()) {
    valid(object(p) && (legacy ? !Object.hasOwn(p,'duplicated') :
      count(p.duplicated) && p.duplicated<=p.packets-p.dropped &&
      (s.duplicatePercent!==0 || p.duplicated===0) &&
      (s.duplicatePercent!==100 || p.duplicated===p.packets-p.dropped)));
    valid([p.verified,p.hashes,p.corrections,p.resimTicks,p.maxDepth,p.stalls,p.syncWaits,
      p.sentBytes,p.packets,p.dropped,p.stateBytes].every(count) && p.desyncs===0 &&
      p.verified+p.stalls+p.syncWaits<=s.rounds &&
      p.hashes>0 && p.stateBytes>0 && p.sentBytes>0 && p.packets>p.dropped &&
      (s.lossPercent!==0 || !p.dropped) && p.maxDepth<=s.maxPredictionTicks && p.corrections<=p.resimTicks &&
      p.resimTicks<=p.corrections*p.maxDepth && nonnegative(p.rollbackMs) && nonnegative(p.saveMs));
    const minimum=Math.ceil(s.rounds*.75),minimumHashes=30*(s.players-1);
    if(p.verified<minimum || p.hashes<minimumHashes)
      failures.push({peer,verified:p.verified,minimum,hashes:p.hashes,minimumHashes,stalls:p.stalls,syncWaits:p.syncWaits});
  }
  const sum=k=>peers.reduce((n,p)=>n+p[k],0);
  const commonTicks=Math.min(...peers.map(p=>p.verified));
  const inputs=(commonTicks-s.delayTicks)*s.players;
  const hist=(h,n)=>valid(h?.samples===n && [h.p95,h.p99,h.max].every(nonnegative) &&
    h.p95<=h.p99 && h.p99<=h.max);
  hist(r.advanceMs,s.players*s.rounds);
  hist(r.predictionTicks,s.players*s.rounds);
  hist(r.confirmationMs,inputs);
  hist(r.localApplyMs,inputs);
  valid(r.localApplyMs.p95+1e-5>=s.delayTicks*1000/r.hz &&
    (s.delayTicks || r.localApplyMs.max===0) &&
    ['p95','p99','max'].every(k=>r.localApplyMs[k]<=r.confirmationMs[k]));
  valid(nonnegative(r.cpuMs) && r.predictionTicks.max<=s.maxPredictionTicks &&
    (s.latencyMs*r.hz<=s.delayTicks*1000 || sum('corrections')>0) &&
    r.confirmationMs.max<=1000*s.rounds/r.hz && (s.lossPercent===0 || sum('dropped')>0));
  const counts={commonTicks,inputs,verified:sum('verified'),hashes:sum('hashes'),corrections:sum('corrections'),
    sentBytes:sum('sentBytes'),packets:sum('packets'),dropped:sum('dropped'),syncWaits:sum('syncWaits')};
  if(!legacy) counts.duplicated=sum('duplicated');
  const metrics={meshCpuMs:r.cpuMs,peakMiB:r.peakRssBytes/2**20,outputMBps:counts.sentBytes*r.hz/s.rounds/1e6,
    advanceP95Ms:r.advanceMs.p95,advanceP99Ms:r.advanceMs.p99,
    localApplyP95Ms:r.localApplyMs.p95,localApplyP99Ms:r.localApplyMs.p99,confirmationP95Ms:r.confirmationMs.p95,
    confirmationP99Ms:r.confirmationMs.p99,predictionP99Ticks:r.predictionTicks.p99,
    maxDepth:Math.max(...peers.map(p=>p.maxDepth)),stalls:sum('stalls'),resimTicks:sum('resimTicks'),
    rollbackMs:sum('rollbackMs'),saveMs:sum('saveMs')};
  if(s.transport==='udp') {
    hist(r.wallConfirmationMs,inputs);
    hist(r.startLagMs,s.rounds);
    valid(r.ms>=(s.rounds-1)*1000/r.hz && r.wallConfirmationMs.max<=r.ms && r.startLagMs.max<=r.ms);
    counts.receivedPackets=0;
    for(const [i,p] of peers.entries()) {
      valid(Array.isArray(p.receivedByPeer) && p.receivedByPeer.length===s.players &&
        p.receivedByPeer.every((n,j)=>count(n) && (i===j?n===0:n>0)));
      counts.receivedPackets+=p.receivedByPeer.reduce((n,x)=>n+x,0);
    }
    metrics.wallConfirmationP95Ms=r.wallConfirmationMs.p95;
    metrics.wallConfirmationP99Ms=r.wallConfirmationMs.p99;
    metrics.startLagP99Ms=r.startLagMs.p99;
  } else valid(!('wallConfirmationMs' in r) && !('startLagMs' in r) && peers.every(p=>!('receivedByPeer' in p)));
  valid(Object.values(counts).every(count) && Object.values(metrics).every(nonnegative));
  return {metrics,counts,...(failures.length?{failures}:{})};
}

function numbers(s,r,recorded=false,legacy=false,oldWindow=false){
  const valid=(condition)=>check(condition,'Unexpected '+s.workload+' benchmark report','INVALID_REPORT');
  valid(object(r) && r.players===s.players && r.rounds===s.rounds && Number.isFinite(r.ms) && r.ms>0);
  if(s.workload==='rollback') return rollbackNumbers(s,r,valid,legacy,oldWindow);
  const result={relayCpuMs:r.relayCpuMs,clientCpuMs:r.clientCpuMs,relayMiB:r.relayRssBytes/2**20,
    clientMiB:r.clientRssBytes/2**20,outputMBps:r.payloadBytes/r.ms/1000};
  if(s.encoding) valid(r.compact===(s.encoding==='compact') && r.batch===(s.encoding!=='plain'));
  if(s.workload==='world'){
    valid(r.spectators===s.spectators && r.delta===s.delta && r.dense===s.dense &&
      r.targetRate===s.inputsPerSecond && r.deliveryMs?.lastRecipient?.samples===s.players*s.rounds);
    result.lastRecipientP95Ms=r.deliveryMs.lastRecipient.p95;
    result.lastRecipientP99Ms=r.deliveryMs.lastRecipient.p99;
    valid(result.lastRecipientP99Ms>=result.lastRecipientP95Ms);
    result.relayCores=r.relayCpuMs/r.ms;
    if(s.recover){
      valid(r.resumed===Math.ceil(s.players/4)+Math.ceil(s.spectators/4));
      result.recoveryMs=r.recoveryMs;
    }
  } else {
    valid(r.ok===true);
    function percentiles(name,histogram,samples,legacy=false) {
      valid(Number.isSafeInteger(samples) && samples>0 && histogram?.samples===samples &&
        Number.isFinite(histogram.max) && histogram.p95<=histogram.max);
      result[name+'P95Ms']=histogram.p95;
      if(legacy) return;
      valid(histogram.p95<=histogram.p99 && histogram.p99<=histogram.max);
      result[name+'P99Ms']=histogram.p99;
    }
    if(s.workload==='arena'){
      valid(r.checks===s.players*s.players*s.rounds && r.forwarded===r.snapshots+r.departures+r.deltas &&
        r.ruleStepMs?.samples>=2*s.rounds && r.awards>0);
      // Old arena receipts have no p99 on any timing series.
      const legacy=recorded && [r.moveMs,r.syncMs,r.ruleStepMs,r.ackMs].every(h=>h?.p99===undefined);
      result.relayCores=r.relayCpuMs/r.ms;
      percentiles('move',r.moveMs,s.rounds,legacy);
      percentiles('sync',r.syncMs,s.rounds,legacy);
      percentiles('rule',r.ruleStepMs,r.ruleStepMs?.samples,legacy);
      percentiles('ack',r.ackMs,s.players*s.rounds,legacy);
    } else {
      valid(r.workers===s.workers && r.rate===s.ratePerPlayer && r.submitted===s.players*s.rounds &&
        r.consumed+r.superseded===r.submitted && r.acknowledgements===r.consumed && r.forwarded===r.consumed*(s.players-1));
      result.relayCores=r.relayCpuMs/r.ms;
      percentiles('rule',r.ruleStepMs,r.ruleStepMs?.samples);
      percentiles('ack',r.ackMs,r.consumed);
      percentiles('lastRecipient',r.lastRecipientMs,r.consumed);
      valid(result.lastRecipientP99Ms>=result.ackP99Ms);
      result.superseded=r.superseded;
      if(s.ratePerPlayer) {
        percentiles('age',r.ageMs,r.submitted);
        percentiles('sendLag',r.sendLagMs,r.rounds);
      } else result.roundP95Ms=r.p95RoundMs;
    }
  }
  valid(Object.values(result).every(n=>Number.isFinite(n) && n>=0));
  const counts={forwarded:r.forwarded,payloadBytes:r.payloadBytes};
  if(s.workload==='arena') Object.assign(counts,{checks:r.checks,awards:r.awards});
  if(s.workload==='authority') Object.assign(counts,{submitted:r.submitted,consumed:r.consumed});
  if(s.recover) counts.resumed=r.resumed;
  valid(Object.values(counts).every(n=>Number.isSafeInteger(n) && n>=0));
  return {metrics:result,counts};
}
function medians(rows){
  return Object.fromEntries(Object.keys(rows[0].metrics).map(key=>{
    const a=rows.map(row=>row.metrics[key]).sort((a,b)=>a-b), i=Math.floor(a.length/2);
    return [key,a.length%2?a[i]:(a[i-1]+a[i])/2];
  }));
}
function load(dir,settings,tuning=false){
  const report=read(join(dir,spec.report));
  check(report?.version===1 && report.kind==='netbench' && report.complete===true &&
    Array.isArray(report.hashes) && report.hashes.length===settings.trials,'Incomplete netbench report','INVALID_REPORT');
  // v0.287 receipts predate the transport selector.
  if(report.settings?.workload==='rollback' && !Object.hasOwn(report.settings,'transport'))
    report.settings.transport='loopback';
  // Older plans always used the same simulator settings and did not count copies.
  const legacy=report.settings?.workload==='rollback' &&
    Object.keys(network).every(k=>!Object.hasOwn(report.settings,k));
  if(legacy) Object.assign(report.settings,defaults);
  const oldWindow=report.settings?.workload==='rollback' && !Object.hasOwn(report.settings,'maxPredictionTicks');
  if(oldWindow) report.settings.maxPredictionTicks=16;
  check(isDeepStrictEqual(report.settings,settings),'Use matching workload settings and trial count','TARGET_MISMATCH',{expected:settings,observed:report.settings});
  const rows=report.hashes.map((hash,i)=>{
    const path=join(dir,'trial-'+i+'.json');
    check(sha(path)===hash,'Changed trial '+i,'ARTIFACT_CHANGED',{path});
    const row=numbers(settings,read(path),true,legacy,oldWindow);
    check(tuning || !row.failures,'Insufficient confirmed ticks or hashes','INVALID_REPORT');
    return row;
  });
  check(rows.every(r=>isDeepStrictEqual(Object.keys(r.metrics),Object.keys(rows[0].metrics))),
    'Inconsistent trial metrics','INVALID_REPORT');
  return rows;
}

function tuneJobs(settings,limits,selection,baseline,offline){
  check(settings.workload==='rollback','--tune requires a rollback plan','USAGE');
  const pairs=selection.split(',');
  check(pairs.length<=16 && new Set(pairs).size===pairs.length &&
    pairs.every(v=>/^[0-4]\/(?:[89]|[1-3][0-9]|4[0-8])$/.test(v)),
    'Expected up to 16 distinct delay/window pairs such as --tune 0/16,0/24,2/16','USAGE');
  const jobs=pairs.map(pair=>{
    const [delayTicks,maxPredictionTicks]=pair.split('/').map(Number);
    const target={...settings,delayTicks,maxPredictionTicks};
    const folder='delay-'+delayTicks+'-window-'+maxPredictionTicks;
    const path=baseline && join(baseline,folder);
    return {folder,offline,baseline:path,previous:path && load(path,target,true),
      preview:{settings:target,limits,connections:settings.players,argv:invocation(target)}};
  });
  return {jobs,offline,baseline,preview:{limits,connections:settings.players,
    totalTrials:jobs.length*settings.trials,candidates:jobs.map(({folder,preview})=>({folder,...preview}))}};
}

function tune({jobs,offline,baseline},dir){
  const candidates=jobs.map(job=>{
    const path=offline?job.baseline:join(dir,job.folder);
    if(!offline) mkdirSync(path);
    const {settings,median,trials,violations,comparison}=measure(job,path,true);
    const failures=trials.flatMap((row,trial)=>(row.failures??[]).map(f=>({trial,...f})));
    return {delayTicks:settings.delayTicks,maxPredictionTicks:settings.maxPredictionTicks,
      folder:job.folder,median,comparison,violations,failures,passed:!failures.length && !violations.length};
  });
  // Only rank verified runs. Prefer immediate input, then the smallest snapshot window.
  const winner=candidates.filter(c=>c.passed).sort((a,b)=>a.delayTicks-b.delayTicks ||
    a.maxPredictionTicks-b.maxPredictionTicks)[0];
  const selected=jobs.find(job=>job.folder===winner?.folder);
  const recommendation=winner?{delayTicks:winner.delayTicks,maxPredictionTicks:winner.maxPredictionTicks,
    plan:{...selected.preview.settings,limits:selected.preview.limits},folder:winner.folder}:null;
  const result={kind:'rollback-tuning',complete:true,offline,baseline,limits:jobs[0].preview.limits,
    candidates,recommendation};
  if(!offline) writeFileSync(join(dir,'tuning.json'),JSON.stringify({version:1,...result},null,2)+'\n');
  check(winner,'No rollback candidate passed every trial','NETWORK_BUDGET',result);
  return result;
}

export function prepare(path,values){
  const {offline=false,against,out}=values;
  check(!offline || (against && !out && !values['dry-run']),'Use --offline with --against DIR only','USAGE');
  check(!values['dry-run'] || !out,'--dry-run writes no output directory','USAGE');
  const {settings,limits}=plan(read(path));
  const baseline=against?resolve(against):undefined;
  if(values.tune!==undefined) return tuneJobs(settings,limits,values.tune,baseline,offline);
  const previous=baseline?load(baseline,settings):undefined;
  if(offline) for(const key of Object.keys(limits))
    check(Object.hasOwn(previous[0].metrics,key),'Missing recorded metric '+key,'INVALID_REPORT',{key});
  const connections=settings.players+(settings.spectators??0);
  return {preview:{settings,limits,connections,argv:invocation(settings)},offline,baseline,previous};
}

export function measure(job,dir,tuning=false){
  if(job.jobs) return tune(job,dir);
  const {preview,offline,baseline,previous}=job;
  const {settings,limits,argv}=preview;
  const rows=offline?previous:[], hashes=[];
  if(!offline){
    const write=(file,value)=>writeFileSync(join(dir,file),JSON.stringify(value,null,2)+'\n');
    write('plan.json',{...settings,limits});
    for(let i=0;i<settings.trials;i++){
      const run=spawnSync(process.execPath,[join(root,argv[0]),...argv.slice(1)],
        {encoding:'utf8',timeout:200000,maxBuffer:4*1024*1024});
      const log=join(dir,'trial-'+i+'.log');
      writeFileSync(log,run.stderr??'');
      const match=/Reference mismatch at peer (\d+) tick (\d+) expected (\d+) actual (\d+)/.exec(run.stderr);
      const failure=match?{peer:+match[1],tick:+match[2],expected:+match[3],actual:+match[4]}:undefined;
      check(!run.error && run.status===0,run.error?.message??'Network trial failed','NETBENCH_FAILED',{trial:i,log,completed:i,failure});
      const file='trial-'+i+'.json';
      writeFileSync(join(dir,file),run.stdout);
      hashes.push(sha(join(dir,file)));
      const row=numbers(settings,read(join(dir,file)));
      check(tuning || !row.failures,'Peer confirmed too few ticks or hashes','NETBENCH_FAILED',
        {trial:i,log,failure:row.failures?.[0]});
      rows.push(row);
    }
  }
  const violations=[];
  for(const [trial,{metrics:row}] of rows.entries()) for(const [key,limit] of Object.entries(limits))
    if(row[key]>limit) violations.push({trial,key,value:row[key],limit});
  const median=medians(rows);
  let comparison;
  if(previous && !offline){
    const before=medians(previous);
    comparison=Object.fromEntries(Object.keys(median).filter(k=>Object.hasOwn(before,k)).map(k=>[k,{before:before[k],after:median[k],change:median[k]-before[k]}]));
  }
  const result={kind:'netbench',complete:true,offline,baseline,...preview,median,trials:rows,violations,comparison};
  if(!offline) writeFileSync(join(dir,spec.report),JSON.stringify({version:1,...result,hashes,node:process.version,platform:process.platform,arch:process.arch},null,2)+'\n');
  check(tuning || !violations.length,'Multiplayer limits exceeded','NETWORK_BUDGET',result);
  return result;
}
