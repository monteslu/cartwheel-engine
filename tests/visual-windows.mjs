import {auditPlan} from '../tools/lib/visual.mjs';
// CPU-only controls for large captures. No game or GPU is required.
import assert from 'node:assert/strict';
import { fft } from '../tools/lib/fft.mjs';
import { repeatedMotif, movingMotif } from '../tools/lib/motifs.mjs';
import { alternatingGrid, localizedRepetition, repetition } from '../tools/lib/repetition.mjs';
import { writePng } from '../tools/lib/png.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Interleave transform lengths and directions so a stale cached plan
// cannot pass a forward/inverse round trip by cancelling its own error.
for (const size of [32, 128, 64, 32, 2048, 128, 4096]) {
  for (const inverse of [true, false]) {
    const re=new Float64Array(size), im=new Float64Array(size);
    re[3]=1;
    im[3]=2;
    fft(re,im,inverse);
    for (let i=0;i<size;i++) {
      const phase=(inverse?1:-1)*6*Math.PI*i/size;
      const scale=inverse?size:1;
      assert(Math.abs(re[i]*scale-(Math.cos(phase)-2*Math.sin(phase)))<1e-10);
      assert(Math.abs(im[i]*scale-(Math.sin(phase)+2*Math.cos(phase)))<1e-10);
    }
  }
}
const flat={w:95,h:63,rgba:Buffer.alloc(95*63*4,110)};
assert.equal(repetition(flat,[0,0,95,63]),null);
const w=1920,h=1080,rgba=Buffer.alloc(w*h*4),image={w,h,rgba};
const box=[32,24,1856,1032];
let seed=10417;
for(let i=0;i<rgba.length;i+=4) {
  seed^=seed<<13; seed^=seed>>>17; seed^=seed<<5;
  rgba.writeUInt32LE((seed|0xff000000)>>>0,i);
}
assert.equal(localizedRepetition(image,box),null);
assert.equal(localizedRepetition(image,box,image),null);
const dir=mkdtempSync(join(tmpdir(),'cw-windows-'));
try {
  // Put a weak drifting overlay on high-contrast stationary texture.
  // Neither individual image has a strong correlation peak.
  const motionFrames=[];
  for(const frame of [10,14]) {
    const pixels=Buffer.from(rgba);
    for(let y=800;y<1056;y++) for(let x=1632;x<1888;x++) {
      const i=(y*w+x)*4;
      const offset=rgba[(y*w+(x+frame)%37)*4]%31-15;
      pixels[i]=Math.max(0,Math.min(255,pixels[i]+offset));
    }
    const actual='drift-'+frame+'.png';
    writePng(join(dir,actual),w,h,pixels);
    motionFrames.push({frame,actual});
  }
  function scan(frames,options={}) {
    const file=join(dir,'motion.json');
    writeFileSync(file,JSON.stringify({version:1,motionTiling:true,regions:[{name:'foam',box}],frames,...options}));
    const result=spawnSync(process.execPath,[resolve('tools/cw.mjs'),'visual',file],{encoding:'utf8',timeout:60000});
    const report=JSON.parse(result.stdout);
    assert.equal(result.status,report.ok?0:1,result.stderr);
    return report;
  }
  // A two-pixel detail filter cancels this entire checker. Move the
  // origin through every core alignment and include cropped borders.
  {
    const w=219,h=165,box=[9,7,202,155],size=w*h*4;
    function patch(cell,x0,y0,delta=18,stripes=false) {
      const rgba=Buffer.alloc(size,100);
      for(let y=0;y<cell*8;y++) for(let x=0;x<cell*8;x++)
        if((Math.floor(x/cell)+(stripes?0:Math.floor(y/cell)))%2)
          rgba[4*((y+y0)*w+x+x0)+2]+=delta;
      return {w,h,rgba};
    }
    for(let cell=1;cell<=8;cell++) for(let j=0;j<3;j++) for(let i=0;i<3;i++) {
      const x=box[0]+(i+3)*cell+1,y=box[1]+(j+3)*cell+1;
      const peak=alternatingGrid(patch(cell,x,y),box);
      assert.deepEqual(peak.grid,{cell,channel:'b',contrast:18});
      assert.equal(peak.dx,cell*2);
      for(const [a,b] of peak.points) assert(a>=x && a<x+8*cell && b>=y && b<y+8*cell);
    }
    const x=box[0]+box[2]-8,y=box[1]+box[3]-8;
    const corner=patch(1,x,y);
    assert.deepEqual(localizedRepetition(corner,box).box,[x,y,8,8]);
    assert.equal(alternatingGrid(corner,[box[0],box[1],box[2]-1,box[3]]),null);
    assert.equal(alternatingGrid(patch(3,31,19,11),box),null);
    assert.equal(alternatingGrid(patch(4,31,19,50,true),box),null);
    assert.equal(alternatingGrid(corner,box,corner),null);
    const frames=[-6,6].map((delta,index)=>{
      const actual=join(dir,'grid-'+index+'.png');
      writePng(actual,w,h,patch(1,x,y,delta).rgba);
      return {frame:index+1,actual};
    });
    const result=scan(frames,{tiling:true,regions:[{name:'ridge',box}]});
    assert.deepEqual(result.issues.map(i=>i.issue),['possible moving tiling']);
    const [issue]=result.issues;
    assert.deepEqual(issue.grid,{cell:1,channel:'b',contrast:12});
    assert.deepEqual(issue.box,[x,y,8,8]);
    assert.deepEqual(issue.evidence.map(p=>p.rgb[2]-p.previousRgb[2]),[12,12,12,0,0]);
    const actual=join(dir,'grid-static.png');
    writePng(actual,w,h,corner.rgba);
    const stat=scan([{actual,frame:3}],{motionTiling:false,tiling:true,regions:[{name:'ridge',box}]});
    assert.equal(stat.code,'VISUAL_REGRESSION');
    assert.deepEqual(stat.issues[0].grid,{cell:1,channel:'b',contrast:18});
    assert.deepEqual(stat.issues[0].evidence.map(p=>p.rgb[2]),[100,100,100,118,118]);
    console.log('ok   small alternating grids, signed motion, edge bounds, contrast and stripes');
  }
  // A wide repeating patch along the left edge. Its 151 px offset
  // cannot fit two repeats in a 256 px window. The global sample sees
  // less than one copy and the rest of the frame has unrelated detail.
  {
    const tiled=Buffer.from(rgba);
    const [left,top]=box;
    for(let y=top;y<top+512;y++) for(let x=left;x<left+512;x++) {
      const from=4*(y*w+left+(x-left)%151);
      tiled.writeUInt32LE(rgba.readUInt32LE(from),4*(y*w+x));
    }
    const actual=join(dir,'edge.png');
    writePng(actual,w,h,tiled);
    const frame={frame:13,actual};
    const settings={motionTiling:false,tiling:true};
    assert(scan([frame],settings).ok);
    const options={...settings,tilingWindows:[256,512]};
    const found=scan([frame],options);
    assert.equal(found.code,'VISUAL_REGRESSION');
    const issue=found.issues.find(v=>v.issue==='possible tiling');
    assert.deepEqual(issue.box,[left,top,512,512]);
    assert.equal(issue.points[1][0]-issue.points[0][0],151);
    const still=join(dir,'still.png');
    writePng(still,w,h,Buffer.alloc(tiled.length,128));
    const motion=scan([{actual:still,frame:12},frame],{tilingWindows:[256],regions:[
      {name:'foam',box,tilingWindows:[512]}]});
    assert.equal(motion.issues[0].issue,'possible moving tiling');
    assert.deepEqual(motion.issues[0].box,issue.box);
    assert.equal(localizedRepetition(image,box,undefined,[128,512,1024]),null);
    for(const tilingWindows of [[],[256,256],[512,128],[512.5],[2048],null,'512'])
      assert.equal(scan([frame],{...settings,tilingWindows}).code,'INVALID_PLAN');
    assert.equal(scan([frame],{...settings,regions:[{name:'edge',box,tilingWindows:[0]}]}).code,'INVALID_REGION');
  }
  // One offset above, twice that offset below, never all three
  // together. Every reported endpoint must be a real source pixel.
  {
    const w=192,h=150,rgba=Buffer.alloc(w*h*4,128),box=[0,0,w,h];
    let seed=3299;
    for(let y=8;y<142;y++) for(let x=10;x<54;x++) {
      if(y>=88 && y<96) continue;
      seed^=seed<<13; seed^=seed>>>17; seed^=seed<<5;
      for(const dx of [0,y<88?60:120]) rgba.writeUInt32LE((seed|0xff000000)>>>0,4*(y*w+x+dx));
    }
    const actual=join(dir,'pairs.png');
    writePng(actual,w,h,rgba);
    for(const tilingPlane of [undefined,{corners:[[0,0],[191,0],[191,149],[0,149]],size:[w,h]}]) {
      const issue=scan([{frame:1,actual}],{tiling:true,motionTiling:false,
        regions:[{name:'pairs',box,tilingPlane}]}).issues[0];
      assert.equal(issue.points,undefined);
      assert.deepEqual(issue.pairs.map(([[x,y],[a,b]])=>[a-x,b-y]),[[60,0],[120,0]]);
      assert.deepEqual(issue.hotspot,issue.pairs[0][0]);
      assert.deepEqual(issue.evidence.map(({x,y})=>[x,y]),issue.pairs.flat());
    }
  }
  // The far edge of a projected surface is half as wide as its near
  // edge. Generate directly from screen rays, independently of the scan.
  {
    const w=361,h=241,box=[10,10,341,221];
    const plane={corners:[[100,20],[260,20],[340,220],[20,220]],size:[241,161]};
    const capture=(frame,pattern)=>{
      const p=Buffer.alloc(w*h*4,255);
      for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
        const scale=1+(y-20)/200;
        const u=120+1.5*(x-180)/scale,v=1.6*(y-20)/scale;
        const i=(y*w+x)*4;
        const detail=rgba[(y*w+x)*4]%81;
        const tile=rgba[4*(Math.floor(v/3+20)*100+Math.floor((u+400)%40/3))]%161;
        for(let c=0;c<3;c++) p[i+c]=detail+(pattern && u>=0 && u<=240 && v>=0 && v<=160 ? tile : 80);
      }
      const actual='plane-'+frame+'.png';
      writePng(join(dir,actual),w,h,p);
      return {frame,actual};
    };
    const a=capture(1,false),b=capture(2,true);
    const config=tilingPlane=>({tiling:true,regions:[{name:'floor',box,tilingPlane}]});
    assert.equal(scan([a,b],config(undefined)).ok,true);
    const result=scan([a,b],config(plane));
    assert.deepEqual(result.issues.map(i=>i.issue),['possible tiling','possible moving tiling']);
    for(const issue of result.issues) {
      assert.deepEqual(issue.box,[20,20,321,201]);
      assert.deepEqual(issue.plane.polygon,plane.corners);
      assert.equal(issue.frame,2);
      assert.equal(issue.points.length,3);
      const xs=issue.points.map(([x,y])=>120+1.5*(x-180)/(1+(y-20)/200));
      for(let i=1;i<3;i++) assert.ok(Math.abs(xs[i]-xs[i-1]-40)<2,JSON.stringify(issue));
    }
    assert.equal(result.issues[1].from,1);
    assert.equal(result.frames[1].regions[0].repetition.dx,40);
    assert.equal(scan([a,{...a,frame:3}],config(plane)).ok,true);
    for(const invalid of [null,{...plane,size:[900,160]},{...plane,size:[23,40]},{...plane,size:[256,1025]},
        {...plane,corners:plane.corners.slice().reverse()},
        {...plane,corners:[[100,20],[260,20],[20,220],[340,220]]},
        {...plane,corners:[[100,20],[260,20],[351,220],[20,220]]}])
      assert.equal(scan([a,b],config(invalid)).code,'INVALID_REGION');
  }
  console.log('ok   projected static and moving tiles, screen evidence and invalid planes');
  // A pan moves the same noisy ground 29 pixels right and 9 down.
  // Repeated weak foam appears only after the ground has been aligned.
  {
    const w=340,h=200,box=[0,0,w,h],size=[256,144];
    const regions=[{name:'pool',box,tilingPlane:{tracked:true,size}}];
    const pixels=[];
    function pan(frame,left,top,foam) {
      const data=Buffer.alloc(w*h*4,255);
      for(let y=0;y<size[1];y++) for(let x=0;x<size[0];x++) {
        const i=4*((y+top)*w+x+left);
        const ripple=foam?rgba[4*(w*y+x%31)]%31-15:0;
        for(let c=0;c<3;c++) data[i+c]=24+(rgba[4*(w*y+x)+c]%208)+ripple;
      }
      pixels.push(data);
      const actual='pan-'+frame+'.png';
      writePng(join(dir,actual),w,h,data);
      const right=left+255,bottom=top+143;
      return {frame,actual,planes:{pool:[[left,top],[right,top],[right,bottom],[left,bottom]]}};
    }
    const a=pan(12,12,16,false),b=pan(15,41,25,true),plain=pan(17,41,25,false);
    const raw=[a,b].map(({frame,actual})=>({frame,actual}));
    assert(scan(raw,{regions:[{name:'pool',box}]}).ok);
    assert(scan([a,plain],{regions}).ok);
    const result=scan([a,b],{regions});
    assert.equal(result.issues.length,1);
    const [issue]=result.issues;
    assert.equal(issue.issue,'possible moving tiling');
    assert.equal(issue.from,12);
    assert.deepEqual(issue.plane.previousCorners,a.planes.pool);
    assert.deepEqual(issue.plane.corners,b.planes.pool);
    assert(issue.evidence.length>=3);
    for(const {x,y,previousPoint,previousRgb} of issue.evidence) {
      assert.deepEqual(previousPoint,[x-29,y-9]);
      const i=4*((y-9)*w+x-29);
      assert.deepEqual(previousRgb,[...pixels[0].subarray(i,i+3)]);
    }
    assert(scan([a,{...b,cut:true},{...b,frame:17}],{regions}).ok);
    for(const planes of [null,{},[],{other:b.planes.pool},{...b.planes,stray:[]},{pool:[[0,0]]}])
      assert.equal(scan([a,{...b,planes}],{regions}).code,'INVALID_REGION');
    assert.equal(scan([a,b],{regions:[{name:'pool',box}]}).code,'INVALID_REGION');
    assert.equal(scan([a,b],{regions:[{name:'pool',box,tilingPlane:{tracked:true,size,corners:a.planes.pool}}]}).code,'INVALID_REGION');
  }
  console.log('ok   tracked surface motion, previous pixel evidence, camera cuts and invalid tracks');
  // Three screen sizes, a quarter turn, a reflection and a nonzero crop.
  {
    const w=544,h=240,box=[9,13,515,220],scales=[1,2,4];
    const pixels=Buffer.alloc(w*h*4,90),baseline=Buffer.from(pixels),sparse=Buffer.from(pixels);
    const positions=[[26,33,1],[112,92,2],[285,29,4]];
    for(const [left,top,step] of positions) {
      for(let y=0;y<48*step;y++) for(let x=0;x<48*step;x++) {
        const u=Math.floor(x/step),v=Math.floor(y/step);
        const [a,b]=step===1?[u,v]:step===2?[v,47-u]:[47-u,v];
        for(let c=0;c<3;c++) {
          const i=((top+y)*w+left+x)*4+c;
          pixels[i]=48+(rgba[(b*48+a)*4+c]>>1);
          if((left+x-box[0])%step===0 && (top+y-box[1])%step===0) sparse[i]=pixels[i];
        }
      }
    }
    const sample={w,h,rgba:pixels};
    assert.equal(repeatedMotif(sample,box),null);
    assert.equal(repeatedMotif(sample,box,[1,2]),null);
    assert.equal(repeatedMotif({w,h,rgba:sparse},box,scales),null);
    const checkScaled=match=>{
      assert.equal(match.score,1);
      assert.deepEqual(match.scales,scales);
      for(const [i,[x,y]] of match.points.entries()) {
        const s=scales[i],r=12*s;
        assert.deepEqual(match.boxes[i],[x-r,y-r,2*r+1,2*r+1]);
        const [a,b,c,d]=match.transforms[i],[ox,oy]=match.points[0];
        for(let u=-12;u<=12;u++) for(let v=-12;v<=12;v++) {
          const p=4*((oy+v)*w+ox+u),q=4*((y+s*(c*u+d*v))*w+x+s*(a*u+b*v));
          assert(pixels.subarray(p,p+3).equals(pixels.subarray(q,q+3)));
        }
      }
    };
    checkScaled(repeatedMotif(sample,box,scales));
    checkScaled(movingMotif(sample,{w,h,rgba:baseline},box,scales));
    writePng(join(dir,'scaled.png'),w,h,pixels);
    writePng(join(dir,'base.png'),w,h,baseline);
    const pair=[{frame:1,actual:'base.png'},{frame:2,actual:'scaled.png'}];
    const options={motionTiling:false,motifs:true,motionMotifs:true,regions:[{name:'shore',box}]};
    const result=scan(pair,{...options,motifScales:scales});
    assert.equal(result.code,'VISUAL_REGRESSION');
    assert.deepEqual(result.issues.map(r=>r.scales),[scales,scales]);
    for(const issue of result.issues) assert.deepEqual(issue.points,issue.evidence.map(p=>[p.x,p.y]));
    assert(scan(pair,{...options,motifScales:scales,regions:[{name:'shore',box,motifScales:[1]}]}).ok);
    for(const motifScales of [[],[0],[1.5],[2,1],[1,1],[5],null])
      assert.equal(scan(pair,{...options,motifScales}).code,'INVALID_PLAN');
    assert.equal(scan(pair,{...options,regions:[{name:'tiny',box:[0,0,96,96],motifScales:[4]}]}).code,'INVALID_REGION');
    console.log('ok   scaled static and moving scenery, orientation, signed deltas and sub-grid control');
  }
  const drift=scan(motionFrames,{tiling:true});
  assert.deepEqual(drift.issues.map(i=>i.issue),['possible moving tiling']);
  const {from,peak}=drift.frames[1].regions[0].motionRepetition;
  assert.equal(from,10);
  assert.equal(drift.issues[0].from,10);
  for(const {previousRgb,rgb} of drift.issues[0].evidence) {
    assert.deepEqual(previousRgb.slice(1),rgb.slice(1));
  }
  assert.deepEqual(drift.issues[0].evidence.map(({x,y})=>[x,y]),peak.points);
  assert.deepEqual(peak.points.map(([x,y],j)=>[x-37*j,y]),Array(3).fill(peak.points[0]));
  assert.deepEqual(peak.box,[1632,800,256,256]);
  assert.deepEqual([peak.dx,peak.dy],[37,0]);
  assert(peak.score>.9);
  const [first,last]=motionFrames;
  const cut={...last,cut:true};
  assert.equal(scan([first,cut]).code,'MISSING_MOTION_PAIR');
  assert.equal(scan([first],{motionTiling:'yes'}).code,'INVALID_PLAN');
  const still=scan([first,cut,{...last,frame:15}]);
  assert(still.ok);
  assert.equal(still.frames[1].regions[0].motionRepetition,undefined);
  assert.deepEqual(still.frames[2].regions[0].motionRepetition,{from:14,peak:null});
  // The raster staircase of a translating silhouette repeats every
  // (19, 2) pixels. Its energy lies on one edge, unlike a tiled surface.
  function slope(offset) {
    const rgba=Buffer.alloc(256*256*4);
    for(let y=0;y<256;y++) for(let x=0;x<256;x++)
      rgba[4*(y*256+x)]=y<=100+offset+x*2/19?220:20;
    return {w:256,h:256,rgba};
  }
  assert.equal(localizedRepetition(slope(4),[0,0,256,256],slope(0)),null);
  // A directional blur produces streaks, with monotonically falling
  // correlation along (-3,1). A real tile at (-6,2) must still fail.
  function streaks(n) {
    let seed=42;
    const rgba=Buffer.alloc(256*256*4),noise=Buffer.alloc(256*256);
    for(let i=0;i<noise.length;i++) noise[i]=(seed=(Math.imul(1664525,seed)+1013904223)>>>0)>>>24;
    for(let y=0;y<256;y++) for(let x=0;x<256;x++){
      let value=0;
      for(let k=0;k<n;k++) value+=noise[((y+k)%256)*256+((x+256-3*k)%256)];
      rgba[4*(y*256+x)]=value/n;
    }
    return {w:256,h:256,rgba};
  }
  const streak=streaks(8);
  assert((localizedRepetition(streak,[0,0,256,256])?.score??0)<.4);
  for(let y=2;y<256;y++) for(let x=0;x<256;x++)
    streak.rgba[4*(y*256+x)]=streak.rgba[4*((y-2)*256+(x+6)%256)];
  assert(localizedRepetition(streak,[0,0,256,256])?.score>.9);
  // Three copies with irregular offsets and varying brightness. The global
  // translation detector cannot find a common period in this frame.
  const spots=[[35,31],[931,831],[1831,514]];
  // Irregularly spaced synchronized foam flashes, hidden in either still
  // by the stationary grain. Preserve the sign of both dark and light detail.
  const grain=Buffer.from(rgba);
  for(let i=0;i<grain.length;i++) if(i%4!==3) grain[i]=32+(grain[i]>>1);
  const flashes=Buffer.from(grain);
  function flash(j,sign) {
    const [left,top]=spots[j];
    for(let y=0;y<56;y++) for(let x=0;x<56;x++) for(let c=0;c<3;c++) {
      const i=4*((top+y)*w+left+x)+c;
      flashes[i]=grain[i]+sign*((rgba[4*(y*w+x)+c]>>2)-32);
    }
  }
  flash(0,1); flash(1,1); flash(2,-1);
  assert.equal(movingMotif({w,rgba:flashes},{w,rgba:grain},box),null);
  flash(2,1);
  const motion={motionTiling:false,motionMotifs:true,motifs:true};
  const flashFrames=[{frame:32,actual:'grain.png'},{frame:35,actual:'flashes.png'}];
  writePng(join(dir,'grain.png'),w,h,grain);
  writePng(join(dir,'flashes.png'),w,h,flashes);
  const burst=scan(flashFrames,motion);
  assert.deepEqual(burst.issues.map(i=>i.issue),['possible repeated moving motif']);
  const blink=burst.issues[0];
  assert.equal(blink.from,32);
  assert.equal(blink.observed,1);
  assert.equal(burst.frames[1].regions[0].motionMotif.from,32);
  for(const [j,{x,y,rgb,previousRgb}] of blink.evidence.entries()) {
    assert(spots.some(([a,b])=>x>=a&&x<a+56&&y>=b&&y<b+56));
    assert.deepEqual(blink.boxes[j],[x-12,y-12,25,25]);
    const p=4*(y*w+x);
    assert.deepEqual(previousRgb,[...grain.subarray(p,p+3)]);
    assert.deepEqual(rgb,[...flashes.subarray(p,p+3)]);
  }
  assert.equal(scan([first,cut],motion).code,'MISSING_MOTION_PAIR');
  assert.equal(scan([first],{motionMotifs:1}).code,'INVALID_PLAN');
  assert.equal(scan([first],{regions:[{name:'tiny',box:[0,0,24,64],motionMotifs:true}]}).code,'INVALID_REGION');
  const frozen=scan([first,{...first,frame:11}],{motionTiling:false,regions:[{name:'still',box,motionMotifs:true}]});
  assert.deepEqual(frozen.frames[1].regions[0].motionMotif,{from:10,motif:null});
  console.log('ok   signed animation matches on irregular backgrounds, inversion, static frames and cuts');
  const copies=Buffer.from(rgba);
  for(const [j,[left,top]] of spots.entries()) {
    for(let y=0;y<56;y++) for(let x=0;x<56;x++) for(let c=0;c<3;c++) {
      const value=rgba[4*(y*w+x)+c]>>1;
      copies[4*((top+y)*w+left+x)+c]=value+j*29;
    }
    if(j===1) assert.equal(repeatedMotif({w,h,rgba:copies},box),null);
  }
  const actual='motifs.png';
  writePng(join(dir,actual),w,h,copies);
  const motifs=scan([{frame:22,actual}],{motifs:true,regions:[{name:'rocks',box}],motionTiling:false});
  assert.equal(motifs.code,'VISUAL_REGRESSION');
  assert.deepEqual(motifs.issues.map(i=>i.issue),['possible repeated motif']);
  const hit=motifs.issues[0];
  assert.equal(hit.observed,1);
  const local=hit.points.map(([x,y],i)=>{
    const [left,top]=spots.find(([a,b])=>x>=a&&x<a+56&&y>=b&&y<b+56);
    assert.deepEqual(hit.boxes[i],[x-12,y-12,25,25]);
    assert.deepEqual([hit.evidence[i].x,hit.evidence[i].y],[x,y]);
    return [x-left,y-top];
  });
  assert.deepEqual(local,[local[0],local[0],local[0]]);
  assert.equal(scan([{frame:22,actual}],{motifs:'yes'}).code,'INVALID_PLAN');
  assert.equal(scan([{frame:22,actual}],{regions:[{name:'tiny',box:[0,0,24,64],motifs:true}]}).code,'INVALID_REGION');
  assert.equal(repeatedMotif(slope(0),[0,0,256,256]),null);
  // A faint copy should still match when all three patches agree, even
  // with a different base color in each patch.
  const faint={w:256,h:128,rgba:Buffer.alloc(256*128*4)};
  for(const [n,[u,v]] of [[0,0],[101,60],[191,12]].entries()) {
    for(let y=0;y<60;y++) for(let x=0;x<60;x++) for(let c=0;c<3;c++) {
      const grain=rgba[4*(Math.floor(y/3)*w+Math.floor(x/3))+c]>>5;
      faint.rgba[4*((v+y)*256+u+x)+c]=80+12*n+grain;
    }
  }
  assert.equal(repeatedMotif(faint,[0,0,256,128]).score,1);
  assert.equal(repeatedMotif(faint,[0,0,180,128]),null);
  // Identical bright outlines with unrelated interior textures should pass.
  let grainSeed=22683;
  for(const [n,[u,v]] of [[0,0],[101,60],[191,12]].entries()) {
    for(let y=0;y<60;y++) for(let x=0;x<60;x++) for(let c=0;c<3;c++) {
      grainSeed=(Math.imul(grainSeed,1664525)+1013904223)>>>0;
      faint.rgba[4*((v+y)*256+u+x)+c]=80+12*n+(grainSeed>>>29);
    }
  }
  assert.equal(repeatedMotif(faint,[0,0,256,128]),null);
  console.log('ok   irregular repeated scenery, exposure offsets, two-copy and single-edge controls');
  // Check all eight orientations. The first hit may come from any copy.
  // Applying its reported transforms must line up every pixel in the boxes.
  const axes=[
    [1,0,0,1],[0,-1,1,0],[-1,0,0,-1],[0,1,-1,0],
    [-1,0,0,1],[0,-1,-1,0],[1,0,0,-1],[0,1,1,0]
  ];
  const patch=Buffer.alloc(257*114*4);
  for(let turn=1;turn<8;turn++) {
    patch.fill(0);
    for(const [cx,cy,k] of [[32,32,0],[115,80,turn],[221,53,(turn+3)%8]]) {
      const [a,b,c,d]=axes[k];
      for(let y=-32;y<=32;y++) for(let x=-32;x<=32;x++) {
        const dst=4*((cy+c*x+d*y)*257+cx+a*x+b*y);
        patch.writeUInt32LE(rgba.readUInt32LE(((y+32)*w+x+32)*4),dst);
      }
    }
    const name='turn-'+turn+'.png';
    writePng(join(dir,name),257,114,patch);
    const report=scan([{frame:turn,actual:name}],{motifs:true,motionTiling:false,regions:undefined});
    assert.equal(report.code,'VISUAL_REGRESSION');
    const {points,transforms,observed}=report.issues[0];
    assert.equal(observed,1);
    assert.deepEqual(transforms[0],axes[0]);
    assert(transforms.some(m=>m.some((v,i)=>v!==axes[0][i])));
    for(let y=-12;y<=12;y++) for(let x=-12;x<=12;x++) {
      const values=points.map(([cx,cy],i)=>{
        const [a,b,c,d]=transforms[i];
        return patch.readUInt32LE(4*((cy+c*x+d*y)*257+cx+a*x+b*y));
      });
      assert.equal(new Set(values).size,1);
    }
  }
  console.log('ok   quarter turns, mirrored scenery and pixel-accurate relative transforms');
  const frames=[];
  for(let frame=0;frame<2;frame++) {
    const left=1632,top=800;
    for(let y=top;y<top+256;y++) for(let x=left;x<left+256;x++) {
      const source=(y*w+((x-left+frame)%37))*4;
      rgba.writeUInt32LE(rgba.readUInt32LE(source),(y*w+x)*4);
    }
    assert.equal(repetition(image,box),null);
    const actual=frame+'.png';
    writePng(join(dir,actual),w,h,rgba);
    frames.push({frame,actual});
  }
  const file=join(dir,'plan.json');
  writeFileSync(file,JSON.stringify({version:1,regions:[{name:'shore',box,tiling:true}],frames}));
  const result=spawnSync(process.execPath,[resolve('tools/cw.mjs'),'visual',file],{encoding:'utf8',timeout:30000});
  assert.equal(result.status,1,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.code,'VISUAL_REGRESSION');
  assert.deepEqual(report.issues.map(i=>i.issue),['possible tiling','possible tiling']);
  for(const issue of report.issues) {
    const pixels=issue.evidence;
    assert.equal(pixels.length,3);
    assert.deepEqual(pixels.map(p=>p.rgb),Array(3).fill(pixels[0].rgb));
    assert.deepEqual(issue.hotspot,issue.points[0]);
  }
  for(const frame of report.frames) {
    const peak=frame.regions[0].repetition;
    assert.deepEqual(peak.box,[1632,800,256,256]);
    assert.equal(peak.dy,0);
    assert.equal(peak.dx,37);
    assert(peak.score>.9);
  }
  console.log('ok   off-center static and moving texture repetition, camera cuts and stills at 1080p');
} finally { rmSync(dir,{recursive:true,force:true}); }

