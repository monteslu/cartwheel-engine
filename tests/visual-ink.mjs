// Hard-edged map detail must not let faint, blurred or missing ink pass.
import assert from 'node:assert/strict';
import {auditPlan} from '../tools/lib/visual.mjs';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {spawnSync} from 'node:child_process';
import {writePng} from '../tools/lib/png.mjs';

const w=80,h=32,box=[0,0,w,h],images={};
const frame={frame:9,actual:'actual.png',ink:{white:'white.png',black:'black.png'}};
const plan={version:1,labels:[{name:'Summit',box}],frames:[frame]};
function paint(slope,color=255) {
  for (const [key,value] of [['black.png',0],['white.png',255],['actual.png',color]]) {
    const rgba=Buffer.alloc(w*h*4);
    images[key]={w,h,rgba};
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const bg=x<38?((x+y)%2?255:0):16;
      const alpha=Math.max(0,Math.min(1,Math.min(x-48,66-x,y-4,27-y)*slope));
      const v=Math.round(bg+(value-bg)*alpha);
      rgba.set([v,v,v,255],4*(y*w+x));
    }
  }
}
const audit=(pair=frame)=>auditPlan({...plan,frames:[pair]},'.',file=>images[basename(file)]);
const issue=type=>e=>e.code==='VISUAL_REGRESSION' && e.details.issues.some(i=>i.issue===type);
paint(1);
const label=audit().frames[0].labels[0];
assert.equal(label.sharpness,255);
assert(label.contrastRatio>15 && label.ink.edgeSamples>0);
paint(1,42);
assert.throws(audit,issue('low label contrast'));
paint(0);
assert.throws(audit,issue('missing glyphs'));
paint(.05);
assert.throws(audit,issue('weak glyphs'));
paint(.2);
assert.equal(audit({...frame,ink:undefined}).issues.length,0);
assert.throws(audit,issue('soft label'));
assert.throws(()=>audit({...frame,ink:{}}),{code:'INVALID_INK'});
assert.throws(()=>audit({...frame,ink:{white:'black.png',black:'white.png'}}),{code:'INVALID_INK'});
images['white.png'].w--;
assert.throws(audit,{code:'RESOLUTION'});
paint(1);
const dir=mkdtempSync(join(tmpdir(),'cw-label-'));
try {
  for (const [key,data] of Object.entries(images)) writePng(join(dir,key),w,h,data.rgba);
  const file=join(dir,'plan.json');
  writeFileSync(file,JSON.stringify(plan));
  const r=spawnSync(process.execPath,['tools/cw.mjs','visual',file],{encoding:'utf8'});
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).frames[0].labels[0].ink,label.ink);
} finally { rmSync(dir,{recursive:true,force:true}); }
// An entire score digit can disappear against the background while the
// other two keep the full label's median above 4.5. Offset both axes.
const score={name:'score',box:[5,2,68,28]};
const inspect=(rule,pair=frame)=>auditPlan({...plan,frames:[pair],
  labels:[{...score,strokeCheck:rule}]},'.',file=>images[basename(file)]);
for(const [key,{rgba}] of Object.entries(images)){
  const value=key==='black.png'?0:255;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const digit=y>=6 && y<26 && [12,32,52].some(start=>x>=start && x<start+6);
    const v=!digit?16:key==='actual.png' && x>=52?43:value;
    rgba.set([v,v,v,255],4*(y*w+x));
  }
}
assert(inspect(undefined).frames[0].labels[0].contrastRatio>15);
assert.throws(()=>inspect({}),e=>{
  const [i]=e.details.issues;
  assert.equal(i.issue,'low stroke contrast');
  assert.equal(i.failed,1);
  assert.deepEqual(i.box,[52,6,6,20]);
  assert.deepEqual(i.evidence.map(p=>p.rgb),[[43,43,43],[16,16,16]]);
  assert.equal(i.edgeSamples,52);
  assert(i.observed<1.5);
  return true;
});
const strokes=inspect({minContrast:1.1,minEdges:52}).frames[0].labels[0].ink.strokes;
assert.equal(strokes.components,3);
assert.equal(strokes.checked,3);
assert.equal(strokes.failed,0);
assert.deepEqual(strokes.weakest.box,[52,6,6,20]);
assert.throws(()=>inspect({minEdges:53}),issue('insufficient stroke samples'));
assert.throws(()=>inspect({},{...frame,ink:undefined}),{code:'INVALID_INK'});
for(const invalid of [null,[],false,{minEdges:0},{minEdges:1.2},{minContrast:1},
  {minContrast:22},{minContrast:'4.5'},{minEdge:2}])
  assert.throws(()=>inspect(invalid),{code:'INVALID_REGION'});
