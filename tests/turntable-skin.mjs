// Verify the same game character before and after dropping unused palette slots.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const dir=mkdtempSync(join(tmpdir(),'cw-skin-'));
try{
  const model='models/tidecaller.glb',roots=join(dir,'roots.txt');
  for(const path of [model,model+'.cwimport','anim/ual.glb'])
    cpSync(join('samples/anim_robe/project',path),join(dir,path));
  for(const gpu of ['gl','webgpu']){
    const render=base=>{
      writeFileSync(roots,'set mesh.compact_skin '+!!base+'\n'+model+'\n');
      return JSON.parse(execFileSync(process.execPath,['tools/cw.mjs','assets',roots,'--turntable',model,
        '--gpu',gpu,'--out',join(dir,gpu+(base?'-packed':'-base')),...(base?['--against',base.dir]:[])],
        {encoding:'utf8',timeout:180000}));
    };
    const base=render(),packed=render(base);
    assert.equal(base.totals.unusedSkinJoints,13);
    assert.equal(packed.totals.unusedSkinJoints,0);
    assert.equal(packed.comparison.views,12);
    assert.equal(packed.comparison.changedPixels,0);
    assert(packed.turntable.views.every(v=>v.visible>0));
    console.log(gpu,'13 unweighted slots removed, 12 matching views');
  }
}finally{rmSync(dir,{recursive:true,force:true});}
