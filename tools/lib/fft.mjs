// The visual scanner repeats thousands of rows at a few power-of-two
// lengths. Reuse the bit reversal and the same rotation recurrence.
const plans=new Map();
function makePlan(n,inv) {
  const swaps=[],cos=new Float64Array(n),sin=new Float64Array(n);
  for (let i=1,j=0;i<n;i++) {
    let bit=n>>1;
    for (;j&bit;bit>>=1) j^=bit;
    j^=bit;
    if (i<j) swaps.push(i,j);
  }
  for(let half=1;half<n;half*=2) {
    const ang=Math.PI/half*(inv?1:-1),wr=Math.cos(ang),wi=Math.sin(ang);
    let cr=1,ci=0;
    for(let k=half;k<2*half;k++) {
      cos[k]=cr;
      sin[k]=ci;
      const next=cr*wr-ci*wi;
      ci=cr*wi+ci*wr;
      cr=next;
    }
  }
  return {swaps,cos,sin};
}

/** In-place radix-2 complex FFT, inverse when inv. */
export function fft(re,im,inv) {
  const n=re.length,key=inv?-n:n;
  let plan=plans.get(key);
  if (!plan) {
    plan=makePlan(n,inv);
    if (n<=2048) plans.set(key,plan);
  }
  const {swaps,cos,sin}=plan;
  for(let k=0;k<swaps.length;k+=2) {
    const a=swaps[k],b=swaps[k+1],r=re[a],i=im[a];
    re[a]=re[b]; re[b]=r;
    im[a]=im[b]; im[b]=i;
  }
  for(let half=1;half<n;half*=2) {
    for(let i=0;i<n;i+=half*2) {
      for(let k=0;k<half;k++) {
        const a=i+k,b=a+half,cr=cos[half+k],ci=sin[half+k];
        const tr=re[b]*cr-im[b]*ci,ti=re[b]*ci+im[b]*cr;
        re[b]=re[a]-tr; im[b]=im[a]-ti;
        re[a]+=tr; im[a]+=ti;
      }
    }
  }
  if (inv) for(let i=0;i<n;i++) {re[i]/=n; im[i]/=n;}
}
