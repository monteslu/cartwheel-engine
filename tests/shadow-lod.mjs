// The VisibilityManager's shadow_lod on samples/procedural_lod, natively on GL and WebGPU: the sun's shadow map is drawn
// every frame up to tick HOLD and held after (PL_HOLD_AT), and the manager's lod is turned off the frame after
// (PL_LOD_OFF), so from then on every chunk is drawn at level 0 for the camera and the frames differ from the reference's
// only where the held map does. Reference: the manager's lod off for the whole walk (the map drawn from level 0).
//   - camera LOD coarse (lod_error_px 8) with shadow_lod FULL: every frame after the hold is the reference's byte for
//     byte (the map drawn at HOLD from level 0 of every chunk while the camera drew coarser levels); also with
//     cull_held_casters on in both runs (casters culled under the held map)
//   - LIGHT (3 texels of the sun's map, 0.12 m: the walls' first coarser levels err 0.12 m and more): coarser shadow
//     levels in use; the frames' difference is reported, not bounded (these walls shade their own sunlit relief, which a
//     coarser caster covers: the rendering guide's caveat for LIGHT; out/gate/shadow-lod/<gpu>-light-f<n>.png)
//   - control: shadow_lod CAMERA (the map drawn from the levels the camera picked) must differ
//   node tests/shadow-lod.mjs [--gpu gl|webgpu|both] (default gl)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { takeSuiteLock } from '../tools/lib/suite-lock.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
import { writePng } from '../tools/lib/png.mjs';
await enterGpuSandbox();
await takeSuiteLock('shadow-lod');
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'shadow-lod');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const gpuArg = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl'; // (gate.mjs: the GL axis runs it bare, the WebGPU axis with --gpu webgpu)
const GPUS = gpuArg === 'both' ? ['gl', 'webgpu'] : [gpuArg];
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} shadow-lod: ${msg}`); if (!ok) fail++; };

const HOLD = 150, FROM = HOLD + 4, END = HOLD + 40;
function run(gpu, tag, env) {
  const dump = join(OUT, `${gpu}-${tag}.cwfd`), state = join(OUT, `${gpu}-${tag}.json`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'procedural_lod',
    '--frames', String(END), '--state', state],
  { env: { ...process.env, PL_HOLD_AT: String(HOLD), ...env, CW_FRAME_DUMP: dump, CW_FRAME_DUMP_FROM: String(FROM), CW_FRAME_DUMP_SCALE: '1' }, encoding: 'utf8', timeout: 900000 });
  if (r.status !== 0) throw new Error(`${gpu} ${tag}: run-cart failed\n${(r.stdout + r.stderr).slice(-2000)}`);
  const st = JSON.parse(readFileSync(state, 'utf8'));
  say(st['cw.three.missing'] === 0 && st['render.skipped'] === 0, `${gpu} ${tag}: missing program states ${st['cw.three.missing']}, skipped draws ${st['render.skipped']}`);
  return { dump, st };
}
function open(p) {
  const fd = openSync(p, 'r'), h = Buffer.alloc(16);
  readSync(fd, h, 0, 16, 0);
  const w = h.readUInt32LE(4), hh = h.readUInt32LE(8), fb = w * hh * 3;
  return { fd, w, h: hh, fb, n: Math.floor((statSync(p).size - 16) / fb) };
}
/* pixels differing at all, per frame */
function diff(a, b) {
  const A = open(a), B = open(b), n = Math.min(A.n, B.n), x = Buffer.alloc(A.fb), y = Buffer.alloc(A.fb);
  let worst = 0, worstAt = -1, total = 0, maxd = 0;
  for (let f = 0; f < n; f++) {
    readSync(A.fd, x, 0, A.fb, 16 + f * A.fb);
    readSync(B.fd, y, 0, B.fb, 16 + f * B.fb);
    let k = 0;
    for (let i = 0; i < x.length; i += 3) {
      const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      if (d) k++, maxd = Math.max(maxd, d);
    }
    if (k > worst) worst = k, worstAt = f;
    total += k;
  }
  closeSync(A.fd), closeSync(B.fd);
  return { frames: n, worst, worstAt, total, maxd };
}
/* frame f of a dump and of the reference side by side (top, bottom) with the differing pixels in red below them */
function shot(a, b, f, path) {
  const A = open(a), B = open(b), x = Buffer.alloc(A.fb), y = Buffer.alloc(A.fb);
  readSync(A.fd, x, 0, A.fb, 16 + f * A.fb), readSync(B.fd, y, 0, B.fb, 16 + f * B.fb);
  closeSync(A.fd), closeSync(B.fd);
  const w = A.w, h = A.h, o = new Uint8Array(w * h * 3 * 4);
  for (let i = 0; i < w * h; i++)
    for (let c = 0; c < 3; c++) {
      o[i * 4 + c] = x[i * 3 + c], o[(w * h + i) * 4 + c] = y[i * 3 + c];
      const d = Math.abs(x[i * 3] - y[i * 3]) + Math.abs(x[i * 3 + 1] - y[i * 3 + 1]) + Math.abs(x[i * 3 + 2] - y[i * 3 + 2]);
      o[(2 * w * h + i) * 4 + c] = c === 0 ? Math.min(255, d * 8) : x[i * 3 + c] >> 2;
    }
  for (let i = 0; i < w * h * 3; i++) o[i * 4 + 3] = 255;
  writePng(path, w, h * 3, o);
}
const fmt = (d) => `${d.total} pixels over ${d.frames} frames (worst frame ${d.worst}, at ${d.worstAt}; largest difference ${d.maxd}/255)`;

const COARSE = { PL_BUDGET: '8', PL_LOD_OFF: String(HOLD + 1) };
for (const gpu of GPUS) {
  const ref = run(gpu, 'ref', { PL_LOD: '0' });
  const full = run(gpu, 'full', { ...COARSE, PL_SHADOW_LOD: '1' });
  say(full.st['pl.lod_seen'] > 20 && full.st['pl.slod_seen'] > 20 && full.st['pl.slod_coarse_seen'] === 0,
    `${gpu} FULL: chunks at coarse camera levels ${full.st['pl.lod_seen']} (most in a frame), given shadow level 0 ${full.st['pl.slod_seen']}, coarser shadow levels ${full.st['pl.slod_coarse_seen']}`);
  const df = diff(ref.dump, full.dump);
  say(df.frames >= END - FROM - 2 && df.total === 0, `${gpu} FULL: the map drawn while the camera drew coarse levels is the map of level 0: ${fmt(df)} differ from the reference after the hold`);
  rmSync(full.dump, { force: true });
  const ctl = run(gpu, 'ctl', { ...COARSE, PL_SHADOW_LOD: '0' });
  const dc = diff(ref.dump, ctl.dump);
  if (dc.total) shot(ref.dump, ctl.dump, dc.worstAt, join(OUT, `${gpu}-ctl-f${dc.worstAt}.png`));
  say(dc.total > 100, `${gpu} control CAMERA (the map drawn from the camera's levels) must differ: ${fmt(dc)}${dc.total > 100 ? '' : ' CONTROL PASSED'}`);
  rmSync(ctl.dump, { force: true });
  const light = run(gpu, 'light', { ...COARSE, PL_SHADOW_LOD: '2', PL_SHADOW_TEXELS: '3' });
  const dl = diff(ref.dump, light.dump);
  if (dl.total) shot(ref.dump, light.dump, dl.worstAt, join(OUT, `${gpu}-light-f${dl.worstAt}.png`));
  say(light.st['pl.slod_coarse_seen'] > 0,
    `${gpu} LIGHT 3 texels: chunks at coarser shadow levels ${light.st['pl.slod_coarse_seen']} (most in a frame); ${fmt(dl)} differ from the reference (control ${dc.total})`);
  rmSync(light.dump, { force: true });
  rmSync(ref.dump, { force: true });
  // cull_held_casters: casters culled under the held map in both runs
  const refH = run(gpu, 'refH', { PL_LOD: '0', PL_HELD: '1' }), fullH = run(gpu, 'fullH', { ...COARSE, PL_SHADOW_LOD: '1', PL_HELD: '1' });
  const dh = diff(refH.dump, fullH.dump);
  say(fullH.st['pl.held_total'] > 0 && dh.frames >= END - FROM - 2 && dh.total === 0,
    `${gpu} FULL with cull_held_casters (${fullH.st['pl.held_total']} casters culled under the held map): ${fmt(dh)} differ from the reference with it`);
  rmSync(refH.dump, { force: true }), rmSync(fullH.dump, { force: true });
}
process.exit(fail ? 1 : 0);
