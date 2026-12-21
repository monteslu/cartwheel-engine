// Test the study pipeline. The synthetic usage and failures are not results.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root=mkdtempSync(join(tmpdir(),'cw-fixtures-'));
const config=join(root,'protocol.json'),study=join(root,'study'),source=join(root,'bundle');
const write=(path,v)=>writeFileSync(path,JSON.stringify(v));
const read=path=>JSON.parse(readFileSync(path));
function run(error,...args) {
  const p=spawnSync(process.execPath,['tools/agent-benchmark.mjs',...args],{encoding:'utf8',timeout:30000,maxBuffer:8<<20});
  if(p.error) throw p.error;
  assert.equal(p.status,error?1:0,p.stderr);
  if(error) {
    assert.match(p.stderr,error);
    assert.equal(p.stdout,'');
  } else return JSON.parse(p.stdout);
}
try {
  const engines=['cartwheel','godot'].map(name=>({name,revision:'test'}));
  const settings={engines,model:'test',machine:'test',cache:'cold',grading:'test',tools:'test',
    limitMs:200,tokenLimit:100,toolLimit:5,frameBudgetMs:16,dungeonSeeds:[[1,2,3],[4,5,6],[7,8,9]]};
  write(config,settings);
  const tasks=['jump','race',...read('tests/agent-extended.json').map(t=>t.task)];
  for(const task of tasks) {
    const grading=join(source,'evaluator',task);
    mkdirSync(grading,{recursive:true});
    write(join(grading,'private.json'),{task});
    for(const {name} of engines) {
      const dir=join(source,'starters',name,task);
      const tool={collision:'collision',feature:'feature',render:'sign',web:'web',replay:'regression'}[task];
      if(tool) {
        const p=spawnSync(process.execPath,['tools/agent-'+tool+'.mjs','prepare',name,dir],{encoding:'utf8'});
        assert.equal(p.status,0,p.stderr);
      } else {
        mkdirSync(dir,{recursive:true});
        write(join(dir,'start.json'),{task,name});
        mkdirSync(join(dir,'empty'));
      }
    }
  }
  const jump=join(source,'starters/cartwheel/jump/start.json');
  const freeze=['freeze',study,config,source];
  rmSync(jump);
  run(/Missing fixture files/, ...freeze);
  assert(!existsSync(study));
  write(jump,{task:'jump',name:'cartwheel'});
  if(process.platform!=='win32') {
    symlinkSync(config,join(source,'link'));
    run(/special fixture/, ...freeze);
    rmSync(join(source,'link'));
    chmodSync(jump,0o755);
  }
  run(/outside the input tree/,'freeze',join(source,'study'),config,source);
  const preview=run(null,'estimate',config,source);
  write(config,{...settings,fixtures:'tree-v1:wrong'});
  run(/pinned fixture digest/,...freeze);
  assert(!existsSync(study));
  write(config,{...settings,fixtures:preview.bundle.fixtures});
  const {protocol,bundle}=run(null,...freeze);
  assert.deepEqual(preview.bundle,bundle);
  assert.equal(bundle.projects,24);
  assert.match(bundle.fixtures,/^tree-v1:[a-f0-9]{64}$/);
  const twin=join(root,'twin');
  assert.equal(run(null,'freeze',twin,config,source).protocol,protocol);
  rmSync(source,{recursive:true});
  const {attempts}=read(join(study,'schedule.json'));
  const stage=['stage',study,protocol];
  const first=join(root,'first');
  run(/digest changed/,'stage',study,'bad',first);
  run(/outside the input tree/,...stage,join(study,'work'));
  const {expected}=run(null,...stage,first);
  assert.deepEqual(expected,attempts[0].expected);
  assert.match(expected.starterHash,/^[a-f0-9]{64}$/);
  assert.deepEqual(readdirSync(first).sort(),['project','prompt.txt']);
  assert.deepEqual(readdirSync(join(first,'project')).sort(),['empty','start.json']);
  assert.equal(readFileSync(join(first,'prompt.txt'),'utf8'),attempts[0].prompt);
  assert.equal(read(join(first,'project/start.json')).name,expected.engine);
  write(join(first,'project/start.json'),{edited:true});
  const progress=()=>run(null,'progress',study,protocol);
  assert.equal(progress().next.staged,true);
  const second=join(root,'second');
  run(/existing attempt/,...stage,second);
  assert(!existsSync(second));
  const finish=({expected:e,checks},index)=>{
    const dir=join(study,e.id);
    write(join(dir,'usage.json'),{expected:e,session:'test-'+index,inputTokens:1,outputTokens:2,tools:1,elapsedMs:12,interventions:0});
    writeFileSync(join(dir,'failure.log'),'test failure');
    write(join(dir,'grade.json'),{checks:checks.map(()=>false),reason:'synthetic'});
  };
  finish(attempts[0],0);
  assert.equal(run(null,...stage,second).expected.engine,attempts[1].expected.engine);
  assert.equal(read(join(second,'project/start.json')).name,attempts[1].expected.engine);
  assert.notEqual(expected.starterHash,attempts[1].expected.starterHash);
  // Full mode also runs the actual stage command for every later attempt.
  for(const [i,a] of attempts.entries()) if(i) {
    const path=join(study,a.expected.id,'staged.json');
    if(i>=2 && process.argv.includes('--all')) {
      const destination=join(root,'session-'+i);
      assert.deepEqual(run(null,...stage,destination).expected,a.expected);
      if(i===2) {
        assert.deepEqual(read(join(destination,'project/start.json')),{name:a.expected.engine,task:'jump'});
      }
    } else if(i>2) write(path,a.expected);
    finish(a,i);
  }
  const receipt=join(study,attempts[2].expected.id,'staged.json');
  rmSync(receipt,{force:true});
  run(/Unstaged attempt/,'score',study,protocol);
  write(receipt,expected);
  run(/Invalid staging record/,'progress',study,protocol);
  write(receipt,attempts[2].expected);
  const report=run(null,'score',study,protocol);
  assert.deepEqual(report.bundle,bundle);
  assert.equal(report.attempts.length,72);
  assert(report.attempts.every(a=>!a.accepted && a.hashes['staged.json']));
  const published=join(root,'results.json');
  const verify=['verify',study,protocol,published];
  write(published,report);
  const receiptCheck=run(null,...verify);
  assert(receiptCheck.frozen && receiptCheck.verified && !receiptCheck.blindReview);
  assert.equal(receiptCheck.failed,72);
  run(/Protocol digest changed/,'verify',study,'changed',published);
  for(const [edit,problem] of [
    [r=>r.attempts.pop(),/length mismatch at \/attempts/],
    [r=>r.sides[0].score++,/value mismatch at \/sides\/0\/score/],
    [r=>delete r.comparisons,/field mismatch at \/comparisons/],
    [r=>r.byTask[0].sides[0].failures.pop(),/length mismatch at .*failures/],
    [r=>r.bundle.extra=true,/field mismatch at .*extra/]
  ]){
    const copy=structuredClone(report);
    edit(copy);
    write(published,copy);
    run(problem,...verify);
  }
  write(published,report);
  writeFileSync(join(study,attempts[0].expected.id,'failure.log'),'revised explanation');
  run(/value mismatch at \/attempts\/0\/hashes\/failure.log/,...verify);
  run(/All attempts are graded/,...stage,join(root,'extra'));
  write(join(study,'fixtures/evaluator/race/private.json'),{changed:true});
  run(/Fixture bundle changed/,'score',study,protocol);
  run(/Fixture bundle changed/,...verify);
  write(join(twin,'fixtures/starters/cartwheel/jump/start.json'),{changed:true});
  run(/Fixture bundle changed/,'progress',twin,protocol);
  run(/Fixture bundle changed/,'stage',twin,protocol,join(root,'drift'));
  console.log('ok   frozen 12-task bundle, clean workspaces, staging evidence and drift detection');
} finally {rmSync(root,{recursive:true,force:true});}
