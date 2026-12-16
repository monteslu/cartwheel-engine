// CPU-only controls for large captures. No game or GPU is required.
import assert from 'node:assert/strict';
import { localizedRepetition, repetition } from '../tools/lib/repetition.mjs';
import { writePng } from '../tools/lib/png.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const w=1920,h=1080,rgba=Buffer.alloc(w*h*4),image={w,h,rgba};
const box=[32,24,1856,1032];
let seed=10417;
for(let i=0;i<rgba.length;i+=4) {
  seed^=seed<<13; seed^=seed>>>17; seed^=seed<<5;
  rgba.writeUInt32LE((seed|0xff000000)>>>0,i);
}
assert.equal(localizedRepetition(image,box),null);
const dir=mkdtempSync(join(tmpdir(),'cw-windows-'));
try {
  const frames=[];
  for(let frame=0;frame<2;frame++) {
    const left=1632,top=800;
    for(let y=top;y<top+256;y++) for(let x=left;x<left+256;x++) {
      const source=(y*w+((x-left+frame)%37))*4;
      rgba.writeUInt32LE(rgba.readUInt32LE(source),(y*w+x)*4);
    }
    assert.equal(repetition(image,box),null);
    const actual=frame+'.png';
    writePng(join(dir,actual),w,h,rgba);
    frames.push({frame,actual});
  }
  const file=join(dir,'plan.json');
  writeFileSync(file,JSON.stringify({version:1,regions:[{name:'shore',box,tiling:true}],frames}));
  const result=spawnSync(process.execPath,[resolve('tools/cw.mjs'),'visual',file],{encoding:'utf8',timeout:30000});
  assert.equal(result.status,1,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.code,'VISUAL_REGRESSION');
  assert.deepEqual(report.issues.map(i=>i.issue),['possible tiling','possible tiling']);
  for(const frame of report.frames) {
    const peak=frame.regions[0].repetition;
    assert.deepEqual(peak.box,[1632,800,256,256]);
    assert.equal(peak.dy,0);
    assert.equal(peak.dx,37);
    assert(peak.score>.9);
  }
  console.log('ok   off-center texture repetition across two 1080p frames');
} finally { rmSync(dir,{recursive:true,force:true}); }
