// Registered in tests/gates.json once the engine pins a three.c release with t3_renderer_set_occlusion (three.c main
// 95bd591); before that the setting does nothing and the culled-mesh check fails.
// Occlusion culling from the last frames' depth (PostProcess occlusion_cull, src/render/occlusion.c) on native WebGPU:
// vis_city without its VisibilityManager (VIS_MODE=off: about 4500 meshes, three.c's own culling) on its whole walk
// (the fast street run brushing the trees, into a house and out), every frame captured (CW_FRAME_DUMP at half size):
//   - the run with occlusion (CW_TEST_OCCLUSION=1) left meshes out (cw.occlusion.culled > 0 on the last frame, and
//     cw.occlusion.applied) and draws, frame for frame, what the run without it draws: at most 8 pixels of a frame
//     differ by more than 24 levels, on every frame (a mesh popping in late would show on the frames it was missing)
//   - control: CW_TEST_OCCLUSION=2 culls what lies up to half way in front of the depth; it must FAIL that check,
//     or the comparison cannot see a missing mesh
//   - two runs without occlusion are identical (the walk is deterministic), so a difference is the culling's
//
//   node tests/occlusion-cull.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
await takeSuiteLock('occlusion-cull');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'occlusion-cull');
mkdirSync(OUT, { recursive: true });
const FRAMES = 360;
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} occlusion-cull: ${msg}`); if (!ok) fail++; };

function run(tag, mode) {
  const dump = join(OUT, `${tag}.cwfd`), state = join(OUT, `${tag}.json`), shot = join(OUT, `${tag}.png`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', 'webgpu', '--app', 'vis_city',
    '--frames', String(FRAMES), '--shot', shot, '--state', state],
  { env: { ...process.env, VIS_MODE: 'off', CW_TEST_OCCLUSION: String(mode), CW_FRAME_DUMP: dump, CW_FRAME_DUMP_FROM: '1', CW_FRAME_DUMP_SCALE: '2' },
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
/* per frame: pixels whose channels differ by more than 24 levels */
function compare(a, b) {
  const A = frames(a), B = frames(b);
  const n = Math.min(A.n, B.n), x = Buffer.alloc(A.fb), y = Buffer.alloc(A.fb);
  let worst = 0, worstAt = -1, over = 0;
  for (let f = 0; f < n; f++) {
    readSync(A.fd, x, 0, A.fb, 16 + f * A.fb);
    readSync(B.fd, y, 0, B.fb, 16 + f * B.fb);
    let k = 0;
    for (let i = 0; i < A.fb; i += 3)
      if (Math.abs(x[i] - y[i]) > 24 || Math.abs(x[i + 1] - y[i + 1]) > 24 || Math.abs(x[i + 2] - y[i + 2]) > 24) k++;
    if (k > worst) worst = k, worstAt = f + 1;
    if (k > 8) over++;
  }
  closeSync(A.fd), closeSync(B.fd);
  return { n, worst, worstAt, over };
}
const off = run('off', 0), off2 = run('off2', 0), on = run('on', 1), over = run('over', 2);
for (const [t, r] of [['off', off], ['on', on], ['over', over]])
  say(r.st['cw.three.missing'] === 0 && r.st['cw.gpu.errors'] === 0, `${t}: missing program states ${r.st['cw.three.missing']}, GPU errors ${r.st['cw.gpu.errors']}`);
say(on.st['cw.occlusion.applied'] === 1 && on.st['cw.occlusion.culled'] > 0,
  `with occlusion the last frame's render left ${on.st['cw.occlusion.culled']} of ${on.st['cw.occlusion.tested']} tested meshes out`);
const det = compare(off.dump, off2.dump);
say(det.worst === 0, `two runs without occlusion are identical over ${det.n} frames (worst ${det.worst} pixels at frame ${det.worstAt})`);
const d = compare(off.dump, on.dump);
say(d.n >= FRAMES - 2 && d.over === 0, `with occlusion every one of ${d.n} frames is the picture without it (worst ${d.worst} pixels at frame ${d.worstAt}; frames over 8 pixels: ${d.over})`);
const c = compare(off.dump, over.dump);
say(c.over > 0, `control (culling up to half way in front of the depth) must differ: ${c.over} frames over 8 pixels, worst ${c.worst} at frame ${c.worstAt}${c.over ? '' : ' CONTROL PASSED'}`);
for (const r of [off, off2, on, over]) rmSync(r.dump, { force: true });
process.exit(fail ? 1 : 0);
