// Graphics host only. Independently exercise all enabled live replay paths.
import {cpuEngines as engines} from './agent-project.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {signProject} from '../tools/lib/agent-sign-project.mjs';
import {gradeRender} from '../tools/lib/agent-render.mjs';
import {readImage} from '../tools/lib/png.mjs';

const selected=process.argv.slice(2);
if (selected.some(name=>!engines.includes(name))) throw Error('Unknown or disabled engine');
mkdirSync('out/gate',{recursive:true});
const base=mkdtempSync('out/gate/sign-');
console.log(base);
const tmp=mkdtempSync(join(tmpdir(),'cw-sign-check-'));
try {
  for(const engine of selected.length?selected:engines) {
    const project=join(tmp,engine),dir=join(base,engine),out=join(dir,'render');
    mkdirSync(dir);
    signProject(project,engine,true);
    // The positive control changes only hall.json, so both builds are identical.
    const binary=engine==='bevy' && process.env.CW_SIGN_BEVY_BINARY;
    const args=binary?['--binaries',binary,binary]:[];
    const result=spawnSync(process.execPath,['tools/agent-sign.mjs','grade',engine,project,out,...args],
      {encoding:'utf8',timeout:600000});
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).frames,18);
    const sweep=JSON.parse(readFileSync(join(out,'sweep.json')));
    for(const view of ['near','far']) {
      const unchanged=path=>readImage(join(dir,path.replace(view+'-1-after',view+'-1-before')));
      await assert.rejects(gradeRender(sweep,unchanged),/Repaired sign differs/);
    }
    console.log('ok  ',engine,'matched live sign sweeps, rejected original frames at both distances');
  }
} finally {rmSync(tmp,{recursive:true,force:true});}
