// Reposition a baked fallback through the runtime debug channel.
// The 5 x 3 x 5 grid takes two sweeps and must settle again after the move.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

mkdirSync('out/gate',{recursive:true});
const dir=mkdtempSync('out/gate/gi-relocate-');
const hosts=process.env.CW_TEST_GPU==='software'?['native']:['native','romdev'];
for (const host of hosts) for (const gpu of ['gl','webgpu']) {
  const state=dir+'/'+host+'-'+gpu+'.json';
  execFileSync(process.execPath,['tools/run-cart.mjs','--host',host,'--app','gi_room','--gpu',gpu,
    '--frames','16','--env','{"GI_DIRTY":"1"}','--state',state,
    '--start-cmds','@10 set Room/Bounce position vec3(0.5, 2, 0)'],{timeout:120000});
  const s=JSON.parse(readFileSync(state));
  console.log(host,gpu,s['gi.tick'],s['gi.refreshed'],s['gi.peak_refresh'],s['gi.last_probe']);
  assert.equal(s['gi.refreshed'],150);
  assert.equal(s['gi.peak_refresh'],75);
  assert.equal(s['gi.last_probe'],74);
  assert.equal(s['cw.gpu.errors'],0);
  // A camera step exposes one 3 x 5 strip, updated two probes per frame.
  execFileSync(process.execPath,['tools/run-cart.mjs','--host',host,'--app','gi_room','--gpu',gpu,
    '--frames','20','--env','{"GI_DIRTY":"1"}','--state',state,
    '--start-cmds','@2 set Room/Bounce follow_camera true;@10 set Room/Camera position vec3(2, 1.9, 8.2)'],{timeout:120000});
  const moved=JSON.parse(readFileSync(state));
  console.log(host,gpu,'scroll',moved['gi.refreshed'],moved['gi.peak_refresh'],moved['gi.remaining']);
  assert.equal(moved['gi.refreshed'],15);
  assert.equal(moved['gi.peak_refresh'],2);
  assert.equal(moved['gi.remaining'],0);
  assert.equal(moved['cw.gpu.errors'],0);
}
