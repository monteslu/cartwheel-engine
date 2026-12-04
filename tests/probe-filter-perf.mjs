// Reflection probe filter timing (cartwheel/gi.h, ReflectionProbe3D filter and spread_filter): probe_filter_perf (a
// room at 1920x1080 with one polished steel ball whose probe is captured at 256) on romdev, GL and WebGPU, for each
// variant: the GPU time of every frame (mean, p95) and of the pipeline's "gi" pass (where captures run). Variants:
//   ggx            the default filter, captured every frame (the case to beat)
//   fast, mirror   the cheaper filters, every frame
//   ggx-sky, fast-sky, mirror-sky   the same with cull_mask 0 (the faces draw only the sky: the filter alone)
//   ggx-e2, ggx-e2-spread           captured every 2 frames, the filter in one frame or spread over both
//   ggx-e4, ggx-e4-spread           every 4 frames
// Timings are reported, never compared to a budget (the frame's GPU time per frame from romdev: mean and p95; the gi
// pass's from the cart's gi.ms_last field, WebGPU only: a cart's GL has no pass timers); the check: every run has frame
// times, and gi pass times on WebGPU. Run it as a timing job
// on a pinned-clock lane, both sides in one hold.
//
//   node tests/probe-filter-perf.mjs [--gpu webgpu|gl|both] [--only ggx,fast,...] [--frames 600] [--rounds 1] [--json out.json]
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { romdevTiming } from '../tools/lib/romdev-timing.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const CART = opt('cart', join(ROOT, 'build', 'cart-wgpu', 'carts', 'probe_filter_perf.wasc'));
const GPUS = opt('gpu', 'both') === 'both' ? ['webgpu', 'gl'] : [opt('gpu')];
const FRAMES = +opt('frames', '600');
const ROUNDS = +opt('rounds', '1'); // rounds alternate the variants' order (a slow drift cancels)
const VARIANTS = {
  ggx: { PF_FILTER: 'GGX' },
  fast: { PF_FILTER: 'FAST' },
  mirror: { PF_FILTER: 'MIRROR' },
  'ggx-sky': { PF_FILTER: 'GGX', PF_SKY: '1' },
  'fast-sky': { PF_FILTER: 'FAST', PF_SKY: '1' },
  'mirror-sky': { PF_FILTER: 'MIRROR', PF_SKY: '1' },
  'ggx-e2': { PF_FILTER: 'GGX', PF_EVERY: '2' },
  'ggx-e2-spread': { PF_FILTER: 'GGX', PF_EVERY: '2', PF_SPREAD: '1' },
  'ggx-e4': { PF_FILTER: 'GGX', PF_EVERY: '4' },
  'ggx-e4-spread': { PF_FILTER: 'GGX', PF_EVERY: '4', PF_SPREAD: '1' },
  'fast-e2-spread': { PF_FILTER: 'FAST', PF_EVERY: '2', PF_SPREAD: '1' },
};
const only = opt('only') ? opt('only').split(',') : Object.keys(VARIANTS);
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };

const rows = [];
let fail = 0;
for (let round = 0; round < ROUNDS; round++)
for (const gpu of GPUS) {
  for (const name of round % 2 ? [...only].reverse() : only) {
    const env = VARIANTS[name];
    if (!env) { console.log(`unknown variant ${name}`); fail++; continue; }
    const req = 'env ' + Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ');
    let t;
    for (let attempt = 0; attempt < 3; attempt++) {
      t = await romdevTiming({ cart: CART, gpu, firstCommand: req, commands: ['pipeline'], warmup: 240, frames: FRAMES, window: Math.min(120, FRAMES),
        debugFields: ['gi.ms_last', 'gi.captures'], series: true });
      if (!(t.contention && t.contention.noisy)) break;
      console.log(`  ${gpu} ${name}: noisy (${(t.contention.reasons || []).join('; ')}), again`);
    }
    // the "gi" pass's GPU ms, each frame's latest (WebGPU: a frame 1 to 3 frames back; GL: read in batches of 8, so a
    // value repeats), and the frame's whole GPU time from romdev
    const gi = ((t.series && t.series.fields && t.series.fields['gi.ms_last']) || []).filter((x) => typeof x === 'number' && x >= 0);
    const row = { round, gpu, name, env, frameMean: t.gpuMs && t.gpuMs.mean, frameP95: t.gpuMs && t.gpuMs.p95, giMean: gi.length ? gi.reduce((a, b) => a + b, 0) / gi.length : null,
      giP95: gi.length ? pct(gi, 0.95) : null, giMax: gi.length ? Math.max(...gi) : null, frames: gi.length, clockMhz: t.gpu && t.gpu.clockMhz && t.gpu.clockMhz.mean,
      noisy: !!(t.contention && t.contention.noisy), gpuSeen: t.gpuSeen };
    if (!(row.frameMean > 0) || (gpu === 'webgpu' && row.giP95 === null)) { fail++; console.log(`FAIL ${gpu} ${name}: no frame or gi pass times (${JSON.stringify(Object.keys(t))} ${JSON.stringify(t.fields)})`); }
    rows.push(row);
    const f = (x) => (typeof x === 'number' ? x.toFixed(3) : String(x));
    console.log(`${gpu.padEnd(6)} ${name.padEnd(15)} frame mean ${f(row.frameMean)} p95 ${f(row.frameP95)}   gi mean ${f(row.giMean)} p95 ${f(row.giP95)} max ${f(row.giMax)} ms (${row.frames} frames, ${f(row.clockMhz)} MHz${row.noisy ? ', NOISY' : ''})`);
  }
}
if (opt('json')) writeFileSync(opt('json'), JSON.stringify({ lane: process.env.CW_GPU_TIMING_LANE || null, clocks: process.env.CW_GPU_TIMING_CLOCKS || null, rows }, null, 2));
console.log(fail ? `probe-filter-perf: ${fail} failures` : `ok   probe-filter-perf (${rows.length} runs timed)`);
process.exit(fail ? 1 : 0);
