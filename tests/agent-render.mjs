// Synthetic image controls exercise the grader only.
import assert from 'node:assert/strict';
import {gradeRender} from '../tools/lib/agent-render.mjs';
import {plan,frame} from './agent-sign-fixture.mjs';
const run=fault=>gradeRender(plan,file=>frame(file,fault));
assert.equal((await run()).frames,18);
for(const [fault,reason] of [['still',/motion/],['deleted',/differs/],['relit',/lighting/],
  ['stable',/original flicker/],['blank',/detail/]]) await assert.rejects(run(fault),reason);
console.log('ok   near and far sweeps, missing detail, frozen camera, changed lighting and absent flicker');
