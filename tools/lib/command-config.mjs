// Opt-in defaults for a group of commands. Resolve paths exactly like argv.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {check} from './playtest.mjs';

const reserved=new Set(['config','stdio']);
export const configSpec={version:1,option:'config',pathBase:'cwd',precedence:['commandLine','config','builtIn'],
  excluded:[...reserved]};

export function configSchema(options) {
  const commands={};
  for(const [command,settings] of Object.entries(options)) {
    if(!Object.hasOwn(settings,'config')) continue;
    const properties={};
    for(const [key,type] of Object.entries(settings)) {
      if(!reserved.has(key)) properties[key]=type==='string'?{type,pattern:'\\S'}:{type};
    }
    commands[command]={type:'object',additionalProperties:false,properties};
  }
  return {$schema:'https://json-schema.org/draft/2020-12/schema',type:'object',
    required:['version','commands'],additionalProperties:false,
    properties:{version:{const:1},commands:{type:'object',minProperties:1,
      additionalProperties:false,properties:commands}}};
}

export function applyConfig(values,command,options,positionals) {
  const path=resolve(values.config);
  delete values.config;
  const bytes=readFileSync(path);
  const object=v=>v!==null && typeof v==='object' && !Array.isArray(v);
  function requireConfig(ok,message) {
    check(ok,message,'INVALID_CONFIG',{path});
  }
  let data;
  try { data=JSON.parse(bytes); }
  catch { requireConfig(false,'Expected JSON in '+path); }
  requireConfig(object(data) && data.version===1 && object(data.commands) &&
    Object.keys(data).every(k=>k==='version'||k==='commands'),'Expected version 1 and commands');
  requireConfig(Object.hasOwn(data.commands,command),'No settings for '+command);
  // Validate all names and types, even for commands not run this time.
  for(const [name,settings] of Object.entries(data.commands)) {
    requireConfig(Object.hasOwn(options,name) && Object.hasOwn(options[name],'config') && object(settings),
      'Invalid command settings for '+name);
    for(const [key,value] of Object.entries(settings)) {
      requireConfig(!reserved.has(key) && Object.hasOwn(options[name],key) &&
        typeof value===options[name][key] && (typeof value!=='string'||value.trim()),
        'Invalid '+name+' setting '+key);
    }
  }
  const applied=[];
  const explicitParallelism=values.jobs!==undefined || values.workers!==undefined;
  for(const [key,value] of Object.entries(data.commands[command])) {
    if(explicitParallelism && (key==='jobs' || key==='workers')) continue;
    if(value===false || Object.hasOwn(values,key) || (key==='plan' && positionals.length)) continue;
    values[key]=value;
    applied.push(key);
  }
  return {path,sha256:createHash('sha256').update(bytes).digest('hex'),applied};
}
