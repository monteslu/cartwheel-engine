// The view camera's culling tests made on a worker while the shadow maps draw (the "cull_ahead" pass,
// src/render/cull_ahead.c, three.c's t3_renderer_cull_ahead) on native WebGPU: vis_city without its VisibilityManager
// (VIS_MODE=off: about 4500 meshes, three.c's own culling) with occlusion culling on (CW_TEST_OCCLUSION=1), its whole
// walk with every frame captured (CW_FRAME_DUMP at half size):
//   - with the tests made ahead and every run waited for (CW_TEST_CULL_AHEAD_WAIT=1: all its answers read) every frame
//     is the run's without them (CW_TEST_CULL_AHEAD=0), and so is the plain run (the worker racing the shadow maps, a
//     render stopping it part way): at most 8 pixels of a frame off by more than 24 levels, the bound of
//     tests/occlusion-cull.mjs (the occlusion depth's read back lands a frame earlier or later as the CPU's timing moves,
//     which moves a sphere at its edge; the same answers are the same to the bit where the host waits for the GPU each
//     frame: romdev, Slop New York's route frames)
//   - the render read the run's answers (render.cull_ahead.used > 0 on the last frame) and occlusion culled meshes
//   - control: T3_TEST_CULL_AHEAD_WRONG=1 (with the wait) reads every sphere the depth keeps as hidden and must break the
//     bound
//
//   node tests/cull-ahead.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
await takeSuiteLock('cull-ahead');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'cull-ahead');
mkdirSync(OUT, { recursive: true });
const FRAMES = 360;
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} cull-ahead: ${msg}`); if (!ok) fail++; };

function run(tag, env) {
  const dump = join(OUT, `${tag}.cwfd`), state = join(OUT, `${tag}.json`), shot = join(OUT, `${tag}.png`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', 'webgpu', '--app', 'vis_city',
    '--frames', String(FRAMES), '--shot', shot, '--state', state],
  { env: { ...process.env, VIS_MODE: 'off', CW_TEST_OCCLUSION: '1', CW_FRAME_DUMP: dump, CW_FRAME_DUMP_FROM: '1', CW_FRAME_DUMP_SCALE: '2', ...env },
    encoding: 'utf8', timeout: 600000 });
  if (r.status !== 0) throw new Error(`${tag}: run-cart failed\n${(r.stdout + r.stderr).slice(-2000)}`);
  return { dump, st: JSON.parse(readFileSync(state, 'utf8')) };
}
function frames(p) {
  const fd = openSync(p, 'r'), h = Buffer.alloc(16);
  readSync(fd, h, 0, 16, 0);
  const w = h.readUInt32LE(4), hh = h.readUInt32LE(8), fb = w * hh * 3;
  return { fd, w, h: hh, fb, n: Math.floor((statSync(p).size - 16) / fb) };
}
/* per frame: pixels whose channels differ by more than 24 levels; frames over 8 such pixels, and frames that differ at all */
function compare(a, b) {
  const A = frames(a), B = frames(b);
  const n = Math.min(A.n, B.n), x = Buffer.alloc(A.fb), y = Buffer.alloc(A.fb);
  let worst = 0, worstAt = -1, over = 0, differ = 0;
  for (let f = 0; f < n; f++) {
    readSync(A.fd, x, 0, A.fb, 16 + f * A.fb);
    readSync(B.fd, y, 0, B.fb, 16 + f * B.fb);
    if (!x.compare(y)) continue;
    differ++;
    let k = 0;
    for (let i = 0; i < A.fb; i += 3)
      if (Math.abs(x[i] - y[i]) > 24 || Math.abs(x[i + 1] - y[i + 1]) > 24 || Math.abs(x[i + 2] - y[i + 2]) > 24) k++;
    if (k > worst) worst = k, worstAt = f + 1;
    if (k > 8) over++;
  }
  closeSync(A.fd), closeSync(B.fd);
  return { n, worst, worstAt, over, differ };
}
const off = run('off', { CW_TEST_CULL_AHEAD: '0' }), all = run('all', { CW_TEST_CULL_AHEAD_WAIT: '1' }), on = run('on', {}),
  wrong = run('wrong', { CW_TEST_CULL_AHEAD_WAIT: '1', T3_TEST_CULL_AHEAD_WRONG: '1' });
for (const [t, r] of [['off', off], ['all', all], ['on', on]])
  say(r.st['cw.three.missing'] === 0 && r.st['cw.gpu.errors'] === 0, `${t}: missing program states ${r.st['cw.three.missing']}, GPU errors ${r.st['cw.gpu.errors']}`);
say(all.st['render.cull_ahead.used'] > 0 && all.st['render.cull_ahead.finished'] === 1 && all.st['cw.occlusion.applied'] === 1 && all.st['cw.occlusion.culled'] > 0,
  `waited for: the render read ${all.st['render.cull_ahead.used']} answers of ${all.st['render.cull_ahead.answered']} (instance blocks ${all.st['render.cull_ahead.blocks_used']}), occlusion left ${all.st['cw.occlusion.culled']} of ${all.st['cw.occlusion.tested']} out`);
console.log(`     cull-ahead: racing the shadow maps: ${on.st['render.cull_ahead.used']} answers read on the last frame, the run ${on.st['render.cull_ahead.finished'] ? 'ran to its end' : 'was stopped part way'} (${on.st['render.cull_ahead.run_us']} us; runs stopped early ${on.st['render.cull_ahead.cancels']})`);
say(off.st['render.cull_ahead.used'] === 0 || off.st['render.cull_ahead.used'] === undefined, `off: no answers read (${off.st['render.cull_ahead.used']})`);
for (const [t, r] of [['waited for', all], ['racing', on]]) {
  const d = compare(off.dump, r.dump);
  say(d.n >= FRAMES - 2 && d.over === 0, `${t}: every one of ${d.n} frames the picture without it (frames that differ at all: ${d.differ}, worst ${d.worst} pixels at frame ${d.worstAt}; frames over 8 pixels: ${d.over})`);
}
const c = compare(off.dump, wrong.dump);
say(c.over > 0, `control (every seen sphere read as hidden) must break the bound: ${c.over} frames over 8 pixels, worst ${c.worst} at frame ${c.worstAt}${c.over ? '' : ' CONTROL PASSED'}`);
for (const r of [off, all, on, wrong]) rmSync(r.dump, { force: true });
process.exit(fail ? 1 : 0);
