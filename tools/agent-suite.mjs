// Evaluator-side scheduling and receipt collection. No submitted code runs here.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditReport, evidenceFile, inside, observationNames } from './lib/agent-evidence.mjs';

const tasks=JSON.parse(readFileSync(new URL('../tests/agent-tasks.json',import.meta.url)));
const hash=text=>createHash('sha256').update(text).digest('hex');
const read=file=>JSON.parse(readFileSync(file));
const write=(file,value)=>writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
function schedule(config) {
  const keys=['cartwheel','godot','model','machine','toolAccess','cachePolicy','grading'];
  if (!config || Object.keys(config).length!==keys.length ||
      keys.some(k=>typeof config[k]!=='string' || !config[k].trim()))
    throw Error('Expected nonempty strings for '+keys.join(', '));
  const protocol=hash(JSON.stringify(keys.map(k=>[k,config[k]])));
  const attempts=[];
  for (const {task,prompt,checks} of tasks) for (const trial of ['1','2','3']) {
    const order=attempts.length%4 ? ['godot','cartwheel'] : ['cartwheel','godot'];
    for (const engine of order) {
      const evidence=[String(attempts.length+1).padStart(2,'0'),task,trial,engine].join('-');
      const expected={engine,revision:config[engine],model:config.model,machine:config.machine,
        protocol,task,trial,limitMs:1800000,promptHash:hash(prompt)};
      attempts.push({evidence,expected,checks,prompt});
    }
  }
  return {version:1,config,protocol,attempts};
}

async function main() {
  const [action,path,config,...extra]=process.argv.slice(2);
  if (!['init','status','collect','audit'].includes(action) || !path || extra.length || (action==='init')!==!!config)
    throw Error('Usage: node tools/agent-suite.mjs init NEW_DIR CONFIG.json | status DIR | collect DIR | audit GRADER_DIR');
  if (action==='audit') {
    const dir=realpathSync(path);
    return auditReport(dir,(await evidenceFile(dir,'report.json')).value);
  }
  if (action==='init') {
    const plan=schedule(read(config));
    mkdirSync(path);
    write(join(path,'schedule.json'),plan);
    for (const {evidence,prompt} of plan.attempts) {
      mkdirSync(join(path,evidence));
      writeFileSync(join(path,evidence,'prompt.txt'),prompt,{flag:'wx'});
    }
  }
  const root=realpathSync(path);
  const plan=read(inside(root,'schedule.json'));
  if (!isDeepStrictEqual(plan,schedule(plan.config))) throw Error('Schedule differs from the protocol or current suite');
  const pending=[],rows=[];
  for (const {evidence,expected,checks} of plan.attempts) {
    const dir=inside(root,evidence);
    if (hash(readFileSync(inside(dir,'prompt.txt')))!==expected.promptHash) throw Error('Changed prompt in '+dir);
    const has=name=>existsSync(join(dir,name));
    const failed=has('failure.log');
    if (failed && has('report.json')) throw Error('Ambiguous grading outcome in '+dir);
    const names=['usage.json','checks.json',...(failed?['failure.log']:['report.json','build'])];
    if (has('report.json') && ['jump','race'].includes(expected.task))
      names.push(...observationNames((await evidenceFile(dir,'report.json')).value));
    const decision=has('checks.json')?await evidenceFile(dir,'checks.json'):null;
    const grade=decision?.value;
    if (has('checks.json') && (!Array.isArray(grade) || grade.length!==checks.length || grade.some(v=>typeof v!=='boolean')))
      throw Error('Expected one boolean per rubric check in '+dir);
    const accepted=!!grade && grade.every(Boolean);
    if (failed && accepted) throw Error('Cannot accept an ungraded attempt in '+dir);
    if (accepted && expected.task==='repair') names.push('starter.json');
    const missing=names.filter(name=>!has(name));
    if (missing.length) { pending.push({evidence,missing}); continue; }
    if (action!=='collect') continue;
    const sha256={'checks.json':decision.digest};
    const usage=await evidenceFile(dir,'usage.json');
    sha256['usage.json']=usage.digest;
    for (const [key,value] of Object.entries(expected))
      if (usage.value[key]!==value) throw Error('Unexpected '+key+' in '+dir);
    const row={...expected,evidence,checks:grade,accepted,sha256};
    for (const key of ['elapsedMs','inputTokens','cachedInputTokens','outputTokens','tools','interventions','costUSD'])
      row[key]=usage.value[key];
    for (const name of names.slice(2))
      sha256[name]=(await evidenceFile(dir,name,name.endsWith('.json'))).digest;
    rows.push(row);
  }
  const file=join(root,'receipts.jsonl');
  if (action!=='collect') return {protocol:plan.protocol,total:plan.attempts.length,pending,sealed:existsSync(file)};
  if (pending.length) throw Error('Missing files for '+pending.length+' attempts, starting with '+pending[0].evidence);
  const tmp=join(root,'.receipts-'+randomUUID());
  writeFileSync(tmp,rows.map(row=>JSON.stringify(row)).join('\n')+'\n',{flag:'wx'});
  try {
    const summary=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('agent-score.mjs',import.meta.url)),
      tmp,'--paired','--suite','--verify-evidence'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
    linkSync(tmp,file);
    return {file,...summary.evidence,protocol:plan.protocol};
  } finally { unlinkSync(tmp); }
}

try { console.log(JSON.stringify(await main())); }
catch (error) { console.error(error.message); process.exitCode=1; }
