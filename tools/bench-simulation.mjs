// Compare reset and reused workers in the same driver. Time the JSON round
// trip including artifact production, then verify the results outside it.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {loadPlan,read} from './lib/playtest.mjs';

const plan=loadPlan('tests/playtests/jump.json');
plan.fields.push('player.pos');
const cases=read('tests/playtests/jump-cases.json');
const dir=mkdtempSync(join(tmpdir(),'cw-simulation-bench-'));
const path=join(dir,'plan.json');
writeFileSync(path,JSON.stringify(plan));
const child=spawn(process.execPath,['tools/cw.mjs','simulate',path,'--workers','2','--stdio',
  '--out',join(dir,'runs')],{stdio:['pipe','pipe','inherit']});
const closed=once(child,'close');
const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]();
const samples=[], hashes=new Set();
try {
  for(let n=0;n<=40;n++) {
    cases.tails[1][1].frame=169+n%31;
    const sample={releaseFrame:cases.tails[1][1].frame};
    let expected;
    for(const reset of [true,false]) {
      const request=JSON.stringify({cases,reset})+'\n';
      const start=performance.now();
      child.stdin.write(request);
      const reply=JSON.parse((await replies.next()).value);
      sample[reset?'resetMs':'reuseMs']=performance.now()-start;
      assert(reply.ok,JSON.stringify(reply));
      assert.equal(reply.executedFrames,reset?433:99);
      assert.equal(reply.reusedWorkers,reset?0:2);
      const {results}=read(reply.report);
      if(reset) expected=results;
      else assert.deepEqual(results,expected);
    }
    if(n) {
      samples.push(sample);
      hashes.add(expected[1].hash);
    }
  }
  assert(hashes.size>1,'Changing movement must change the recorded path');
} finally {
  child.stdin.end();
  const exit=await closed;
  rmSync(dir,{recursive:true,force:true});
  assert.deepEqual(exit,[0,null]);
}
function stats(key) {
  const times=samples.map(s=>s[key]).sort((a,b)=>a-b);
  const mid=times.length/2;
  return {medianMs:(times[mid-1]+times[mid])/2,p95Ms:times[Math.ceil(times.length*0.95)-1]};
}
console.log(JSON.stringify({version:1,workers:2,prefix:cases.prefix,distinctPaths:hashes.size,
  reset:stats('resetMs'),reuse:stats('reuseMs'),samples}));
