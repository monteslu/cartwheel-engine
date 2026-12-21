import { join } from 'node:path';
import {diagnosticLimit} from './compiler.mjs';

// Shared stdout contract. Command payloads may add fields to this envelope.
export const version=1;
const categories=['usage','missing','conflict','build','gameplay','integrity','budget','unsupported','invalid','execution'];
const string={type:'string'};
const coordinate={type:'integer',minimum:1};
const position={type:'object',required:['line','byteColumn'],properties:{line:coordinate,byteColumn:coordinate}};
const byteOffset={type:'integer',minimum:0};
const sha256={type:'string',pattern:'^[a-f0-9]{64}$'};
const diagnostics={
  type:'array',maxItems:diagnosticLimit,
  items:{type:'object',required:['file','line','severity','message'],properties:{
    file:string,line:{type:'integer',minimum:0},column:{type:'integer',minimum:0},
    severity:{enum:['fatal error','error','warning','note']},message:string,suggestion:string,
    preview:{type:'array',minItems:1,description:'Post-build file hashes and predicted hashes after the entire group. Zero-based offsets in original bytes, exclusive end. Verify hashes before and after editing.',
      items:{type:'object',required:['file','beforeSha256','afterSha256','ranges'],properties:{
        file:string,beforeSha256:sha256,afterSha256:sha256,ranges:{type:'array',minItems:1,
          items:{type:'object',required:['edit','startByte','endByte'],properties:{
            edit:{...byteOffset,description:'Zero-based index in this diagnostic’s edits'},startByte:byteOffset,endByte:byteOffset}}}}}},
    edits:{type:'array',minItems:1,description:'Compiler suggestions against the original files. One-based UTF-8 bytes, exclusive end. Review the whole group before changing files.',
      items:{type:'object',required:['file','start','end','replacement'],
        properties:{file:string,start:position,end:position,replacement:string}}}
  }}
};
export const protocol={
  version,
  elapsedBudget:{option:'elapsed-budget-ms',unit:'ms',minimumExclusive:0,
    scope:'process or individual stream request',enforcement:'after completion',code:'ELAPSED_BUDGET_EXCEEDED'},
  response:{
    $schema:'https://json-schema.org/draft/2020-12/schema',
    type:'object',required:['version','command','ok'],
    properties:{
      version:{const:version},command:string,diagnostics,
      elapsedBudget:{type:'object',required:['scope','limitMs','elapsedMs','met'],properties:{
        scope:{enum:['process','request']},limitMs:{type:'number',exclusiveMinimum:0},
        elapsedMs:{type:'number',minimum:0},met:{type:'boolean'}
      }},ok:{type:'boolean'},id:{type:['string','integer']}
    },
    if:{properties:{ok:{const:false}}},
    then:{
      required:['code','category','message','next'],
      properties:{
        code:string,category:{enum:categories},message:string,
        next:{type:'object',required:['action'],oneOf:[
          {properties:{action:{const:'inspect'},field:string},required:['field']},
          {properties:{action:{const:'run'},argv:{type:'array',minItems:1,items:string}},required:['argv']},
          {properties:{action:{const:'choose-path'},path:string},required:['path']}
        ]}
      }
    }
  }
};

// Measure through completion, before serialization. A slow successful write
// must retain its receipt. Never suggest blindly repeating a side effect.
export function checkElapsed(result,limitMs,start) {
  if(limitMs===undefined) return result;
  const elapsedMs=performance.now()-(start??0);
  const elapsedBudget={scope:start===undefined?'process':'request',limitMs,elapsedMs,met:elapsedMs<=limitMs};
  if(elapsedBudget.met || !result.ok) return {...result,elapsedBudget};
  return {...result,elapsedBudget,ok:false,category:'budget',code:protocol.elapsedBudget.code,
    message:'Operation succeeded but exceeded its elapsed time budget. Any changes have already taken effect.',
    next:{action:'inspect',field:'elapsedBudget'}};
}

function category(code) {
  if (code==='USAGE'||code.startsWith('ERR_PARSE_ARGS_')) return 'usage';
  if (['ENOENT','NO_EXECUTABLE','NO_TRACES','MISSING_TOOL','DOC_NOT_FOUND'].includes(code)) return 'missing';
  if (code==='TARGET_MISMATCH' || code==='PLAN_WARNINGS') return 'invalid';
  if (code==='EEXIST'||code==='PROJECT_EXISTS') return 'conflict';
  if (['BASELINE_STAGE_DELAYED','BASELINE_ROUTE_LOST','GENERATION_FAILED','SEED_SEARCH_FAILED','RECOVERY_EXHAUSTED','RECOVERY_INCOMPLETE','LIMIT_VIOLATION'].includes(code)) return 'gameplay';
  if (code==='INSUFFICIENT_STANCES') return 'gameplay';
  if (code==='BUILD_FAILED') return 'build';
  if (['ASSERTION_FAILED','PENDING_TEMPORAL','DIVERGED','GOAL_NOT_REACHED'].includes(code)) return 'gameplay';
  if (['ARTIFACT_CHANGED','BINARY_CHANGED','ASSETS_CHANGED'].includes(code)) return 'integrity';
  if (code.includes('BUDGET')||code==='BALANCE_REGRESSION') return 'budget';
  if (code==='UNSUPPORTED') return 'unsupported';
  if (code.startsWith('INVALID_')||code.endsWith('_INVALID')) return 'invalid';
  return 'execution';
}

