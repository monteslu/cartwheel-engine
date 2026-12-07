// The near terrain's uv rotation blend is a program of its own (src/terrain/terrain_render.c near_ext, terrainfx*uv): a
// terrain drawing the near-ground options' program (here for its macro tint, parallax and side detile) with no
// neighbouring control texels to blend draws the fx program without the blend, which reads every point's nearest
// texel as the blend program does wherever the four texels agree: the same picture from a program half the size
// (samples/terrain_detail, cartwheel/terrain.h). Per host and backend:
//   1. program: one rotation, uv_blend on: td.fx 1, td.uv 0; a rotation per 4 m block: td.uv 1; CONTROL
//      CW_TEST_TERRAIN_UV_BLEND=1 over one rotation: td.uv 1 (the switch the picture check below compares with).
//   2. picture: one rotation, from the play camera and grazing: the program without the blend and the blend program
//      forced (CW_TEST_TERRAIN_UV_BLEND=1) draw the same frame, every channel of every pixel within 1 of 255.
//      CONTROL: the rotation per block drawn without the blend (CW_TEST_TERRAIN_UV_BLEND=0, its seams) against with it
//      must differ by more.
//   3. GPU time, natively on a real GPU (skipped on software rendering): the pipeline's GPU ms at 1080p from the play
//      camera, interleaved rounds, the least of each: the forced blend program over the program without it by more
//      than the noise (the rounds' spread, at least 2% of the frame or 0.03 ms). CONTROL: the program without the blend
//      against itself (a second set of rounds) within the noise.
//   node tests/terrain-uv-split.mjs [--hosts native,romdev] [--gpu gl,webgpu] [--rounds 3] [--frames 240]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readImage } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate', 'terrain-uv-split');
mkdirSync(OUT, { recursive: true });
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SOFT = process.env.CW_TEST_GPU === 'software';
const HOSTS = arg('--hosts', SOFT ? 'native' : 'native,romdev').split(',');
const GPUS = arg('--gpu', 'gl,webgpu').split(',');
const ROUNDS = +arg('--rounds', 3), FRAMES = arg('--frames', '240');
if (HOSTS.includes('native')) {
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}

function run(host, gpu, tag, env, frames, { timers = false, shot = false } = {}) {
  const state = join(OUT, `${tag}.${host}.${gpu}.json`), png = join(OUT, `${tag}.${host}.${gpu}.png`);
  const a = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--app', 'terrain_detail', '--frames', String(frames), '--gpu', gpu,
    '--env', JSON.stringify(env), '--state', state, ...(shot ? ['--shot', png] : [])];
  const r = spawnSync(process.execPath, a, { encoding: 'utf8', env: { ...process.env, ...(timers ? { CW_GPU_TIMERS: '1' } : {}) }, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${host} ${gpu} ${tag}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const st = JSON.parse(readFileSync(state, 'utf8'));
  return { s: st.state || st, img: shot ? readImage(png) : null };
}
// the largest difference of any channel, and the share of pixels that differ at all
function diff(a, b) {
  if (a.w !== b.w || a.h !== b.h) return { max: 255, share: 1 };
  let max = 0, n = 0;
  for (let i = 0; i < a.w * a.h; i++) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a.rgba[4 * i + c] - b.rgba[4 * i + c]));
    if (d) n++;
    max = Math.max(max, d);
  }
  return { max, share: n / (a.w * a.h) };
}

// macro tint, parallax and side detile: the fx program, for reasons other than the rotation blend
const FX = { TD_MACRO_TINT: '0.35', TD_PARALLAX: '0.05', TD_DETILE: '1', TD_UV_BLEND: '1' };
const ONE = { ...FX, TD_PAINT: 'plain' }, ROT = { ...FX, TD_PAINT: 'rot' };
const FORCE = { CW_TEST_TERRAIN_UV_BLEND: '1' }, NEVER = { CW_TEST_TERRAIN_UV_BLEND: '0' };
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) fails++; };

for (const host of HOSTS)
  for (const gpu of GPUS) {
    // ── 1. the program ──
    for (const [label, env, wfx, wuv] of [['one rotation', ONE, 1, 0], ['rotation per block', ROT, 1, 1], ['CONTROL: one rotation, the blend forced', { ...ONE, ...FORCE }, 1, 1]]) {
      const { s } = run(host, gpu, `p-${label.replace(/\W+/g, '-')}`, env, 12);
      check(s['td.applied'] === 1 && s['td.fx'] === wfx && s['td.uv'] === wuv, `${host} ${gpu} ${label}: td.fx ${s['td.fx']} td.uv ${s['td.uv']} (want ${wfx} ${wuv})`);
    }
    // ── 2. the picture ──
    for (const view of ['play', 'graze']) {
      const a = run(host, gpu, `one-${view}`, { ...ONE, TD_VIEW: view }, 20, { shot: true }).img;
      const b = run(host, gpu, `one-${view}-forced`, { ...ONE, TD_VIEW: view, ...FORCE }, 20, { shot: true }).img;
      const d = diff(a, b);
      check(d.max <= 1, `${host} ${gpu} ${view}: without the blend and with it forced, the largest difference ${d.max}/255 (${(d.share * 100).toFixed(3)}% of pixels differ; within 1)`);
      if (view !== 'play') continue;
      const c = run(host, gpu, `rot-${view}`, { ...ROT, TD_VIEW: view }, 20, { shot: true }).img;
      const e = run(host, gpu, `rot-${view}-never`, { ...ROT, TD_VIEW: view, ...NEVER }, 20, { shot: true }).img;
      const dc = diff(c, e);
      check(dc.max > 1, `${host} ${gpu} CONTROL: a rotation per block without the blend differs, the largest difference ${dc.max}/255 (${(dc.share * 100).toFixed(2)}% of pixels)`);
    }
  }

// ── 3. the GPU time ──
if (SOFT || !HOSTS.includes('native')) console.log('GPU time: skipped (software rendering, or no native host)');
else
  for (const gpu of GPUS) {
    const V = { split: [], split2: [], forced: [] };
    for (let r = 0; r < ROUNDS; r++)
      for (const [k, env] of [['split', ONE], ['forced', { ...ONE, ...FORCE }], ['split2', ONE]]) {
        const { s } = run('native', gpu, `t${r}.${k}`, env, FRAMES, { timers: true });
        if (!(s['td.gpu_ms'] > 0)) { check(false, `${gpu} ${k}: no GPU time`); continue; }
        V[k].push(s['td.gpu_ms']);
      }
    if (Object.values(V).some((v) => v.length < ROUNDS)) continue;
    const mn = (a) => Math.min(...a), spread = (a) => Math.max(...a) - Math.min(...a);
    const noise = Math.max(spread(V.split), spread(V.split2), 0.02 * mn(V.split), 0.03);
    const f = (a) => a.map((x) => x.toFixed(3)).join(' ');
    console.log(`     ${gpu} GPU ms (rounds) without the blend ${f(V.split)} | again ${f(V.split2)} | the blend forced ${f(V.forced)}; noise ${noise.toFixed(3)}`);
    const d = mn(V.forced) - mn(V.split), d0 = mn(V.split2) - mn(V.split);
    check(d > noise, `${gpu} the blend program forced costs ${d.toFixed(3)} ms more than the program without it (over ${noise.toFixed(3)})`);
    check(Math.abs(d0) <= noise, `${gpu} CONTROL: the program without the blend against itself ${d0.toFixed(3)} ms (within ${noise.toFixed(3)})`);
  }
console.log(fails ? `FAIL terrain-uv-split (${fails})` : 'ok   terrain-uv-split');
process.exit(fails ? 1 : 0);
