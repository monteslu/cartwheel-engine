// Compare aligned screenshots. Tiling can optionally use a rectified plane.
import { glyphCoverage, glyphSpec, strokeGroups, strokeSpec } from './strokes.mjs';
import { measurePresence, validPresence } from './presence.mjs';
import { auditMarkers, measureMarker } from './marker.mjs';
import { strongestSeam } from './seams.mjs';
import { meshVisibility, obstruction, silhouette } from './visibility.mjs';
import { dirname, resolve } from 'node:path';
import { coverage, decodeId, lightCount, materialCoverage, subjectCapture } from './capture.mjs';
import { readImage } from './png.mjs';
import { repeatedMotif, movingMotif, motifLimit } from './motifs.mjs';
import { localizedRepetition, tilingPlane, tilingWindows } from './repetition.mjs';
import { check, read } from './playtest.mjs';

const maps=[
  ['maxOverdraw','overdraw','overdraw',254,coverage,'opaque overdraw'],
  ['maxLightCount','lightCount','light_count',255,lightCount,'clustered light count']
];

function dimensions(v) {
  return Array.isArray(v) && v.length===3 && v.every(n=>Number.isFinite(n) && n>=0);
}

function sizeReference(rule,capture,frame,name) {
  const {reference,axis,referenceAxis=axis,min,max}=rule??{};
  const validAxis=v=>typeof v==='string' && ['x','y','z'].includes(v);
  check(typeof reference==='string' && reference.startsWith('/root/') && !reference.endsWith('/') &&
    validAxis(axis) && validAxis(referenceAxis) && (min!==undefined || max!==undefined) &&
    [min,max].every(v=>v===undefined || (Number.isFinite(v) && v>=0)) &&
    !(min>max),'sizeRatio needs a reference mesh path, axes and ordered nonnegative limits',
    'INVALID_REGION',{frame,name});
  const matches=capture.objects.filter(o=>o.path===reference);
  const index='xyz'.indexOf(referenceAxis);
  check(matches.length===1 && dimensions(matches[0].worldSize) && matches[0].worldSize[index]>0,
    'Capture exactly one visible rigid reference mesh with positive length along the selected axis',
    'INVALID_CAPTURE',{frame,name,reference,referenceAxis,matches:matches.length});
  return {path:reference,objectId:matches[0].id,axis:referenceAxis,length:matches[0].worldSize[index]};
}

function measureSizes(region,objects,surface,capture,frame,issues,reference) {
  const {node,name,minWorldSize:min,maxWorldSize:max}=region;
  const sizes=[];
  for(const {id:objectId,path,worldSize,box} of objects) {
    let hotspot=surface?.meshPixels.get(objectId);
    if(surface && !hotspot) continue;
    check(dimensions(worldSize),'Recapture a rigid mesh with --views object_id to measure world size',
      'INVALID_CAPTURE',{frame,name,node,path,objectId});
    const size={objectId,path,worldSize};
    sizes.push(size);
    function flag(axis,observed,low,high,relative=false) {
      const small=observed<low;
      if(!small && !(observed>high)) return;
      if(!hotspot) {
        // The top row of the visible box contains at least one matching pixel.
        const [left,y,width]=box,a=capture.mask.rgba;
        for(let x=left;x<left+width;x++) {
          const i=4*(y*capture.w+x);
          if(decodeId(a[i],a[i+1],a[i+2])===objectId) { hotspot=[x,y]; break; }
        }
      }
      const subject=relative?'mesh ratio':'mesh';
      issues.push({frame,name,node,path,objectId,axis,observed,hotspot,
        ...(relative?{reference}:{}),issue:subject+(small?' too small':' too large'),limit:small?low:high});
    }
    worldSize.forEach((length,k)=>flag('xyz'[k],length,min?.[k],max?.[k]));
    if(reference) {
      const {axis,min:low,max:high}=region.sizeRatio;
      const observed=worldSize['xyz'.indexOf(axis)]/reference.length;
      check(Number.isFinite(observed),'Nonfinite mesh size ratio','INVALID_CAPTURE',{frame,name,path});
      size.ratio={axis,observed,reference};
      flag(axis,observed,low,high,true);
    }
  }
  return sizes;
}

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
    saturation:saturation/count,clipped:clipped/count,
    crushed:(hist[0]+hist[1])/count,highlights:(hist[254]+hist[255])/count};
}

// Each signed byte records the direction and length of an alternating
// sequence in one colour channel. Three alternating steps need
// four frames. The previous image is already retained for pair checks.
function shimmer(history,prev,a,b,box,frame,cut,hold=0) {
  const [x,y,w,h]=box;
  const prior=history.box;
  history.box=box;
  const connected=!cut && prev?.frame+1===frame && history.last===prev.frame &&
    prev.a.w===a.w && prev.a.h===a.h && Boolean(b)===Boolean(prev.b) &&
    prior[2]===w && prior[3]===h;
  history.last=frame;
  if(!connected) {
    history.steps=0;
    history.streak=null;
    history.gaps=null;
    return;
  }
  const streak=history.streak??=new Int8Array(w*h*3);
  // Each nibble counts exact repeats between two changes. Retain the
  // previous and current gap to recover the start of the last three
  // transitions without buffering more images.
  const gaps=hold ? history.gaps??=new Uint8Array(w*h*3) : null;
  let from=frame-3,first;
  const samples=[];
  let count=0, left=w,top=h,right=-1,bottom=-1;
  for(let row=0,k=0;row<h;row++) {
    let i=4*((y+row)*a.w+x), j=4*((prior[1]+row)*a.w+prior[0]);
    for(let col=0;col<w;col++,i+=4,j+=4) {
      let hit=false;
      for(let c=0;c<3;c++,k++) {
        const delta=a.rgba[i+c]-prev.a.rgba[j+c]-(b ? b.rgba[i+c]-prev.b.rgba[j+c] : 0);
        const last=streak[k];
        const sign=delta>=12?1:delta<=-12?-1:0;
        const packed=gaps?gaps[k]:0;
        if(gaps) {
          const gap=packed&15;
          if(!delta && last && gap<hold) {
            gaps[k]++;
            continue;
          }
          if(sign*last<0 && Math.abs(last)>=2)
            from=Math.min(from,frame-3-gap-(gaps[k]>>4));
          gaps[k]=sign*last<0 ? gap<<4 : 0;
        }
        streak[k]=sign*last<0 ? sign*Math.min(3,1+Math.abs(last)) : sign;
        if(Math.abs(streak[k])===3) {
          hit=true;
          first??={packed,channel:'rgb'[c],delta};
        }
      }
      if(hit) {
        count++;
        if(samples.length<8) samples.push([x+col,y+row]);
        left=Math.min(left,col); right=Math.max(right,col);
        top=Math.min(top,row); bottom=Math.max(bottom,row);
      }
    }
  }
  if(++history.steps<3) return;
  history.checked=true;
  return {from,first,pixels:count,fraction:count/(w*h),samples,
    box:count ? [x+left,y+top,right-left+1,bottom-top+1] : null};
}

// Detect A-B-A-B ownership of the same pixel. Exclude background and
// require two distinct surfaces. A moving edge can also alternate, so
// report the actual pair rather than assuming a depth-buffer fault.
function alternatingObjects(history,capture,box,frame,cut,hold=0) {
  const [x,y,w,h]=box;
  const {mask,backend,trace,objects}=capture;
  const connected=!cut && history.last===frame-1 && history.backend===backend &&
    history.trace===trace && history.width===mask.w && history.height===mask.h &&
    history.box.every((v,i)=>v===box[i]);
  if(!connected) {
    history.ids=[new Uint32Array(w*h),new Uint32Array(w*h)];
    history.returned=new Uint8Array(w*h);
    history.gaps=hold?new Uint8Array(w*h):null;
    history.steps=0;
  }
  const lookup=new Map(objects.map(o=>[o.id,o.path??null]));
  const [older,prev]=history.ids, gaps=history.gaps;
  let from=frame-3,first;
  const samples=[];
  let pixels=0,left=w,top=h,right=-1,bottom=-1;
  for(let row=0,k=0;row<h;row++) {
    let i=4*((y+row)*mask.w+x);
    for(let col=0;col<w;col++,i+=4,k++) {
      const id=decodeId(mask.rgba[i],mask.rgba[i+1],mask.rgba[i+2]);
      const other=prev[k];
      const gap=gaps?gaps[k]&15:0;
      if(id && id===other && gap<hold) {
        gaps[k]++;
        continue;
      }
      const returned=id && other && id!==other && id===older[k];
      if(returned && history.returned[k]) {
        first??={packed:gaps?gaps[k]:0};
        if(gaps) from=Math.min(from,frame-3-gap-(gaps[k]>>4));
        pixels++;
        left=Math.min(left,col); right=Math.max(right,col);
        top=Math.min(top,row); bottom=Math.max(bottom,row);
        if(samples.length<8) samples.push({x:x+col,y:y+row,
          ids:[other,id],paths:[history.lookup.get(other),lookup.get(id)]});
      }
      if(gaps) gaps[k]=gap<<4;
      older[k]=other;
      prev[k]=id;
      history.returned[k]=returned;
    }
  }
  Object.assign(history,{last:frame,backend,trace,box,width:mask.w,height:mask.h,lookup});
  if(++history.steps<4) return;
  history.checked=true;
  return {from,first,pixels,fraction:pixels/(w*h),samples,
    box:pixels?[x+left,y+top,right-left+1,bottom-top+1]:null};
}

