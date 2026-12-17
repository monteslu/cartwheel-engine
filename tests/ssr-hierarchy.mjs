// Hierarchical reflection rays must hit the same samples as a full march.
// Mode 6 deliberately reduces the wrong depth. Mode 7 denies the second grid.
import assert from 'node:assert/strict';
import { capture, gpu, host } from './lib/gi-room.mjs';

function run(name, extra={}, frame=24) {
  return Buffer.from(capture('hierarchy', name, { GI_AA:'0', GI_SSR_QUALITY:'1', GI_SSGI:'0', ...extra }, frame).rgba);
}
for (const [name, env] of [['direct',{}], ['copy',{GI_SSGI:'1'}], ['ao',{GI_SSAO:'1'}], ['split',{GI_SPLIT:'2'}]]) {
  const ref = run(name+'-full', {...env, CW_TEST_SSR_NEAR:'0'});
  const active = {...env, GI_HIZ:'1'};
  assert.ok(ref.equals(run(name,active)),name+' differs from a full march');
  if (name === 'direct') {
    assert.ok(ref.equals(run('fallback',{...active,CW_TEST_SSR_NEAR:'7'})), 'missing coarse target changed SSR');
    assert.ok(!ref.equals(run('wrong-depth',{...active,CW_TEST_SSR_NEAR:'6'})), 'control did not affect reflections');
  }
  console.log(host,gpu,name,'matched full march');
}
