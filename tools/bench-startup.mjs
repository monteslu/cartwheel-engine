// Repeated fresh Chromium launches, alternating the order of neutral and input runs.
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {validateInput} from './lib/input-script.mjs';
import {summarizeStartup} from './lib/startup.mjs';

const options=Object.fromEntries(['app','gpu','cart','input','field','frames','trials','out','max-ms','max-bytes','max-step-ms']
  .map(k=>[k,{type:'string'}]));
options['profile-calls']={type:'boolean'};
options['warmup-spread']={type:'boolean'};
const {values:args}=parseArgs({options});
const {app,field,input,out,gpu='both'}=args;
const frames=Number(args.frames??8), trials=Number(args.trials??3);
if (!/^[a-zA-Z0-9_][\w.-]*$/.test(app??'') || !/^[\w.-]+$/.test(field??'') || !input || !out ||
    !['gl','webgpu','both'].includes(gpu) || !Number.isSafeInteger(frames) || frames<1 || frames>600 ||
    !Number.isSafeInteger(trials) || trials<2 || trials>20)
  throw Error('Use --app NAME --input FILE --field NAME --out FILE [--gpu both|gl|webgpu] [--warmup-spread] [--profile-calls] [--trials 2..20] [--frames 1..600]');
for(const key of ['max-ms','max-bytes','max-step-ms'])
  if(args[key]!==undefined && (!Number.isFinite(+args[key]) || +args[key]<=0))
    throw Error('Use a positive --'+key);
if(existsSync(out)) throw Error('Choose a new startup report path');
const cart=resolve(args.cart??join('build/cart-wgpu/carts',app+'.wasc'));
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const inputHash=hash(input), cartHash=hash(cart), cartBytes=statSync(cart).size;
const script=validateInput(JSON.parse(readFileSync(input)));
if(!script.length || script[0].frame>frames || script.some((s,i)=>i && s.frame<=script[i-1].frame))
  throw Error('Supply increasing inputs starting in the measured window');
const inputFrame=script[0].frame, spread=!!args['warmup-spread'];
if(spread && (inputFrame!==1 || script.length!==1))
  throw Error('--warmup-spread expects one input held from frame 1');
const limits={maxStepMs:args['max-step-ms']?+args['max-step-ms']:undefined,maxMs:args['max-ms']?+args['max-ms']:undefined,maxBytes:args['max-bytes']?+args['max-bytes']:undefined};
const report={version:1,profileCalls:!!args['profile-calls'],app,limits,field,inputFrame,cartBytes,cartHash,inputHash,frames,trials,spread,backends:{},violations:[]};
if(cartBytes>+args['max-bytes']) report.violations.push({metric:'cartBytes',actual:cartBytes,limit:+args['max-bytes']});
for (const backend of gpu==='both'?['gl','webgpu']:[gpu]) {
  const pairs=[];
  for(let i=0;i<trials;i++) {
    const pair={};
    for(const key of i%2?['played','neutral']:['neutral','played']) {
      const r=spawnSync(process.execPath,[join(import.meta.dirname,'run-cart.mjs'),'--host','chromium',
        '--app',app,'--cart',cart,'--frames',String(frames),'--gpu',backend,'--startup-field',field,
        ...(args['profile-calls']?['--profile-calls']:[]),
        ...(spread?['--warmup-spread']:[]),
        ...(key==='played'?['--input',input]:[])],{encoding:'utf8',timeout:120000,maxBuffer:8<<20});
      if(r.status!==0) throw Error(r.stderr || r.error?.message || 'Browser run failed');
      if(hash(cart)!==cartHash || hash(input)!==inputHash) throw Error('Cart or input changed during benchmark');
      const run=JSON.parse(r.stdout);
      if(run.gpu!==backend || run.host!=='chromium') throw Error('Unexpected browser backend');
      pair[key]=run.startup;
    }
    pairs.push(pair);
  }
  let summary;
  try {
    summary=summarizeStartup(pairs,frames,inputFrame,cartBytes,spread);
    if(args['profile-calls'] && pairs.some(({played:r})=>!r.loadCalls?.length && !r.samples.some(s=>s.calls?.length)))
      throw Error('No browser graphics calls observed during startup');
  } catch (error) {
    report.backends[backend]={pairs,error:error.message};
    report.violations.push({backend,metric:'measurement',reason:error.message});
    continue;
  }
  report.backends[backend]={...summary,pairs};
  const peak=Math.max(...summary.timings.map(t=>t.peakStep.ms));
  if(peak>limits.maxStepMs) report.violations.push({backend,metric:'peakStepMs',actual:peak,limit:limits.maxStepMs});
  const actual=summary.median.responseMs;
  if(actual>+args['max-ms']) report.violations.push({backend,metric:'responseMs',actual,limit:+args['max-ms']});
}
writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
const {backends,...info}=report;
console.log(JSON.stringify({...info,out,backends:Object.fromEntries(Object.entries(backends).map(([k,r])=>
  [k,r.error?{error:r.error}:{...r.median,...(report.profileCalls?{peakCalls:r.timings.map(t=>t.peakStep.calls[0])}:{}),peakStepMs:Math.max(...r.timings.map(t=>t.peakStep.ms)),responseFrames:r.timings.map(t=>t.responseFrame),responseTick:r.timings[0].responseTick}]))}));
if(report.violations.length) process.exitCode=1;
