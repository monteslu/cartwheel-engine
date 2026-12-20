// Inspect parsed plans only. Never start the compiler, game or a worker.
import {check,operators,predicates} from './playtest.mjs';

import {nativeAxisNames} from './input-script.mjs';

const maxWarnings=64;
const integer={type:'integer',minimum:0};
const positive={type:'integer',minimum:1};
const warningCodes=['INPUT_AFTER_END','COMMAND_AFTER_END','UNUSED_AXIS','RULE_AFTER_END'];
export const validation={
  usage:'[PLAN] [--cases FILE [--jobs N]] [--strict]',offline:true,version:1,maxWarnings,
  schema:{
    $schema:'https://json-schema.org/draft/2020-12/schema',type:'object',
    required:['app','jobs','totalFrames','cases','warningCount','warnings'],
    properties:{
      app:{type:'string'},jobs:positive,totalFrames:positive,
      cases:{type:'array',minItems:1,maxItems:256,items:{
        type:'object',required:['index','frames','seed','fields','assertions','inputs','activeInputs'],
        properties:{index:integer,frames:positive,seed:integer,fields:{type:'array',items:{type:'string'}},
          assertions:integer,inputs:integer,activeInputs:integer}
      }},
      warningCount:integer,warnings:{type:'array',maxItems:maxWarnings,items:{
        type:'object',required:['code','index','frame','path'],
        properties:{code:{enum:warningCodes},index:integer,frame:positive,path:{type:'string'}}
      }}
    }
  }
};

export function reviewPlans({plans,jobs},strict) {
  const warnings=[];
  let warningCount=0;
  const cases=plans.map((p,index)=>{
    const warn=(code,frame,path)=>{
      warningCount++;
      if (warnings.length<maxWarnings) warnings.push({code,index,frame,path});
    };
    let activeInputs=0;
    for (const [i,event] of p.input.entries()) {
      const {frame}=event;
      if (frame>p.frames) warn('INPUT_AFTER_END',frame,'/input/'+i+'/frame');
      else activeInputs++;
      for (const pad of ['','pad2','pad3','pad4']) {
        const axes=(pad?event[pad]:event)?.axes;
        for (const key of Object.keys(axes??{})) {
          if (nativeAxisNames(!!pad).includes(key)) continue;
          const escaped=key.replaceAll('~','~0').replaceAll('/','~1');
          warn('UNUSED_AXIS',frame,'/input/'+i+(pad?'/'+pad:'')+'/axes/'+escaped);
        }
      }
    }
    for (const [i,command] of (p.commands??'').split(';').entries()) {
      const frame=Number(/^@(\d+)/.exec(command)?.[1]);
      if (frame>p.frames) warn('COMMAND_AFTER_END',frame,'/commands/'+i);
    }
    for(const [i,rule] of (p.temporal??[]).entries())
      if(rule.from>p.frames) warn('RULE_AFTER_END',rule.from,'/temporal/'+i+'/from');
    return {index,frames:p.frames,seed:p.seed,fields:p.fields,assertions:p.assertions.length,
      inputs:p.input.length,activeInputs};
  });
  const summary={app:plans[0].app,jobs,totalFrames:cases.reduce((n,c)=>n+c.frames,0),cases,warningCount,warnings};
  check(!strict || !warnings.length,'Replay plan has unused controls or rules','PLAN_WARNINGS',summary);
  return summary;
}

