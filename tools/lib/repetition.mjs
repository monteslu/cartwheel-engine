// Use a 2D autocorrelation peak to propose a translation, then test at
// the original resolution without ever wrapping one edge onto another.
import { fft } from './fft.mjs';

function transform(re,im,w,h,inverse) {
  for (let p=0;p<re.length;p+=w)
    fft(re.subarray(p,p+w),im.subarray(p,p+w),inverse);
  // Transpose a strip at a time. Adjacent columns then share cache
  // lines even when the row stride is a multiple of a memory page.
  const strip=Math.min(8,w),r=new Float64Array(h*strip),i=new Float64Array(h*strip);
  for (let x=0;x<w;x+=strip) {
    for (let y=0;y<h;y++) for(let k=0;k<strip;k++) {
      r[k*h+y]=re[y*w+x+k]; i[k*h+y]=im[y*w+x+k];
    }
    for(let k=0;k<strip;k++)
      fft(r.subarray(k*h,(k+1)*h),i.subarray(k*h,(k+1)*h),inverse);
    for (let y=0;y<h;y++) for(let k=0;k<strip;k++) {
      re[y*w+x+k]=r[k*h+y]; im[y*w+x+k]=i[k*h+y];
    }
  }
}

function candidates(detail,width,height) {
  const dim=n=>Math.min(1024,2**Math.ceil(Math.log2(n)));
  const w=dim(width),h=dim(height),re=new Float64Array(w*h),im=new Float64Array(w*h);
  const x0=Math.max(0,(width-w)>>1),y0=Math.max(0,(height-h)>>1);
  for (let y=0;y<Math.min(h,height);y++) {
    const start=(y+y0)*width+x0;
    re.set(detail.subarray(start,start+Math.min(width,w)),y*w);
  }
  transform(re,im,w,h,false);
  for (let i=0;i<re.length;i++) re[i]=re[i]*re[i]+im[i]*im[i];
  im.fill(0);
  transform(re,im,w,h,true);
  const peaks=[];
  for (let dy=0;dy<Math.min(h/2,height*.4);dy++) {
    for (let dx=dy?1-w/2:1;dx<w/2;dx++) {
      if (Math.abs(dx)>=width*.4 || dx*dx+dy*dy<36) continue;
      const at=dy*w+(dx+w)%w,energy=re[at];
      if (energy<=.07*re[0]) continue;
      if (energy<re[dy*w+(dx+w-1)%w] || energy<=re[dy*w+(dx+w+1)%w] ||
          energy<re[(at+re.length-w)%re.length] || energy<=re[at+w]) continue;
      peaks.push({dx,dy,energy});
    }
  }
  return peaks.sort((a,b)=>b.energy-a.energy).slice(0,32);
}

