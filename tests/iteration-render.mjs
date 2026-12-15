// Confirm that code-only reloads reuse the original material programs and
// that a rebuilt module changes the resulting frame on the same GPU.
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
await enterGpuSandbox();
const build = resolve('build/native');
const samples = build + '/samples/';
const out = resolve('out/gate/hot');
mkdirSync(out, { recursive:true });
function render(name, command) {
  const path = out+'/'+name;
  execFileSync(build+'/cwhot',[samples+'hot_demo_hot.so'],{ env: {
    ...process.env, CW_FRAMES:'120', CW_HOT_MANUAL:'1', CW_DEBUG_DUMP:path+'.json',
    CW_SCREENSHOT:path+'.png', CW_START_CMDS:command ? '@61 '+command : ''
  },stdio:['ignore','ignore','pipe'] });
  const state = JSON.parse(readFileSync(path+'.json'));
  assert.equal(state['cw.three.missing'],0);
  assert.equal(state['spin.ticks'],120);
  return { angle:state['spin.angle'], frame:readFileSync(path+'.png') };
}
const original = render('original');
const edit = render('edit','hot_code '+samples+'hot_demo_edit.so');
const full = render('programs','hot_reload '+samples+'hot_demo_hot2.so');
assert.equal(edit.angle,original.angle);
assert(edit.frame.equals(original.frame));
assert.notEqual(full.angle,original.angle);
assert(!full.frame.equals(original.frame));
console.log('ok   code-only swap retained pixels, full swap changed the frame, no missing programs');
