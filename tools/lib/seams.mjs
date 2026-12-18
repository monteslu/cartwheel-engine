// Find a sustained jump across a row or column relative to both flanks.
// Rolling counts keep the cost linear even in a full resolution capture.
export function strongestSeam({w,rgba},[x,y,width,height]) {
  let best=null;
  const origin=4*(y*w+x);
  function scan(vertical,across,along,step,stride) {
    const span=Math.min(128,along);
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
          if(jump>=1.5*Math.max(left,right)) hit=1;
        }
        // A horizon or wall usually separates consistently lighter and
        // darker surfaces. Look for a return to the first color after one
        // pixel, or a boundary whose contrast reverses along its length.
        for(let j=0;j<3;j++) differences[3*k+j]=hit*(rgba[i+j]-rgba[i-step+j]);
        red+=differences[3*k];
        green+=differences[3*k+1];
        blue+=differences[3*k+2];
        cracks[k]=hit && Math.min(delta(i-step,i+step),delta(i-2*step,i))<=jump*.35 ? 1 : 0;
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
          kind:crack?'crack':'discontinuity',axis:vertical?'vertical':'horizontal',score,support:count/span,
          box:vertical?[x+c-1,y+start,2,span]:[x+start,y+c-1,span,2]};
      }
    }
  }
  scan(true,width,height,4,4*w);
  scan(false,height,width,4*w,4);
  return best;
}
