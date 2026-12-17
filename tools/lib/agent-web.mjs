// Portable browser observations. Do not execute participant code here.
import {difference,reference} from './agent-regression.mjs';

export const runs=['recording','reload','timeout'];
export const ticks=[1,310,620];
export function gradeWeb(traces,network) {
  if(network?.version!==1||!Array.isArray(network.requests)||!Array.isArray(network.errors)||
    network.errors.length||network.requests.some(r=>!runs.includes(r?.run) || r.method!=='GET' ||
      typeof r.document!=='boolean'||typeof r.sha256!=='string'||
      typeof r.path!=='string' || !/^\/[^/]/.test(r.path) || !/^[a-f0-9]{64}$/.test(r.sha256)))
    return {ok:false,error:'Unexpected request or page error'};
  const assets=new Map();
  for(const run of runs) {
    const requests=network.requests.filter(r=>r.run===run);
    if(requests.filter(r=>r.document===true).length!==1)
      return {ok:false,run,error:'Expected one document load'};
    for(const r of requests) {
      if(r.document && r.path!=='/index.html') return {ok:false,run,error:'Unexpected document'};
      if(assets.has(r.path)&&assets.get(r.path)!==r.sha256) return {ok:false,run,error:'Asset changed',path:r.path};
      assets.set(r.path,r.sha256);
    }
    const expected=reference(run==='reload'?'recording':run);
    for(const key of run==='reload'?[run]:[run,'native-'+run]) {
      const trace=traces[key];
      if(!Array.isArray(trace)||trace.length!==expected.length) return {ok:false,key,error:'Expected 620 ticks'};
      const mismatch=difference(expected,trace);
      if(mismatch) return {ok:false,key,mismatch};
    }
  }
  return {ok:true,frames:3100,resources:assets.size};
}

export function checkLayout(image,tick) {
  if(image.w!==1920||image.h!==1080) throw Error("Expected 1080p pickup layout");
  const x=reference('recording')[tick-1][1]*3;
  // Sample interiors and the surrounding background. Ignore antialiased
  // boundaries while rejecting stretched or displaced shapes.
  let checked=0,wrong=0;
  for(let cy=470;cy<=606;cy+=4) for(let cx=0;cx<1920;cx+=4) {
    const dx=Math.abs(cx-x),dy=Math.abs(cy-540);
    const radius=Math.hypot(Math.min(Math.abs(cx-576),Math.abs(cx-1344)),dy);
    if(Math.abs(Math.max(dx,dy)-48)<3||Math.abs(radius-24)<3||
       Math.abs(cy-588)<2||Math.abs(cy-597)<2) continue;
    const color=dx<48&&dy<48?[39,236,213]:radius<24?[255,205,54]:
      cy>=588&&cy<597?[87,117,143]:[16,32,56];
    checked++;
    if(color.some((v,k)=>Math.abs(image.rgba[4*(image.w*cy+cx)+k]-v)>8)) wrong++;
  }
  if(wrong/checked>.001) throw Error('Pickup layout changed at tick '+tick+' in '+wrong+' samples');
}
