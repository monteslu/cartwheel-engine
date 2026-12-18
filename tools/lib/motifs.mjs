// Three spatially separate copies of a detailed patch, even when no
// translation maps the first two onto the last two. Work at native scale.
const radius=12, size=2*radius+1, bands=3, slots=6;
export const motifLimit=.94;

export function repeatedMotif({w,rgba},[left,top,width,height]) {
  const separate=(a,b)=>Math.abs(a%w-b%w)>=size || Math.abs(Math.floor(a/w)-Math.floor(b/w))>=size;
  // Compare horizontal and vertical RGB differences. A constant exposure
  // offset cancels out. Bound the influence of individual silhouette edges
  // and require texture across at least four of nine cells.
  function match(a,b,step=2) {
    let dot=0,aa=0,bb=0,active=0;
    for(let row=-12;row<12;row+=8) for(let col=-12;col<12;col+=8) {
      let energyA=0,energyB=0;
      for(let y=row;y<row+8;y+=step) for(let x=col;x<col+8;x+=step) {
        const pa=(a+y*w+x)*4,pb=(b+y*w+x)*4;
        for(let axis=0;axis<2;axis++) {
          const d=4*step*(axis?w:1);
          for(let c=0;c<3;c++) {
            const u=Math.max(-48,Math.min(48,rgba[pa+d+c]-rgba[pa+c]));
            const v=Math.max(-48,Math.min(48,rgba[pb+d+c]-rgba[pb+c]));
            dot+=u*v;
            energyA+=u*u;
            energyB+=v*v;
          }
        }
      }
      aa+=energyA;
      bb+=energyB;
      if(Math.min(energyA,energyB)>=6*(8/step)**2) active++;
    }
    return active>=4?dot/Math.sqrt(aa*bb):0;
  }
  // Reject single long edges and subpixel dithering. The structure tensor
  // of 5x5 block means must have substantial energy in both directions.
  function textured(center,nearExact) {
    const means=new Float64Array(25*3);
    for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
      const at=4*(center+(y-radius)*w+x-radius);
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
  const offsets=[];
  let seed=1789;
  function coord() {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed%size-radius;
  }
  for(let k=0;k<bands*32;k++) offsets.push(4*(coord()+coord()*w));
  const table=new Uint32Array(bands*65536*slots);
  function inspect(i) {
    const matches=[];
    let viable;
    for(let band=0;band<bands;band++) {
      let key=0;
      for(let k=band*32;k<(band+1)*32;k+=2) {
        const a=4*i+offsets[k],b=4*i+offsets[k+1];
        const delta=(rgba[a]-rgba[b])+2*(rgba[a+1]-rgba[b+1])+(rgba[a+2]-rgba[b+2]);
        key=(key<<1)|Number(delta>0);
      }
      const start=(band*65536+key)*slots;
      let end=start;
      for(;end<start+slots&&table[end];end++) {
        const j=table[end];
        if(!separate(i,j) || matches.some(([p])=>p===j)) continue;
        const coarse=match(i,j);
        if(coarse<motifLimit) continue;
        viable??=textured(i,true);
        if(!viable) return null;
        const score=Math.min(coarse,match(i,j,1));
        if(score<motifLimit) continue;
        for(const [other,prior] of matches) {
          if(!separate(j,other)) continue;
          const weakest=Math.min(score,prior,match(j,other),match(j,other,1));
          if(weakest>=motifLimit && [i,j,other].every(p=>textured(p,weakest>.995))) {
            const points=[other,j,i].map(p=>[p%w,Math.floor(p/w)]);
            return {score:weakest,points,boxes:points.map(([x,y])=>[x-radius,y-radius,size,size])};
          }
        }
        matches.push([j,score]);
      }
      if(end===start+slots) {
        table.copyWithin(start,start+1,end);
        end--;
      }
      table[end]=i;
    }
    return null;
  }

  // Select high-contrast local maxima independently of the screen grid.
  // A seven-row ring keeps memory independent of image height.
  const ring=new Uint16Array(7*width);
  for(let y=radius-3;y<height-radius+3;y++) {
    for(let x=radius-3;x<width-radius+3;x++) {
      const i=((top+y)*w+left+x)*4;
      let peak=0;
      for(let j=i;j<i+3;j++) peak=Math.max(peak,Math.abs(4*rgba[j]-rgba[j-8]-rgba[j+8]-rgba[j-8*w]-rgba[j+8*w]));
      ring[y%7*width+x]=peak;
    }
    if(y<radius+3) continue;
    centers: for(let x=radius;x<width-radius;x++) {
      const value=ring[(y-3)%7*width+x];
      if(value<7) continue;
      for(let dy=-3;dy<=3;dy++) for(let dx=-3;dx<=3;dx++) {
        const neighbor=ring[(y-3+dy)%7*width+x+dx];
        if(neighbor>value || (neighbor===value && (dy<0 || (dy===0&&dx<0)))) continue centers;
      }
      const motif=inspect((top+y-3)*w+left+x);
      if(motif) return motif;
    }
  }
  return null;
}
