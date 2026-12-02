// A surface reads a 3D texture (samples/volume_surface: CW_SURFACE_TEXTURE3D, three.c t3_data3d_texture_new,
// r187's Data3DTexture sampled with TSL texture3D).
//
// The sample's box is coloured from an 8 x 8 x 8 volume holding a ramp on each axis, looked up by the box's own
// position, which linear filtering reads back exactly; the reference (VS_MODE=ref) computes that ramp without a
// texture. On GL and WebGPU:
// 1. The volume draws the reference's picture: at most 0.1 % of the box's pixels differ by more than 6, for an RGBA8
//    volume, a half float one, a 32-bit float one (filtered: the engine asks WebGPU for float32-filterable), and
//    one that starts black and gets its ramp at tick 12 (pixels written, version bumped: the upload of a changed
//    volume). The picture is not flat (the box shows many colours) and differs from the plain box, so two broken
//    runs cannot pass by matching each other. No draw skipped, no GPU error, and the texture calls refuse a 2D
//    texture for the volume parameter and a volume for a 2D one (vs.api_ok).
// 2. WebGPU without float32-filterable (CW_WGPU_F32_FILTER=0): the 32-bit float volume is read nearest (three.c's
//    unfilterable-float binding), with no GPU error and nothing skipped, and so differs from the filtered reference.
// Control: VS_SHIFT=1 shifts the volume's slices by half its depth at tick 12 (pixels written, version bumped):
// the picture must no longer match the reference.
//
//   node tests/volume-surface.mjs [--hosts native,romdev]
// The table (samples/volume_surface/programs/volume_surface.txt) holds every state these runs draw. After a
// change that asks for new ones:
//   CW_PROGRAMS_LOG_DIR=$PWD/out/volume-surface/states node tests/volume-surface.mjs --hosts native
//   node tools/programs.mjs volume_surface --no-run --logs out/volume-surface/states
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { readImage } from '../tools/lib/png.mjs';
await enterGpuSandbox(); // only the test GPU is visible, no desktop (tools/lib/gpu-sandbox.mjs)

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'volume-surface');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const hosts = argv.includes('--hosts') ? argv[argv.indexOf('--hosts') + 1].split(',') : ['native'];
const SURVEY = !!process.env.CW_PROGRAMS_LOG_DIR; // collecting states: skipped draws are the point
if (SURVEY) mkdirSync(process.env.CW_PROGRAMS_LOG_DIR, { recursive: true });
let failed = false;
const report = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed = true; };

function run(host, gpu, tag, env, frames = 30) {
  const shot = join(OUT, `${tag}.png`), state = join(OUT, `${tag}.json`);
  const args = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--gpu', gpu, '--app', 'volume_surface', '--frames', String(frames),
    '--shot', shot, '--state', state, ...(Object.keys(env).length ? ['--env', JSON.stringify(env)] : []), ...(SURVEY ? ['--allow-skipped'] : []),
    ...(host === 'romdev' && gpu === 'gl' ? ['--dual-gl'] : [])];
  // (CW_WGPU_F32_FILTER is the native engine's own: it reaches the run through the environment)
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...(env.CW_WGPU_F32_FILTER ? { CW_WGPU_F32_FILTER: env.CW_WGPU_F32_FILTER } : {}) } });
  if (r.status !== 0) return { err: (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ') };
  return { img: readImage(shot), st: JSON.parse(readFileSync(state, 'utf8')) };
}
// the box, in fractions of the picture (x0, y0, x1, y1)
const BOX = [0.25, 0.2, 0.75, 0.8];
function region(img, box = BOX) {
  return [Math.floor(box[0] * img.w), Math.floor(box[1] * img.h), Math.ceil(box[2] * img.w), Math.ceil(box[3] * img.h)];
}
/** share of the box's pixels whose worst channel differs by more than tol */
function differ(a, b, tol = 6) {
  if (a.w !== b.w || a.h !== b.h) return 1;
  const [x0, y0, x1, y1] = region(a);
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const o = 4 * (y * a.w + x);
    if (Math.max(Math.abs(a.rgba[o] - b.rgba[o]), Math.abs(a.rgba[o + 1] - b.rgba[o + 1]), Math.abs(a.rgba[o + 2] - b.rgba[o + 2])) > tol) n++;
  }
  return n / ((x1 - x0) * (y1 - y0));
}
/** distinct colours in the box (a flat or missing box has few) */
function colours(img) {
  const [x0, y0, x1, y1] = region(img);
  const seen = new Set();
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = 4 * (y * img.w + x); seen.add((img.rgba[o] << 16) | (img.rgba[o + 1] << 8) | img.rgba[o + 2]); }
  return seen.size;
}
const pct = (v) => `${(v * 100).toFixed(3)}%`;
const SAME = 0.001;
const clean = (r) => `skipped ${r.st['vs.skipped']}, GPU errors ${r.st['cw.gpu.errors'] ?? 0}`;
const isClean = (r) => r.st['vs.skipped'] === 0 && !r.st['cw.gpu.errors'];

