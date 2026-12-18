// Inspect parsed plans only. Never start the compiler, game or a worker.
import {check} from './playtest.mjs';

import {nativeAxisNames} from './input-script.mjs';

const maxWarnings=64;
const integer={type:'integer',minimum:0};
const positive={type:'integer',minimum:1};
const warningCodes=['INPUT_AFTER_END','COMMAND_AFTER_END','UNUSED_AXIS'];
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
    return {index,frames:p.frames,seed:p.seed,fields:p.fields,assertions:p.assertions.length,
      inputs:p.input.length,activeInputs};
  });
  const summary={app:plans[0].app,jobs,totalFrames:cases.reduce((n,c)=>n+c.frames,0),cases,warningCount,warnings};
  check(!strict || !warnings.length,'Replay plan has unused controls','PLAN_WARNINGS',summary);
  return summary;
}
