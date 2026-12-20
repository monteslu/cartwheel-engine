// Traversal workload. Reuse a real two-material mesh and scramble its
// placement order. Keep the generated GLB and page files out of the SDK.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packGeometry} from '../tools/geometry-pages.mjs';
import {drain,gpuTraversal} from './lib/geometry-timing.mjs';
import {gpu} from './lib/render-capture.mjs';

const count=100000;
const src=readFileSync('samples/vis_city/project/models/tree.glb');
const end=20+src.readUInt32LE(12),g=JSON.parse(src.subarray(20,end));
let seed=27479;
const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
g.nodes=Array.from({length:count},(_,i)=>{
  const angle=random()*Math.PI, scale=0.65+0.7*random();
  return {mesh:0,translation:i?[3000*random()-1500,0,3000*random()-1500]:[0,0,0],
    rotation:[0,Math.sin(angle),0,Math.cos(angle)],scale:[scale,scale,scale]};
});
g.scenes=[{nodes:g.nodes.map((_,i)=>i)}];
g.scene=0;
const json=Buffer.from(JSON.stringify(g));
const buf=Buffer.concat([src.subarray(0,20),json,Buffer.alloc((4-json.length%4)%4,32),src.subarray(end)]);
buf.writeUInt32LE(buf.length,8);
buf.writeUInt32LE(buf.length-src.length+end-20,12);
const tmp=mkdtempSync(join(tmpdir(),'cw-grove-')), assets=join(tmp,'assets');
try {
  const info=await packGeometry(buf,assets,{scene:true});
  assert.equal(info.placedTriangles,265600000);
  assert.equal(info.detailBytes,62848);
  const finest=info.parts.reduce((bytes,part)=>bytes+statSync(info.path+'.'+part.start+'.0.bin').size,0);
  assert.equal(finest,48224);
  const trace=join(tmp,'trace.json');
  const state='out/gate/geometry-scale-'+gpu+'.json';
  execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--gpu',gpu,
    '--app','geometry_stream','--assets',assets,'--frames','180','--state',state,
    '--env',JSON.stringify({PAGE_TIMING:'1',PAGE_SCENE:'5',PAGE_BYTES:String(finest),
      CW_PROFILE_TRACE:trace,CW_PROFILE_TRACE_START:'20',CW_PROFILE_TRACE_FRAMES:String(150+drain)})],{timeout:90000});
  const s=JSON.parse(readFileSync(state));
  console.log(gpu,Object.fromEntries(Object.entries(s).filter(([key])=>key.startsWith('pages.'))));
  for (const key of ['cw.gpu.errors','cw.three.missing','pages.failures']) assert.equal(s[key],0,key);
  assert.equal(s['pages.tick'],180);
  assert.equal(s['pages.placements'],2*count);
  assert.equal(s['pages.batches'],2048);
  assert.equal(s['pages.batch_tests'],s['pages.batches']);
  assert.equal(s['pages.triangles'],info.placedTriangles);
  assert.equal(s['pages.bytes'],finest);
  assert.equal(s['pages.requests'],2);
  assert.ok(s['pages.max_tests']>0 && s['pages.max_tests']<count/20);
  assert.ok(s['pages.submitted']>0 && s['pages.max_submitted']<info.placedTriangles/40);
  const events=JSON.parse(readFileSync(trace)).traceEvents;
  const gpuMs=gpuTraversal(events,150);
  console.log(gpu,'GPU ms',gpuMs);
  writeFileSync('out/gate/geometry-scale-'+gpu+'-timing.json',JSON.stringify({gpu,gpuMs},null,2)+'\n');
  for (const name of ['frame','geometry.stream']) {
    const times=events.filter(e=>e.ph==='X' && e.tid===0 && e.name===name).slice(0,150).map(e=>e.dur/1000).sort((a,b)=>a-b);
    assert.equal(times.length,150);
    console.log(gpu,name,'main thread ms',{median:times[75],p95:times[142],max:times.at(-1)});
  }
  const values=name=>events.filter(e=>e.ph==='C' && e.name==='geometry.'+name).slice(0,150).map(e=>e.args.value);
  const samples=values('placement_tests');
  assert.equal(samples.length,150);
  assert.ok(new Set(samples).size>1,'camera never crossed a batch boundary');
  assert.deepEqual(values('batch_tests'),Array(150).fill(2048));
  assert.deepEqual(values('detail_bytes'),Array(150).fill(finest));
} finally {
  rmSync(tmp,{recursive:true,force:true});
}
