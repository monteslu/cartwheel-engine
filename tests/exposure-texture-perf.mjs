// Scene exposure on the GPU, timed (cartwheel/pipeline.h cw_pipeline_set_scene_exposure_texture and
// cw_pipeline_set_scene_highlight_rolloff): exposure_texture_perf (scene3d's level at 1920x1080, a 1x1 metering pass,
// bloom and the ACES curve) on romdev, GL and WebGPU, in two variants:
//   pass   the game's exposure and roll-off as a POST pass of its own before bloom (EX_MODE=pass): the case to beat
//   fused  the same read by bloom's first level and composite and by the tonemap pass (EX_MODE=fused)
// For each: the GPU time of every frame (mean, p95). Rounds alternate the variants' order so a slow drift cancels; the
// saving is fused minus pass per round. Reported, never compared to a budget; the check: every run has frame times.
// Run it as a timing job on a pinned-clock lane, both variants in one hold.
//
//   fused-noroll (--variants pass,fused,fused-noroll) fused without the roll-off: what the roll-off costs
//
//   node tests/exposure-texture-perf.mjs [--gpu webgpu|gl|both] [--frames 600] [--rounds 3] [--variants pass,fused] [--json out.json]
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { romdevTiming } from '../tools/lib/romdev-timing.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const CART = opt('cart', join(ROOT, 'build', 'cart-wgpu', 'carts', 'exposure_texture_perf.wasc'));
const GPUS = opt('gpu', 'both') === 'both' ? ['webgpu', 'gl'] : [opt('gpu')];
const FRAMES = +opt('frames', '600');
const ROUNDS = +opt('rounds', '3');
const VARIANTS = (opt('variants', 'pass,fused')).split(',');
const MODE = { fused: 0, pass: 1, none: 2, 'fused-noroll': 3, cpu: 4 };
const f3 = (x) => (typeof x === 'number' ? x.toFixed(3) : String(x));

const rows = [];
let fail = 0;
for (let round = 0; round < ROUNDS; round++)
for (const gpu of GPUS) {
  const got = {};
  for (const name of round % 2 ? [...VARIANTS].reverse() : VARIANTS) {
    let t;
    for (let attempt = 0; attempt < 3; attempt++) {
      t = await romdevTiming({ cart: CART, gpu, firstCommand: `env EX_MODE=${name}`, commands: ['pipeline'], warmup: 240, frames: FRAMES,
        window: Math.min(120, FRAMES), passTimers: true, debugFields: ['ex.mode', 'ex.post_passes'] });
      if (!(t.contention && t.contention.noisy)) break;
      console.log(`  ${gpu} ${name}: noisy (${(t.contention.reasons || []).join('; ')}), again`);
    }
    const fields = t.fields || {}, last = (k) => (fields[k] && typeof fields[k] === 'object' ? fields[k].last : fields[k]);
    // the pipeline's own pass timers (WebGPU): the post passes the variants differ in
    const pt = (t.passTimers || []).at(-1) || {};
    const passes = Object.fromEntries(Object.entries(pt.passes || {}).filter(([n, p]) => p.ran && p.gpuMs > 0 && /^(ex_|bloom|tonemap)/.test(n)).map(([n, p]) => [n, +p.gpuMs.toFixed(3)]));
    const row = { round, gpu, name, frameMean: t.gpuMs && t.gpuMs.mean, frameP95: t.gpuMs && t.gpuMs.p95, mode: last('ex.mode'), postPasses: last('ex.post_passes'), passes,
      clockMhz: t.gpu && t.gpu.clockMhz && t.gpu.clockMhz.mean, noisy: !!(t.contention && t.contention.noisy) };
    const want = MODE[name];
    if (!(row.frameMean > 0) || row.mode !== want) { fail++; console.log(`FAIL ${gpu} ${name}: no frame times or the wrong mode (${JSON.stringify(fields)})`); }
    rows.push(row);
    got[name] = row;
    console.log(`${gpu.padEnd(6)} round ${round} ${name.padEnd(5)} frame mean ${f3(row.frameMean)} p95 ${f3(row.frameP95)} ms, ${row.postPasses} post passes ${JSON.stringify(passes)} (${f3(row.clockMhz)} MHz${row.noisy ? ', NOISY' : ''})`);
  }
  if (got.pass && got.fused) console.log(`${gpu.padEnd(6)} round ${round} fused - pass: mean ${f3(got.fused.frameMean - got.pass.frameMean)} ms, p95 ${f3(got.fused.frameP95 - got.pass.frameP95)} ms`);
}
for (const gpu of GPUS) {
  const d = [];
  for (let r = 0; r < ROUNDS; r++) {
    const a = rows.find((x) => x.gpu === gpu && x.round === r && x.name === 'pass'), b = rows.find((x) => x.gpu === gpu && x.round === r && x.name === 'fused');
    if (a && b) d.push(b.frameMean - a.frameMean);
  }
  if (d.length) console.log(`${gpu}: fused - pass per round ${d.map(f3).join(', ')} ms (mean ${f3(d.reduce((s, x) => s + x, 0) / d.length)})`);
}
if (opt('json')) writeFileSync(opt('json'), JSON.stringify({ lane: process.env.CW_GPU_TIMING_LANE || null, clocks: process.env.CW_GPU_TIMING_CLOCKS || null, rows }, null, 2));
console.log(fail ? `exposure-texture-perf: ${fail} failures` : `ok   exposure-texture-perf (${rows.length} runs timed)`);
process.exit(fail ? 1 : 0);