// Each pixel encodes a different binary sequence. Compare the compact
// streak counters against the actual times of the last three changes.
{
  const w=256,h=256,n=w*h,images=[];
  for(let frame=0;frame<16;frame++){
   const rgba=Buffer.alloc(n*4,255);
   for(let pixel=0;pixel<n;pixel++) rgba[4*pixel]=pixel>>frame&1?144:64;
   images.push({w,h,rgba});
  }
  for(const flickerHold of [0,1,2,3,4,7,15]) {
   const {frames}=auditPlan({version:1,frames:images.map((_,frame)=>({frame,actual:'signal'})),regions:[{name:'x',box:[0,0,w,h],maxShimmer:1,flickerHold}]},'.',(_,i)=>images[i]);
   for(const {frame,regions:[{shimmer}]} of frames.slice(3)){
     let from=frame-3,pixels=0;
     for(let pixel=0;pixel<n;pixel++) {
       const changes=[];
       for(let f=1;f<=frame;f++) if(((pixel>>f)^(pixel>>(f-1)))&1) changes.push(f);
       const [a,b,c]=changes.slice(-3);
       if(c===frame && b-a<=1+flickerHold && c-b<=1+flickerHold) {
         pixels++;from=Math.min(from,a-1);
       }
     }
     assert.equal(shimmer.from,from);assert.equal(shimmer.pixels,pixels);
   }
  }
}
