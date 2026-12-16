import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { readImage } from '../tools/lib/png.mjs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/gi-rooms-');
console.log(dir);
for (const gpu of ['gl','webgpu']) {
  function run(mode,force=false) {
    const base=dir+'/'+gpu+'-'+mode+(force?'-every':'');
    execFileSync(process.execPath,['tools/run-cart.mjs','--host','native','--app','gi_room','--gpu',gpu,
      '--frames',mode===10?'14':'6','--shot',base+'.png','--state',base+'.json','--log',base+'.log'],
      {env:{...process.env,GI_ROOMS:String(mode),CW_TEST_GI_FILL_EVERY:force?'1':'0'},timeout:90000});
    const state=JSON.parse(readFileSync(base+'.json'));
    const image=readImage(base+'.png');
    assert.equal(state['cw.gpu.errors'],0);
    assert.equal(state['render.skipped'],0);
    assert.equal(state['gi.remaining'],0);
    assert.equal(state['gi.refreshed'],[0,8,24,16,8,16,24,24,24,24,40][mode]);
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
}
