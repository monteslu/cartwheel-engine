// The web export's GL frame pacing (tools/cwexport/templates/web/player.js gpuPace): with WebGL the player puts a fence
// after each frame and the next frame waits for the fence three frames back, as WebGPU waits for the queue, so the page
// never runs more than 3 frames ahead of the GPU. The pacing code is taken from player.js as it ships and run against a
// fake WebGL2 context whose GPU finishes one frame every 4 ms while the page could make one every 0.2 ms: the page must
// stay within 3 unfinished frames, finish all its frames, and delete every fence it waited on.
// CONTROL: the same code with its limit off (?inflight=0, as the player had none on GL before) runs far ahead and must
// fail the check.
//   node tests/web-gl-pace.mjs
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'tools/cwexport/templates/web/player.js'), 'utf8');
const from = src.indexOf('const FRAMES_IN_FLIGHT');
const to = src.indexOf('\n}\n', src.indexOf('async function gpuPace()'));
if (from < 0 || to < 0) { console.error('FAIL web-gl-pace: player.js has no FRAMES_IN_FLIGHT / gpuPace'); process.exit(1); }
const code = src.slice(from, to + 2);

/** run `frames` frames through gpuPace with the player's ?inflight=q; returns the most frames the page ran ahead */
async function run(q, frames = 60) {
  const fences = [];
  let submitted = 0, finished = 0, deleted = 0;   // frames the page gave the GPU, frames it finished; fences deleted
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117, SYNC_STATUS: 0x9114, SIGNALED: 0x9119, UNSIGNALED: 0x9118,
    isContextLost: () => false,
    fenceSync: () => { const f = { frame: submitted - 1 }; fences.push(f); return f; },
    flush: () => {},
    getSyncParameter: (f) => (f.frame < finished ? 0x9119 : 0x9118),
    deleteSync: () => { deleted++; },
  };
  const ctx = {
    location: { search: q === null ? '' : `?inflight=${q}` }, URLSearchParams, MessageChannel, performance, setTimeout, Promise,
    host: { usesWgpu: false }, canvas: { getContext: (k) => (k === 'webgl2' ? gl : null) },
  };
  vm.createContext(ctx);
  vm.runInContext(code + '\nthis.gpuPace = gpuPace;', ctx);
  const gpu = setInterval(() => { if (finished < submitted) finished++; }, 4);
  let ahead = 0;
  for (let f = 0; f < frames; f++) {
    ahead = Math.max(ahead, submitted - finished);   // unfinished frames as this frame starts
    await new Promise((r) => setTimeout(r, 0.2));     // the frame's own work
    submitted++;
    await ctx.gpuPace();
  }
  clearInterval(gpu);
  return { ahead, fences: fences.length, deleted };
}

let fail = 0;
const paced = await run(null);
const limit = 3;
if (paced.ahead > limit) { console.error(`FAIL web-gl-pace: the page ran ${paced.ahead} frames ahead of the GPU (limit ${limit})`); fail = 1; }
if (paced.fences !== 60) { console.error(`FAIL web-gl-pace: ${paced.fences} fences for 60 frames`); fail = 1; }
if (paced.deleted < 60 - limit) { console.error(`FAIL web-gl-pace: ${paced.deleted} fences deleted of the ${60 - limit} waited on`); fail = 1; }
const control = await run(0);
if (control.ahead <= limit) { console.error(`FAIL web-gl-pace: the control (no limit) stayed within ${limit} frames (${control.ahead}): the check cannot fail`); fail = 1; }
if (fail) process.exit(1);

console.log(`ok   web-gl-pace: at most ${paced.ahead} frames ahead of the GPU (limit ${limit}); control without the limit ${control.ahead} ahead`);
process.exit(0);   // (the pacing message channel would keep the process alive)
