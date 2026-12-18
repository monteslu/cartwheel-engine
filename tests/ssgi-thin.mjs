import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { readImage } from '../tools/lib/png.mjs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/ssgi-thin-');
console.log(dir);
const hosts=process.env.CW_TEST_GPU==='software'?['native']:['native','romdev'];
for (const host of hosts) for (const gpu of ['gl','webgpu']) {
  function capture(enabled) {
    const base=dir+'/'+host+'-'+gpu+'-'+enabled;
    execFileSync(process.execPath,['tools/run-cart.mjs','--host',host,'--app','ssgi_lambert','--gpu',gpu,
      '--frames','6','--env','{"SSGI_THIN":"1"}','--shot',base+'.png','--state',base+'.json','--start-cmds',
      'quality high;set Room/Post aa NONE;set Room/Camera rotation vec3(0, 0, 0);set Room/Post ssgi '+enabled],
      {timeout:90000});
    const s=JSON.parse(readFileSync(base+'.json'));
    assert.equal(s['cw.gpu.errors'],0);
    assert.equal(s['ssgi.ran'],Number(enabled));
    return readImage(base+'.png');
  }
  const off=capture(false), on=capture(true);
  assert.deepEqual([off.w,off.h,on.w,on.h],[1920,1080,1920,1080]);
  let worst=0,changed=0,visible=0,room=0;
  for(let y=0;y<off.h;y++)for(let x=0;x<off.w;x++){
    const i=4*(y*off.w+x);
    const diff=Math.max(Math.abs(off.rgba[i]-on.rgba[i]),Math.abs(off.rgba[i+1]-on.rgba[i+1]),
      Math.abs(off.rgba[i+2]-on.rgba[i+2]));
    if (off.rgba[i+2]>off.rgba[i]+50 && off.rgba[i+2]>off.rgba[i+1]+50) {
      assert.equal(x,961);
      worst=Math.max(worst,diff);
      visible++;
      if(diff>3)changed++;
    } else if(diff>3)room++;
  }
  console.log(host,gpu,off.w,off.h,{visible,changed,worst,room});
  assert(visible>750 && room>100000,'Expected the foreground strip against a room receiving SSGI');
  assert.equal(changed,0);
}
