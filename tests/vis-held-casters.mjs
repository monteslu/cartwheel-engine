// VisibilityManager cull_held_casters on samples/procedural_lod (the slot canyon under a sun whose map the game holds
// after the build), natively on GL and WebGPU, every frame of a walk down the slot captured at half size
// (CW_FRAME_DUMP). The reference has no VisibilityManager (three.c draws every caster into the map):
//   - held: casters are culled under the held map (pl.held_total > 0) and every frame is the reference's (at most 8
//     pixels off by more than 24 levels: the culled casters' shadows stay in the held map)
//   - the hold dropped after the cull for one frame (PL_DROP, a pass after the visibility pass): the casters are shown
//     again before the map is drawn (pl.unculled_total > 0) and every frame is still the reference's
//   - the sun's map size changed in play (PL_SIZE: a held map of a new size is drawn again): every frame the reference's
//   - controls, which must differ from the reference: CW_TEST_VIS_HELD_UNSAFE=1 with PL_DROP (the map drawn without the
//     culled casters, then held), CW_TEST_VIS_HELD_KEY=0 with PL_SIZE (the resized map drawn without them)
//   node tests/vis-held-casters.mjs [--gpu gl|webgpu|both] (default gl)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
await takeSuiteLock('vis-held-casters');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'vis-held-casters');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gpuArg = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl'; // (gate.mjs: the GL axis runs it bare, the WebGPU axis with --gpu webgpu)
const GPUS = gpuArg === 'both' ? ['gl', 'webgpu'] : [gpuArg];
const FRAMES = 360, DROP = 200, SIZE = 240;
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} vis-held-casters: ${msg}`); if (!ok) fail++; };

function run(gpu, tag, env) {
  const dump = join(OUT, `${gpu}-${tag}.cwfd`), state = join(OUT, `${gpu}-${tag}.json`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'procedural_lod',
    '--frames', String(FRAMES), '--state', state],
  { env: { ...process.env, PL_CHUNKS: '1', PL_LOD: '0', PL_CHUNK: '4096', ...env, CW_FRAME_DUMP: dump, CW_FRAME_DUMP_FROM: '3', CW_FRAME_DUMP_SCALE: '2' }, encoding: 'utf8', timeout: 900000 });
  if (r.status !== 0) throw new Error(`${gpu} ${tag}: run-cart failed\n${(r.stdout + r.stderr).slice(-2000)}`);
  return { dump, st: JSON.parse(readFileSync(state, 'utf8')) };
}
function frames(p) {
  const fd = openSync(p, 'r'), h = Buffer.alloc(16);
  readSync(fd, h, 0, 16, 0);
  const w = h.readUInt32LE(4), hh = h.readUInt32LE(8), fb = w * hh * 3;
  return { fd, fb, n: Math.floor((statSync(p).size - 16) / fb) };
}
/* per frame: pixels whose channels differ by more than 24 levels */
function compare(a, b) {
  const A = frames(a), B = frames(b), n = Math.min(A.n, B.n), x = Buffer.alloc(A.fb), y = Buffer.alloc(A.fb);
  let worst = 0, worstAt = -1, over = 0;
  for (let f = 0; f < n; f++) {
    readSync(A.fd, x, 0, A.fb, 16 + f * A.fb);
    readSync(B.fd, y, 0, B.fb, 16 + f * B.fb);
    let k = 0;
    for (let i = 0; i < A.fb; i += 3)
      if (Math.abs(x[i] - y[i]) > 24 || Math.abs(x[i + 1] - y[i + 1]) > 24 || Math.abs(x[i + 2] - y[i + 2]) > 24) k++;
    if (k > worst) worst = k, worstAt = f + 3;
    if (k > 8) over++;
  }
  closeSync(A.fd), closeSync(B.fd);
  return { n, worst, worstAt, over };
}
for (const gpu of GPUS) {
  const ref = run(gpu, "ref", { PL_VIS: "0" }), refSize = run(gpu, "refsize", { PL_VIS: "0", PL_SIZE: String(SIZE) }); // (the resized map drawn whole there too)
  const cases = [
    ['held', { PL_HELD: '1' }, false],
    ['drop', { PL_HELD: '1', PL_DROP: String(DROP) }, false],
    ['size', { PL_HELD: '1', PL_SIZE: String(SIZE) }, false],
    ['drop-unsafe', { PL_HELD: '1', PL_DROP: String(DROP), CW_TEST_VIS_HELD_UNSAFE: '1' }, true],
    ['size-nokey', { PL_HELD: '1', PL_SIZE: String(SIZE), CW_TEST_VIS_HELD_KEY: '0' }, true],
  ];
  say(ref.st['cw.three.missing'] === 0 && ref.st['render.skipped'] === 0, `${gpu} ref: missing program states ${ref.st['cw.three.missing']}, skipped ${ref.st['render.skipped']}`);
  for (const [tag, env, control] of cases) {
    const r = run(gpu, tag, env);
    const d = compare(tag.startsWith("size") ? refSize.dump : ref.dump, r.dump);
    const counts = `held-culled casters ${r.st['pl.held_total']} over the run, shown again ${r.st['pl.unculled_total']}`;
    if (control) say(d.over > 0, `${gpu} control ${tag} must differ: ${d.over} frames over 8 pixels, worst ${d.worst} at frame ${d.worstAt} (${counts})${d.over ? '' : ' CONTROL PASSED'}`);
    else {
      say(r.st['pl.held_total'] > 0 && (tag !== 'drop' || r.st['pl.unculled_total'] > 0), `${gpu} ${tag}: ${counts}`);
      say(d.n >= FRAMES - 4 && d.over === 0, `${gpu} ${tag}: every one of ${d.n} frames is the reference's (worst ${d.worst} pixels at frame ${d.worstAt})`);
    }
    rmSync(r.dump, { force: true });
  }
  rmSync(ref.dump, { force: true }), rmSync(refSize.dump, { force: true });
}
process.exit(fail ? 1 : 0);