function suggestion(result,error) {
  if (result.code==='SIMULATION_ERROR' && result.missingAsset)
    return {action:'run',argv:['docs','guide:playtesting#run-an-agent-playtest']};
  if(result.command==='timing' && result.code==='MISSING_TILES') return {action:'run',argv:['capabilities','timing']};
  if(result.command==='timing' && result.counts) return {action:'inspect',field:'counts'};
  if(result.command==='budget' && result.culling) {
    const mismatch=result.culling.samples.find(s=>s.firstPixel);
    if(mismatch) {
      const {x,y}=mismatch.firstPixel;
      const dir=mismatch.frame===result.frames?result.culling.dir:join(result.culling.dir,'frame-'+mismatch.frame);
      return {action:'run',argv:['probe',dir,String(x),String(y)]};
    }
  }
  if (result.code==='EARLY_EXIT' && result.reproduction)
    return {action:'run',argv:['run',result.reproduction]};
  if (result.code==='DOC_NOT_FOUND' && result.suggestions?.length) return {action:'inspect',field:'suggestions'};
  if (result.command==='test' && result.mode!=='objective' && result.review) {
    if (result.review.error) return {action:'inspect',field:'review.error'};
    if (result.review.reduction) return {action:'run',argv:['run',result.review.reduction.plan]};
    return {action:'inspect',field:'review.diagnosis'};
  }
  if(result.command==='netbench' && result.code==='ARTIFACT_CHANGED') return {action:'inspect',field:'path'};
  if(result.command==='netbench' && result.code==='INVALID_PLAN') return {action:'run',argv:['capabilities','netbench']};
  if(result.command==='netsearch'&&result.best) return {action:'inspect',field:'best'};
  if(result.command==='desync'&&result.difference) return {action:'inspect',field:'difference'};
  if (result.category==='usage' && result.objectives) return {action:'inspect',field:'objectives'};
  if (result.category==='usage' && result.option)
    return {action:'run',argv:['capabilities',result.command]};
  if (result.category==='usage'||result.category==='unsupported')
    return {action:'run',argv:['capabilities']};
  if (result.code==='VERIFY_FAILED') {
    const trial=result.firstFailure;
    if(trial?.failedRecording) return {action:'run',argv:['diagnose',trial.failedRecording,'--offline']};
    if(trial?.difference) return {action:'inspect',field:'firstFailure.difference'};
    if(result.audit?.errors?.length || result.audit?.violations?.length) return {action:'inspect',field:'audit'};
  }
  if (result.code==='TEXTURE_BUDGET') return {action:'inspect',field:'overBytes'};
  if (result.code==='TARGET_MISMATCH') return {action:'inspect',field:'observed'};
  if (result.code==='PROJECT_EXISTS' && result.project) return {action:'choose-path',path:result.project};
  if (result.category==='conflict' && typeof error.path==='string' && error.syscall==='mkdir')
    return {action:'choose-path',path:error.path};
  if (result.code==='VIEW_FAILED' && result.programs) return {action:'inspect',field:'programs'};
  if (result.command==='visibility' && result.firstFailure) return {action:'run',argv:result.firstFailure.inspect};
  if (result.command==='visibility' && result.belowMinimum?.length) return {action:'inspect',field:'backends'};
  if (result.code==='VISUAL_REGRESSION' && result.comparison) return {action:'inspect',field:'comparison'};
  if (result.code==='VISUAL_REGRESSION' && result.issues?.length) {
    const argv=result.issues[0].probe??result.issues[0].visibility;
    return argv ? {action:'run',argv} : {action:'inspect',field:'issues'};
  }
  if (result.code==='INSUFFICIENT_STANCES') return {action:'inspect',field:'insufficient'};
  if (result.command==='stance' && result.first?.frame && result.run)
    return {action:'run',argv:['inspect',result.run,String(result.first.frame)]};
  if ((result.command==='explore' || (result.command==='test' && result.mode==='objective')) && result.dir) {
    if (result.code==='GENERATION_FAILED') {
      const issue=result.generation?.firstInvalid;
      if (issue) return {action:'run',argv:['diagnose',join(result.dir,'seed-'+issue.seed,issue.recording),'--offline']};
      return {action:'inspect',field:'generation'};
    }
    if (result.code==='BASELINE_STAGE_DELAYED') {
      const late=result.comparison.replays.timing.firstDelay;
      return {action:'run',argv:['inspect',late.recording,String(late.frame)]};
    }
    if (result.code==='BASELINE_ROUTE_LOST') {
      const loss=result.comparison.replays.firstLoss;
      const frame=loss.failure?.frame??loss.firstMissing?.frame??loss.comparison.frame??loss.frames;
      return {action:'run',argv:['inspect',loss.recording,String(frame)]};
    }
    if (result.review?.kind==='recovery' && result.review.replay)
      return {action:'run',argv:result.review.replay};
    if (result.code==='SEED_SEARCH_FAILED') {
      const point=result.firstFailure;
      if (point?.status==='missed' && point.recording && point.frame)
        return {action:'run',argv:['inspect',join(result.dir,'seed-'+point.seed,point.recording),String(point.frame)]};
      return {action:'inspect',field:'firstFailure'};
    }
    if (result.code.startsWith('RECOVERY_')) return {action:'inspect',field:'recovery'};
    const point=result.failure??result.partial??result.nearest;
    if (point?.recording && point.frame)
      return {action:'run',argv:['inspect',join(result.dir,point.recording),String(point.frame)]};
  }
  if (result.kind==='simulation' && result.dir) {
    const index=result.comparison?.diverged?.[0]??result.first?.index;
    if(index!==undefined) return {action:'run',argv:['replay',result.dir,'--case',String(index)]};
    if(result.firstPending) return {action:'inspect',field:'firstPending'};
  }
  if (result.command==='check' && result.first?.failure)
    return {action:'run',argv:['inspect',result.run,String(result.first.failure.frame),'--case',String(result.first.index)]};
  if (result.code==='PENDING_TEMPORAL')
    return {action:'inspect',field:result.firstPending?'firstPending':'pendingTemporal'};
  if (result.command==='check' && result.failure)
    return {action:'run',argv:['inspect',result.run,String(result.failure.frame)]};
  if (result.code==='ASSERTION_FAILED' && result.dir && result.failure && result.hashes?.['trace.jsonl'])
    return {action:'run',argv:['diagnose',result.dir,'--offline']};
  if (result.category==='missing' && result.path) return {action:'inspect',field:'path'};
  for (const field of ['first','repairs','warnings','diagnostics','violations','errors','failure','comparison','log']) {
    const value=result[field];
    if (Array.isArray(value)?value.length:value) return {action:'inspect',field};
  }
  return {action:'inspect',field:'message'};
}

