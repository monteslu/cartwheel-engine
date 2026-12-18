import assert from 'node:assert/strict';
import { auditPlan } from '../tools/lib/visual.mjs';
import { readImage } from '../tools/lib/png.mjs';

const w=320,h=240,image={w,h,rgba:Buffer.alloc(w*h*4)};
const box=[80,40,192,160];
function paint(pixel) {
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const i=4*(y*w+x);
    image.rgba.set([...pixel(x,y),255],i);
  }
}
function inspect(options={},a=image) {
  return auditPlan({version:1,seams:true,frames:[{frame:3,actual:'image.png'}],...options},'.',()=>a);
}
function finding(options,a=image) {
  let issue;
  assert.throws(()=>inspect(options,a),error=>{
    if(error.code!=='VISUAL_REGRESSION') return false;
    issue=error.details.issues[0];
    return issue.issue==='possible seam';
  });
  return issue;
}
const regions=[{name:'shore',box,seams:true}];
paint((x,y)=>[y<98?180:20,120,80]);
assert.equal(inspect().frames[0].regions[0].seam,null);
assert.throws(()=>inspect({seams:1}),{code:'INVALID_PLAN'});
assert.throws(()=>inspect({regions:[{name:'tiny',box:[0,0,31,50]}]}),{code:'INVALID_REGION'});
paint((x,y)=>[10,x===163 && y>=60 && y<188 ? 250 : 12,60]);
const crack=finding({seams:false,regions});
assert.deepEqual(crack.box,[162,60,2,128]);
assert.deepEqual(crack.hotspot,[163,60]);
assert.deepEqual(crack.evidence,[{x:163,y:60,rgb:[10,250,60]},{x:162,y:60,rgb:[10,12,60]}]);
assert.equal(crack.axis,'vertical');
assert.equal(crack.kind,'crack');
assert.equal(crack.support,1);
assert.equal(crack.score,238);
assert.equal(inspect({regions:[{name:'left',box:[0,0,152,h]}]}).frames[0].regions[0].seam,null);
paint((x,y)=>[25,90,(y<108?120:120+Math.max(-90,Math.min(90,10*(x-152))))]);
const join=finding({regions});
assert.equal(join.kind,'discontinuity');
assert.equal(join.axis,'horizontal');
assert.equal(join.box[1],107);
assert(join.score>80);
assert.equal(inspect({regions:[{name:'grid',box,seams:false,minContrast:0}]}).frames[0].regions[0].seam,undefined);

for(const slope of [-1,-.78,-.43,-.09,.07,.36,.61,1]) for(const steep of [false,true]) {
  const edge=t=>Math.round((steep?170:120)+slope*(t-(steep?120:176)));
  const d=(x,y)=>steep?x-edge(y):y-edge(x);
  paint((x,y)=>[10,d(x,y)===0?220:20,10]);
  const issue=finding({regions});
  assert.equal(issue.axis,'diagonal');
  assert.deepEqual(issue.evidence.map(p=>p.rgb[1]).sort((a,b)=>a-b),[20,220]);
  assert.equal(issue.kind,'crack');
  for(const pt of [...issue.line,issue.hotspot]) assert(Math.abs(d(...pt))<=1);
  paint((x,y)=>[10,d(x,y)<0?220:20,10]);
  assert.equal(inspect({regions}).frames[0].regions[0].seam,null);
  paint((x,y)=>[10,d(x,y)<0?120:120+Math.max(-90,Math.min(90,12*((steep?y-120:x-176)))),10]);
  const seam=finding({regions});
  assert.equal(seam.axis,'diagonal');
  assert.equal(seam.kind,'discontinuity');
}
// A curved, narrow highlight should not be mistaken for a straight join.
paint((x,y)=>[20,y===Math.round(80+.002*(x-150)**2)?220:20,80]);
assert.equal(inspect({regions}).frames[0].regions[0].seam,null);

// Optionally exercise existing full-resolution demo captures offline.
for(const file of process.argv.slice(2)) {
  const a=readImage(file);
  assert.equal(inspect({},a).frames[0].regions[0].seam,null,file);
  const diagonal={...a,rgba:Buffer.from(a.rgba)};
  for(let y=0;y<a.h;y++) {
    const c=4*(y*a.w+Math.round(120+y*.567));
    diagonal.rgba.fill(255,c,c+3);
    const i=4*(y*a.w+112);
    a.rgba.fill(255,i,i+3);
  }
  const slash=finding({},diagonal);
  assert.equal(slash.axis,'diagonal',file);
  assert.equal(slash.kind,'crack',file);
  for(const [x,y] of slash.line) assert(Math.abs(x-Math.round(120+y*.567))<=1,file);
  const issue=finding({},a);
  assert.equal(issue.kind,'crack',file);
  assert([111,112].includes(issue.box[0]),file);
}
console.log('ok   visual seams and',process.argv.length-2,'clean, vertical and diagonal capture sets');
