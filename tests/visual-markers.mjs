// A known center alone must not let a missing city pass a pixel check.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {auditPlan} from '../tools/lib/visual.mjs';
import {writePng} from '../tools/lib/png.mjs';

const w=96,h=40,center=[16,20],name='Harbor',box=[28,8,60,24];
const base={radius:6,coreRadius:2,polarity:'dark'};
const marker={name,center,...base};
const frame={actual:'map.png',frame:12};
function render(dot=16,rim=240,block=false){
  const rgba=Buffer.alloc(w*h*4);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const r=Math.hypot(x-center[0],y-center[1]);
    const glyph=y>11 && y<28 && x>32 && x<82 && x%7<3;
    const c=glyph || r<=2 || (block && x>center[0])?dot:rim;
    rgba.set([c,c,c,255],4*(y*w+x));
  }
  return {w,h,rgba};
}
const plan={version:1,frames:[frame]};
const audit=(image,entry=marker)=>auditPlan({...plan,markers:[entry]},'.',()=>image);
const fails=issue=>err=>err.code==='VISUAL_REGRESSION' && err.details.issues.some(x=>x.issue===issue);
const good=render();
assert.equal(audit(good).frames[0].markers[0].visibleSectors,8);
const labels=[{name,box,marker:center}];
const checkLabel=(markerCheck,image)=>auditPlan({...plan,labels:[{...labels[0],markerCheck}]},'.',()=>image);
assert.equal(checkLabel(base,good).frames[0].labels[0].markerMetrics.visibleSectors,8);
assert.throws(()=>checkLabel({...base,rgb:[250,12,12]},good),fails('wrong marker color'));
const blank=render();
for(let y=17;y<=23;y++) for(let x=13;x<=19;x++) blank.rgba.set([240,240,240,255],4*(y*w+x));
assert.equal(checkLabel(undefined,blank).issues.length,0);
assert.throws(()=>checkLabel(base,blank),fails('low marker contrast'));
assert.throws(()=>audit(render(160,170)),fails('low marker contrast'));
assert.throws(()=>audit(render(240,16)),fails('low marker contrast'));
assert.equal(audit(render(240,16),{...marker,polarity:'either'}).frames[0].markers[0].polarity,'light');
assert.throws(()=>audit(render(16,240,true)),fails('low marker contrast'));
assert.throws(()=>audit(good,{...marker,center:[-1,20]}),fails('offscreen marker'));
assert.throws(()=>audit(good,{...marker,center:[4,20]}),fails('cropped marker'));
const transparent=render();
transparent.rgba[4*(20*w+16)+3]=0;
assert.throws(()=>audit(transparent),{code:'INVALID_REGION'});
for(const edit of [{radius:1},{radius:129},{coreRadius:6},{minContrast:1},{minSectors:9},
  {rgb:[0,0]},{tolerance:5},{polarity:'red'},{unexpected:true},{center:[3.5,5]}])
  assert.throws(()=>audit(good,{...marker,...edit}),{code:'INVALID_REGION'});
assert.throws(()=>auditPlan({...plan,markers:[marker,marker]},'.',()=>good),{code:'INVALID_REGION'});
assert.throws(()=>auditPlan({...plan,labels:[{name,box,markerCheck:base}]},'.',()=>good),{code:'INVALID_REGION'});
const dir=mkdtempSync(join(tmpdir(),'cw-markers-'));
try {
  writePng(join(dir,'map.png'),w,h,good.rgba);
  writePng(join(dir,'blocked.png'),w,h,render(16,240,true).rgba);
  const path=join(dir,'plan.json');
  writeFileSync(path,JSON.stringify({...plan,markers:[marker],frames:[
    frame,{frame:13,actual:'blocked.png',markers:[{...marker,name:'Port'}]}
  ]}));
  const run=spawnSync(process.execPath,['tools/cw.mjs','visual',path],{encoding:'utf8'});
  assert.equal(run.status,1,run.stderr);
  const result=JSON.parse(run.stdout);
  assert.equal(result.code,'VISUAL_REGRESSION');
  assert.equal(result.issues.length,1);
  const [issue]=result.issues;
  assert.equal(issue.frame,13);
  assert.equal(issue.name,'Port');
  assert.equal(issue.issue,'low marker contrast');
  assert.equal(issue.evidence.length,2);
  assert.deepEqual(issue.evidence.map(p=>p.rgb),[[16,16,16],[16,16,16]]);
  assert(issue.observed<issue.limit);
} finally {rmSync(dir,{recursive:true,force:true});}
console.log('ok   city marker visibility, rim obstruction, color, clipping and per-frame evidence');

// A moving camera can change the box without changing the required paint.
const hull={name:'hull',box:[12,16,9,9],presence:{rgb:[12,16,20],tolerance:4,minPixels:13}};
const moving={version:1,regions:[hull],frames:[frame,{...frame,frame:13,boxes:{hull:[10,13,15,14]}}]};
const report=auditPlan(moving,'.',()=>good);
for(const f of report.frames)
  assert.deepEqual(f.regions[0].presence,{matches:13,bounds:[14,18,5,5]});
const moved={...moving,frames:[frame,{...frame,frame:13,boxes:{hull:[0,0,9,9]}}]};
assert.throws(()=>auditPlan(moved,'.',()=>good),err=>{
  assert.equal(err.code,'VISUAL_REGRESSION');
  assert.deepEqual(err.details.issues,[{frame:13,name:'hull',box:[0,0,9,9],
    issue:'insufficient matching pixels',observed:0,limit:13,bounds:null}]);
  return true;
});
for(const presence of [null,{}, {...hull.presence,tolerance:255},{...hull.presence,minPixels:82},
  {...hull.presence,rgb:[256,0,0]},{...hull.presence,typo:true}])
  assert.throws(()=>auditPlan({...plan,regions:[{...hull,presence}]},'.',()=>good),{code:'INVALID_REGION'});
assert.throws(()=>auditPlan(moving,'.',()=>transparent),{code:'INVALID_REGION'});
assert.throws(()=>auditPlan({...plan,regions:[{...hull,node:'/root/Hull'}]},'.',()=>good),{code:'INVALID_REGION'});
console.log('ok   subject presence, screen bounds, moving boxes and missing colour');
