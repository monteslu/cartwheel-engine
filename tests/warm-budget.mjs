// Compare the same loading phase with a loose clock, a program limit,
// and a clock so short that every complete slice should yield.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {gpu,host} from './lib/render-capture.mjs';

function run(mode) {
  const state = 'out/gate/warm-budget-'+host+'-'+gpu+'-'+mode+'.json';
  execFileSync(process.execPath, ['tools/run-cart.mjs','--host',host,'--gpu',gpu,
    '--app','warm_culled','--frames','90','--state',state,'--warmup-spread',
    ...(host==='romdev' && gpu==='gl'?['--dual-gl']:[]),
    '--env', JSON.stringify({WARM_BUDGET:mode})], {timeout:90000});
  const s = JSON.parse(readFileSync(state));
  const fields = Object.fromEntries(Object.entries(s).filter(([k])=>k.startsWith('cw.gpu.warm_')).map(([k,v])=>[k.slice(12),v]));
  console.log(host,gpu,mode,JSON.stringify(fields),s['warm.tick'],s['warm.base']);
  assert.ok(s['warm.tick']>40 && s['warm.base']>0);
  assert.equal(s['warm.new'],0);
  assert.equal(s['cw.three.missing'],0);
  assert.equal(s['cw.gpu.errors'],0);
  assert.ok(fields.programs>0);
  return fields;
}
const loose = run('loose'), limited = run('program'), clock = run('time');
assert.equal(loose.limit_yields,0);
assert.equal(loose.time_yields,0);
assert.ok(limited.limit_yields>0 && limited.frames>loose.frames);
assert.ok(clock.time_yields>0 && clock.frames===clock.slices);
assert.equal(limited.programs,loose.programs);
assert.equal(clock.programs,loose.programs);
