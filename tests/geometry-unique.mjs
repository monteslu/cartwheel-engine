// Opt-in stress test. Generate 100 or 200 separate sections of a continuous relief.
// Only the index buffer is shared. No placement reuses another section's mesh.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {drain,gpuTraversal} from './lib/geometry-timing.mjs';
import {packGeometry} from '../tools/geometry-pages.mjs';

const flags=process.argv.slice(2),large=flags.includes('--200m'),boundary=flags.includes('--boundary');
assert(flags.length===Number(large)+Number(boundary),'usage: node tests/geometry-unique.mjs [--200m] [--boundary]');
const partition=boundary?'boundary':'median';
const sections=large?200:100,frames=large?720:180,window=frames-30;
function relief() {
  const width=1000,height=500,vertices=(width+1)*(height+1),indices=width*height*6;
  const binSize=indices*4+sections*vertices*24;
  const g={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    materials:[{}],meshes:[{primitives:[]}],buffers:[{byteLength:binSize}],
    bufferViews:[{buffer:0,byteLength:indices*4}],
    accessors:[{bufferView:0,componentType:5125,type:'SCALAR',count:indices}]};
  for(let i=0;i<sections;i++) {
    const view=g.bufferViews.length,position=g.accessors.length;
    g.bufferViews.push({buffer:0,byteOffset:indices*4+i*vertices*24,byteLength:vertices*24,byteStride:24});
    for(const byteOffset of [0,12])
      g.accessors.push({bufferView:view,byteOffset,componentType:5126,type:'VEC3',count:vertices});
    g.meshes[0].primitives.push({indices:0,material:0,attributes:{POSITION:position,NORMAL:position+1}});
  }
  // Leave room for the POSITION extrema, computed as float32 values below.
  const len=Math.ceil(JSON.stringify(g).length/4)*4+sections*256;
  const buf=Buffer.alloc(28+len+binSize);
  buf.write('glTF'); buf.writeUInt32LE(2,4); buf.writeUInt32LE(buf.length,8);
  buf.writeUInt32LE(len,12); buf.write('JSON',16);
  buf.writeUInt32LE(binSize,20+len); buf.write('BIN',24+len);
  const ix=new Uint32Array(buf.buffer,buf.byteOffset+28+len,indices);
  let at=0;
  for(let j=0;j<height;j++) for(let i=0;i<width;i++) {
    const a=j*(width+1)+i;
    ix[at++]=a; ix[at++]=a+1; ix[at++]=a+width+1;
    ix[at++]=a+1; ix[at++]=a+width+2; ix[at++]=a+width+1;
  }
  const v=new Float32Array(buf.buffer,buf.byteOffset+28+len+indices*4);
  at=0;
  for(let k=0;k<sections;k++) {
    let low=Infinity,high=-Infinity;
    const start=at;
    for(let j=0;j<=height;j++) for(let i=0;i<=width;i++) {
      const x=((k%10-5)*width+i)*0.05,y=((Math.floor(k/10)-sections/20)*height+j)*0.05;
      const a=0.13*x+0.19*y,b=1.1*x-0.47*y,c=3.1*x+4.13*y;
      const z=Math.sin(a)+0.25*Math.cos(b)+0.08*Math.sin(c);
      const dx=0.13*Math.cos(a)-0.275*Math.sin(b)+0.248*Math.cos(c);
      const dy=0.19*Math.cos(a)+0.1175*Math.sin(b)+0.3304*Math.cos(c);
      const inv=1/Math.sqrt(1+dx*dx+dy*dy);
      v[at++]=x; v[at++]=y; v[at++]=z;
      low=Math.min(low,v[at-1]); high=Math.max(high,v[at-1]);
      v[at++]=-dx*inv; v[at++]=-dy*inv; v[at++]=inv;
    }
    const pos=g.accessors[g.meshes[0].primitives[k].attributes.POSITION];
    pos.min=[v[start],v[start+1],low];
    pos.max=[v[at-6],v[at-5],high];
  }
  const json=JSON.stringify(g);
  assert.ok(json.length<=len);
  buf.write(json.padEnd(len),20);
  return buf;
}

