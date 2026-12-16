// Use a 2D autocorrelation peak to propose a translation, then test at
// the original resolution without ever wrapping one edge onto another.
import { fft } from './fft.mjs';

function transform(re,im,w,h,inverse) {
  for (let p=0;p<re.length;p+=w)
    fft(re.subarray(p,p+w),im.subarray(p,p+w),inverse);
  const r=new Float64Array(h),i=new Float64Array(h);
  for (let x=0;x<w;x++) {
    for (let y=0;y<h;y++) { r[y]=re[y*w+x]; i[y]=im[y*w+x]; }
    fft(r,i,inverse);
    for (let y=0;y<h;y++) { re[y*w+x]=r[y]; im[y*w+x]=i[y]; }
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

export function repetition({w,rgba},[x0,y0,width,height]) {
  const detail=new Float32Array(width*height);
  // Preserve isoluminant patterns by taking the strongest signed RGB
  // response. Cap saturated edges so a single outline cannot dominate.
  for (let y=2;y<height-2;y++) for (let x=2;x<width-2;x++) {
    const i=((y+y0)*w+x+x0)*4;
    let strongest=0;
    for (let j=i;j<i+3;j++) {
      const a=rgba[j]-.25*(rgba[j-8]+rgba[j+8]+rgba[j-8*w]+rgba[j+8*w]);
      if (Math.abs(a)>Math.abs(strongest)) strongest=a;
    }
    detail[y*width+x]=Math.max(-32,Math.min(32,strongest));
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
    if (contrast>.16) best={dx,dy,score,once,twice,contrast};
  }
  return best;
}

// A repeating patch can be outside the central FFT or too small to
// correlate across the entire image. Test overlapping windows at 1:1.
export function localizedRepetition(image,box) {
  let best=repetition(image,box);
  if(best) best={...best,box};
  const [left,top,width,height]=box;
  if(best?.score>=.4 || Math.max(width,height)<=256) return best;
  function starts(n) {
    if(n<=256) return [0];
    const steps=Math.ceil((n-256)/192);
    return Array.from({length:steps+1},(_,i)=>Math.round((n-256)*i/steps));
  }
  const xs=starts(width),ys=starts(height);
  for(const y of ys) for(const x of xs) {
    const window=[left+x,top+y,Math.min(width,256),Math.min(height,256)];
    const peak=repetition(image,window);
    if(peak && (!best || peak.score>best.score)) best={...peak,box:window};
  }
  return best;
}
