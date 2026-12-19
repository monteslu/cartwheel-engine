// Three spatially separate copies of a detailed patch, even when no
// translation maps the first two onto the last two. Work at native scale.
const radius=12, size=2*radius+1, bands=3, slots=6;
export const motifLimit=.94;

// Signed permutation matrices in screen coordinates. Each maps a patch's
// canonical axes to its actual axes, with no interpolation of pixel values.
const axes=[
  [1,0,0,1],[0,-1,1,0],[-1,0,0,-1],[0,1,-1,0],
  [-1,0,0,1],[0,-1,-1,0],[1,0,0,-1],[0,1,1,0]
];
function relative([a,b,c,d],[x,y,z,t]) {
  // destination times transpose(source)
  return [x*a+y*b,x*c+y*d,z*a+t*b,z*c+t*d].map(n=>n||0);
}

export function repeatedMotif({w,rgba},[left,top,width,height],scales=[1]) {
  // Keep a common fingerprint table across sample spacings. The low
  // three bits of each direction select a rotation/reflection.
  const strides=scales.flatMap(scale=>axes.map(([a,b,c,d])=>[scale*(a+c*w),scale*(b+d*w)]));
  const spacing=o=>scales[o>>3];
  // Find the brightest direction on a symmetric grid. Using moments
  // keeps the ordering stable under changes in brightness and contrast.
  function orientation(i,scale) {
    let u=0,v=0;
    for(let y=-10;y<=10;y+=4) for(let x=-10;x<=10;x+=4) {
      const p=4*(i+scale*(y*w+x));
      const value=rgba[p]+2*rgba[p+1]+rgba[p+2];
      u+=x*value;
      v+=y*value;
    }
    // Resolve ambiguous axes using a second, denser sample of the patch.
    if(!u || !v || Math.abs(u)===Math.abs(v)) {
      for(let y=-9;y<=9;y+=3) for(let x=-9;x<=9;x+=3) {
        const p=4*(i+scale*(y*w+x));
        const value=rgba[p]+2*rgba[p+1]+rgba[p+2];
        u+=x*value;
        v+=y*value;
      }
    }
    let best=-Infinity,chosen=0;
    for(let k=0;k<axes.length;k++) {
      const [a,b,c,d]=axes[k];
      const score=(2*a+b)*u+(2*c+d)*v;
      if(score>best) { best=score; chosen=k; }
    }
    return chosen;
  }
  function separate(a,b,oa,ob) {
    const span=radius*(spacing(oa)+spacing(ob));
    return Math.abs(a%w-b%w)>span || Math.abs(Math.floor(a/w)-Math.floor(b/w))>span;
  }
  // Compare horizontal and vertical RGB differences. A constant exposure
  // offset cancels out. Bound the influence of individual silhouette edges
  // and require texture across at least four of nine cells.
  function match(a,b,oa,ob,step=2) {
    const sa=strides[oa],sb=strides[ob];
    let dot=0,aa=0,bb=0,active=0,faint=0;
    for(let row=-12;row<12;row+=8) for(let col=-12;col<12;col+=8) {
      let energyA=0,energyB=0;
      for(let y=row;y<row+8;y+=step) for(let x=col;x<col+8;x+=step) {
        const pa=(a+y*sa[1]+x*sa[0])*4,pb=(b+y*sb[1]+x*sb[0])*4;
        for(let axis=0;axis<2;axis++) {
          const da=4*step*sa[axis],db=4*step*sb[axis];
          for(let c=0;c<3;c++) {
            const u=Math.max(-8,Math.min(8,rgba[pa+da+c]-rgba[pa+c]));
            const v=Math.max(-8,Math.min(8,rgba[pb+db+c]-rgba[pb+c]));
            dot+=u*v;
            energyA+=u*u;
            energyB+=v*v;
          }
        }
      }
      aa+=energyA;
      bb+=energyB;
      const power=Math.min(energyA,energyB)/(6*(8/step)**2);
      if(power>=1) active++;
      if(power>=.25) faint++;
    }
    if(faint<4) return 0;
    const score=dot/Math.sqrt(aa*bb);
    return active>=4 || score>.995 ? score : 0;
  }
  // Reject single long edges and subpixel dithering. The structure tensor
  // of 5x5 block means must have substantial energy in both directions.
  function textured(center,o,nearExact) {
    const scale=spacing(o);
    // A repeated sub-grid inside unrelated noise is not a scaled copy.
    // Require nearby pixels to agree better than pixels one step apart.
    if(scale>1) {
      let near=0,far=0;
      for(let y=-11;y<=11;y++) for(let x=-11;x<=11;x++) {
        const p=4*(center+scale*(y*w+x));
        for(let c=p;c<p+3;c++) for(const offset of [4,-4,4*w,-4*w]) {
          near+=Math.abs(rgba[c]-rgba[c+offset]);
          far+=Math.abs(rgba[c]-rgba[c+scale*offset]);
        }
      }
      if(near>=.8*far) return false;
    }
    const means=new Float64Array(25*3);
    for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
      const at=4*(center+scale*((y-radius)*w+x-radius));
      const k=3*(5*Math.floor(y/5)+Math.floor(x/5));
      for(let c=0;c<3;c++) means[k+c]+=rgba[at+c]/25;
    }
    let xx=0,yy=0,xy=0;
    for(let y=0;y<4;y++) for(let x=0;x<4;x++) for(let c=0;c<3;c++) {
      const k=3*(y*5+x)+c;
      const dx=(means[k+3]+means[k+18]-means[k]-means[k+15])*.5;
      const dy=(means[k+15]+means[k+18]-means[k]-means[k+3])*.5;
      xx+=dx*dx;
      yy+=dy*dy;
      xy+=dx*dy;
    }
    const energy=xx+yy;
    // Allow subtler texture only when all three pairs agree almost perfectly.
    return energy>=48*(nearExact ? .5 : 9) && xx*yy-xy*xy>(nearExact ? .025 : .08)*energy*energy;
  }

  // Census comparisons from fixed offsets create three independent keys.
  // Keep bounded buckets for common signatures such as flat skies.
  const offsets=strides.map(()=>[]);
  let seed=1789;
  function coord() {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed%size-radius;
  }
  for(let k=0;k<bands*32;k++) {
    const x=coord(),y=coord();
    strides.forEach(([dx,dy],n)=>offsets[n].push(4*(x*dx+y*dy)));
  }
  const table=new Uint32Array(bands*65536*slots);
  const directions=new Uint8Array(table.length);
  const fingerprints=new Uint32Array(table.length);
  const keys=new Uint16Array(bands);
  function inspect(i,level) {
    const oi=level*8+orientation(i,scales[level]),samples=offsets[oi];
    const matches=[];
    let viable;
    for(let band=0;band<bands;band++) {
      let key=0;
      for(let k=band*32;k<(band+1)*32;k+=2) {
        const a=4*i+samples[k],b=4*i+samples[k+1];
        const delta=(rgba[a]-rgba[b])+2*(rgba[a+1]-rgba[b+1])+(rgba[a+2]-rgba[b+2]);
        key=(key<<1)|Number(delta>0);
      }
      keys[band]=key;
    }
    for(let band=0;band<bands;band++) {
      const start=(band*65536+keys[band])*slots;
      // Filter accidental bucket collisions using the remaining comparisons.
      const fingerprint=keys[(band+1)%bands]<<16 | keys[(band+2)%bands];
      let end=start;
      for(;end<start+slots&&table[end];end++) {
        let bits=fingerprints[end]^fingerprint;
        bits-=bits>>>1&0x55555555;
        bits=(bits&0x33333333)+(bits>>>2&0x33333333);
        if((Math.imul((bits+(bits>>>4))&0x0f0f0f0f,0x01010101)>>>24)>9) continue;
        const j=table[end],oj=directions[end];
        if(!separate(i,j,oi,oj) || matches.some(([p])=>p===j)) continue;
        const coarse=match(i,j,oi,oj);
        if(coarse<motifLimit) continue;
        viable??=textured(i,oi,true);
        if(!viable) return null;
        const score=Math.min(coarse,match(i,j,oi,oj,1));
        if(score<motifLimit) continue;
        for(const [other,prior,oo] of matches) {
          if(!separate(j,other,oj,oo)) continue;
          const weakest=Math.min(score,prior,match(j,other,oj,oo),match(j,other,oj,oo,1));
          if(weakest>=motifLimit && textured(i,oi,weakest>.995) &&
              textured(j,oj,weakest>.995) && textured(other,oo,weakest>.995)) {
            const points=[other,j,i].map(p=>[p%w,Math.floor(p/w)]);
            const transforms=[oo,oj,oi].map(o=>relative(axes[oo&7],axes[o&7]));
            const steps=[oo,oj,oi].map(spacing);
            const boxes=points.map(([x,y],n)=>{
              const r=radius*steps[n];
              return [x-r,y-r,2*r+1,2*r+1];
            });
            return {score:weakest,points,transforms,boxes,...(steps.some(s=>s!==1)?{scales:steps}:{})};
          }
        }
        matches.push([j,score,oj]);
      }
      if(end===start+slots) {
        table.copyWithin(start,start+1,end);
        directions.copyWithin(start,start+1,end);
        fingerprints.copyWithin(start,start+1,end);
        end--;
      }
      table[end]=i;
      directions[end]=oi;
      fingerprints[end]=fingerprint;
    }
    return null;
  }

  // Select high-contrast local maxima independently of the screen grid.
  // A seven-row ring keeps memory independent of image height.
  for(let level=0;level<scales.length;level++) {
    const scale=scales[level],cols=Math.ceil(width/scale),rows=Math.ceil(height/scale);
    const ring=new Uint16Array(7*cols);
    for(let y=radius-3;y<rows-radius+3;y++) {
      for(let x=radius-3;x<cols-radius+3;x++) {
        const i=((top+y*scale)*w+left+x*scale)*4;
        let peak=0;
        for(let j=i;j<i+3;j++) peak=Math.max(peak,Math.abs(4*rgba[j]-rgba[j-8*scale]-rgba[j+8*scale]-rgba[j-8*scale*w]-rgba[j+8*scale*w]));
        ring[y%7*cols+x]=peak;
      }
      if(y<radius+3) continue;
      centers: for(let x=radius;x<cols-radius;x++) {
        const value=ring[(y-3)%7*cols+x];
        if(value<5) continue;
        for(let dy=-3;dy<=3;dy++) for(let dx=-3;dx<=3;dx++) {
          const neighbor=ring[(y-3+dy)%7*cols+x+dx];
          if(neighbor>value || (neighbor===value && (dy<0 || (dy===0&&dx<0)))) continue centers;
        }
        const motif=inspect((top+(y-3)*scale)*w+left+x*scale,level);
        if(motif) return motif;
      }
    }
  }
  return null;
}

// Keep signed RGB changes. Taking the absolute difference would mistake
// one brightening patch and its fading inverse for the same animation.
export function movingMotif(current,previous,[left,top,w,h],scales) {
  const rgba=new Int16Array(w*h*4);
  let changed=false;
  for(let y=0;y<h;y++) {
    let src=4*((top+y)*current.w+left);
    for(let dst=4*y*w;dst<4*(y+1)*w;dst+=4,src+=4) {
      for(let c=0;c<3;c++) {
        const delta=current.rgba[src+c]-previous.rgba[src+c];
        rgba[dst+c]=delta;
        if(delta) changed=true;
      }
    }
  }
  if(!changed) return null;
  const hit=repeatedMotif({w,rgba},[0,0,w,h],scales);
  if(hit) for(const coords of [...hit.points,...hit.boxes]) {
    coords[0]+=left;
    coords[1]+=top;
  }
  return hit;
}
