// Estimate the cost of paging a stabilized shadow atlas from native frame traces.
// One directional light and one view per trace. Only the immediately preceding
// working set stays resident. No rendering or GPU time is inferred.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function shadowPages(rows, page = 128, border = 2) {
  if (![64,128,256].includes(page) || !Number.isInteger(border) || border<0 || border>page/2)
    throw Error('Invalid page size or border');
  const area=(page+2*border)**2;
  let last=[], frames=0, previous, rendered=0, fullTexels=0, peak=0, strict=0, rebased=0;
  for (const {frame,state:s} of rows) {
    if (!Number.isSafeInteger(frame) || (previous!==undefined && frame!==previous+1)) throw Error('Expected consecutive frames');
    previous=frame;
    if (!frames && s.error?.startsWith("no debug field 'cw.csm.grid'")) continue;
    const g=s['cw.csm.grid'];
    if (s['cw.gpu.errors']!==0 || s['cw.three.missing']!==0 || !Array.isArray(g) || g.length!==24 || !g.every(Number.isFinite))
      throw Error('Missing shadow data or invalid draw at frame '+frame);
    const next=[];
    let allocated=0, updates=0;
    for (let i=0;i<4;i++) {
      const [x,y,size,epoch,z,dirty]=g.slice(i*6,i*6+6);
      if (!size) continue;
      if (size<64 || size>8192 || epoch<1 || ![0,1].includes(dirty) || ![epoch,size].every(Number.isInteger))
        throw Error('Invalid cascade at frame '+frame);
      const left=Math.floor(x/page), right=Math.ceil((x+size)/page);
      const bottom=Math.floor(y/page), top=Math.ceil((y+size)/page);
      const count=(right-left)*(top-bottom);
      const prev=last[i];
      let shared=0;
      if (prev && prev.epoch===epoch && prev.size===size)
        shared=Math.max(0,Math.min(right,prev.right)-Math.max(left,prev.left)) *
          Math.max(0,Math.min(top,prev.top)-Math.max(bottom,prev.bottom));
      strict+=count-(prev?.z===z?shared:0);
      rebased+=count-shared;
      allocated+=count;
      updates+=dirty;
      fullTexels+=dirty*size*size;
      next[i]={left,right,top,bottom,epoch,z,size};
    }
    if (!allocated && !frames) continue;
    if (!allocated || updates!==s['cw.csm.rendered']) throw Error('Expected one active stabilized view at frame '+frame);
    last=next;
    peak=Math.max(peak,allocated);
    rendered+=updates;
    frames++;
  }
  if (!frames || !fullTexels) throw Error('No stabilized cascade updates recorded');
  return {page,border,frames,rendered,fullTexels,peakPages:peak,peakBytes32:peak*area*4,
    strictPages:strict,rebasedPages:rebased,strictRatio:strict*area/fullTexels,rebasedRatio:rebased*area/fullTexels};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.length<3) throw Error('Usage: node tools/shadow-pages.mjs TRACE.jsonl [...]');
  for (const path of process.argv.slice(2)) {
    const rows=readFileSync(path,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    console.log(JSON.stringify({path,estimates:[64,128,256].map(size=>shadowPages(rows,size))}));
  }
}