export function failure(error,{command,dir,id}) {
  const code=String(error.code??'INVALID_PLAN');
  const result={dir,...error.details,version,command,id,ok:false,code,category:category(code),message:String(error.message)};
  if (typeof error.path==='string') result.path=error.path;
  if(code==='SIMULATION_ERROR') {
    const missing=result.message.match(/(?:asset|scene) '([^']+)' not found|res:\/\/([^\r\n]+?): not found/);
    if(missing) result.missingAsset=missing[1]??missing[2];
  }
  result.next=suggestion(result,error);
  return result;
}

// Input describes an argv builder, not a second execution path. A flag
// is either present (true) or absent. Keep numeric values as CLI strings.
export function commandSchemas(command,options,maxArgs,minArgs) {
  const properties=Object.fromEntries(Object.entries(options).map(([name,type])=>[
    name,type==='boolean'?{const:true}:{type:'string',pattern:
      name==='jobs'||name==='workers'?'^(?:[1-9]|[12][0-9]|3[0-2])$':'\\S'}
  ]));
  const named={type:'object',properties,additionalProperties:false};
  if(options.jobs && options.workers) named.not={required:['jobs','workers']};
  if(command==='test') {
    // A config may supply the selector before runtime validation.
    named.anyOf=[{required:['config']},{dependentRequired:{workers:['objective'],attempts:['objective']}}];
    named.if={required:['objective']};
    named.then={properties:{cases:false,'repair-input':false,'save-removals':false}};
  }
  const input={
    $schema:protocol.response.$schema,type:'object',additionalProperties:false,
    required:['command','args','options'],properties:{
      command:{const:command},args:{type:'array',items:string,minItems:minArgs,maxItems:maxArgs},
      options:named
    }
  };
  if(options.plan) input.not={properties:{args:{minItems:1},options:{required:['plan']}}};
  if(command==='verify'||command==='capabilities') {
    const mode=command==='verify'?'all':'schema';
    input.if={properties:{options:{required:[mode]}}};
    input[command==='verify'?'else':'then']={properties:{args:{minItems:1}}};
  }
  const response={...protocol.response,properties:{...protocol.response.properties,command:{const:command}}};
  return {version,input,response};
}