// The debug pass stores current minus previous UV, positive Y up. Check
// membership in the previous silhouette, allowing a pixel for rasterization.
function velocityMismatch(prev,{mask,velocity,w,h,image},objects,checkColor) {
  const id=(rgba,i)=>decodeId(rgba[i],rgba[i+1],rgba[i+2]);
  const samples=[],v=velocity.rgba,packed=velocity.view==='velocity_packed';
  const scale=packed?2047:5100,zero=packed?2048:127.5,limit=packed?4095:255;
  let excluded;
  let compared=0,misses=0,clipped=0,outside=0,unmatched=0;
  // Compare only matching surface IDs. A one-pixel neighborhood tolerates
  // rasterization and velocity quantization without blurring the source.
  const color=checkColor?{compared:0,changed:0,threshold:16,samples:[]}:undefined;
  function matchColor(x,y,px,py,i,target) {
    const a=image.rgba,b=prev.a.rgba;
    let best=Infinity,nearest;
    for(let j=Math.max(0,py-1);j<=Math.min(h-1,py+1) && best;j++)
      for(let k=Math.max(0,px-1);k<=Math.min(w-1,px+1) && best;k++) {
        const q=4*(j*w+k);
        if(id(prev.mask.rgba,q)!==target) continue;
        const delta=Math.max(Math.abs(a[i]-b[q]),Math.abs(a[i+1]-b[q+1]),Math.abs(a[i+2]-b[q+2]));
        if(delta<best) {
          best=delta;
          nearest=q;
        }
      }
    if(!Number.isFinite(best)) return false;
    color.compared++;
    if(best>color.threshold) {
      color.changed++;
      if(color.samples.length<8) {
        const q=nearest,previous=[(q/4)%w,Math.floor(q/(4*w))];
        color.samples.push({x,y,id:target,previous,delta:best,
          rgb:Array.from(a.subarray(i,i+3)),matchedRgb:Array.from(b.subarray(q,q+3))});
      }
    }
    return true;
  }
  function covered(x,y,target) {
    if(id(prev.mask.rgba,4*(y*w+x))===target) return true;
    for(let j=Math.max(0,y-1);j<=Math.min(h-1,y+1);j++)
      for(let i=Math.max(0,x-1);i<=Math.min(w-1,x+1);i++)
        if(id(prev.mask.rgba,4*(j*w+i))===target) return true;
    return false;
  }
  for(const obj of objects) {
    const old=prev.byId.get(obj.id);
    if(!old || old.uid!==obj.uid || old.path!==obj.path) { unmatched+=obj.pixels; continue; }
    const [left,top,width,height]=obj.box;
    for(let y=top;y<top+height;y++) for(let x=left;x<left+width;x++) {
      const i=4*(y*w+x);
      if(id(mask.rgba,i)!==obj.id) continue;
      const r=v[i]+(packed?(v[i+2]&15)*256:0),g=v[i+1]+(packed?(v[i+2]>>4)*256:0);
      if(!r || !g || r===limit || g===limit) { clipped++; excluded??=[x,y]; continue; }
      const px=Math.round(x-(r-zero)*w/scale),py=Math.round(y+(g-zero)*h/scale);
      if(px<0 || py<0 || px>=w || py>=h) { outside++; excluded??=[x,y]; continue; }
      compared++;
      if(checkColor?matchColor(x,y,px,py,i,obj.id):covered(px,py,obj.id)) continue;
      misses++;
      if(samples.length<8) samples.push({x,y,id:obj.id,previous:[px,py],
        previousId:id(prev.mask.rgba,4*(py*w+px))});
    }
  }
  const total=compared+clipped+outside+unmatched;
  if(color) color.fraction=color.compared?color.changed/color.compared:null;
  return {from:prev.frame,view:velocity.view,color,compared,misses,clipped,outside,unmatched,excluded,
    coverage:total?compared/total:0,fraction:compared?misses/compared:null,samples};
}

