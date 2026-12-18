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
  // Put a weak drifting overlay on high-contrast stationary texture.
  // Neither individual image has a strong correlation peak.
  const motionFrames=[];
  for(const frame of [10,14]) {
    const pixels=Buffer.from(rgba);
    for(let y=800;y<1056;y++) for(let x=1632;x<1888;x++) {
      const i=(y*w+x)*4;
      const offset=rgba[(y*w+(x+frame)%37)*4]%31-15;
      pixels[i]=Math.max(0,Math.min(255,pixels[i]+offset));
    }
    const actual='drift-'+frame+'.png';
    writePng(join(dir,actual),w,h,pixels);
    motionFrames.push({frame,actual});
  }
  function scan(frames,options={}) {
    const file=join(dir,'motion.json');
    writeFileSync(file,JSON.stringify({version:1,motionTiling:true,regions:[{name:'foam',box}],frames,...options}));
    const result=spawnSync(process.execPath,[resolve('tools/cw.mjs'),'visual',file],{encoding:'utf8',timeout:60000});
    const report=JSON.parse(result.stdout);
    assert.equal(result.status,report.ok?0:1,result.stderr);
    return report;
  }
  const drift=scan(motionFrames,{tiling:true});
  assert.deepEqual(drift.issues.map(i=>i.issue),['possible moving tiling']);
  const {from,peak}=drift.frames[1].regions[0].motionRepetition;
  assert.equal(from,10);
  assert.equal(drift.issues[0].from,10);
  for(const {previousRgb,rgb} of drift.issues[0].evidence) {
    assert.deepEqual(previousRgb.slice(1),rgb.slice(1));
  }
  assert.deepEqual(drift.issues[0].evidence.map(({x,y})=>[x,y]),peak.points);
  assert.deepEqual(peak.points.map(([x,y],j)=>[x-37*j,y]),Array(3).fill(peak.points[0]));
  assert.deepEqual(peak.box,[1632,800,256,256]);
  assert.deepEqual([peak.dx,peak.dy],[37,0]);
  assert(peak.score>.9);
  const [first,last]=motionFrames;
  const cut={...last,cut:true};
  assert.equal(scan([first,cut]).code,'MISSING_MOTION_PAIR');
  assert.equal(scan([first],{motionTiling:'yes'}).code,'INVALID_PLAN');
  const still=scan([first,cut,{...last,frame:15}]);
  assert(still.ok);
  assert.equal(still.frames[1].regions[0].motionRepetition,undefined);
  assert.deepEqual(still.frames[2].regions[0].motionRepetition,{from:14,peak:null});
  // The raster staircase of a translating silhouette repeats every
  // (19, 2) pixels. Its energy lies on one edge, unlike a tiled surface.
  function slope(offset) {
    const rgba=Buffer.alloc(256*256*4);
    for(let y=0;y<256;y++) for(let x=0;x<256;x++)
      rgba[4*(y*256+x)]=y<=100+offset+x*2/19?220:20;
    return {w:256,h:256,rgba};
  }
  assert.equal(localizedRepetition(slope(4),[0,0,256,256],slope(0)),null);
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
  for(const issue of report.issues) {
    const pixels=issue.evidence;
    assert.equal(pixels.length,3);
    assert.deepEqual(pixels.map(p=>p.rgb),Array(3).fill(pixels[0].rgb));
    assert.deepEqual(issue.hotspot,issue.points[0]);
  }
  for(const frame of report.frames) {
    const peak=frame.regions[0].repetition;
    assert.deepEqual(peak.box,[1632,800,256,256]);
    assert.equal(peak.dy,0);
    assert.equal(peak.dx,37);
    assert(peak.score>.9);
  }
  console.log('ok   off-center static and moving texture repetition, camera cuts and stills at 1080p');
} finally { rmSync(dir,{recursive:true,force:true}); }
