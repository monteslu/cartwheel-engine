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

// Optionally exercise existing full-resolution demo captures offline.
for(const file of process.argv.slice(2)) {
  const a=readImage(file);
  assert.equal(inspect({},a).frames[0].regions[0].seam,null,file);
  for(let y=0;y<a.h;y++) {
    const i=4*(y*a.w+112);
    a.rgba.fill(255,i,i+3);
  }
  const issue=finding({},a);
  assert.equal(issue.kind,'crack',file);
  assert([111,112].includes(issue.box[0]),file);
}
console.log('ok   visual seams and',process.argv.length-2,'capture pairs');
