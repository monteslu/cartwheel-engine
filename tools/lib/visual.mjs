// Compare aligned screenshots. All tests operate on the original pixel grid.
import { dirname, resolve } from 'node:path';
import { readImage } from './png.mjs';
import { repetition } from './repetition.mjs';
import { check, read } from './playtest.mjs';

function measure(image,box) {
  const {w,rgba}=image, [x,y,width,height]=box;
  const hist=new Uint32Array(256);
  let contrast=0,edge=0,saturation=0,clipped=0;
  const luma=i=>(54*rgba[i]+183*rgba[i+1]+19*rgba[i+2]+128)>>8;
  const count=width*height;
  for(let row=y;row<y+height;row++) for(let col=x;col<x+width;col++) {
    const i=4*(row*w+col), v=luma(i);
    hist[v]++;
    saturation+=Math.max(rgba[i],rgba[i+1],rgba[i+2])-Math.min(rgba[i],rgba[i+1],rgba[i+2]);
    if(v<=1 || v>=254) clipped++;
    // Energy rewards steep edges. Normalize by total variation to reduce
    // sensitivity to how many glyphs appear in a sparse label.
    const dx=col>x ? Math.abs(v-luma(i-4)) : 0;
    const dy=row>y ? Math.abs(v-luma(i-4*w)) : 0;
    edge+=dx*dx+dy*dy;
    contrast+=dx+dy;
  }
  function percentile(q) {
    let n=Math.floor(count*q);
    for(let i=0;i<256;i++) if((n-=hist[i])<0) return i;
  }
  return {sharpness:edge/Math.max(1,contrast),contrast:percentile(.95)-percentile(.05),
    saturation:saturation/count,clipped:clipped/count};
}

function temporal(prev,a,b,box) {
  const [x,y,width,height]=box;
  let trail=0,pop=0,moving=0;
  for(let row=y;row<y+height;row++) for(let col=x;col<x+width;col++) {
    const i=4*(row*a.w+col);
    // Project the current residual onto the reference's previous-frame colour.
    let dot=0,energy=0,error=0,change=0;
    for(let j=i;j<i+3;j++) {
      const v=prev.b.rgba[j]-b.rgba[j], e=a.rgba[j]-b.rgba[j];
      energy+=v*v;
      dot+=v*e;
      error+=e*e;
      change=Math.max(change,Math.abs(e-(prev.a.rgba[j]-prev.b.rgba[j])));
    }
    if(energy>=48*48) {
      moving++;
      if(dot>=.15*energy && dot<=1.05*energy && error>=16*16 && dot*dot>=.94*energy*error) trail++;
    } else if(energy<=12*12 && change>=48) pop++;
  }
  return {trail,pop,moving};
}

export function audit(file) {
  const plan=read(file);
  check(plan?.version===1 && Array.isArray(plan.frames) && plan.frames.length,'Expected version 1 and frame pairs');
  check(plan.tiling===undefined || typeof plan.tiling==='boolean','Expected boolean tiling');
  const frames=[],issues=[];
  let prev;
  for(const pair of plan.frames) {
    const frame=pair?.frame;
    check(Number.isSafeInteger(frame) && frame>=0 && (!prev || prev.frame<frame) &&
      typeof pair.actual==='string' && (pair.reference===undefined || typeof pair.reference==='string'),'Expected increasing frames with actual and reference paths');
    const [a,b]=[pair.actual,pair.reference].map(f=>f===undefined?null:readImage(resolve(dirname(file),f)));
    check(!b || (a.w===b.w && a.h===b.h),'Reference resolution differs','RESOLUTION',{frame});
    const regions=plan.regions ?? [{name:'screen',box:[0,0,a.w,a.h]}];
    check(Array.isArray(regions) && regions.length,'Expected at least one region');
    const results=[],names=new Set();
    for(const region of regions) {
      const {name,box}=region??{};
      check(typeof name==='string' && name.length && !names.has(name) && Array.isArray(box) && box.length===4 &&
        box.every(Number.isSafeInteger) && Math.min(...box)>=0 && Math.min(box[2],box[3])>=2 &&
        box[0]+box[2]<=a.w && box[1]+box[3]<=a.h,'Invalid or duplicate region','INVALID_REGION',{frame,name});
      names.add(name);
      const tiling=region.tiling===undefined ? plan.tiling??false : region.tiling;
      check(typeof tiling==='boolean' && (!tiling || Math.min(box[2],box[3])>=24),
        'Tiling expects a boolean and at least 24 pixels per side','INVALID_REGION',{frame,name});
      check(b || tiling,'Reference required unless checking tiling','MISSING_REFERENCE',{frame,name});
      const actual=measure(a,box),result={name,box,actual};
      results.push(result);
      const flag=(issue,observed,limit)=>issues.push({frame,name,issue,observed,limit});
      if(tiling) {
        const peak=result.repetition=repetition(a,box);
        if(peak?.score>=.4) flag('possible tiling',peak.score,.4);
      }
      if(!b) continue;
      const reference=result.reference=measure(b,box);
      for(const key of ['sharpness','contrast','saturation']) {
        const minimum=.8*reference[key]-2;
        if(actual[key]<minimum) flag(key+' loss',actual[key],minimum);
      }
      if(actual.clipped>reference.clipped+.05) flag('clipping',actual.clipped,reference.clipped+.05);
      if(prev?.b && prev.frame+1===frame && prev.a.w===a.w && prev.a.h===a.h && !pair.cut) {
        const t=result.temporal=temporal(prev,a,b,box);
        const trailLimit=Math.max(12,.1*t.moving), popLimit=Math.max(12,.001*box[2]*box[3]);
        if(t.trail>trailLimit) flag('possible ghosting',t.trail,trailLimit);
        if(t.pop>popLimit) flag('unexpected abrupt change',t.pop,popLimit);
      }
    }
    frames.push({frame,regions:results});
    prev={frame,a,b};
  }
  check(!issues.length,'Visual checks failed','VISUAL_REGRESSION',{issues,frames});
  return {issues,frames};
}