// A signed difference removes static clutter. Subtract before channel
// selection and clipping, otherwise the background can mask a moving layer.
export function repetition({w,rgba},[x0,y0,width,height],previous) {
  const before=previous?.rgba;
  const detail=new Float32Array(width*height);
  let supported=false;
  // Preserve isoluminant patterns by taking the strongest signed RGB
  // response. Cap saturated edges so a single outline cannot dominate.
  for (let y=2;y<height-2;y++) for (let x=2;x<width-2;x++) {
    const i=((y+y0)*w+x+x0)*4;
    let strongest=0;
    for (let j=i;j<i+3;j++) {
      let a=rgba[j]-.25*(rgba[j-8]+rgba[j+8]+rgba[j-8*w]+rgba[j+8*w]);
      if (before) a-=before[j]-.25*(before[j-8]+before[j+8]+before[j-8*w]+before[j+8*w]);
      if (Math.abs(a)>Math.abs(strongest)) strongest=a;
    }
    if (Math.abs(strongest)>2) supported=true;
    detail[y*width+x]=Math.max(-32,Math.min(32,strongest));
  }
  // No translated pair can meet the correlation support test.
  if (!supported) return null;
  // A moving, rasterized slope repeats its staircase at a precise offset.
  // Inspect the distribution of matching detail perpendicular to the peak.
  // A single narrow edge should not count as a repeating surface.
  function concentrated(dx,dy) {
    const length=Math.hypot(dx,dy), bins=new Float64Array(width+height+2);
    const offset=Math.max(dx,0)*height/length;
    let total=0;
    for(let y=0;y<height-dy;y++) for(let x=Math.max(0,-dx);x<width-Math.max(0,dx);x++) {
      const i=y*width+x;
      const energy=detail[i]*detail[i+dy*width+dx];
      if(energy<=0) continue;
      bins[Math.floor(offset+(x*dy-y*dx)/length)]+=energy;
      total+=energy;
    }
    const span=Math.min(12,Math.floor(Math.min(width,height)/4));
    let band=0;
    for(let i=0;i<bins.length;i++) {
      band+=bins[i]-(i>=span?bins[i-span]:0);
      if(band>.8*total) return true;
    }
    return false;
  }
  function correlation(dx,dy) {
    const ww=width-Math.abs(dx),hh=height-Math.abs(dy);
    if (ww<4 || hh<4) return 0;
    const first=Math.max(0,-dx)+width*Math.max(0,-dy),off=dy*width+dx;
    const n=Math.min(16384,ww*hh);
    let dot=0,a2=0,b2=0,support=0,seed=29174;
    for (let k=0;k<n;k++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const idx=n===ww*hh?k:Math.floor(seed/4294967296*ww*hh);
      const i=first+Math.floor(idx/ww)*width+idx%ww;
      const a=detail[i],b=detail[i+off];
      dot+=a*b;
      a2+=a*a;
      b2+=b*b;
      if (Math.abs(a)>2 && Math.abs(b)>2) support++;
    }
    return support>=.025*n ? dot/Math.sqrt(a2*b2) : 0;
  }
  let best=null;
  for (const {dx,dy} of candidates(detail,width,height)) {
    const once=correlation(dx,dy), twice=correlation(2*dx,2*dy);
    const score=Math.min(once,twice);
    if (score<.15 || (best && best.score>=score)) continue;
    // A straight line matches every translation along itself. Require a
    // peak relative to nearby displacements along the candidate direction.
    const delta=Math.min(.25,8/Math.hypot(dx,dy));
    const d=Math.round(dx*delta),e=Math.round(dy*delta);
    const contrast=once-.5*(correlation(dx-d,dy-e)+correlation(dx+d,dy+e));
    if (contrast<=.16 || (before && concentrated(dx,dy))) continue;
    // Rounding the quarter-step can move both probes off a diagonal
    // ridge. Check for steady decay along the exact lattice direction
    // before interpreting a streak as a periodic texture.
    let g=Math.abs(dx),r=dy;
    while(r) [g,r]=[r,g%r];
    if(g>1 && dx && dy) {
      const u=dx/g,v=dy/g;
      if(correlation(dx-u,dy-v)>once && once>correlation(dx+u,dy+v) && once>twice) continue;
    }
    best={dx,dy,score,once,twice,contrast};
  }
  // Pick actual matching detail, not the center of the scan window.
  // A global correlation peak need not contain a strong three-way match.
  if(best?.score>=.4) {
    const {dx,dy}=best,offset=dy*width+dx;
    let strength=2;
    for(let y=0;y<height-2*dy;y++) for(let x=Math.max(0,-2*dx);x<width-Math.max(0,2*dx);x++) {
      const i=y*width+x,a=detail[i],b=detail[i+offset],c=detail[i+2*offset];
      if(a*b<=0 || b*c<=0) continue;
      const value=Math.min(Math.abs(a),Math.abs(b),Math.abs(c));
      if(value>strength) {
        strength=value;
        best.points=[0,1,2].map(j=>[x0+x+j*dx,y0+y+j*dy]);
      }
    }
    // Different image areas can supply the two correlations. Give the
    // caller a real pair for each spacing without inventing a triplet.
    if(!best.points) {
      const pairs=[];
      for(const step of [1,2]) {
        const u=step*dx,v=step*dy;
        let pair,weight=2;
        for(let y=0;y<height-v;y++) for(let x=Math.max(0,-u);x<width-Math.max(0,u);x++) {
          const i=y*width+x,a=detail[i],b=detail[i+step*offset];
          if(a*b<=0) continue;
          const score=Math.min(Math.abs(a),Math.abs(b));
          if(score>weight) {
            weight=score;
            pair=[[x0+x,y0+y],[x0+x+u,y0+y+v]];
          }
        }
        if(pair) pairs.push(pair);
      }
      if(pairs.length===2) best.pairs=pairs;
    }
  }
  return best;
}