// Measure changes only at a verified switch of the same visible mesh.
// The union includes pixels lost or gained around the silhouette.
function lodChanges(prev,capture,objects) {
  const changes=[];
  let compared=0;
  for(const obj of objects) {
    const old=prev.byId.get(obj.id);
    if(!old || old.uid!==obj.uid || old.path!==obj.path ||
       !Number.isInteger(old.lod) || !Number.isInteger(obj.lod)) continue;
    compared++;
    if(old.lod===obj.lod) continue;
    const [x,y,w,h]=obj.box,[u,v,r,s]=old.box;
    const left=Math.min(x,u),right=Math.max(x+w,u+r),top=Math.min(y,v),bottom=Math.max(y+h,v+s);
    const a=prev.mask.rgba,b=capture.mask.rgba;
    let pixels=0,silhouette=0,color=0;
    const samples=[];
    for(let row=top;row<bottom;row++) {
      for(let col=left,i=4*(row*capture.w+left);col<right;col++,i+=4) {
        const before=decodeId(a[i],a[i+1],a[i+2])===obj.id;
        const after=decodeId(b[i],b[i+1],b[i+2])===obj.id;
        if(!before && !after) continue;
        pixels++;
        if(before!==after) silhouette++;
        else {
          let delta=0;
          for(let c=0;c<3;c++) delta=Math.max(delta,Math.abs(prev.a.rgba[i+c]-capture.image.rgba[i+c]));
          if(delta<12) continue;
          color++;
        }
        if(samples.length<8) samples.push([col,row]);
      }
    }
    changes.push({id:obj.id,path:obj.path,from:old.lod,to:obj.lod,pixels,silhouette,color,
      fraction:(silhouette+color)/pixels,samples});
  }
  return {compared,changes};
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

const linear=Array.from({length:256},(_,i)=>{
  const c=i/255;
  return c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4;
});

// A black and a white render of the same glyphs cancel the backdrop,
// including the outline and shadow. Sample contrast in the normal image.
function measureInk(image,ink,box,frame,name,rule,issues) {
  const core=160;
  const [x,y,w,h]=box;
  const coverage=new Uint8Array(w*h);
  const lum=i=>.2126*linear[image.rgba[i]]+.7152*linear[image.rgba[i+1]]+.0722*linear[image.rgba[i+2]];
  const a=image.rgba,b=ink.black.rgba,c=ink.white.rgba;
  let variation=0,energy=0,corePixels=0,peak=0;
  for (let v=0;v<h;v++) for (let u=0;u<w;u++) {
    const n=v*w+u,i=((y+v)*image.w+x+u)*4;
    for (let j=i;j<i+3;j++) {
      if (c[j]+3<b[j] || a[j]<b[j]-3 || a[j]>c[j]+3)
        check(false,'Text controls differ outside the fill range','INVALID_INK',{name,frame,hotspot:[x+u,y+v]});
    }
    const value=coverage[n]=Math.max(0,Math.round((54*(c[i]-b[i])+183*(c[i+1]-b[i+1])+19*(c[i+2]-b[i+2]))/256));
    const dx=u?Math.abs(value-coverage[n-1]):0,dy=v?Math.abs(value-coverage[n-w]):0;
    variation+=dx+dy;
    energy+=dx*dx+dy*dy;
    peak=Math.max(peak,value);
    if (value>=core) corePixels++;
  }
  const groups=rule && strokeGroups(coverage,box,core);
  const ratios=[];
  for (let v=0;v<h;v++) for (let u=0;u<w;u++) {
    if (coverage[v*w+u]<core) continue;
    const i=((y+v)*image.w+x+u)*4,fg=lum(i);
    for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      for (let d=1;d<=3;d++) {
        const r=v+d*dy,s=u+d*dx;
        if (r<0 || r>=h || s<0 || s>=w) break;
        const value=coverage[r*w+s];
        if (value>=core) break;
        if (value>16) continue;
        const bg=lum(i+4*d*(dy*image.w+dx));
        const ratio=(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
        ratios.push(ratio);
        groups?.sample(v*w+u,r*w+s,ratio);
        break;
      }
    }
  }
  ratios.sort((a,b)=>a-b);
  return {sharpness:energy/Math.max(variation,1),contrastRatio:ratios[Math.floor(ratios.length/2)]??1,
    ink:{corePixels,edgeSamples:ratios.length,peak,
      ...(groups?{strokes:groups.report(rule,frame,name,issues)}:{})}};
}

function auditLabels(image,labels,expected,frame,issues,ink,reference) {
  const names=new Set(),rows=[];
  check(Array.isArray(labels),'Expected a label list','INVALID_REGION',{frame});
  for(const item of labels) {
    const {name,box,marker,strokeCheck,glyphCheck}=item??{};
    check(typeof name==='string' && name.length && !names.has(name) && Array.isArray(box) &&
      box.length===4 && box.every(Number.isSafeInteger) && box[2]>=10 && box[3]>=10 &&
      (marker===undefined || (Array.isArray(marker) && marker.length===2 && marker.every(Number.isSafeInteger))),
      'Invalid or duplicate label','INVALID_REGION',{frame,name});
    names.add(name);
    if(glyphCheck!==undefined){
      const {color,tolerance=40,radius=1,minPixels=12,minCoverage=0.9}=glyphCheck??{};
      check(glyphCheck && typeof glyphCheck==='object' && !Array.isArray(glyphCheck) &&
        Object.keys(glyphCheck).every(k=>Object.hasOwn(glyphSpec.properties,k)) &&
        Array.isArray(color) && color.length===3 && color.every(v=>Number.isInteger(v) && v>=0 && v<=255) &&
        Number.isInteger(tolerance) && tolerance>=0 && tolerance<=127 &&
        Number.isInteger(radius) && radius>=0 && radius<=2 &&
        Number.isSafeInteger(minPixels) && minPixels>=1 && Number.isFinite(minCoverage) &&
        minCoverage>0 && minCoverage<=1,'Invalid glyphCheck','INVALID_REGION',{frame,name});
      check(reference,'glyphCheck requires a reference image','MISSING_REFERENCE',{frame,name});
    }
    if(strokeCheck!==undefined){
      const {minEdges=12,minContrast=4.5}=strokeCheck??{};
      check(strokeCheck && typeof strokeCheck==='object' && !Array.isArray(strokeCheck) &&
        Object.keys(strokeCheck).every(k=>Object.hasOwn(strokeSpec.properties,k)) &&
        Number.isSafeInteger(minEdges) && minEdges>0 && Number.isFinite(minContrast) &&
        minContrast>1 && minContrast<=21,'Invalid strokeCheck','INVALID_REGION',{frame,name});
      check(ink,'strokeCheck requires black and white text controls','INVALID_INK',{frame,name});
    }
    const markerMetrics=item.markerCheck===undefined?undefined:
      measureMarker(image,linear,marker,item.markerCheck,frame,name,issues);
    const [x,y,w,h]=box;
    if(x<0 || y<0 || x+w>image.w || y+h>image.h) {
      issues.push({frame,name,issue:'cropped label',box});
      continue;
    }
    let metrics;
    if (ink) {
      metrics=measureInk(image,ink,box,frame,name,strokeCheck,issues);
      if (!metrics.ink.corePixels) issues.push({frame,name,issue:metrics.ink.peak?'weak glyphs':'missing glyphs',box});
    } else {
      // Ignore box borders, which can look sharp even around blurred glyphs.
      const {sharpness}=measure(image,[x+3,y+2,w-6,h-4]);
      const values=new Float32Array((w-6)*(h-4));
      let n=0;
      for(let v=y+2;v<y+h-2;v++) for(let u=x+3;u<x+w-3;u++) {
        const i=4*(v*image.w+u),p=image.rgba;
        values[n++]=.2126*linear[p[i]]+.7152*linear[p[i+1]]+.0722*linear[p[i+2]];
      }
      values.sort();
      const contrastRatio=(values[Math.floor(.95*n)]+.05)/(values[Math.floor(.05*n)]+.05);
      metrics={sharpness,contrastRatio};
    }
    if(glyphCheck) metrics.glyphs=glyphCoverage(image,reference,box,glyphCheck,frame,name,issues);
    const {sharpness,contrastRatio}=metrics;
    rows.push({name,box,marker,markerMetrics,...metrics});
    if(sharpness<66) issues.push({frame,name,issue:'soft label',observed:sharpness,limit:66});
    if(contrastRatio<4.5) issues.push({frame,name,issue:'low label contrast',observed:contrastRatio,limit:4.5});
    if(marker) {
      const [a,b]=marker;
      const distance=Math.hypot(Math.max(x-a,a-x-w,0),Math.max(y-b,b-y-h,0));
      if(a<0 || b<0 || a>=image.w || b>=image.h) {
        if(!item.markerCheck) issues.push({frame,name,issue:'offscreen marker',marker});
      }
      else if(distance>h) issues.push({frame,name,issue:'detached marker',observed:distance,limit:h});
    }
  }
  for(const [i,{name,box:[x,y,w,h]}] of rows.entries()) {
    for(const [j,other] of rows.entries()) {
      const [u,v,a,b]=other.box;
      if(j>i && x<u+a && u<x+w && y<v+b && v<y+h)
        issues.push({frame,name,issue:'label overlap',other:other.name});
      if(other.marker) {
        const [mx,my]=other.marker;
        if(x<=mx && mx<x+w && y<=my && my<y+h)
          issues.push({frame,name,issue:'covered marker',other:other.name});
      }
    }
  }
  if(expected!==undefined) {
    check(Array.isArray(expected) && expected.every(n=>typeof n==='string' && n.length) &&
      new Set(expected).size===expected.length,'Invalid expected label names','INVALID_REGION',{frame});
    for(const name of expected) if(!names.has(name)) issues.push({frame,name,issue:'missing label'});
    for(const name of names) if(!expected.includes(name)) issues.push({frame,name,issue:'unexpected label'});
  }
  return rows;
}

// Compare the displayed image with a matched render that bypasses bloom.
// Count positive lift separately from loss or reversal of existing edges.
function bloomImpact({image,bloomOff,mask,w,materialMask,materials},objects,[x,y,width,height],material) {
  const a=image.rgba,b=bloomOff.rgba;
  const ids=objects && new Set(objects.map(o=>o.id));
  const m=mask?.rgba,binding=materialMask?.rgba;
  const slots=material===undefined ? null : new Set(materials.filter(v=>v.name===material).map(v=>v.id));
  // Check both endpoints so that a boundary between finishes on a single
  // mesh cannot register as detail on either finish.
  const inside=i=>(!ids || ids.has(decodeId(m[i],m[i+1],m[i+2]))) &&
    (!slots || slots.has(decodeId(binding[i],binding[i+1],binding[i+2])));
  const luma=(v,i)=>(54*v[i]+183*v[i+1]+19*v[i+2]+128)>>8;
  const point=i=>[i/4%w,Math.floor(i/4/w)];
  let pixels=0,lifted=0,peak=0,hotspot=null,edges=0,lost=0,worst=null;
  function edge(i,j) {
    if(!inside(j)) return;
    const contrast=luma(b,i)-luma(b,j);
    const before=Math.abs(contrast);
    if(before<24) return;
    edges++;
    const after=(luma(a,i)-luma(a,j))*Math.sign(contrast);
    if(after*2>before) return;
    lost++;
    if(!worst || before-after>worst.before-worst.after)
      worst={pixel:point(i),neighbor:point(j),before,after};
  }
  for(let row=y;row<y+height;row++) for(let col=x;col<x+width;col++) {
    const i=4*(row*w+col);
    if(!inside(i)) continue;
    pixels++;
    const lift=luma(a,i)-luma(b,i);
    if(lift>=16) lifted++;
    if(lift>peak) { peak=lift; hotspot=[col,row]; }
    if(col>x) edge(i,i-4);
    if(row>y) edge(i,i-4*w);
  }
  return {pixels,lifted,spread:lifted/pixels,peak,hotspot,edges,lost,washout:edges?lost/edges:null,worst};
}

// Removing the named subtree must expose the same subject silhouette plus
// pixels previously occupied by that subtree. Reject unrelated changes.
function shadowDelta(a,b,i) {
  return (54*(b[i]-a[i])+183*(b[i+1]-a[i+1])+19*(b[i+2]-a[i+2]))/256;
}

// Restrict this check to meshes expected to have no visible self-shadow,
// such as flat slabs. Other objects in the bounding box are not evidence.
function selfShadow({image,casterOff,mask,objects,w},region,[x,y,width,height]) {
  const ids=new Set(objects.filter(o=>o.path===region.node).map(o=>o.id));
  const delta=region.minShadowDelta??8;
  let total=0,pixels=0,peak=0,hotspot=null;
  for(let row=y;row<y+height;row++) for(let col=x;col<x+width;col++) {
    const i=4*(row*w+col),m=mask.rgba;
    if(!ids.has(decodeId(m[i],m[i+1],m[i+2]))) continue;
    total++;
    const increase=shadowDelta(image.rgba,casterOff.rgba,i);
    if(increase>=delta) pixels++;
    if(increase>peak) {peak=increase;hotspot=[col,row];}
  }
  return {pixels,total,delta,fraction:pixels/total,peak,hotspot};
}

// One replay suppresses only this mesh's cast_shadow. Search from the
// bottom quarter of its visible silhouette in eight-connected pixel rings.
// Restrict the destination to the receiver, without treating an intervening
// foreground object as extra distance. Adjacent pixels have zero gap.
function shadowContact(capture,region,box) {
  const {mask,image,objects,casterOff,w,h}=capture;
  const {node,shadowReceiver:receiver,minShadowDelta:delta=8}=region;
  const sources=new Set(objects.filter(o=>o.path===node).map(o=>o.id));
  const targets=new Set(objects.filter(o=>o.path===receiver || o.path?.startsWith(receiver+'/')).map(o=>o.id));
  const status={receiver,delta,gap:null,pixel:null};
  if(!targets.size) return {...status,reason:'receiver hidden'};
  const [x,y,width,height]=box;
  const seen=new Uint8Array(w*h), queue=new Uint32Array(w*h);
  const ids=mask.rgba, a=image.rgba, b=casterOff.rgba;
  const owner=k=>decodeId(ids[4*k],ids[4*k+1],ids[4*k+2]);
  let tail=0;
  for(let col=x;col<x+width;col++) {
    for(let row=y+height-1;row>=y+Math.floor(.75*height);row--) {
      const k=row*w+col;
      if(!sources.has(owner(k))) continue;
      seen[k]=1;
      queue[tail++]=k;
      break;
    }
  }
  if(!tail) return {...status,reason:'caster hidden'};
  function darker(k) {
    if(!targets.has(owner(k))) return false;
    return shadowDelta(a,b,4*k)>=delta;
  }
  for(let head=0,gap=0;head<tail;gap++) {
    const end=tail;
    while(head<end) {
      const k=queue[head++], px=k%w,py=Math.floor(k/w);
      for(let v=Math.max(0,py-1);v<=Math.min(h-1,py+1);v++)
        for(let u=Math.max(0,px-1);u<=Math.min(w-1,px+1);u++) {
          const j=v*w+u;
          if(seen[j]) continue;
          seen[j]=1;
          queue[tail++]=j;
          if(!darker(j)) continue;
          // Reject isolated changes from post-processing and rounding.
          let support=0;
          for(let r=Math.max(0,v-1);r<=Math.min(h-1,v+1);r++)
            for(let c=Math.max(0,u-1);c<=Math.min(w-1,u+1);c++) if(darker(r*w+c)) support++;
          if(support>=5) return {...status,gap,pixel:[u,v],support};
        }
    }
  }
  return {...status,reason:'no supported shadow'};
}

function changedFraction(a,b,[x,y,w,h]) {
  let changed=0;
  for(let row=y;row<y+h;row++) for(let col=x;col<x+w;col++) {
    const i=4*(row*a.w+col);
    for(let k=i;k<i+3;k++) if(Math.abs(a.rgba[k]-b.rgba[k])>16) {
      changed++;
      break;
    }
  }
  return changed/(w*h);
}

// Explicit quality floors are useful when no approved reference exists.
// Keep the units identical to measure() and report thresholds in those units.
const limits=[
  ['minContrast','contrast',255,'low contrast'],
  ['minSharpness','sharpness',255,'soft detail'],
  ['minSaturation','saturation',255,'low saturation'],
  ['maxClipped','clipped',1,'excess clipping'],
  ['maxCrushed','crushed',1,'crushed blacks'],
  ['maxHighlights','highlights',1,'clipped highlights'],
  ['minHeight','height',1,'small subject'],
  ['margin','margin',Infinity,'tight framing'],
];

// Look up only the reported pixels in the already validated capture. A
// material shared by several objects can occupy different slots on each.
function attachEvidence(issues,capture,image,prev) {
  const objects=new Map(capture?.objects?.map(o=>[o.id,o]));
  const materials=new Map(capture?.materials?.map(m=>[m.id,m]));
  function sample([x,y]) {
    const i=4*(image.w*y+x);
    const id=mask=>decodeId(mask.rgba[i],mask.rgba[i+1],mask.rgba[i+2]);
    const pixel={x,y,rgb:Array.from(image.rgba.subarray(i,i+3))};
    if(capture?.mask) {
      pixel.objectId=id(capture.mask);
      pixel.path=objects.get(pixel.objectId)?.path??null;
    }
    if(capture?.materialMask) {
      pixel.materialId=id(capture.materialMask);
      const material=materials.get(pixel.materialId);
      pixel.material=material?.name??null;
      if(material) {
        pixel.map=material.map;
        pixel.normalMap=material.normalMap;
      }
      if(pixel.objectId && material?.bindings)
        pixel.materialSlots=material.bindings.filter(b=>b.objectId===pixel.objectId).map(b=>b.slot);
    }
    return pixel;
  }
  for(const issue of issues) {
    const samples=issue.samples??issue.change?.samples;
    const points=issue.points??issue.pairs?.flat()??(issue.hotspot?[issue.hotspot,issue.neighbor].filter(Boolean):
      samples?.map(p=>Array.isArray(p)?p:[p.x,p.y]));
    if(points?.length) {
      issue.hotspot??=points[0];
      issue.evidence=points.map(sample);
      if(prev && issue.from===prev.frame) for(const [index,pixel] of issue.evidence.entries()) {
        const point=issue.plane?.previousPoints?.[index];
        if(point) pixel.previousPoint=point;
        const [x,y]=point??[pixel.x,pixel.y];
        const i=4*(prev.a.w*y+x);
        pixel.previousRgb=Array.from(prev.a.rgba.subarray(i,i+3));
      }
    }
  }
}

// Recover the four observations that triggered the first reported pixel.
// Only the region metadata is needed, even with repeated frames. The
// region-wide earliest start may belong to a different pixel or channel.
function flickerSequence(flicker,frames,plan,base,name,box) {
  const {packed,...signal}=flicker.first;
  const last=frames.length,second=last-1-(packed&15),first=second-1-(packed>>4);
  const pixel=flicker.samples[0];
  const [x,y]=Array.isArray(pixel)?pixel:[pixel.x,pixel.y];
  const observations=[first-1,first,second,last].map((index,i)=>{
    const pair=plan.frames[index];
    const prior=index===last?box:frames[index].regions.find(r=>r.name===name).box;
    const u=x-box[0]+prior[0],v=y-box[1]+prior[1];
    const point={frame:pair.frame,x:u,y:v};
    if(pixel.ids) point.objectId=pixel.ids[i%2];
    if(pair.capture!==undefined) {
      point.backend=pair.backend;
      point.probe=['probe',resolve(base,pair.capture),String(u),String(v)];
    } else point.actual=pair.actual;
    if(pair.reference!==undefined) point.reference=pair.reference;
    return point;
  });
  return {...signal,observations};
}

export function audit(file) {
  return auditPlan(read(file),dirname(file));
}

function validWindows(sizes) {
  return Array.isArray(sizes) && sizes.length>0 && sizes.length<=tilingWindows.length &&
    sizes.every((n,i)=>tilingWindows.includes(n) && (!i || n>sizes[i-1]));
}

function validMotifScales(scales) {
  return Array.isArray(scales) && scales.length>0 && scales.length<=4 &&
    scales.every((n,i)=>Number.isInteger(n) && n>=1 && n<=4 && (!i || n>scales[i-1]));
}

export function auditPlan(plan,base,load=readImage) {
  check(plan?.version===1 && Array.isArray(plan.frames) && plan.frames.length,'Expected version 1 and frame pairs');
  check(plan.motionMotifs===undefined || typeof plan.motionMotifs==='boolean','Expected boolean motionMotifs');
  check(plan.motifScales===undefined || validMotifScales(plan.motifScales),
    'Expected motifScales in increasing order from 1 to 4');
  check(plan.motifs===undefined || typeof plan.motifs==='boolean','Expected boolean motifs');
  check(plan.tilingWindows===undefined || validWindows(plan.tilingWindows),
    'Expected increasing tilingWindows from '+tilingWindows.join(', '));
  check(plan.tilingPlane===undefined,'tilingPlane belongs on a region');
  check(plan.tiling===undefined || typeof plan.tiling==='boolean','Expected boolean tiling');
  check(plan.seams===undefined || typeof plan.seams==='boolean','Expected boolean seams');
  check(plan.motionTiling===undefined || typeof plan.motionTiling==='boolean','Expected boolean motionTiling');
  const frames=[],issues=[];
  const histories=new Map(),alternations=new Map(),lodChecked=new Map();
  const velocityChecked=new Map();
  const weakRequested=Array.isArray(plan.regions) && plan.regions.some(r=>r?.weakOutline!==undefined);
  const velocityRequested=Array.isArray(plan.regions) && plan.regions.some(r=>r?.maxVelocityMismatch!==undefined);
  let needsMotion=false,checkedMotion=false;
  let prev;
  for(const pair of plan.frames) {
    const firstIssue=issues.length;
    const frame=pair?.frame;
    let capture;
    if(pair?.capture!==undefined) {
      check(load===readImage && typeof pair.capture==='string' && pair.actual===undefined,
        'Use a capture directory instead of actual for a scene check','INVALID_CAPTURE',{frame});
      capture=subjectCapture(resolve(base,pair.capture),pair.backend,frame,weakRequested,velocityRequested);
    }
    check(Number.isSafeInteger(frame) && frame>=0 && (!prev || prev.frame<frame) &&
      (capture || typeof pair.actual==='string') && (pair.reference===undefined || typeof pair.reference==='string'),'Expected increasing frames with actual and reference paths');
    const a=capture?.image??load(resolve(base,pair.actual),frame);
    const b=pair.reference===undefined?null:load(resolve(base,pair.reference),frame);
    check(!capture || (a.w===capture.w && a.h===capture.h),'Object mask resolution differs','RESOLUTION',{frame});
    check(!b || (a.w===b.w && a.h===b.h),'Reference resolution differs','RESOLUTION',{frame});
    const labels=pair.labels===undefined ? plan.labels : pair.labels;
    const expected=pair.expectedLabels===undefined ? plan.expectedLabels : pair.expectedLabels;
    let ink;
    if (pair.ink!==undefined) {
      check(Array.isArray(labels) && labels.length && typeof pair.ink?.black==='string' &&
        typeof pair.ink?.white==='string' && pair.ink.black && pair.ink.white,
        'Text controls require labels and black and white paths','INVALID_INK',{frame});
      ink={black:load(resolve(base,pair.ink.black),frame),white:load(resolve(base,pair.ink.white),frame)};
      check(Object.values(ink).every(c=>c.w===a.w && c.h===a.h),'Text control resolution differs','RESOLUTION',{frame});
    }
    const labelRows=labels!==undefined || expected!==undefined ?
      auditLabels(a,labels===undefined ? [] : labels,expected,frame,issues,ink,b) : undefined;
    const markers=pair.markers===undefined?plan.markers:pair.markers;
    const markerRows=markers===undefined?undefined:auditMarkers(a,linear,markers,frame,issues);
    const annotationsOnly=!b && !plan.motifs && !plan.motionMotifs && !plan.tiling && !plan.motionTiling && !plan.seams && (markerRows?.length || labels?.length || expected?.length);
    const regions=plan.regions ?? (annotationsOnly ? [] : [{name:'screen',box:[0,0,a.w,a.h]}]);
    check(Array.isArray(regions) && (regions.length || (annotationsOnly && plan.regions===undefined)),'Expected at least one region');
    const boxes=pair.boxes===undefined ? {} : pair.boxes;
    check(boxes && typeof boxes==='object' && !Array.isArray(boxes),
      'Expected named region boxes','INVALID_REGION',{frame});
    const planes=pair.planes===undefined ? {} : pair.planes;
    check(planes && typeof planes==='object' && !Array.isArray(planes),
      'Expected named plane corners','INVALID_REGION',{frame});
    const tracked=new Map();
    const results=[],names=new Set();
    for(const region of regions) {
      const name=region?.name;
      if(region?.flickerHold!==undefined)
        check((region.maxShimmer!==undefined || region.maxObjectFlicker!==undefined) && Number.isInteger(region.flickerHold) &&
          region.flickerHold>=0 && region.flickerHold<=15,
          'flickerHold needs maxShimmer or maxObjectFlicker and an integer from 0 to 15','INVALID_REGION',{frame,name});
      if(region?.maxShimmer!==undefined) {
        check(Number.isFinite(region.maxShimmer) && region.maxShimmer>=0 && region.maxShimmer<=1,
          'maxShimmer expects a fraction from 0 to 1','INVALID_REGION',{frame,name});
        if(!histories.has(name)) histories.set(name,{});
      }
      if(region?.maxObjectFlicker!==undefined) {
        check(Number.isFinite(region.maxObjectFlicker) && region.maxObjectFlicker>=0 && region.maxObjectFlicker<=1,
          'maxObjectFlicker expects a fraction from 0 to 1','INVALID_REGION',{frame,name});
        check(capture?.mask,'Capture --views object_id to check maxObjectFlicker','INVALID_CAPTURE',{frame,name});
        if(!alternations.has(name)) alternations.set(name,{});
      }
      let box=Object.hasOwn(boxes,name) ? boxes[name] : region?.box;
      if(region?.presence!==undefined)
        check(region.node===undefined && region.material===undefined,
          'Use a screen box for presence','INVALID_REGION',{frame,name});
      const checks=maps.filter(([key])=>region?.[key]!==undefined);
      for(const [key,field,view,max] of checks) {
        check(capture?.[field],'Capture --views '+view+' to check '+key,'INVALID_CAPTURE',{frame,name});
        check(Number.isSafeInteger(region[key]) && region[key]>=0 && region[key]<=max,
          'Expected '+key+' between 0 and '+max,'INVALID_REGION',{frame,name});
      }
      let pixels,surface,objects,blocked,outline,sizes,sizeAnchor;
      const obstructionCheck=region?.maxObstruction!==undefined || region?.occluder!==undefined;
      const inspect=region?.material!==undefined || region?.requireMap!==undefined || region?.requireNormalMap!==undefined;
      const bloom=region?.maxBloomSpread!==undefined || region?.maxBloomWashout!==undefined;
      if(bloom) {
        check(capture?.bloomOff,'Capture --views bloom_off to check bloom','INVALID_CAPTURE',{frame,name});
        check([region.maxBloomSpread,region.maxBloomWashout].every(limit=>
          limit===undefined || (Number.isFinite(limit) && limit>=0 && limit<=1)),
          'Bloom checks expect fractions from 0 to 1','INVALID_REGION',{frame,name});
      }
      const contactCheck=region?.maxShadowGap!==undefined || region?.shadowReceiver!==undefined;
      const selfCheck=region?.maxSelfShadow!==undefined;
      const shadow=contactCheck || selfCheck || region?.minShadowDelta!==undefined;
      const sizeCheck=region?.minWorldSize!==undefined || region?.maxWorldSize!==undefined || region?.sizeRatio!==undefined;
      if(sizeCheck) {
        const {minWorldSize:min,maxWorldSize:max}=region;
        check(!shadow && typeof region.node==='string' && [min,max].every(v=>v===undefined || dimensions(v)) &&
          (!min || !max || min.every((v,k)=>v<=max[k])),
          'World size requires a node and ordered nonnegative XYZ bounds','INVALID_REGION',{frame,name});
        check(capture?.mask,'Capture --views object_id to measure world size','INVALID_CAPTURE',{frame,name});
        if(region.sizeRatio!==undefined) sizeAnchor=sizeReference(region.sizeRatio,capture,frame,name);
      }
      if(shadow) {
        const receiver=region.shadowReceiver,delta=region.minShadowDelta??8;
        check((contactCheck || selfCheck) && !inspect && typeof region.node==='string' &&
          Number.isSafeInteger(delta) && delta>=1 && delta<=255,
          'Expected a mesh node, a shadow check and optional minShadowDelta in 1..255','INVALID_REGION',{frame,name});
        if(contactCheck) check(typeof receiver==='string' && receiver.startsWith('/root/') &&
          !receiver.endsWith('/') && receiver!==region.node && !region.node.startsWith(receiver+'/') &&
          !receiver.startsWith(region.node+'/') && Number.isSafeInteger(region.maxShadowGap) && region.maxShadowGap>=0,
          'Expected a separate shadowReceiver and maxShadowGap in pixels','INVALID_REGION',{frame,name});
        if(selfCheck) check(Number.isFinite(region.maxSelfShadow) && region.maxSelfShadow>=0 && region.maxSelfShadow<=1,
          'maxSelfShadow expects a fraction from 0 to 1','INVALID_REGION',{frame,name});
        check(capture?.casterOff && capture.caster===region.node,
          'Capture caster_off with --caster matching the node','INVALID_CAPTURE',{frame,name});
      }
      if(region?.maxLodLevel!==undefined)
        check(!inspect && !shadow && typeof region.node==='string' && Number.isSafeInteger(region.maxLodLevel) &&
          region.maxLodLevel>=0,'maxLodLevel expects a node and nonnegative integer without material or shadow filters',
          'INVALID_REGION',{frame,name});
      if(region?.maxReprojectedChange!==undefined)
        check(region.maxVelocityMismatch!==undefined && Number.isFinite(region.maxReprojectedChange) &&
          region.maxReprojectedChange>=0 && region.maxReprojectedChange<=1,
          'maxReprojectedChange needs maxVelocityMismatch and a fraction from 0 to 1','INVALID_REGION',{frame,name});
      if(region?.minVelocityCoverage!==undefined)
        check(region.maxVelocityMismatch!==undefined && Number.isFinite(region.minVelocityCoverage) &&
          region.minVelocityCoverage>=0 && region.minVelocityCoverage<=1,
          'minVelocityCoverage needs maxVelocityMismatch and a fraction from 0 to 1','INVALID_REGION',{frame,name});
      if(region?.maxVelocityMismatch!==undefined) {
        check(!inspect && !shadow && typeof region.node==='string' && Number.isFinite(region.maxVelocityMismatch) &&
          region.maxVelocityMismatch>=0 && region.maxVelocityMismatch<=1,
          'maxVelocityMismatch expects a node and a fraction from 0 to 1 without material or shadow filters',
          'INVALID_REGION',{frame,name});
        check(capture?.velocity,'Capture object_id with velocity or velocity_packed','INVALID_CAPTURE',{frame,name});
        if(!velocityChecked.has(name)) velocityChecked.set(name,false);
      }
      if(region?.maxLodPop!==undefined) {
        check(!inspect && typeof region.node==='string' && Number.isFinite(region.maxLodPop) &&
          region.maxLodPop>=0 && region.maxLodPop<=1,'maxLodPop expects a node and a fraction from 0 to 1 without a material filter',
          'INVALID_REGION',{frame,name});
        if(!lodChecked.has(name)) lodChecked.set(name,false);
      }
      if(inspect) {
        check((region.material===undefined || (typeof region.material==='string' && region.material.trim())) &&
          [region.requireMap,region.requireNormalMap].every(v=>v===undefined || typeof v==='boolean'),
          'Expected a material name and boolean texture requirements','INVALID_REGION',{frame,name});
        check(capture?.mask && capture.materialMask,'Capture --views object_id,material_id for material checks','INVALID_CAPTURE',{frame,name});
      }
      const edgeChecks=[['minEdgeGap','meanLumaGap','weak silhouette'],['minEdgeGapP10','p10LumaGap','weak outline detail'],
        ['minChannelGap','meanMaxChannelGap','weak outline color','weakestChannel'],
        ['minChannelGapP10','p10MaxChannelGap','weak outline color detail','weakestChannel']]
        .filter(([key])=>region?.[key]!==undefined);
      for(const [key] of edgeChecks) check(!inspect && !shadow && typeof region.node==='string' &&
        Number.isFinite(region[key]) && region[key]>=0 && region[key]<=255,
        key+' expects an object subtree and a displayed edge gap from 0 to 255','INVALID_REGION',{frame,name});
      const weak=region?.weakOutline;
      if(weak!==undefined) check(!inspect && !shadow && typeof region.node==='string' &&
        weak && Number.isInteger(weak.below) && weak.below>=1 && weak.below<=255 &&
        Number.isSafeInteger(weak.maxConnected) && weak.maxConnected>=0 &&
        Object.keys(weak).every(k=>k==='below'||k==='maxConnected'),
        'weakOutline needs a node, integer below from 1 to 255 and nonnegative integer maxConnected','INVALID_REGION',{frame,name});
      const edgeAgainst=region?.edgeAgainst;
      if(edgeAgainst!==undefined)
        check((weak || edgeChecks.length) && (edgeAgainst===0 || (typeof edgeAgainst==='string' &&
          edgeAgainst.startsWith('/root/') && !edgeAgainst.endsWith('/') && edgeAgainst!==region.node &&
          !edgeAgainst.startsWith(region.node+'/') && !region.node.startsWith(edgeAgainst+'/'))),
          'edgeAgainst requires an outline limit and a separate node path or background ID 0','INVALID_REGION',{frame,name});
      if(obstructionCheck) check(!inspect && !shadow && typeof region.node==='string',
        'Obstruction requires a node without a material or shadow filter','INVALID_REGION',{frame,name});
      if(inspect || region?.node!==undefined || region?.minPixels!==undefined) {
        const node=region.node, min=region.minPixels??1;
        check(capture?.objects && typeof name==='string' && name.length && !names.has(name) && typeof node==='string' &&
          node.startsWith('/root/') && !node.endsWith('/') && box===undefined &&
          Number.isSafeInteger(min) && min>0,'Expected a captured node and a positive pixel count','INVALID_REGION',{frame,name});
        objects=capture.objects.filter(obj=>obj.path===node || (!shadow && obj.path?.startsWith(node+'/')));
        if(inspect) {
          surface=materialCoverage(capture,objects,region.material);
          ({pixels,box}=surface);
          for(const [key,field,issue] of [['requireMap','missingMap','missing color map'],['requireNormalMap','missingNormalMap','missing normal map']])
            if(region[key] && surface[field]) issues.push({frame,name,node,issue,observed:surface[field],limit:0,hotspot:surface.hotspots[field]});
        } else {
          let left=a.w,top=a.h,right=0,bottom=0;
          pixels=0;
          for(const obj of objects) {
            const [x,y,w,h]=obj.box;
            left=Math.min(left,x); top=Math.min(top,y);
            right=Math.max(right,x+w); bottom=Math.max(bottom,y+h);
            pixels+=obj.pixels;
          }
          box=[left,top,right-left,bottom-top];
        }
        if(sizeCheck && pixels) sizes=measureSizes(region,objects,surface,capture,frame,issues,sizeAnchor);
        if((weak || edgeChecks.length) && pixels) {
          outline=silhouette(capture,objects,{edgeAgainst,weakGap:weak?.below});
          if(weak && (outline.weakOutline.largest>weak.maxConnected || (!outline.edges && !edgeChecks.length))) {
            const {largest,sample}=outline.weakOutline;
            issues.push({frame,name,node,edgeAgainst,issue:outline.edges?'connected weak outline':'no visible boundary',
              observed:outline.edges?largest:null,limit:weak.maxConnected,below:weak.below,
              hotspot:sample?.inside,neighbor:sample?.outside});
          }
          for(const [key,field,issue,point='weakest'] of edgeChecks) {
            const pair=outline[point];
            if(!outline.edges || outline[field]<region[key])
              issues.push({frame,name,node,edgeAgainst,issue:outline.edges?issue:'no visible boundary',
                observed:outline[field],limit:region[key],hotspot:pair?.inside,neighbor:pair?.outside});
            if(!outline.edges) break;
          }
        }
        if(obstructionCheck) {
          blocked=obstruction(capture,region,frame);
          if(blocked.fraction>region.maxObstruction) issues.push({frame,name,node,occluder:region.occluder,
            issue:'camera obstruction',observed:blocked.fraction,limit:region.maxObstruction,hotspot:blocked.pixel});
        }
        if(pixels<min) issues.push({frame,name,node,issue:'insufficient visible pixels',
          observed:pixels,limit:min,meshes:meshVisibility(capture,node)});
        if(!pixels) { names.add(name); results.push({name,node,pixels,box:null,obstruction:blocked}); continue; }
      }
      check(typeof name==='string' && name.length && !names.has(name) && Array.isArray(box) && box.length===4 &&
        box.every(Number.isSafeInteger) && Math.min(...box)>=0 && Math.min(box[2],box[3])>=(pixels?1:2) &&
        box[0]+box[2]<=a.w && box[1]+box[3]<=a.h,'Invalid or duplicate region','INVALID_REGION',{frame,name});
      names.add(name);
      const seams=region.seams===undefined ? plan.seams??false : region.seams;
      check(typeof seams==='boolean' && (!seams || Math.min(box[2],box[3])>=32),
        'Seams expects a boolean and at least 32 pixels per side','INVALID_REGION',{frame,name});
      const motifs=region.motifs===undefined ? plan.motifs??false : region.motifs;
      const moving=region.motionMotifs===undefined ? plan.motionMotifs??false : region.motionMotifs;
      const scales=region.motifScales===undefined?plan.motifScales:region.motifScales;
      check(scales===undefined || (validMotifScales(scales) &&
        (!(motifs || moving) || Math.min(box[2],box[3])>=24*scales.at(-1)+1)),
        'Expected increasing motifScales from 1 to 4 fitting the region','INVALID_REGION',{frame,name});
      check(typeof motifs==='boolean' && typeof moving==='boolean' && (!(motifs || moving) || Math.min(box[2],box[3])>=25),
        'Motifs expects a boolean and at least 25 pixels per side','INVALID_REGION',{frame,name});
      const tiling=region.tiling===undefined ? plan.tiling??false : region.tiling;
      const motion=region.motionTiling===undefined ? plan.motionTiling??false : region.motionTiling;
      check(typeof tiling==='boolean' && typeof motion==='boolean' && (!(tiling || motion) || Math.min(box[2],box[3])>=24),
        'Tiling expects a boolean and at least 24 pixels per side','INVALID_REGION',{frame,name});
      const spec=region.tilingPlane;
      const follow=spec?.tracked===true;
      check(spec?.tracked===undefined || (follow && spec.corners===undefined && Object.hasOwn(planes,name)),
        'A tracked tilingPlane requires corners in frames[].planes for every frame and no fixed corners','INVALID_REGION',{frame,name});
      const plane=spec===undefined ? null : tilingPlane(follow?{size:spec.size,corners:planes[name]}:spec,box);
      if(follow) tracked.set(name,plane);
      check(region.tilingPlane===undefined || (plane && (tiling || motion)),
        'tilingPlane needs tiling or motionTiling, a clockwise convex quad inside the region (12px minimum clearance) and a size from 24 to 1024 per axis with at most 2x enlargement','INVALID_REGION',{frame,name});
      const windows=region.tilingWindows===undefined?plan.tilingWindows:region.tilingWindows;
      check(region.tilingWindows===undefined || (validWindows(windows) && (tiling || motion)),
        'Use increasing tilingWindows with tiling or motionTiling','INVALID_REGION',{frame,name});
      const scan=plane ? plane(a,windows,follow?prev?.tracked.get(name):undefined) : previous=>localizedRepetition(a,box,previous,windows);
      const thresholds=limits.filter(([key])=>Object.hasOwn(region,key));
      if(region.presence!==undefined)
        check(validPresence(region.presence,box[2]*box[3]),'Invalid presence rule','INVALID_REGION',{frame,name});
      check(region.presence || b || pixels || bloom || seams || motifs || moving || tiling || motion || histories.has(name) || alternations.has(name) || checks.length || thresholds.length,'Region needs a reference or explicit checks','MISSING_REFERENCE',{frame,name});
      const actual=measure(a,box),result={name,box,actual};
      if(region.presence) {
        const presence=measurePresence(a,box,region.presence);
        check(presence,'Expected opaque presence pixels','INVALID_REGION',{frame,name});
        result.presence=presence;
        if(presence.matches<region.presence.minPixels)
          issues.push({frame,name,box,issue:'insufficient matching pixels',observed:presence.matches,
            limit:region.presence.minPixels,bounds:presence.bounds});
      }
      if(region.maxLodLevel!==undefined) {
        const levels=new Map();
        for(const obj of objects) {
          check(Number.isSafeInteger(obj.lod) && obj.lod>=0,
            'Missing LOD for a visible mesh','MISSING_LOD',{frame,name,path:obj.path,id:obj.id});
          levels.set(obj.lod,(levels.get(obj.lod)??0)+obj.pixels);
          if(obj.lod>region.maxLodLevel) {
            // A box may contain another mesh. Its first row has at least
            // one verified pixel of this object, even for a hollow shape.
            const [left,y,width]=obj.box,mask=capture.mask.rgba;
            for(let x=left;x<left+width;x++) {
              const i=4*(y*capture.w+x);
              if(decodeId(mask[i],mask[i+1],mask[i+2])!==obj.id) continue;
              issues.push({frame,name,issue:'coarse mesh',path:obj.path,id:obj.id,pixels:obj.pixels,
                box:obj.box,observed:obj.lod,limit:region.maxLodLevel,hotspot:[x,y]});
              break;
            }
          }
        }
        result.lodLevels=[...levels].sort(([a],[b])=>a-b).map(([level,pixels])=>({level,pixels}));
      }
      if(blocked) result.obstruction=blocked;
      if(outline) result.silhouette=outline;
      if(sizes) result.sizes=sizes;
      if(pixels) Object.assign(result,{node:region.node,pixels});
      if(surface) Object.assign(result,{material:region.material,missingMap:surface.missingMap,missingNormalMap:surface.missingNormalMap});
      for(const [key,field,,,summarize,issue] of checks) {
        const {peak,hotspot}=result[field]=summarize(capture[field],box);
        if(peak>region[key]) issues.push({frame,name,issue,observed:peak,limit:region[key],hotspot});
      }
      results.push(result);
      const flag=(issue,observed,limit)=>issues.push({frame,name,issue,observed,limit});
      for(const [key,metric,max,issue] of thresholds) {
        const limit=region[key];
        check(Number.isFinite(limit) && limit>=0 && limit<=max && (key!=='margin' || Number.isSafeInteger(limit)),
          'Invalid '+key,'INVALID_REGION',{frame,name});
        const [x,y,w,h]=box;
        if(metric==='height') actual.height=h/a.h;
        if(metric==='margin') actual.margin=Math.min(x,y,a.w-x-w,a.h-y-h);
        const observed=actual[metric];
        if(key.startsWith('max') ? observed>limit : observed<limit) flag(issue,observed,limit);
      }
      if(bloom) {
        const effect=result.bloom=bloomImpact(capture,objects,box,region.material);
        if(effect.spread>region.maxBloomSpread)
          issues.push({frame,name,issue:'excessive bloom spread',observed:effect.spread,
            limit:region.maxBloomSpread,hotspot:effect.hotspot});
        if(region.maxBloomWashout!==undefined) {
          check(effect.edges,'No control edges for bloom washout','INVALID_REGION',{frame,name});
          if(effect.washout>region.maxBloomWashout)
            issues.push({frame,name,issue:'bloom contrast loss',observed:effect.washout,
              limit:region.maxBloomWashout,hotspot:effect.worst.pixel,neighbor:effect.worst.neighbor});
        }
      }
      if(selfCheck) {
        const self=result.selfShadow=selfShadow(capture,region,box);
        if(self.fraction>region.maxSelfShadow) issues.push({frame,name,node:region.node,issue:'possible shadow acne',
          observed:self.fraction,limit:region.maxSelfShadow,hotspot:self.hotspot});
      }
      if(contactCheck) {
        const contact=result.shadowContact=shadowContact(capture,region,box);
        if(contact.gap===null || contact.gap>region.maxShadowGap)
          issues.push({frame,name,node:region.node,issue:contact.gap===null?'no measurable shadow':'possible detached shadow',
            observed:contact.gap,limit:region.maxShadowGap,hotspot:contact.pixel,...contact});
      }
      if(region.maxVelocityMismatch!==undefined && prev?.byId && !pair.cut && prev.frame+1===frame &&
          prev.backend===capture.backend && prev.trace===capture.trace && prev.a.w===a.w && prev.a.h===a.h) {
        const motion=result.velocity=velocityMismatch(prev,capture,objects,region.maxReprojectedChange!==undefined);
        if(motion.compared || motion.coverage<region.minVelocityCoverage) velocityChecked.set(name,true);
        if(motion.coverage<region.minVelocityCoverage)
          issues.push({frame,name,node:region.node,issue:'insufficient motion vector coverage',
            observed:motion.coverage,limit:region.minVelocityCoverage,from:prev.frame,hotspot:motion.excluded,
            view:motion.view,clipped:motion.clipped,outside:motion.outside,unmatched:motion.unmatched});
        if(motion.fraction>region.maxVelocityMismatch)
          issues.push({frame,name,node:region.node,issue:'motion vector misses previous silhouette',
            observed:motion.fraction,limit:region.maxVelocityMismatch,from:prev.frame,samples:motion.samples});
        if(motion.color && (!motion.color.compared || motion.color.fraction>region.maxReprojectedChange))
          issues.push({frame,name,node:region.node,issue:motion.color.compared?
            'surface color changed after reprojection':'no matching surface for color reprojection',
            observed:motion.color.fraction,limit:region.maxReprojectedChange,from:prev.frame,
            samples:motion.color.samples.length?motion.color.samples:motion.samples});
      }
      if(region.maxLodPop!==undefined && prev?.byId && !pair.cut && prev.frame+1===frame &&
          prev.backend===capture.backend && prev.trace===capture.trace && prev.a.w===a.w && prev.a.h===a.h) {
        const objects=capture.objects.filter(o=>o.path===region.node || o.path?.startsWith(region.node+'/'));
        const lod=result.lod=lodChanges(prev,capture,objects);
        if(lod.compared) lodChecked.set(name,true);
        for(const change of lod.changes) if(change.fraction>region.maxLodPop)
          issues.push({frame,name,issue:'visible LOD change',observed:change.fraction,limit:region.maxLodPop,change});
      }
      if(region.maxObjectFlicker!==undefined) {
        const flicker=alternatingObjects(alternations.get(name),capture,box,frame,pair.cut,region.flickerHold);
        if(flicker) {
          const {first,...metrics}=flicker;
          result.objectFlicker=metrics;
          if(flicker.fraction>region.maxObjectFlicker) issues.push({frame,name,issue:'alternating visible objects',
            observed:flicker.fraction,limit:region.maxObjectFlicker,from:flicker.from,box:flicker.box,samples:flicker.samples,
            sequence:flickerSequence(flicker,frames,plan,base,name,box)});
        }
      }
      if(region.maxShimmer!==undefined) {
        const flicker=shimmer(histories.get(name),prev,a,b,box,frame,pair.cut ||
          prev?.backend!==capture?.backend || prev?.trace!==capture?.trace,region.flickerHold);
        if(flicker) {
          const {first,...metrics}=flicker;
          result.shimmer=metrics;
          if(flicker.fraction>region.maxShimmer) issues.push({frame,name,issue:'possible shimmer',
            observed:flicker.fraction,limit:region.maxShimmer,from:flicker.from,box:flicker.box,samples:flicker.samples,
            sequence:flickerSequence(flicker,frames,plan,base,name,box)});
        }
      }
      if(region.maxChanged!==undefined) {
        const limit=region.maxChanged;
        check(b && Number.isFinite(limit) && limit>=0 && limit<=1,
          'maxChanged requires a reference and a fraction from 0 to 1','INVALID_REGION',{frame,name});
        result.changed=changedFraction(a,b,box);
        if(result.changed>limit) flag('changed pixels',result.changed,limit);
      }
      if(seams) {
        const seam=result.seam=strongestSeam(a,box);
        if(seam) issues.push({frame,name,issue:'possible seam',...seam});
      }
      function flagRepetition(issue,peak,from) {
        if(peak?.score>=.4) issues.push({frame,name,issue,observed:peak.score,limit:.4,
          from,box:peak.box,grid:peak.grid,plane:peak.plane,points:peak.points,pairs:peak.pairs,hotspot:peak.points?.[0]});
      }
      function flagMotif(issue,motif,from) {
        if(motif) issues.push({frame,name,issue,from,observed:motif.score,
          limit:motifLimit,points:motif.points,boxes:motif.boxes,transforms:motif.transforms,scales:motif.scales});
      }
      if(motifs) flagMotif('possible repeated motif',result.motif=repeatedMotif(a,box,scales));
      if(tiling) {
        const peak=result.repetition=scan();
        flagRepetition('possible tiling',peak);
      }
      if(motion || moving) {
        needsMotion=true;
        if(prev && !pair.cut) {
          check(prev.a.w===a.w && prev.a.h===a.h,'Motion checks require matching resolutions or a cut','RESOLUTION',{frame,name});
          if(motion) {
            const peak=scan(prev.a);
            result.motionRepetition={from:prev.frame,peak};
            flagRepetition('possible moving tiling',peak,prev.frame);
          }
          if(moving) {
            const motif=movingMotif(a,prev.a,box,scales);
            result.motionMotif={from:prev.frame,motif};
            flagMotif('possible repeated moving motif',motif,prev.frame);
          }
          checkedMotion=true;
        }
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
    for(const name of Object.keys(planes))
      check(tracked.has(name),'Unknown or fixed tiling plane','INVALID_REGION',{frame,name});
    for(const name of Object.keys(boxes))
      check(names.has(name),'Unknown region box','INVALID_REGION',{frame,name});
    if(issues.length>firstIssue) attachEvidence(issues.slice(firstIssue),capture,a,prev);
    frames.push({frame,regions:results,labels:labelRows,markers:markerRows});
    prev={frame,a,b,tracked,backend:capture?.backend,trace:capture?.trace};
    if((lodChecked.size || velocityRequested) && capture?.objects) Object.assign(prev,{mask:capture.mask,
      byId:new Map(capture.objects.map(o=>[o.id,o]))});
  }
  for(const [name,checked] of velocityChecked)
    check(checked,'Velocity checks need comparable pixels in adjacent captures of the same replay and backend without a cut',
      'MISSING_VELOCITY_WINDOW',{name});
  for(const [name,checked] of lodChecked)
    check(checked,'LOD checks need a mesh with recorded levels visible in two consecutive frames of the same replay and backend',
      'MISSING_LOD_WINDOW',{name});
  for(const [name,h] of alternations)
    check(h.checked,'Object flicker needs four consecutive frames from the same replay, backend and fixed box without a cut',
      'MISSING_OBJECT_WINDOW',{name});
  for(const [name,h] of histories)
    check(h.checked,'Shimmer needs four consecutive matching frames without a cut','MISSING_SHIMMER_WINDOW',{name});
  check(!needsMotion || checkedMotion,'Motion checks need two frames without a cut between them','MISSING_MOTION_PAIR');
  if(issues.length) {
    const first=issues[0];
    const pair=plan.frames.find(p=>p.frame===first.frame);
    if(pair?.capture && Array.isArray(first.hotspot) && first.hotspot.length===2 && first.hotspot.every(Number.isSafeInteger))
      first.probe=['probe',resolve(base,pair.capture),...first.hotspot.map(String)];
    else if(pair?.capture && first.meshes && first.node)
      first.visibility=['visibility',resolve(base,pair.capture),first.node];
    check(false,'Visual checks failed','VISUAL_REGRESSION',{issues,frames});
  }
  return {issues,frames};
}