for (const host of hosts) {
  for (const gpu of ['gl', 'webgpu']) {
    const T = `${host}.${gpu}`;
    const ref = run(host, gpu, `${T}.ref`, { VS_MODE: 'ref' }), plain = run(host, gpu, `${T}.plain`, { VS_MODE: 'plain' });
    if (ref.err || plain.err) { report(false, `${T}: ${ref.err || plain.err}`); continue; }
    const rc = colours(ref.img), rp = differ(ref.img, plain.img);
    report(rc > 200 && rp > 0.5, `${T}: the reference box shows the ramp (${rc} colours; ${pct(rp)} of the box differs from the plain box)`);
    // ── 1. the volume draws the reference ──
    for (const [name, env] of [['RGBA8', {}], ['half float', { VS_TYPE: 'half' }], ['32-bit float', { VS_TYPE: 'float' }], ['RGBA8 filled at tick 12', { VS_LATE: '1' }]]) {
      const v = run(host, gpu, `${T}.${name.replace(/[^a-z0-9]+/gi, '-')}`, env);
      if (v.err) { report(false, `${T} ${name}: ${v.err}`); continue; }
      const d = differ(ref.img, v.img);
      if (env.VS_TYPE === 'float' && gpu === 'webgpu' && host !== 'native') {
        // (a cart renders on its host's device, which may lack float32-filterable: then it is read nearest)
        report(isClean(v) && colours(v.img) > 20, `${T} ${name} volume: drawn, ${d <= SAME ? 'filtered (the host\'s device has float32-filterable)' : 'read nearest (the host\'s device lacks float32-filterable)'} (${pct(d)} of the box differs; ${clean(v)})`);
        continue;
      }
      report(d <= SAME && isClean(v), `${T} ${name} volume: draws the reference's picture (${pct(d)} of the box differs; ${clean(v)})`);
      if (name === 'RGBA8') report(v.st['vs.api_ok'] === 1, `${T}: the texture calls refuse a 2D texture for a volume and a volume for a 2D texture (vs.api_ok ${v.st['vs.api_ok']})`);
      if (env.VS_LATE) report(v.st['vs.updates'] === 1, `${T}: the volume was changed once after it was made (vs.updates ${v.st['vs.updates']})`);
    }
    // ── control: the slices shifted at tick 12 ──
    if (!SURVEY) {
      const c = run(host, gpu, `${T}.control-shift`, { VS_SHIFT: '1' });
      if (c.err) report(false, `${T} control: ${c.err}`);
      else {
        const d = differ(ref.img, c.img);
        report(d > 0.2, `${T} control (the volume's slices shifted by half its depth) is caught: ${pct(d)} of the box differs from the reference`);
      }
    }
    // ── 2. WebGPU without float32-filterable: the float volume read nearest, cleanly ──
    if (gpu === 'webgpu' && host === 'native') {
      const n = run(host, gpu, `${T}.float-nofeature`, { VS_TYPE: 'float', CW_WGPU_F32_FILTER: '0' });
      if (n.err) report(false, `${T} float without float32-filterable: ${n.err}`);
      else {
        const d = differ(ref.img, n.img), c = colours(n.img);
        report(isClean(n) && d > SAME && c > 20,
          `${T} without float32-filterable: the 32-bit float volume is read nearest (${pct(d)} of the box differs from the filtered reference, ${c} colours; ${clean(n)})`);
      }
    }
  }
}
process.exit(failed ? 1 : 0);
