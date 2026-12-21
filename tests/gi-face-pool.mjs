import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {capture,gpu} from './lib/gi-room.mjs';

// Global and right grids use 8 px faces. Only the right grid needs depth.
// Under a shared budget the first depth grant comes several frames later.
for(const [mode,frame,allocated,updates] of [
  [67,18,12,[25,25,25]],
  [68,7,18,[14,14,14]],    // left changes from 16 to 12
  [68,11,24,[18,18,18]],   // back to 16 after releasing that size
  [68,18,30,[25,32,25]],   // enable depth on the left and rebake
  [69,37,12,[13,12,12]]    // one probe per frame for all three grids
]){
  const {rgba,w,h,state}=capture('gi-face-pool',mode+'-'+frame,{GI_ROOMS:String(mode),CW_QUALITY:'high'},frame);
  const stats=['face_allocations','face_total','global','left','right','refreshed'].map(k=>state['gi.'+k]);
  console.log('faces',gpu,mode,frame,...stats,createHash('sha256').update(rgba).digest('hex'));
  assert.equal(state['render.skipped'],0);
  assert.deepEqual(stats,[0,allocated,...updates,updates.reduce((a,b)=>a+b)]);
  // Check the two white cards. A stale face can copy another room's light.
  for(const [side,x] of [.42,.58].entries()){
    const p=(Math.floor(x*w)+w*Math.floor(h/2))*4;
    assert(rgba[p+side]>175 && rgba[p+1-side]<60,'local bounce light on card '+side);
    if(!side && mode===68 && frame===18) assert(rgba[p]>210,'depth upgrade reaches the card');
  }
}
