// Run with a desktop SDK and a matching cart SDK with toolchains installed.
// The release host matrix covers all five desktop architectures.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join,basename} from 'node:path';

const [desktop,cart,mode]=process.argv.slice(2);
const root=mkdtempSync(join(tmpdir(),'cw-sdk-starters-'));
const cli=resolve(desktop,'tools/cw.mjs');
const read=file=>JSON.parse(readFileSync(file,'utf8'));
function call(cwd,...args) {
  const r=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:600000,
    env:{...process.env,CW_SDK_CART_WGPU:resolve(cart)}});
  assert.equal(r.status,0,r.error?.message||r.stderr+r.stdout);
  const report=JSON.parse(r.stdout);
  assert.ok(report.ok);
  return report;
}
try {
  const {templates,sdk}=call(root,'capabilities','new');
  assert.deepEqual(templates,['empty_2d','empty_3d','platformer_2d','platformer_3d']);
  for(const template of templates) {
    const {project,app}=call(root,'new','game-'+template,'--template',template);
    assert.equal(app,'game_'+template);
    if(template==='empty_2d') {
      const wrong=join(root,'wrong');
      const folder=join(wrong,'lib/cmake/cartwheel');
      mkdirSync(folder,{recursive:true});
      writeFileSync(join(folder,'cartwheelConfig.cmake'),'');
      writeFileSync(join(wrong,'manifest.json'),JSON.stringify({...sdk,target:'cart-wgpu',version:'0.0.0'}));
      const bad=spawnSync(process.execPath,[cli,'package','--validate','--preset','cart'],{
        cwd:project,encoding:'utf8',env:{...process.env,CW_SDK_CART_WGPU:wrong}});
      assert.equal(bad.status,1);
      assert.match(JSON.parse(bad.stdout).results[0].error,/same release/);
    }
    const build=join(project,'.cwbuild','sdk-'+sdk.target);
    const settings=join(project,'project.cwproj');
    const original=readFileSync(settings,'utf8');
    const first=call(project,'test');
    assert.equal(call(project,'capabilities').configured,true);
    assert.equal(first.last.tick,template==='platformer_3d'?300:120);
    assert.equal(first.last.state[template.startsWith('empty')?'game.presses':'player.jumps'],1);
    const info=read(join(build,'apps',app+'.json'));
    if(template.endsWith('3d')) assert.deepEqual(info.programs.map(p=>basename(p)),[template+'.txt']);
    const repeat=call(project,'test');
    assert.match(readFileSync(repeat.compilation.log,'utf8'),/reuse configuration/);
    assert.equal(first.hashes['trace.jsonl'],repeat.hashes['trace.jsonl']);
    assert.equal(readFileSync(settings,'utf8'),original);
    if(template!=='platformer_3d') continue;
    // A cart-only project can check every preset without native cross tools.
    writeFileSync(settings,original.replace(/^export\.native\..*$/gm,''));
    const suite=call(project,'verify','--all');
    const packed=join(build,"packs",app,"assets/project.cwproj");
    assert.equal(readFileSync(packed,"utf8"),readFileSync(settings,"utf8"));
    assert.equal(suite.trials[0].match,true);
    assert.deepEqual(suite.exports.results.map(r=>r.platform),['wasc']);
    if(mode==='--package') {
      const pkg=call(project,'package','--all','--version','1.2.3');
      assert.deepEqual(call(project,'verify',pkg.dir).presets,['cart']);
      const release=call(project,'publish',pkg.dir,'--repo','example/game','--tag','v1.2.3','--dry-run');
      assert.equal(release.files[0].name,app+'-1.2.3.wasc');
    }
  }
  console.log('SDK project checks passed on',sdk.target);
} finally {
  rmSync(root,{recursive:true,force:true});
}
