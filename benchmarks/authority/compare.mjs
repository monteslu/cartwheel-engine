// From the checkout root, print sixteen independent JSON reports in order.
// Keep the rules, spatial filtering and command handling fixed at v0.244.0.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(tmpdir(),'cw-arena-compare-'));
try {
  const old=name=>execFileSync('git',['show','v0.244.0:tools/'+name+'.mjs']);
  const current=name=>readFileSync('tools/'+name+'.mjs');
  for(const name of ['arena-rules','matchmaker','world-authority','spatial-world'])
    writeFileSync(join(dir,name+'.mjs'),old(name));
  const a=old('bench-arena'),b=current('bench-arena');
  const x=old('cwrelay'),y=current('cwrelay');
  const variants={baseline:[a,x],client:[b,x],relay:[a,y],both:[b,y]};
  for(const order of ['baseline client relay both','client both baseline relay',
    'relay baseline both client','both relay client baseline']) {
    for(const configuration of order.split(' ')){
      const [client,relay]=variants[configuration];
      writeFileSync(join(dir,'bench-arena.mjs'),client);
      writeFileSync(join(dir,'cwrelay.mjs'),relay);
      const report=JSON.parse(execFileSync(process.execPath,['bench-arena.mjs','1024','24'],
        {cwd:dir,encoding:'utf8',timeout:200000}));
      assert(report.ok && report.checks===25165824);
      console.log(JSON.stringify({...report,configuration}));
    }
  }
} finally {
  rmSync(dir,{recursive:true,force:true});
}
