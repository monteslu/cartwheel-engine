// Optional arguments are saved render/ folders from tools/agent-sign.mjs.
// A calibration clip is not a scored benchmark attempt.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {motionRegions} from '../tools/lib/agent-motion.mjs';

const rule={name:'left',box:[0,0,1,1],minDelta:16,minPixels:1,minTransitions:2,maxHold:2};
const regions=motionRegions([rule,{...rule,name:'right',box:[1919,1079,1,1]},
  {...rule,name:'strict',minTransitions:4,maxHold:3}],148);
for(const [a,b] of [[0,0],[16,16],[32,32],[32,32],[32,48]]) {
  const rgba=Buffer.alloc(1920*1080*4,255);
  rgba[2]=a;
  rgba[rgba.length-3]=b;
  regions.add(rgba);
}
const [left,right,strict]=regions.report();
assert.deepEqual(left,{name:'left',changes:[1,1,0,0],transitions:2,longestHold:3,holdStart:150,passed:false});
assert.deepEqual(right,{name:'right',changes:[1,1,0,1],transitions:3,longestHold:2,holdStart:150,passed:true});
assert.equal(strict.passed,false);
console.log('ok   independent motion regions, inclusive RGB thresholds and hold boundaries');
// A one-frame pulse with small endpoint drift, followed by real movement.
const pulses=motionRegions([rule,{...rule,maxReturnPixels:0},{...rule,maxReturnPixels:1}],148);
for(const v of [0,31,15,31,47]) pulses.add(Buffer.from([v,0,0,255]));
const [legacy,zero,one]=pulses.report();
assert.equal(legacy.passed,true);
assert.equal('returns' in legacy,false);
assert.deepEqual(zero.returns,[1,1,0]);
assert.equal(zero.passed,false);
assert.equal(one.passed,true);
console.log('ok   alternating pixels, inclusive return limit and legacy rules');
for(const source of process.argv.slice(2)) {
  const dir=mkdtempSync(join(tmpdir(),'cw-motion-'));
  try {
    mkdirSync(join(dir,'motion'));
    for(const view of ['near','far']) {
      const frame=i=>join(source,view+'-'+i+'-after.png');
      const paths=['motion/149.png','middle.png','motion/151.png'].map(p=>join(dir,p));
      for(const [i,file] of paths.entries()) copyFileSync(frame(i),file);
      for(const mode of ['moving','held','alternating']) {
        const freeze=mode==='held',moving=mode==='moving';
        if(mode==='alternating') copyFileSync(frame(0),paths[2]);
        if(freeze) copyFileSync(frame(1),paths[2]);
        const r=spawnSync(process.execPath,['tools/agent-benchmark.mjs','check-motion',
          'tests/agent-motion.json','render',dir],{encoding:'utf8'});
        assert.equal(r.status,moving?0:1,r.stderr+r.stdout);
        const {ok,motion}=JSON.parse(r.stdout);
        assert.equal(ok,moving);
        const [region]=motion.regions;
        assert.equal(region.transitions,freeze?1:2);
        assert.equal(region.longestHold,freeze?2:1);
        if(freeze) assert.equal(region.holdStart,150);
        console.log(source,view,mode,region.changes,region.returns);
      }
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
}