// The detail filter samples two pixels away. It cancels a one-pixel
// checker exactly, and small patches can fall below FFT support even in
// the smallest window. Check the unfiltered signed channels separately.
export const gridScan={minCell:1,maxCell:8,cells:8,minContrast:12};
export function alternatingGrid({w,rgba},[left,top,width,height],previous) {
  const {cells,minCell,maxCell,minContrast}=gridScan;
  const before=previous?.rgba;
  const sample=before ? i=>rgba[i]-before[i] : i=>rgba[i];
  // Both axes must alternate, with a single threshold separating
  // every light sample from every dark one. Reject stripes and
  // isolated high-contrast edges before examining the full grid.
  function separation(start,step,row,n) {
    const a=sample(start),b=sample(start+step);
    if(Math.abs(a-b)<minContrast) return 0;
    const sign=a>b?1:-1;
    let high=sign*a,low=sign*b;
    for(let v=0;v<n;v++) {
      const line=start+v*row;
      for(let u=0;u<n;u+=2) {
        high=Math.min(high,sign*sample(line+(u+(v&1))*step));
        low=Math.max(low,sign*sample(line+(u+1-(v&1))*step));
        if(high-low<minContrast) return 0;
      }
    }
    return high-low;
  }
  // Every 8x8 match contains a 6x6 core starting on a multiple of
  // three cells. Only expand the nine possible origins for a good core.
  // Sample one pixel per cell so all integer grid phases are covered.
  const core=cells-2;
  for(let cell=minCell;cell<=maxCell;cell++) {
    const span=(cells-1)*cell,step=cell*4,row=w*step;
    if(span>=width || span>=height) break;
    for(let j=0;j+(core-1)*cell<height;j+=3*cell) for(let i=0;i+(core-1)*cell<width;i+=3*cell) {
      const origin=4*((top+j)*w+left+i);
      for(let c=0;c<3;c++) {
        if(!separation(origin+c,step,row,core)) continue;
        for(let v=0;v<=2;v++) for(let u=0;u<=2;u++) {
          const x=i-u*cell,y=j-v*cell;
          if(x<0 || y<0 || x+span>=width || y+span>=height) continue;
          const start=origin+c-u*step-v*row;
          const contrast=separation(start,step,row,cells);
          if(!contrast) continue;
          const dx=cell*2,l=left+x,t=top+y;
          // Prefer a changing pixel as the motion probe. Include both
          // opposite neighbours so the report also shows the other phase.
          const shift=before && Math.abs(sample(start+step))>Math.abs(sample(start)) ? cell : 0;
          const p=l+shift;
          return {grid:{cell,channel:'rgb'[c],contrast},dx,dy:0,score:1,
            box:[l,t,span+1,span+1],points:[[p,t],[p+dx,t],[p+2*dx,t],[p+cell,t],[p,t+cell]]};
        }
      }
    }
  }
  return null;
}

// A repeating patch can be outside the central FFT or too small to
// correlate across the entire image. Test overlapping windows at 1:1.
export const tilingWindows=[128,256,512,1024];
export function localizedRepetition(image,box,previous,windows=[256]) {
  let best=repetition(image,box,previous);
  if(best) best={...best,box};
  if(!(best?.score>=.4)) {
    const grid=alternatingGrid(image,box,previous);
    if(grid) return grid;
  }
  const [left,top,width,height]=box;
  function starts(n,size) {
    if(n<=size) return [0];
    const steps=Math.ceil((n-size)/(.75*size));
    return Array.from({length:steps+1},(_,i)=>Math.round((n-size)*i/steps));
  }
  // Keep the native samples at every size. A large period in a corner
  // can be absent from the centre FFT and too long for a small window.
  for(const size of windows) {
    if(best?.score>=.4 || Math.max(width,height)<=size) break;
    const xs=starts(width,size),ys=starts(height,size);
    for(const y of ys) for(const x of xs) {
      const window=[left+x,top+y,Math.min(width,size),Math.min(height,size)];
      const peak=repetition(image,window,previous);
      if(peak && (!best || peak.score>best.score)) best={...peak,box:window};
    }
  }
  return best;
}

