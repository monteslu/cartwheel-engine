// Exercise the real fixed updates and reject a fix that selects the first wall in storage order.
import {cpuEngines,gameplayPath,playRecording} from './agent-project.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {reference,routes,gradeCollision} from '../tools/lib/agent-collision.mjs';

const tmp=mkdtempSync(join(tmpdir(),'cw-collision-'));
try {
  for (const engine of cpuEngines) {
    const project=join(tmp,engine),cw=engine==='cartwheel';
    function run(action,label,ok) {
      const args=['tools/agent-collision.mjs',action,engine,project];
      if (label) args.push(join(tmp,engine+'-'+label));
      const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:600000});
      assert.equal(r.status,ok?0:1,r.stderr+r.stdout);
      if (label) return JSON.parse(r.stdout);
    }
    run('prepare',null,true);
    if (engine==='three'||engine==='bevy') assert.deepEqual(playRecording(project,engine),reference('starter'));
    const file=gameplayPath(project,engine);
    const original=readFileSync(file,'utf8');
    const swept=engine==='bevy'?original.replace('if (start..=start + 3).contains(&p.x) {',`if (p.speed>0 && p.x-p.speed<=start && p.x>=start) || (p.speed<0 && p.x-p.speed>=start+3 && p.x<=start+3) {
                    p.x=if p.speed>0 {start}else{start+3};`):engine==='three'?original.replace('if (x>=start && x<=start+width) {',`if (speed>0 ? x-speed<=start && x>=start : x-speed>=start+width && x<=start+width) {
          x=speed>0?start:start+width;`):cw?original.replace('if (x >= start && x <= start + width) {',`if (speed > 0 ? x-speed <= start && x >= start : x-speed >= start+width && x <= start+width) {
      x = speed > 0 ? start : start+width;`):
      original.replace('if x >= start and x <= start + width:',`if (speed > 0 and x-speed <= start and x >= start) or (speed < 0 and x-speed >= start+width and x <= start+width):
            x = start if speed > 0 else start+width`);
    writeFileSync(file,swept);
    const partial=run('grade','partial',false);
    assert.deepEqual(Object.keys(partial.mismatches),['reverse','reverse-repeat']);
    const fixed=engine==='bevy'?swept.replace('in [1, 2]', 'in if p.speed>0 {[1,2]}else{[2,1]}'):engine==='three'?swept.replace('of [1,2]', 'of (speed>0?[1,2]:[2,1])'):cw?swept.replace('int id = 1; id <= 2; id++','int id = speed>0?1:2; id>=1 && id<=2; id += speed>0?1:-1'):
      swept.replace('in [1, 2]:','in ([1, 2] if speed > 0 else [2, 1]):');
    writeFileSync(file,fixed);
    assert(run('grade','fixed',true).ok);
    console.log('ok  ',engine,'tunneling reproduced, reverse-order bug rejected, bidirectional sweep passed');
  }
  const traces={};
  for (const name of ['starter',...Object.keys(routes)]) for(const suffix of ['','-repeat'])
    traces[name+suffix]=reference(name);
  for (const [key,field] of [['starter',1],['forward',4],['graze-repeat',5],['reverse',6],['backGraze',9]]) {
    const altered=structuredClone(traces);
    altered[key][7][field]++;
    assert.equal(gradeCollision(altered).ok,false);
  }
} finally {rmSync(tmp,{recursive:true,force:true});}
