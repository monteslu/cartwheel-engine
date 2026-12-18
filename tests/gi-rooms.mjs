import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { readImage } from '../tools/lib/png.mjs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/gi-rooms-');
console.log(dir);
for (const gpu of ['gl','webgpu']) {
  function run(mode,force=false,frames=mode===10?14:6,expected) {
    const base=dir+'/'+gpu+'-'+mode+'-'+frames+(force?'-every':'');
    execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--app','gi_room','--gpu',gpu,
      '--frames',String(frames),'--shot',base+'.png','--state',base+'.json','--log',base+'.log'],
      {env:{...process.env,GI_ROOMS:String(mode),CW_TEST_GI_FILL_EVERY:force?'1':'0'},timeout:90000});
    const state=JSON.parse(readFileSync(base+'.json'));
    const image=readImage(base+'.png');
    assert.equal(state['cw.gpu.errors'],0);
    assert.equal(state['render.skipped'],0);
    if (expected) {
      const counts=['global','left','right','remaining','grid_budget','peak_refresh','peak_deferred','queued'].map(k=>state['gi.'+k]);
      console.log(gpu,mode,frames,counts);
      assert.deepEqual(counts,expected);
    } else {
      assert.equal(state['gi.remaining'],0);
      assert.equal(state['gi.refreshed'],[0,8,24,16,8,16,24,24,24,24,40][mode]);
    }
    // Average a patch of each white card next to the divider, away from edges.
    function patch(fraction) {
      const sum=[0,0,0];
      let count=0;
      for(let y=Math.floor(image.h*.43);y<image.h*.57;y++)
        for(let x=Math.floor(image.w*(fraction-.02));x<image.w*(fraction+.02);x++) {
          for(let c=0;c<3;c++) sum[c]+=image.rgba[(y*image.w+x)*4+c];
          count++;
        }
      return sum.map(v=>Math.round(v/count));
    }
    const result=[patch(.42),patch(.58)];
    console.log(gpu,mode,force?'uncached':'cached',JSON.stringify(result));
    return result;
  }
  const global=run(1),both=run(2),fallback=run(3),left=run(4),local=run(5);
  function close(a,b) {
    assert(a.flat().every((v,i)=>Math.abs(v-b.flat()[i])<=3),JSON.stringify({a,b}));
  }
  // A relocated fallback must match a cold bake at the destination.
  const initial=[8,0,0,0,0,2,0,0], moved=[16,0,0,0,0,2,0,0];
  const west=run(19,false,14,initial);
  close(run(20,false,14,moved),west);
  close(run(23,false,14,moved),west); // moved while hidden
  close(run(22,false,14,moved),run(21,false,14,initial));
  close(run(20,false,8,[10,0,0,1,0,2,0,0]),[[0,0,0],[0,0,0]]);
  for(let i=0;i<2;i++) {
    // The single grid must show a strong leak. Removing the other room's
    // contribution must retain the dominant colour, even without a fallback.
    assert(global[i][1-i]>100);
    for(const result of [both,local]) {
      assert(result[i][1-i]<global[i][1-i]*.4);
      assert(result[i][i]>global[i][i]*.85);
    }
  }
  close(fallback,[both[0],global[1]]);
  close(left,[local[0],[0,0,0]]);
  close(run(6),fallback); // hide one grid after its bake
  close(run(7),both); // receivers exchange sides
  close(run(8),both); // smaller bounded grids win inside a larger one
  close(local,both);
  close(run(9),both); // swap before baking
  close(run(10),both); // swap after baking, discard old irradiance
  close(run(2,true),both);
  // Three active grids compete for two slots. The short run catches
  // starvation even if a later frame eventually drains the queues.
  run(11,false,5,[4,3,3,3,2,2,22,0]);
  close(run(11,false,12,[8,8,8,0,2,2,22,0]),both);
  // Repeated requests while the right grid is already refreshing coalesce.
  // Each extra sweep adds another bounce. Compare equal sweep counts.
  const rebaked=run(15,false,36,[16,16,24,0,0,24,0,0]);
  close(run(12,false,36,[16,16,24,0,2,2,22,0]),rebaked);
  run(13,false,22,[13,13,12,0,2,2,22,0]);
  run(13,false,26,[45,45,44,0,0,24,22,0]); // independent budgets restored
  const dirty=run(16,false,31,[16,16,16,0,0,24,0,24]);
  close(run(14,false,31,[16,16,16,0,2,2,22,24]),dirty);
  // Spend exactly one capture on the same lighting change. The nearby
  // receiver should turn blue sooner, and the other room stay green.
  const one=[8,9,8,0,1,24,7,8];
  const cursor=run(17,false,8,one),priority=run(18,false,8,one);
  assert(priority[0][2] > cursor[0][2]+20, JSON.stringify({cursor,priority}));
  close([priority[1],cursor[1]],[both[1],both[1]]);
  const settled=run(18,false,15,[8,16,8,0,1,24,7,8]);
  assert(settled[0][2] > 150 && settled[0][0] < 50,JSON.stringify(settled));
}