console.log('ok   local stroke contrast, samples, evidence and missing controls');
console.log('ok   isolated glyph contrast, missing fills, blurred edges and CLI controls');

// Occlusion removes even the control ink. Compare approved pixels on
// each connected digit rather than measuring the surviving edges alone.
const glyph={color:[255,255,255]};
const pair={frame:10,actual:'actual.png',reference:'white.png'};
const compare=(rule,source=pair)=>auditPlan({...plan,labels:[{...score,glyphCheck:rule}],frames:[source]},
  '.',file=>images[basename(file)]);
const digit=(dx=0,rows=20,color=255)=>{
  const rgba=images['actual.png'].rgba=Buffer.from(images['white.png'].rgba);
  for(let y=6;y<26;y++) for(let x=51;x<60;x++){
    const v=x>=52+dx && x<58+dx && y<6+rows?color:16;
    rgba.set([v,v,v,255],4*(y*w+x));
  }
};
digit(0,0);
assert(compare(undefined).frames[0].labels[0].contrastRatio>15);
assert.throws(()=>compare(glyph),e=>{
  const [i]=e.details.issues;
  assert.equal(i.issue,'lost glyph coverage');
  assert.deepEqual(i.box,[52,6,6,20]);
  assert.equal(i.observed,0);
  assert.equal(i.missing,120);
  assert.equal(i.failed,1);
  assert.deepEqual(i.referenceRgb,glyph.color);
  assert.deepEqual(i.evidence[0],{x:52,y:6,rgb:[16,16,16]});
  return true;
});
// Exercise the public CLI with an approved image and no ink controls.
const files=mkdtempSync(join(tmpdir(),'cw-glyph-'));
try {
  for(const key of [pair.actual,pair.reference]) writePng(join(files,key),w,h,images[key].rgba);
  const file=join(files,'plan.json');
  writeFileSync(file,JSON.stringify({version:1,labels:[{...score,glyphCheck:glyph}],frames:[pair]}));
  const run=spawnSync(process.execPath,['tools/cw.mjs','visual',file],{encoding:'utf8'});
  assert.notEqual(run.status,0);
  const result=JSON.parse(run.stdout);
  assert.equal(result.code,'VISUAL_REGRESSION');
  assert.equal(result.issues[0].issue,'lost glyph coverage');
  assert.deepEqual(result.issues[0].hotspot,[52,6]);
} finally { rmSync(files,{recursive:true,force:true}); }
digit(0,16);
assert.throws(()=>compare(glyph),issue('lost glyph coverage'));
const partial=compare({...glyph,minCoverage:0.85}).frames[0].labels[0].glyphs;
assert.equal(partial.checked,3);
assert.equal(partial.weakest.coverage,0.85);
assert.equal(partial.weakest.missing,18);
digit(1,20,215);
assert.equal(compare(glyph).frames[0].labels[0].glyphs.weakest.coverage,1);
assert.throws(()=>compare({...glyph,radius:0}),issue('lost glyph coverage'));
assert.throws(()=>compare({...glyph,tolerance:39}),issue('lost glyph coverage'));
assert.throws(()=>compare({...glyph,minPixels:121}),issue('insufficient reference glyphs'));
assert.throws(()=>compare(glyph,{...pair,reference:undefined}),{code:'MISSING_REFERENCE'});
for(const invalid of [null,[],{},false,{color:[0,255]},{color:[0,0,256]},{color:[0,1.2,1]},
  {...glyph,tolerance:-1},{...glyph,tolerance:128},{...glyph,radius:3},{...glyph,radius:0.5},
  {...glyph,minPixels:0},{...glyph,minCoverage:0},{...glyph,minCoverage:1.01},{...glyph,minCover:0.9}])
  assert.throws(()=>compare(invalid),{code:'INVALID_REGION'});
console.log('ok   hidden and clipped glyphs, registration tolerance and reference evidence');
