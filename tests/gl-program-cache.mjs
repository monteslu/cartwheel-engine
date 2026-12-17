// Launch a new process per run so no in-memory GL program survives.
import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {captureApp} from './lib/render-capture.mjs';
import {diffImages} from '../tools/lib/png.mjs';

const dir = mkdtempSync(join(tmpdir(), 'cw-gl-'));
const groups = ['material','pass'];
function run(name, path=dir, extra={}) {
  const im = captureApp('post_stack', 'program-cache', name, {
    POST_TEMPORAL:'0', CW_GL_PROGRAM_CACHE:path, ...extra
  }, 45);
  const counts = {};
  for (const g of groups) for (const k of ['hits','misses','rejected'])
    counts[g+'_'+k] = im.state['cw.gpu.'+g+'_'+k];
  console.log(name, JSON.stringify(counts));
  return {im,...counts};
}
try {
  const control = run('off','');
  const cold = run('cold');
  const warm = run('warm');
  for (const g of groups) {
    assert.equal(control[g+'_misses'],0);
    assert.ok(cold[g+'_misses'] > 0);
    assert.ok(warm[g+'_hits'] >= cold[g+'_misses']);
    assert.equal(warm[g+'_misses'],0);
  }
  assert.equal(warm.im.state['cw.gpu.pass_builds'],0);
  const changed = run('changed',dir,{CW_TEST_TAA_TAPS:'filtered'});
  assert.equal(changed.pass_misses,1);
  assert.equal(changed.im.state['cw.gpu.pass_builds'],1);
  assert.ok(changed.pass_hits > 0);
  assert.equal(changed.material_misses,0);
  const files = readdirSync(dir);
  assert.ok(files.length && files.every(f=>/^cw-gl-v1-[0-9a-f]{2}-[0-3]\.bin$/.test(f)));
  for (const file of files) {
    const path = join(dir,file), data = readFileSync(path);
    data[data.length-1] ^= 1;
    writeFileSync(path,data);
  }
  const corrupt = run('corrupt');
  const repaired = run('repaired');
  const missing = run('missing', join(dir,'absent'));
  for (const g of groups) {
    assert.ok(corrupt[g+'_rejected'] > 0);
    assert.equal(repaired[g+'_rejected'],0);
    assert.equal(repaired[g+'_misses'],0);
    assert.equal(missing[g+'_hits'],0);
  }
  for (const {im} of [cold,warm,corrupt,repaired,missing])
    assert.equal(diffImages(control.im,im).max,0);
  // Exercise combinations of MSAA, SSAO, bloom and temporal history.
  const stack = label => captureApp('post_stack','program-cache',label,{CW_GL_PROGRAM_CACHE:dir},318);
  const first = stack('stack'), second = stack('repeat');
  console.log('stack', first.state['cw.gpu.pass_builds'], second.state['cw.gpu.pass_hits']);
  assert.ok(first.state['cw.gpu.pass_builds'] > 5);
  assert.equal(second.state['cw.gpu.pass_builds'],0);
  assert.equal(diffImages(first,second).max,0);
} finally {
  rmSync(dir,{recursive:true,force:true});
}
