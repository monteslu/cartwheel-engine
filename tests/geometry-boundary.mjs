// A different page boundary must preserve full-detail rasterization.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gpu} from './lib/render-capture.mjs';
import {relief} from './lib/geometry-relief.mjs';
import {packGeometry} from '../tools/geometry-pages.mjs';
import {readImage} from '../tools/lib/png.mjs';

const dir=mkdtempSync(join(tmpdir(),'cw-boundary-'));
function draw(partition,frame,budget) {
  const prefix='out/gate/boundary-'+[partition,frame,budget,gpu].join('-');
  execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,
    '--app','geometry_stream','--assets',join(dir,partition),'--frames',String(frame),
    '--shot',prefix+'.png','--state',prefix+'.json',
    '--env',JSON.stringify({PAGE_BYTES:String(budget),PAGE_VERIFY_COUNTS:'1'})],{timeout:90000});
  const s=JSON.parse(readFileSync(prefix+'.json'));
  for(const k of ['cw.gpu.errors','cw.three.missing','pages.failures','pages.count_mismatches'])
    assert.equal(s[k],0,k);
  assert.ok(s['pages.count_checks']>0);
  assert.equal(s['pages.tick'],frame);
  assert.equal(s['pages.pending'],0);
  assert.equal(s['pages.refined'],budget?2:0);
  assert(s['pages.submitted']>0);
  assert(s['pages.max_bytes']<=budget);
  return {s,...readImage(prefix+'.png')};
}
try {
  const source=relief(125,63);
  const a=await packGeometry(source,join(dir,'median'));
  const b=await packGeometry(source,join(dir,'boundary'),{partition:'boundary'});
  assert(b.rootBytes<a.rootBytes);
  const low=draw('boundary',12,0);
  assert.equal(low.s['pages.triangles'],b.rootTriangles);
  for(const frame of [12,45,90]){
    const before=draw('median',frame,524288),after=draw('boundary',frame,524288);
    for(const image of [before,after]){
      assert.equal(image.s['pages.triangles'],a.triangles);
      assert.deepEqual(image.s['cw.view'].slice(2,4),[image.w,image.h]);
      assert.deepEqual([image.w,image.h],[before.w,before.h]);
    }
    if(frame===12) assert.notDeepEqual(after.rgba,low.rgba);
    assert.deepEqual(after.rgba,before.rgba,'full-detail mismatch at frame '+frame);
    console.log(gpu,frame,after.w,after.h,after.s['pages.triangles'],'triangles, identical pixels');
  }
} finally {rmSync(dir,{recursive:true,force:true});}