export const searchValidation={
  version:1,offline:true,maxWarnings,usage:'PLAN --validate [--strict]',
  schema:{
    $schema:'https://json-schema.org/draft/2020-12/schema',type:'object',
    required:['app','jobs','seeds','actions','budget','depth','start','fields','requiredFrames','availableFrames','warnings','warningCount'],
    properties:{
      app:{type:'string'},objective:{type:'string'},jobs:positive,seeds:positive,actions:{anyOf:[positive,{type:'null'}]},budget:positive,depth:positive,start:positive,
      discovery:{type:'object',required:['seat','frames','live'],properties:{
        seat:{type:'integer',minimum:0,maximum:7},frames:positive,live:{const:true}
      }},
      fields:{type:'array',items:{type:'string'}},requiredFrames:positive,availableFrames:positive,
      warningCount:integer,warnings:{type:'array',maxItems:maxWarnings,items:{
        type:'object',required:['code','path'],properties:{
          code:{enum:['SHORT_SEARCH','CONFLICTING_GOAL','SHORT_RULE_WINDOW']},path:{type:'string'},field:{type:'string'},shortfall:positive
        }
      }}
    }
  }
};

// An ordered stage can advance at most once per frame, starting at start.
// A search can descend another level only after trying every sibling.
// Give recovery the full extra depth even if it may never fire.
export function reviewSearchPlan(plan,fields,jobs,strict) {
  const {app,actions,discover,budget=24,depth=5,start=1,goal,seeds,recovery}=plan;
  // One live choice permits the deepest route. The actual count is
  // unavailable until the simulation runs, so report only an upper bound.
  const choices=discover?[discover]:actions;
  const count=choices.length, longest=Math.max(...choices.map(a=>a.frames));
  const full=Math.min(depth,Math.floor(budget/count));
  const tail=full===depth?0:budget%count;
  const availableFrames=(full+(recovery?.depth??0))*longest+
    choices.slice(0,tail).reduce((n,a)=>Math.max(n,a.frames),0);
  const stages=goal.sequence??[{all:[goal]}];
  const requiredFrames=stages.reduce((n,s)=>n+(s.frames??1),0);
  const warnings=[];
  let warningCount=0;
  function warn(issue) {
    warningCount++;
    if (warnings.length<maxWarnings) warnings.push(issue);
  }
  if (requiredFrames>availableFrames)
    warn({code:'SHORT_SEARCH',path:'/goal/sequence',shortfall:requiredFrames-availableFrames});
  // The declared depth can exceed what the attempt budget can execute.
  // Only warn about fixed deadlines. A response may match immediately.
  const last=start+availableFrames-1;
  for(const [i,r] of (plan.temporal??[]).entries()) {
    const key=r.op==='sequence'?'by':'from';
    if(r[key]>last) warn({code:'SHORT_RULE_WINDOW',path:'/temporal/'+i+'/'+key,shortfall:r[key]-last});
  }
  for (const [i,stage] of stages.entries()) {
    const groups=new Map();
    for (const c of stage.all) {
      if(c.equalsField) continue; // The target is only known at runtime.
      const range=groups.get(c.field)??{low:-Infinity,high:Infinity,conditions:[]};
      range.low=Math.max(range.low,c.atLeast??c.equals??-Infinity);
      range.high=Math.min(range.high,c.atMost??c.equals??Infinity);
      range.conditions.push(c);
      groups.set(c.field,range);
    }
    for (const [field,{low,high,conditions}] of groups) {
      // Replay equality distinguishes signed zeros. Bounds allow either.
      const candidates=low===0?[0,-0]:[low];
      const matches=value=>conditions.every(c=>{
        const op=predicates.find(k=>Object.hasOwn(c,k));
        return operators[op](value,c[op]);
      });
      if (low>high || (low===high && !candidates.some(matches)))
        warn({code:'CONFLICTING_GOAL',path:'/goal/sequence/'+i+'/all',field});
    }
  }
  const maxJobs=seeds?.length??(discover?budget:Math.min(count,budget));
  const result={app,fields,actions:discover?null:count,
    ...(discover?{discovery:{seat:discover.seat??0,frames:Math.max(1,start-1),live:true}}:{}),
    seeds:seeds?.length??1,jobs:Math.min(jobs??1,maxJobs),
    budget,depth,start,requiredFrames,availableFrames,warningCount,warnings};
  check(!strict || !warnings.length,'Search goal conflicts with the plan','PLAN_WARNINGS',result);
  return result;
}