const dir=mkdtempSync(join(tmpdir(),'cw-unique-')),assets=join(dir,'assets');
mkdirSync('out/gate',{recursive:true});
function traverse(gpu,budget,info) {
  const state=join(dir,'state.json'),trace=join(dir,'trace.json');
  execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,
    '--app','geometry_stream','--assets',assets,'--frames',String(frames),'--state',state,
    '--env',JSON.stringify({PAGE_TIMING:'1',PAGE_SCENE:large?'6':'5',PAGE_BYTES:String(budget),
      CW_PROFILE_TRACE:trace,CW_PROFILE_TRACE_START:'20',CW_PROFILE_TRACE_FRAMES:String(window+drain)})],
    {timeout:180000});
  const s=JSON.parse(readFileSync(state));
  const events=JSON.parse(readFileSync(trace)).traceEvents;
  // The next frame start closes the previous wall interval. Discard
  // the extra query frames, keeping all counters aligned with the timings.
  function series(phase,name) {
    const a=events.filter(e=>e.ph===phase&&e.tid===0&&e.name===name);
    assert.equal(a.length,window+drain,name);
    return a.slice(0,window);
  }
  function timing(name,wall=false) {
    const a=series('X',name).map(e=>{
      if(!wall) return e.dur/1000;
      assert(e.args.wall_complete);
      return e.args.wall_ms;
    }).sort((a,b)=>a-b);
    assert.equal(a.length,window);
    assert(a.every(ms=>Number.isFinite(ms)&&ms>=0));
    return {median:a[Math.floor(window/2)],p95:a[Math.floor(window*.95)],
      p99:a[Math.floor(window*.99)],max:a.at(-1)};
  }
  const samples=series('C','geometry.detail_bytes').map(e=>e.args.value);
  assert.equal(samples.length,window);
  const [logicalWidth,logicalHeight,width,height]=s['cw.view'];
  assert(width>0 && height>0);
  const result={gpu,budget,logicalWidth,logicalHeight,width,height,peakDetailBytes:s['pages.max_bytes'],frameMs:timing('frame'),wallMs:timing('frame',true),
    streamMs:timing('geometry.stream'),gpuMs:gpuTraversal(events,window),pages:Object.fromEntries(Object.entries(s).filter(([k])=>k.startsWith('pages.')))};
  console.log(JSON.stringify(result));
  for(const key of ['cw.gpu.errors','cw.three.missing','pages.failures']) assert.equal(s[key],0,key);
  assert.equal(s['pages.tick'],frames);
  assert.equal(s['pages.placements'],info.regions);
  assert.ok(s['pages.max_tests']>0&&s['pages.max_tests']<info.regions/10);
  assert.ok(s['pages.submitted']>0&&s['pages.max_submitted']<info.triangles/50);
  assert.ok(Number.isInteger(result.peakDetailBytes)&&result.peakDetailBytes>=0&&result.peakDetailBytes<=budget);
  // Counter events round to six significant digits. The high-water mark
  // above is exact and includes startup and the tail outside the trace.
  assert.ok(samples.every(n=>n>=0&&n<=Number(result.peakDetailBytes.toPrecision(6))));
  if(budget) {
    assert.ok(s['pages.installed']>0&&s['pages.evictions']>0);
    assert.ok(result.peakDetailBytes>0);
  } else {
    assert.equal(s['pages.requests'],0);
    assert.equal(s['pages.triangles'],info.rootTriangles);
  }
  return result;
}
try {
  const start=performance.now();
  const info=await packGeometry(relief(),assets,{scene:true,levels:4,partition});
  assert.equal(info.triangles,sections*1000000);
  assert.equal(info.placedTriangles,info.triangles);
  assert.equal(info.draws,info.regions);
  const summary={partition,frames,measuredFrames:window,triangles:info.triangles,regions:info.regions,rootBytes:info.rootBytes,
    rootTriangles:info.rootTriangles,totalBytes:info.totalBytes,generateAndPackMs:performance.now()-start};
  console.log(summary);
  for(const gpu of ['gl','webgpu']) {
    const runs=[0,4*1024*1024].map(budget=>traverse(gpu,budget,info));
    assert.ok(runs[1].pages['pages.max_submitted']>runs[0].pages['pages.max_submitted']);
    writeFileSync('out/gate/geometry-unique-'+(large?'200m-':'')+(boundary?'boundary-':'')+gpu+'.json',JSON.stringify({...summary,runs},null,2)+'\n');
  }
} finally {
  rmSync(dir,{recursive:true,force:true});
}