// Map a unit square to a clockwise screen quad by a homography. Axis
// lengths and dx/dy refer to the rectified grid. Evidence must point
// back to real screenshot pixels so a probe can identify the material.
export function tilingPlane(spec,[left,top,width,height]) {
  const {corners,size}=spec??{};
  if(!Array.isArray(size) || size.length!==2 ||
     !size.every(v=>Number.isInteger(v) && v>=24 && v<=1024) ||
     !Array.isArray(corners) || corners.length!==4 ||
     !corners.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isInteger) &&
       p[0]>=left && p[0]<left+width && p[1]>=top && p[1]<top+height)) return null;
  // Reject folds and thin slivers. Both opposite vertices must be at
  // least 12 source pixels away from each directed edge.
  for(let i=0;i<4;i++) {
    const [x,y]=corners[i],[a,b]=corners[(i+1)%4];
    const dx=a-x,dy=b-y,length=Math.hypot(dx,dy);
    // Avoid synthesizing a periodic sampling grid by excessive enlargement.
    if(length<12 || size[i%2]-1>2*length) return null;
    for(const j of [2,3]) {
      const [u,v]=corners[(i+j)%4];
      if(dx*(v-y)-dy*(u-x)<12*length) return null;
    }
  }
  const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]]=corners,[w,h]=size;
  const ax=x1-x2,ay=y1-y2,bx=x3-x2,by=y3-y2;
  const sx=x0-x1+x2-x3,sy=y0-y1+y2-y3,det=ax*by-ay*bx;
  const g=(sx*by-sy*bx)/det,k=(ax*sy-ay*sx)/det;
  function project(x,y) {
    const u=x/(w-1),v=y/(h-1),d=1+g*u+k*v;
    const a=(1+g)*u/d,b=(1+k)*v/d;
    return [x0+a*(x1-x0)+b*(x3-x0),y0+a*(y1-y0)+b*(y3-y0)];
  }
  function rectify(image) {
    const rgba=new Float32Array(w*h*4),stride=image.w*4;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const [px,py]=project(x,y);
      const ix=Math.max(0,Math.min(image.w-2,Math.floor(px)));
      const iy=Math.max(0,Math.min(image.h-2,Math.floor(py)));
      const u=px-ix,v=py-iy;
      for(let c=0;c<3;c++) {
        const i=iy*stride+4*ix+c,p=image.rgba;
        rgba[4*(y*w+x)+c]=(1-v)*((1-u)*p[i]+u*p[i+4])+v*((1-u)*p[i+stride]+u*p[i+stride+4]);
      }
    }
    return {w,h,rgba};
  }
  const screen=p=>project(...p).map(Math.round);
  function scan(image,windows,prior) {
    const actual=rectify(image);
    return previous=>{
      const peak=localizedRepetition(actual,[0,0,w,h],previous && (prior?.rectify??rectify)(previous),windows);
      if(!peak) return null;
      const [x,y,bw,bh]=peak.box;
      const polygon=[[x,y],[x+bw-1,y],[x+bw-1,y+bh-1],[x,y+bh-1]]
        .map(p=>project(...p).map(Math.round));
      const xs=polygon.map(p=>p[0]),ys=polygon.map(p=>p[1]);
      const l=Math.min(...xs),t=Math.min(...ys);
      // Keep both endpoints of the correspondence. A previous colour
      // taken at today's pixel would sample a different patch of ground.
      const tracking=previous && prior ? {
        previousCorners:prior.corners,
        previousPoints:(peak.points??peak.pairs?.flat())?.map(prior.screen)
      } : {};
      return {...peak,plane:{corners,size,box:peak.box,polygon,...tracking},
        box:[l,t,Math.max(...xs)-l+1,Math.max(...ys)-t+1],
        points:peak.points?.map(screen),
        pairs:peak.pairs?.map(pair=>pair.map(screen))};
    };
  }
  return Object.assign(scan,{rectify,screen,corners});
}
