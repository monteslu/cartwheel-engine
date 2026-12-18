// Find a sustained jump along a straight edge relative to both flanks.
// Rolling counts keep the cost linear even in a full resolution capture.
export function strongestSeam({w,rgba},[x,y,width,height]) {
  let best=null;
  const origin=4*(y*w+x);
  function scan(vertical,across,along,step,stride) {
    const span=Math.min(128,along);
    const edges=new Uint8Array(across*along);
    function isCrack(i,jump) {
      return Math.min(delta(i-step,i+step),delta(i-2*step,i))<=jump*.35;
    }
    const hits=new Uint8Array(span);
    const cracks=new Uint8Array(span);
    const differences=new Int16Array(3*span);
    const jumps=new Uint8Array(span);
    function delta(i,j) {
      return Math.max(Math.abs(rgba[i]-rgba[j]),Math.abs(rgba[i+1]-rgba[j+1]),Math.abs(rgba[i+2]-rgba[j+2]));
    }
    for(let c=4;c<=across-4;c++) {
      let count=0,total=0,thin=0,red=0,green=0,blue=0;
      for(let r=0,i=origin+c*step;r<along;r++,i+=stride) {
        const k=r%span;
        if(r>=span) {
          count-=hits[k];
          total-=jumps[k];
          thin-=cracks[k];
          red-=differences[3*k];
          green-=differences[3*k+1];
          blue-=differences[3*k+2];
        }
        const jump=delta(i,i-step);
        let hit=0;
        if(jump>=16) {
          // Skip the immediate neighbors so a one-pixel crack can qualify.
          const left=delta(i-2*step,i-3*step)+delta(i-3*step,i-4*step);
          const right=delta(i+step,i+2*step)+delta(i+2*step,i+3*step);
          if(jump>=1.5*Math.max(left,right)) { hit=1; edges[r*across+c]=1; }
        }
        // A horizon or wall usually separates consistently lighter and
        // darker surfaces. Look for a return to the first color after one
        // pixel, or a boundary whose contrast reverses along its length.
        for(let j=0;j<3;j++) differences[3*k+j]=hit*(rgba[i+j]-rgba[i-step+j]);
        red+=differences[3*k];
        green+=differences[3*k+1];
        blue+=differences[3*k+2];
        cracks[k]=hit && isCrack(i,jump) ? 1 : 0;
        thin+=cracks[k];
        hits[k]=hit;
        count+=hit;
        jumps[k]=jump*hit;
        total+=jumps[k];
        if(r+1<span || count<.9*span) continue;
        const crack=thin>=.7*count;
        if(!crack && Math.max(Math.abs(red),Math.abs(green),Math.abs(blue))>.6*total) continue;
        const score=total/span;
        if(best && best.score>=score) continue;
        const start=r+1-span;
        let peak=start;
        for(let j=start+1;j<=r;j++) if(jumps[j%span]>jumps[peak%span]) peak=j;
        best={hotspot:vertical?[x+c,y+peak]:[x+peak,y+c],
          neighbor:vertical?[x+c-1,y+peak]:[x+peak,y+c-1],
          kind:crack?'crack':'discontinuity',axis:vertical?'vertical':'horizontal',score,support:count/span,
          box:vertical?[x+c-1,y+start,2,span]:[x+start,y+c-1,span,2]};
      }
    }
    // Follow the longest connected edge ending at each pixel. Keep just
    // one window of predecessor offsets, even for very large screenshots.
    const n=Math.min(span,across-7);
    const links=new Int8Array(n*across);
    const steps=new Uint8Array(n*across);
    const lengths=Array.from({length:5},()=>new Uint32Array(across));
    const point=(c,r)=>vertical?[x+c,y+r]:[x+r,y+c];
    const path=new Int32Array(n);
    function diagonal(c,r) {
      let start=c;
      let count=0,alongSum=0,acrossSum=0,squares=0,product=0,first=0;
      path.fill(-1);
      for(let j=n-1;j>=0;) {
        path[j]=start;
        first=j;
        alongSum+=j;
        acrossSum+=start;
        squares+=j*j;
        product+=start*j;
        count++;
        const at=((r-n+1+j)%n)*across+start;
        j-=steps[at];
        if(j>=0) start+=links[at];
      }
      if(count<.9*n) return;
      if(Math.abs(start-c)<2) return;
      // Fit through all supported samples. A glint can follow a shallow
      // arc with the same endpoints as a straight texture boundary.
      const slope=(count*product-alongSum*acrossSum)/(count*squares-alongSum*alongSum);
      const intercept=(acrossSum-slope*alongSum)/count;
      let residual=0;
      let lo=c,hi=c;
      let total=0,thin=0,red=0,green=0,blue=0,peak=0,hot=0;
      for(let j=0;j<n;j++) {
        if(path[j]<0) continue;
        lo=Math.min(lo,path[j]-1); hi=Math.max(hi,path[j]);
        const error=Math.abs(path[j]-intercept-slope*j);
        if(error>1.5) return;
        residual+=error*error;
        const i=origin+path[j]*step+(r-n+1+j)*stride;
        const jump=delta(i,i-step);
        total+=jump;
        red+=rgba[i]-rgba[i-step];
        green+=rgba[i+1]-rgba[i-step+1];
        blue+=rgba[i+2]-rgba[i-step+2];
        if(isCrack(i,jump)) thin++;
        if(jump>peak) { peak=jump; hot=j; }
      }
      const score=total/n,crack=thin>=.7*count;
      if(best && best.score>=score) return;
      // A one-pixel crack has two possible lips to track.
      if(residual>count*(crack ? .55 : .11)) return;
      if(!crack && Math.max(Math.abs(red),Math.abs(green),Math.abs(blue))>.6*total) return;

      const [left,top]=point(lo,r-n+1+first),[right,bottom]=point(hi,r);
      best={hotspot:point(path[hot],r-n+1+hot),neighbor:point(path[hot]-1,r-n+1+hot),kind:crack?'crack':'discontinuity',
        axis:'diagonal',line:[point(start,r-n+1+first),point(c,r)],score,support:count/n,
        box:[left,top,right-left+1,bottom-top+1]};
    }
    for(let r=0;r<along;r++) {
      const row=(r%n)*across,last=lengths[(r+4)%5],next=lengths[r%5];
      for(let c=4;c<=across-4;c++) {
        // At a fork prefer continuing on the same lip of a crack.
        if(!edges[r*across+c]) { next[c]=0; continue; }
        let p=c;
        if(last[c-1]>last[p]) p=c-1;
        if(last[c+1]>last[p]) p=c+1;
        // Mismatched edges can briefly agree as their contrast reverses.
        let gap=1,previous=last[p];
        for(let d=2;!previous && d<=4 && d<=r;d++) {
          const candidates=lengths[(r-d)%5];
          for(let q=c-d;q<=c+d;q++) if(candidates[q]>previous) {
            previous=candidates[q]; p=q; gap=d;
          }
        }
        links[row+c]=p-c;
        steps[row+c]=gap;
        const length=next[c]=previous+gap;
        if(length>=n && (previous<n || length%16<gap || r===along-1)) diagonal(c,r);
      }
    }
  }
  scan(true,width,height,4,4*w);
  scan(false,height,width,4*w,4);
  return best;
}
