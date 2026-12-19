// A party leader chooses one endpoint from a trusted operator manifest.
// Only the configured origins are contacted. Never follow redirects or use
// an address supplied by a probe response.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

function requireValue(condition,message) {
  if(!condition) throw new TypeError(message);
}
function label(value) {
  return typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);
}
function fields(object,keys) {
  return object && typeof object==='object' && !Array.isArray(object) &&
    Object.keys(object).every(k=>keys.includes(k));
}
export async function selectRelay(plan) {
  requireValue(fields(plan,['deployment','mode','players','room','regions','timeoutMs','maxRttMs']),
    'Expected a regional relay manifest');
  const {deployment,mode,players,room,regions,timeoutMs=1500,maxRttMs=Infinity}=plan;
  requireValue(label(deployment) && label(room),'Use short deployment and room names');
  requireValue(['mesh','match','world','authority'].includes(mode),'Choose mesh, match, world or authority');
  requireValue(Number.isInteger(players) && players>0 && players<=65535,'Invalid player count');
  requireValue(Number.isInteger(timeoutMs) && timeoutMs>=1 && timeoutMs<=10000,'Use timeoutMs in 1..10000');
  requireValue(maxRttMs>0 && (plan.maxRttMs===undefined || Number.isFinite(maxRttMs)),'Use a positive maxRttMs');
  requireValue(Array.isArray(regions) && regions.length>=1 && regions.length<=16,'Supply 1..16 regional endpoints');
  const names=new Set(), origins=new Set();
  const endpoints=regions.map(entry=>{
    requireValue(fields(entry,['region','url']) && label(entry.region) && typeof entry.url==='string','Invalid endpoint');
    const {region,url}=entry;
    const endpoint=new URL(url);
    requireValue(['ws:','wss:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password &&
      endpoint.href===endpoint.origin+'/','Use a WebSocket origin without paths, credentials or queries');
    requireValue(!names.has(region) && !origins.has(endpoint.origin),'Duplicate relay region or origin');
    names.add(region);
    origins.add(endpoint.origin);
    return {region,url:endpoint.origin};
  });

  const results=await Promise.all(endpoints.map(async entry=>{
    const status={...entry,samplesMs:[]};
    const endpoint=new URL(entry.url);
    endpoint.protocol=endpoint.protocol==='ws:'?'http:':'https:';
    endpoint.pathname='/.well-known/cartwheel-relay';
    for(let i=0;i<3;i++) {
      const signal=AbortSignal.timeout(timeoutMs);
      try {
        const start=performance.now();
        const res=await fetch(endpoint,{redirect:'error',cache:'no-store',signal});
        const length=Number(res.headers.get('content-length'));
        if(![200,503].includes(res.status) || !length || length>4096 ||
          !res.headers.get('content-type')?.startsWith('application/json') || res.headers.has('content-encoding')) {
          await res.body?.cancel();
          return {...status,reason:'UNSUPPORTED'};
        }
        const info=await res.json();
        status.samplesMs.push(performance.now()-start);
        if(info?.version!==1 || info.region!==entry.region || info.deployment!==deployment || info.mode!==mode)
          return {...status,reason:'INCOMPATIBLE'};
        if(!res.ok || info.ready!==true) return {...status,reason:'NOT_READY'};
        if(!Number.isInteger(info.players) || (mode==='match'?info.players!==players:info.players<players))
          return {...status,reason:'CAPACITY'};
        status.rooms=info.rooms;
      } catch {
        return {...status,reason:signal.aborted?'TIMEOUT':'UNAVAILABLE'};
      }
    }
    status.medianMs=[...status.samplesMs].sort((a,b)=>a-b)[1];
    if(status.medianMs>maxRttMs) status.reason='LATENCY';
    return status;
  }));
  const best=results.filter(r=>!r.reason).sort((a,b)=>a.medianMs-b.medianMs)[0];
  if(!best) return {ok:false,code:'NO_RELAY',results};
  return {ok:true,region:best.region,url:best.url+'/'+room,medianMs:best.medianMs,results};
}

if(process.argv[1]===fileURLToPath(import.meta.url)) {
  try {
    requireValue(process.argv.length===3,'Usage: node tools/relay-select.mjs REGIONS.json');
    const result=await selectRelay(JSON.parse(readFileSync(process.argv[2],'utf8')));
    console.log(JSON.stringify(result));
    if(!result.ok) process.exitCode=1;
  } catch(error) {
    console.log(JSON.stringify({ok:false,code:'INVALID_MANIFEST',message:error.message}));
    process.exitCode=1;
  }
}
