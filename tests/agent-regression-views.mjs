// Run on a graphics worker. Check the same recorded inputs, scoreboard
// and player placement at native resolution in the two supplied starters.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {readImage} from '../tools/lib/png.mjs';
import {reference} from '../tools/lib/agent-regression.mjs';
const dir=mkdtempSync(join(tmpdir(),'cw-regression-view-'));
const out=resolve(process.argv[2]);
mkdirSync(out,{recursive:true});
const node=(...args)=>execFileSync(process.execPath,args,{timeout:360000});
const oracle=reference('recording',true);
try {
  for(const engine of ['cartwheel','godot']) {
    const project=join(dir,engine);
    node('tools/agent-regression.mjs','prepare',engine,project);
    const source=join(project,'recording.json');
    const original=JSON.parse(readFileSync(source));
    if(engine==='cartwheel') node('tools/cw.mjs','test',source,'--out',join(dir,'native'));
    for(const frame of [30,310,620]) {
      const path=join(out,engine+'-'+frame+'.png');
      const file=join(project,'capture.json');
      writeFileSync(file,JSON.stringify({...original,frames:frame,input:original.input.filter(e=>e.frame<=frame)}));
      if(engine==='cartwheel') {
        node('tools/run-cart.mjs','--host','native','--app','relay_pickups','--exe',
          join(project,'.cwbuild/native/project/relay_pickups'),'--frames',String(frame),
          '--input',join(dir,'native/input.json'),'--shot',path);
      } else {
        const output=execFileSync(process.env.GODOT_BIN||'godot',['--fixed-fps','60','--path',project,
          '--script',join(project,'replay.gd'),'--',file],{timeout:90000,encoding:'utf8',
          env:{...process.env,RACE_SCREENSHOT:path}});
        const rows=output.split('\n').filter(s=>s.startsWith('TRACE ')).map(s=>JSON.parse(s.slice(6)));
        assert.deepEqual(rows,oracle.slice(0,frame));
      }
      const {w,h,rgba}=readImage(path);
      assert.deepEqual([w,h],[1920,1080]);
      const x=oracle[frame-1][1]*3;
      for(let col=0;col<w;col++) {
        const i=4*(540*w+col);
        const player=rgba[i+1]>rgba[i]+50 && rgba[i+2]>rgba[i]+50;
        assert.equal(player,col>=x-48 && col<x+48,JSON.stringify({engine,frame,x,col}));
      }
      console.log(engine,frame,w,h,x);
    }
  }
} finally {rmSync(dir,{recursive:true,force:true});}
