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
console.log('ok   isolated glyph contrast, missing fills, blurred edges and CLI controls');
