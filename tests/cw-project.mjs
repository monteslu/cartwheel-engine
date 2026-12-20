// CPU-only. --full builds standalone template projects and cross exports.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { tarGz, zipDir } from '../tools/cwexport/util.mjs';
import { parsePlan } from '../tools/lib/playtest.mjs';

const dir=mkdtempSync(join(tmpdir(),'cw-project-'));
const cli=resolve('tools/cw.mjs');
function run(ok,...args) {
  const r=spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:'utf8',timeout:600000});
  assert.equal(r.status,ok?0:1,r.stderr+r.stdout);
  const result=JSON.parse(r.stdout);
  assert.equal(result.ok,ok);
  return result;
}
function save(file,data) {writeFileSync(file,JSON.stringify(data));}
try {
  if(process.platform==='linux') {
    const source=join(dir,"a game's files");
    mkdirSync(source);
    writeFileSync(join(source,'entry.txt'),'package test');
    const old=process.env.TZ;
    try {
      for(const [archive,ext] of [[zipDir,'zip'],[tarGz,'tar.gz']]) {
        process.env.TZ='UTC';
        const first=await archive(source,'game',join(dir,'utc.'+ext));
        process.env.TZ='America/Phoenix';
        const second=await archive(source,'game',join(dir,"game's local."+ext));
        assert.deepEqual(readFileSync(first),readFileSync(second));
        const contents=ext==='zip' ? spawnSync('unzip',['-p',second,'game/entry.txt']) :
          spawnSync('tar',['-xOzf',second,'game/entry.txt']);
        assert.equal(contents.status,0,contents.stderr.toString());
        assert.equal(contents.stdout.toString(),'package test');
      }
    } finally {
      if(old===undefined) delete process.env.TZ;
      else process.env.TZ=old;
    }
  }
  const {templates}=run(true,'capabilities');
  assert.equal(templates.length,4);
  for (const template of templates) {
    const path='game-'+template;
    const created=run(true,'new',path,'--template',template);
    const settings=join(created.project,'project.cwproj'),before=readFileSync(settings,'utf8');
    const plan=JSON.parse(readFileSync(created.plan));
    assert.equal(parsePlan({...plan},created.project).project,created.project);
    assert(before.includes('app = '+created.app+'\n'));
    assert.equal(created.exploration,join(created.project,'explore.json'));
    const searchPlan=JSON.parse(readFileSync(created.exploration));
    assert.equal(searchPlan.app,created.app);
    assert.equal(searchPlan.project,'.');
    assert.deepEqual(Object.keys(searchPlan.objectives),created.objectives);
    assert.deepEqual(created.explore,['explore',created.exploration,'--objective',created.objectives.at(-1),'--diagnose','--minimize']);
    for(const objective of created.objectives) {
      const checked=run(true,'explore',created.exploration,'--objective',objective,'--validate','--strict');
      assert.equal(checked.warningCount,0);
      assert.equal(checked.objective,objective);
    }
    if(process.argv.includes('--full') || process.argv.includes('--search')) {
      const found=run(true,...created.explore,'--out',path+'-route');
      const {state,complete}=found.success;
      assert.equal(complete,true);
      if(template.startsWith('platformer_')) {
        assert.equal(state['player.on_floor'],1);
        assert.equal(state['player.respawns'],0);
        assert.equal(state['player.jumps'],1);
        assert.ok(state[template==='platformer_2d'?'coins':'gems']>=1);
      } else assert.equal(state['game.presses'],2);
      assert.equal(run(true,'replay',found.dir+'/replay').comparison.match,true);
    }
    assert.equal(run(false,'new',path).code,'PROJECT_EXISTS');
    assert.equal(run(false,'package',path,'--preset','missing','--out',path+'-invalid').code,'INVALID_PRESET');
    if (process.argv.includes('--full')) {
      const suite=join(created.project,'tests/playtests');
      mkdirSync(suite,{recursive:true});
      const extra={...plan,project:'../..',frames:4,input:[],assertions:[{field:'game.ticks',frame:4,equals:4}]};
      save(join(suite,'short.json'),extra);
      if (template==='empty_2d') {
        const goal={field:'game.ticks',atLeast:4};
        save(join(created.project,'search.json'),{app:created.app,project:'.',goal,actions:[{frames:5}]});
        const search=run(true,'explore',path+'/search.json');
        assert.equal(search.success.frame,4);
        assert.match(readFileSync(search.compilation.log,'utf8'),/native: configure /);
        if (process.platform==='linux')
          assert.deepEqual(run(true,'explore',path+'/search.json','--timeline').success,search.success);
        // Introduce a real gameplay bug, search for it, restore the game,
        // then rebuild against the exact same saved regression plan.
        const main=join(created.project,'src/main.c');
        const healthy=readFileSync(main,'utf8');
        writeFileSync(main,healthy.replace('G.ticks++;','G.ticks += 2;'));
        save(join(created.project,'broken.json'),{app:created.app,project:'.',goal,
          limits:[{field:'game.ticks',maxGain:1}],actions:[{frames:5}]});
        const broken=run(false,'explore',path+'/broken.json','--out',path+'-bug');
        assert.equal(broken.code,'LIMIT_VIOLATION');
        const recording=join(dir,path+'-bug',broken.failure.recording);
        assert.equal(run(true,'diagnose',recording).failure.before,2);
        const regression=join(recording,'plan.json');
        assert.equal(run(false,'test',regression).failure.actual,4);
        writeFileSync(main,healthy);
        assert.equal(run(true,'test',regression).last.state['game.ticks'],2);
        const portable=JSON.parse(readFileSync(join(recording,'suite-plan.json')));
        assert.equal(portable.project,'../..');
        assert(!('build' in portable || 'exe' in portable));
        save(join(suite,'ticks.json'),portable);
        const variant={plan:{version:1,project:'.',app:created.app,frames:5},win:goal};
        save(join(created.project,'study.json'),{version:1,seeds:[1,2],
          variants:['A','B'].map(name=>({name,...variant}))});
        const exe=parsePlan({...plan},created.project).exe;
        rmSync(exe);
        const result=run(true,'balance',path+'/study.json','--jobs','2');
        assert.equal(result.builds.length,1);
        assert.equal(result.count,4);
        assert(result.variants.every(v=>v.wins===2));
        run(true,'test',result.variants[0].replay);
      }
      const verified=run(true,'verify',path,'--all','--out',path+'-verified');
      assert.equal(verified.firstFailure,undefined);
      assert.equal(verified.trials.length,template==='empty_2d'?3:2);
      if(template==='empty_2d') {
        const sourceFile=join(created.project,'sources.json');
        const doc=JSON.parse(readFileSync(join(dir,path+'-verified/assets/provenance.template.json')));
        for(const row of doc.files) row.sources=[{source:'starter',license:'MIT'}];
        save(sourceFile,doc);
        assert(run(true,'verify',path,'--all','--provenance',sourceFile).audit.provenance.checked);
        doc.files.pop();
        save(sourceFile,doc);
        const bad=run(false,'verify',path,'--all','--provenance',sourceFile);
        assert.equal(bad.code,'VERIFY_FAILED');
        assert.equal(bad.audit.errors[0].code,'PROVENANCE_MISSING');
        assert.deepEqual(bad.next,{action:'inspect',field:'audit'});
      }
      if (process.platform==='linux') {
        const moduleRun=run(true,'dev',created.plan,'--out',path+'-module');
        assert.equal(moduleRun.mode,'module');
        assert(run(true,'verify',moduleRun.dir,'--out',path+'-checked').comparison.match);
      }
      assert(verified.trials.every(t=>t.match));
      assert.equal(readFileSync(settings,'utf8'),before);
      if (template==='empty_2d') {
        const warm=run(true,'test',created.plan);
        assert.match(readFileSync(warm.compilation.log,'utf8'),/reuse configuration/);
        appendFileSync(settings,'# project changed\n');
        const changed=run(true,'test',created.plan);
        assert.match(readFileSync(changed.compilation.log,'utf8'),/native: configure /);
        const added=join(created.project,'src','added.c');
        writeFileSync(added,'#error new_source_detected\n');
        const failed=run(false,'test',created.plan);
        assert.equal(failed.code,'BUILD_FAILED');
        assert.match(readFileSync(failed.log,'utf8'),/new_source_detected/);
        rmSync(added);
        extra.assertions[0].equals=3;
        save(join(suite,'short.json'),extra);
        const bad=run(false,'verify',path,'--all','--out',path+'-failed');
        assert.equal(bad.trials[1].failure.actual,4);
        assert.deepEqual(bad.firstFailure,bad.trials[1]);
        assert.equal(bad.firstFailure.failedRecording,bad.firstFailure.recording);
        assert.deepEqual(bad.next,{action:'run',argv:['diagnose',bad.firstFailure.recording,'--offline']});
        assert.deepEqual(run(true,...bad.next.argv).failure,bad.firstFailure.failure);
        assert.deepEqual(run(true,'diagnose',bad.firstFailure.repeat,'--offline').failure,bad.firstFailure.failure);
        // Simulate a game accidentally persisting a counter between processes.
        // The first trial succeeds and only its repeat sees the extra tick.
        const main=join(created.project,'src/main.c'),healthy=readFileSync(main,'utf8');
        const marker=join(created.project,'leaked-counter');
        const leak=`FILE *previous=fopen(${JSON.stringify(marker)}, "rb");
  if (previous) { fclose(previous); G.ticks++; }
  else { FILE *next=fopen(${JSON.stringify(marker)}, "wb"); if (next) fclose(next); }
  cw_project_load_input();`;
        writeFileSync(main,'#include <stdio.h>\n'+healthy.replace('cw_project_load_input();',leak));
        const drift=run(false,'verify',path,'--all');
        assert.equal(drift.firstFailure.plan,'cw.json');
        assert.equal(drift.firstFailure.failedRecording,drift.firstFailure.repeat);
        assert.deepEqual(drift.firstFailure.difference.fields['game.ticks'],[1,2]);
        assert.equal(run(true,...drift.next.argv).failure.actual,121);
        rmSync(marker);
        save(created.plan,{...plan,fields:['game.ticks'],assertions:[]});
        const mismatch=run(false,'verify',path,'--all');
        assert.equal(mismatch.firstFailure.difference.frame,1);
        assert.deepEqual(mismatch.next,{action:'inspect',field:'firstFailure.difference'});
        writeFileSync(main,healthy);
        save(created.plan,plan);
      }
      if (template==='platformer_3d') {
        appendFileSync(settings,'export.web.platform = web\n');
        const out=path+'-export';
        const packaged=run(true,'package',path,'--all','--version','1.2.3','--out',out);
        assert.equal(packaged.results.length,3);
        assert.equal(run(true,'verify',out).verified,packaged.files);
        assert.equal(run(true,'publish',out,'--repo','example/game','--tag','v1.2.3','--dry-run').files.length,4);
        // Rebuild in a different location without reusing the project's build tree.
        const other=path+'-rebuilt';
        cpSync(created.project,join(dir,other),{recursive:true,
          filter:f=>!/[\\/](\.cwbuild|\.cwcache|exports)$/.test(f)});
        run(true,'package',other,'--all','--version','1.2.3','--out',other+'-export');
        assert(run(true,'verify',other+'-export','--against',out).comparison.match);
      }
    }
  }
  assert.equal(run(false,'new','other','--template','unknown').code,'USAGE');
  assert.equal(run(false,'new','other','--app','bad/app').code,'USAGE');
  const name='packages/cart/demo-1.0.0.wasc',target=join(dir,name);
  mkdirSync(join(dir,'packages/cart'),{recursive:true});
  writeFileSync(target,'fixture');
  const entry={name,bytes:7,executable:false,sha256:createHash('sha256').update('fixture').digest('hex')};
  save(join(dir,'packages.json'),{version:1,app:'demo',results:[{preset:'cart',ok:true,version:'1.0.0',files:[name]}],entries:[entry]});
  assert.equal(run(true,'verify','.').verified,1);
  const baseline=join(dir,'baseline');
  mkdirSync(join(baseline,'packages/cart'),{recursive:true});
  writeFileSync(join(baseline,name),'fixture');
  const receipt=JSON.parse(readFileSync(join(dir,'packages.json')));
  const receiptPath=join(baseline,'packages.json');
  save(receiptPath,receipt);
  const compare=(ok)=>run(ok,'verify','.','--against',baseline);
  assert(compare(true).comparison.match);
  assert.equal(run(false,'verify','.','--against','.').code,'PACKAGE_MISMATCH');
  receipt.results[0].version='2.0.0';
  save(receiptPath,receipt);
  assert.equal(compare(false).code,'PACKAGE_MISMATCH');
  receipt.results[0].version='1.0.0';
  save(receiptPath,receipt);
  writeFileSync(join(baseline,name),'changed');
  assert.equal(compare(false).code,'ARTIFACT_CHANGED');
  receipt.entries[0].sha256=createHash('sha256').update('changed').digest('hex');
  save(receiptPath,receipt);
  const different=compare(false);
  assert.equal(different.code,'PACKAGE_DIFFERENCE');
  assert.deepEqual(different.comparison.differences,[{name,before:receipt.entries[0],after:entry}]);
  const dry=['publish','.','--repo','example/demo','--dry-run','--tag'];
  assert.equal(run(false,...dry,'v1.0.0','--against',baseline).code,'PACKAGE_DIFFERENCE');
  writeFileSync(join(baseline,name),'fixture');
  receipt.entries[0]=entry;
  save(receiptPath,receipt);
  assert(run(true,...dry,'v1.0.0','--against',baseline).comparison.match);
  assert.equal(run(true,...dry,'v1.0.0').files[0].sha256,entry.sha256);
  assert.equal(run(false,...dry,'v1.0.1').code,'VERSION_MISMATCH');
  appendFileSync(target,'changed');
  assert.equal(run(false,...dry,'v1.0.0').code,'ARTIFACT_CHANGED');
  rmSync(target);
  assert.equal(run(false,'verify','.').code,'ARTIFACT_CHANGED');
  console.log('ok   project templates, package receipts, dry-run release checks and tamper controls');
} finally { rmSync(dir,{recursive:true,force:true}); }
