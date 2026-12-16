// Procedural LOD (cw_mesh3d_set_procedural_lod) on samples/procedural_lod, natively on GL and WebGPU, every frame of a
// walk down the slot captured (CW_FRAME_DUMP):
//   - chunks alone (the manager's lod off): every frame is the plain mesh's picture, but for exact depth ties between
//     triangles of different chunks (draw order): at most 8 pixels of a frame differ
//   - LOD within its bound: the walls unlit white on black (PL_SHADE=flat), so each pixel that differs from the plain
//     mesh's frame is the LOD moving a silhouette; every such pixel lies within ceil(lod_error_px) + 1 pixels of the
//     reference's silhouette, at budgets 1 and 3 (silhouettes moved at 3), and the LOD drew fewer triangles (levels above 0 in use)
//   - control: CW_TEST_PLOD_ERROR_SCALE=0.05 (each level's error reported 20 times smaller than the simplifier's, so
//     levels are picked far too near) must break that bound
//   node tests/procedural-lod.mjs [--gpu gl|webgpu|both] (default gl)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
import { writePng } from "../tools/lib/png.mjs";
await enterGpuSandbox();
await takeSuiteLock('procedural-lod');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'procedural-lod');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gpuArg = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl'; // (gate.mjs: the GL axis runs it bare, the WebGPU axis with --gpu webgpu)
const GPUS = gpuArg === 'both' ? ['gl', 'webgpu'] : [gpuArg];
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} procedural-lod: ${msg}`); if (!ok) fail++; };

function run(gpu, tag, env, frames, from, scale) {
  const dump = join(OUT, `${gpu}-${tag}.cwfd`), state = join(OUT, `${gpu}-${tag}.json`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'procedural_lod',
    '--frames', String(frames), '--state', state],
  { env: { ...process.env, ...env, CW_FRAME_DUMP: dump, CW_FRAME_DUMP_FROM: String(from), CW_FRAME_DUMP_SCALE: String(scale) }, encoding: 'utf8', timeout: 900000 });
  if (r.status !== 0) throw new Error(`${gpu} ${tag}: run-cart failed\n${(r.stdout + r.stderr).slice(-2000)}`);
  return { dump, st: JSON.parse(readFileSync(state, 'utf8')) };
}
function open(p) {
  const fd = openSync(p, 'r'), h = Buffer.alloc(16);
  readSync(fd, h, 0, 16, 0);
  const w = h.readUInt32LE(4), hh = h.readUInt32LE(8), fb = w * hh * 3;
  return { fd, w, h: hh, fb, n: Math.floor((statSync(p).size - 16) / fb) };
}
function* pairs(a, b) {
  const A = open(a), B = open(b), n = Math.min(A.n, B.n), x = Buffer.alloc(A.fb), y = Buffer.alloc(A.fb);
  for (let f = 0; f < n; f++) {
    readSync(A.fd, x, 0, A.fb, 16 + f * A.fb);
    readSync(B.fd, y, 0, B.fb, 16 + f * B.fb);
    yield { f, w: A.w, h: A.h, x, y, n };
  }
  closeSync(A.fd), closeSync(B.fd);
}
/* chunks alone: pixels differing at all, per frame */
function identity(a, b) {
  let worst = 0, worstAt = -1, frames = 0, total = 0;
  for (const { f, x, y } of pairs(a, b)) {
    let k = 0;
    for (let i = 0; i < x.length; i += 3) if (x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2]) k++;
    if (k > worst) worst = k, worstAt = f;
    total += k, frames++;
  }
  return { worst, worstAt, frames, total };
}
/* past the bound in both runs: a run of the sample is not always the same (once in a while a few pixels of one frame
 * differ between two runs of the same build, the plain mesh too), while what the LOD does repeats */
function both(s1, s2) {
  let n = 0, worst = 0;
  for (const [k, d] of s1.overAt) if (s2.overAt.has(k)) n++, worst = Math.max(worst, Math.min(d, s2.overAt.get(k)));
  return { n, worst: worst >= 1 << 20 ? Infinity : worst };
}
/* silhouettes: each pixel whose white / black differs from the reference, its distance (chessboard) to the reference's
 * silhouette (a pixel with a 4-neighbour of the other colour) */
function silhouette(a, b, R, a2) {
  const unstable = new Map(); // frame -> pixels where two runs of the reference differ (a run is not always the same: a few pixels of one frame)
  if (a2) for (const { f, w, h, x, y } of pairs(a, a2)) {
    if (x.equals(y)) continue;
    const s = new Set();
    for (let i = 0; i < w * h; i++) if ((x[i * 3 + 1] > 127) !== (y[i * 3 + 1] > 127)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s.add(i + dy * w + dx);
    if (s.size) unstable.set(f, s);
  }
  const shots = (silhouette.shots = {});
  let worstD = 0, over = 0, moved = 0, frames = 0, worstAt = -1;
  const movedAt = new Set();
  const overAt = new Map(); // "frame:pixel" -> its distance, for each pixel past the bound
  for (const { f, w, h, x, y } of pairs(a, b)) {
    frames++;
    if (x.equals(y)) continue; // unchanged frames need no distance transform
    const A = new Uint8Array(w * h), B = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) A[i] = x[i * 3 + 1] > 127 ? 1 : 0, B[i] = y[i * 3 + 1] > 127 ? 1 : 0;
    const dist = new Int32Array(w * h).fill(1 << 20);
    let q = [];
    for (let yy = 0; yy < h; yy++)
      for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx, v = A[i];
        if ((xx > 0 && A[i - 1] !== v) || (xx < w - 1 && A[i + 1] !== v) || (yy > 0 && A[i - w] !== v) || (yy < h - 1 && A[i + w] !== v)) dist[i] = 0, q.push(i);
      }
    for (let d = 0; d < R + 2 && q.length; d++) {
      const nq = [];
      for (const i of q) {
        const xx = i % w, yy = (i / w) | 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const X = xx + dx, Y = yy + dy;
            if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
            const j = Y * w + X;
            if (dist[j] > d + 1) dist[j] = d + 1, nq.push(j);
          }
      }
      q = nq;
    }
    const skip = unstable.get(f);
    for (let i = 0; i < w * h; i++) {
      if (A[i] === B[i]) continue;
      if (skip && skip.has(i)) continue;
      moved++;
      if (dist[i] <= R) movedAt.add(`${f}:${i}`);
      const d = dist[i];
      if (d > R) {
        over++;
        overAt.set(`${f}:${i}`, d);
        if (!shots[f]) shots[f] = { w, h, x: Buffer.from(x), y: Buffer.from(y), px: [] };
        if (shots[f].px.length < 64) shots[f].px.push(i);
      }
      if (d > worstD) worstD = d, worstAt = f;
    }
  }
  return { worstD: worstD >= 1 << 20 ? Infinity : worstD, over, moved, movedAt, frames, worstAt, overAt };
}

const WALK = 300; // frames: the camera walks some 100 m down the slot
for (const gpu of GPUS) {
  // An orthographic dolly leaves the image scale unchanged. Hold the
  // classified set fixed to separate zoom from frustum membership.
  const ortho = (size, back) => run(gpu, 'ortho'+size+'-'+back,
    { PL_SHADE:'flat', PL_ORTHO:String(size), PL_BACK:String(back), PL_BUDGET:'1' }, 7, 5, 1);
  const near = ortho(40,40), far = ortho(40,180), zoom = ortho(4,40), wide = ortho(240,40);
  const dolly = identity(near.dump, far.dump);
  const levels = run => run.st['pl.lod'];
  say(dolly.frames > 0 && dolly.worst <= 8 && levels(near).join()===levels(far).join() &&
      levels(near).reduce((a,b)=>a+b,0)===near.st['pl.chunks'],
    `${gpu} orthographic dolly: ${levels(near)} vs ${levels(far)}, worst ${dolly.worst} pixels differ`);
  say(zoom.st['pl.drawn_tris'] > wide.st['pl.drawn_tris'] && levels(wide)[0] < levels(zoom)[0],
    `${gpu} orthographic zoom: ${levels(zoom)} vs ${levels(wide)}, triangles ${zoom.st['pl.drawn_tris']} vs ${wide.st['pl.drawn_tris']}`);
  const st = wide.st;
  say(zoom.st['pl.peak_px']===0 && zoom.st['pl.peak_wall']===-1 && st['pl.peak_px']>0 && st['pl.peak_px']<=1 &&
      st['pl.peak_level']>0 && st['pl.peak_wall']>=0 && st['pl.peak_chunk']>=0 && st['pl.peak_chunk']<st['pl.chunks'],
    `${gpu} largest projected error ${st['pl.peak_px']} px on wall ${st['pl.peak_wall']} chunk ${st['pl.peak_chunk']} level ${st['pl.peak_level']}`);
  for (const r of [near,far,zoom,wide]) rmSync(r.dump,{force:true});
  // 1. chunks alone
  const ref = run(gpu, 'ref', { PL_CHUNKS: '0' }, WALK, 3, 2), chk = run(gpu, 'chk', { PL_CHUNKS: '1', PL_LOD: '0' }, WALK, 3, 2);
  for (const [t, r] of [['ref', ref], ['chk', chk]])
    say(r.st['cw.three.missing'] === 0 && r.st['render.skipped'] === 0, `${gpu} ${t}: missing program states ${r.st['cw.three.missing']}, skipped draws ${r.st['render.skipped']}`);
  say(chk.st["pl.chunks"] > 40, `${gpu}: the walls cut into ${chk.st['pl.chunks']} chunks (levels' triangles ${chk.st['pl.tris']})`);
  const id = identity(ref.dump, chk.dump);
  say(id.frames >= WALK - 4 && id.worst <= 8, `${gpu}: chunks at level 0 draw the plain mesh's frames, ${id.frames} frames at half size: worst ${id.worst} pixels differ (frame ${id.worstAt}; ${id.total} over the walk; only exact depth ties between chunks may)`);
  rmSync(ref.dump, { force: true }), rmSync(chk.dump, { force: true });
  // 2. LOD silhouettes within the bound, full size
  // The nearby walls can completely cover the coarser levels from the
  // floor. Keep the full walk and expose distant silhouettes from above.
  const FROM = 260, END = 312;
  const fref = run(gpu, "fref", { PL_CHUNKS: "0", PL_RIM: "1", PL_SHADE: "flat" }, END, FROM, 1), fref2 = run(gpu, "fref2", { PL_CHUNKS: "0", PL_RIM: "1", PL_SHADE: "flat" }, END, FROM, 1);
  for (const budget of [1, 3]) {
    const R = Math.ceil(budget) + 1;
    const env = { PL_CHUNKS: "1", PL_RIM: "1", PL_SHADE: "flat", PL_BUDGET: String(budget) };
    const lod = run(gpu, `flod${budget}`, env, END, FROM, 1), lod2 = run(gpu, `flod${budget}b`, env, END, FROM, 1);
    const s = silhouette(fref.dump, lod.dump, R, fref2.dump), shots = silhouette.shots, s2 = silhouette(fref.dump, lod2.dump, R, fref2.dump), bo = both(s, s2);
    for (const [f, sh] of Object.entries(shots).filter(([frame]) => s2.overAt.size && shots[frame].px.some(i => s2.overAt.has(`${frame}:${i}`))).slice(0, 2)) {
      const repeatedPixels = sh.px.filter(i => s2.overAt.has(`${f}:${i}`));
      const o = new Uint8Array(sh.w * sh.h * 4);
      for (let i = 0; i < sh.w * sh.h; i++) o[i * 4] = sh.x[i * 3 + 1], o[i * 4 + 1] = sh.y[i * 3 + 1], o[i * 4 + 3] = 255;
      for (const i of repeatedPixels) o[i * 4 + 2] = 255;
      writePng(join(OUT, `${gpu}-b${budget}-f${f}.png`), sh.w, sh.h, o);
      console.log(`     repeatable over-bound pixels at tick ${FROM + Number(f)}: ${repeatedPixels.slice(0, 16).map((i) => `${i % sh.w},${(i / sh.w) | 0}`).join(" ")}`);
    }
    const lods = lod.st['pl.lod'];
    say((budget < 3 || lods[1] + lods[2] + lods[3] > 0) && lod.st['pl.triangles'] < fref.st['pl.triangles'] * 0.85,
      `${gpu} budget ${budget}: chunks at levels 0-3 ${lods}, triangles drawn ${lod.st['pl.triangles']} (plain ${fref.st['pl.triangles']})`);
    const repeated = [...s.movedAt].filter(key=>s2.movedAt.has(key)).length;
    say((budget < 3 || repeated > 0) && bo.n === 0 && s.frames === END-FROM+1, `${gpu} budget ${budget} px: ${repeated} silhouette pixels moved in both runs over ${s.frames} frames; past the bound of ${R} px in both runs: ${bo.n} (in one run only: ${s.over}, ${s2.over})`);
    rmSync(lod.dump, { force: true }), rmSync(lod2.dump, { force: true });
  }
  const ctl = run(gpu, "fctl", { PL_CHUNKS: '1', PL_RIM: '1', PL_SHADE: 'flat', PL_BUDGET: '1', CW_TEST_PLOD_ERROR_SCALE: '0.05' }, END, FROM, 1), ctl2 = run(gpu, "fctl2", { PL_CHUNKS: '1', PL_RIM: '1', PL_SHADE: 'flat', PL_BUDGET: '1', CW_TEST_PLOD_ERROR_SCALE: '0.05' }, END, FROM, 1);
  const c = both(silhouette(fref.dump, ctl.dump, 2, fref2.dump), silhouette(fref.dump, ctl2.dump, 2, fref2.dump));
  say(c.n > 0, `${gpu} control (errors reported 20 times too small) must break the bound: ${c.n} pixels past 2 px in both runs${c.n ? "" : " CONTROL PASSED"}`);
  rmSync(ctl.dump, { force: true }), rmSync(ctl2.dump, { force: true }), rmSync(fref.dump, { force: true }), rmSync(fref2.dump, { force: true });
}
process.exit(fail ? 1 : 0);
