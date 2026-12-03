// Split screen in one pass is never slower in wall time than the views drawn on their own, on a host that waits for
// each frame (romdev's wasmcart host: one frame, then the next): the split_views RELEASE cart at two and four views, and four with a gun a view (the viewmodel pass) over 4x MSAA, on
// the server's test GPU, frame({op:'timing'}) with the variants interleaved over 11 rounds, GL and WebGPU. Each variant's
// time is the mean of its 3 fastest rounds, and the bound is one pass / per view <= 1.10. A pool lane's host is shared:
// other jobs on its CPU add to a round's wall time, by up to 2x and never take from it, so the fastest rounds are the
// variants' own cost. The medians of all rounds missed a 1.05 bound in about one run in three, as often for the cart
// before 0.95 as after; the median of the rounds' paired ratios missed 1.10 one run in five. Each view of the one pass goes to the GPU as it is
// recorded (pipeline views_submit 1, the default: submitted on WebGPU, flushed on GL), and on GL that must beat every view
// recorded first (views_submit 0; there the frame v0.57.0 drew, which was slower than per view: CPU and GPU in series).
// Control: `pipeline_test views_stall 0.5` (the one pass spends 0.5 ms of CPU a view before its scene) must fail the bound.
//   node tests/views-wall.mjs [--gpu gl,webgpu] [--cart build/cart-wgpu/carts/split_views.wasc]
import { request as httpRequest } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wgpuPin } from '../tools/lib/wgpu-pin.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const GPUS = opt('--gpu', 'gl,webgpu').split(',');
const CART = resolve(opt('--cart', join(ROOT, 'build/cart-wgpu/carts/split_views.wasc')));
const BOUND = 1.1, ROUNDS = 11;
const BASE = new URL(process.env.ROMDEV_URL || 'http://127.0.0.1:7331');
if (!existsSync(CART)) throw new Error(`views-wall: no cart at ${CART} (TARGETS=cart-wgpu scripts/build.sh split_views)`);

const post = (tool, args, session) => new Promise((ok, fail) => {
  const body = JSON.stringify(args);
  const req = httpRequest({ host: BASE.hostname, port: BASE.port || 80, path: `/tool/${tool}`, method: 'POST', agent: false,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-romdev-session': session,
      'x-romdev-agent': 'cartwheel-views-wall' } }, (res) => {
    let t = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { t += c; });
    res.on('end', () => {
      let b;
      try { b = JSON.parse(t); } catch { b = t; }
      if (res.statusCode >= 300 || (b && b.isError)) fail(new Error(`romdev ${tool}: ${JSON.stringify(b).slice(0, 1500)}`));
      else ok(b);
    });
  });
  req.on('error', (e) => fail(new Error(`romdev at ${BASE.origin} ${tool}: ${e.message} (is the server running?)`)));
  req.end(body);
});
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const walls = (v) => v.rounds.map((r) => (typeof r.wallMs === 'number' ? r.wallMs : r.wallMs.mean));
const roundWall = (v) => median(walls(v));
/* a variant's own cost: the mean of its fastest rounds (another job on the host only adds to a round) */
const best = (v, n = 3) => { const s = [...walls(v)].sort((x, y) => x - y).slice(0, n); return s.reduce((a, b) => a + b, 0) / s.length; };
const pairedRatio = (a, b) => best(a) / best(b);

let fail = 0;
const check = (what, ok, detail) => {
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${detail}`);
};
const pin = wgpuPin();
const CASES = [{ views: 2, env: '' }, { views: 4, env: '' }, { views: 4, env: 'SV_VM=1', tag: ', a gun a view over 4x MSAA' }];
for (const gpu of GPUS) for (const { views, env, tag = '' } of CASES) {
  const session = `views-wall-${process.pid}-${gpu}-${views}${env ? '-vm' : ''}`;
  const loaded = await post('loadMedia', { platform: 'wasmcart', path: CART, firstCommand: `env SV_VIEWS=${views} ${env}`, gpuPower: pin.power,
    wgpu: gpu === 'webgpu', ...(gpu === 'webgpu' ? { gpuTiming: true } : {}) }, session);
  try {
    if (loaded.gpu !== gpu) throw new Error(`the cart runs on ${loaded.gpu}, not ${gpu}`);
    const variants = [
      { name: 'per view', commands: ['pipeline views_array 0', 'pipeline_test views_stall 0'] },
      { name: 'one pass', commands: ['pipeline views_array 1', 'pipeline views_submit 1', 'pipeline_test views_stall 0'] },
      { name: 'one pass, recorded together', commands: ['pipeline views_array 1', 'pipeline views_submit 0', 'pipeline_test views_stall 0'] },
      { name: 'control: one pass + 0.5 ms a view', commands: ['pipeline views_array 1', 'pipeline views_submit 1', 'pipeline_test views_stall 0.5'] },
    ];
    const t = await post('frame', { op: 'timing', frames: 180, warmup: 120, window: 60, rounds: ROUNDS, variants, maxSeconds: 900 }, session);
    const by = Object.fromEntries(t.variants.map((v) => [v.name, v]));
    const clock = t.gpu && t.gpu.clockMhz ? `${Math.round(t.gpu.clockMhz.mean)} MHz` : '?';
    console.log(`-- ${gpu}, ${views} views${tag} (${t.gpu?.adapter?.device || t.gpu?.glRenderer || '?'}, GPU clock ${clock}, contention ${t.contention?.noisy ? 'NOISY' : 'quiet'})`);
    for (const v of t.variants) console.log(`     ${v.name.padEnd(34)} wall ${roundWall(v).toFixed(2)} ms (rounds ${v.rounds.map((r) => (typeof r.wallMs === 'number' ? r.wallMs : r.wallMs.mean).toFixed(2)).join('/')}), cpu ${v.cpuMs.mean.toFixed(2)}, gpu ${v.gpuMs ? v.gpuMs.mean.toFixed(2) : '-'}`);
    const pv = roundWall(by['per view']), op = roundWall(by['one pass']), tg = roundWall(by['one pass, recorded together']), ctl = roundWall(by['control: one pass + 0.5 ms a view']);
    const rOp = pairedRatio(by['one pass'], by['per view']), rTg = pairedRatio(by['one pass'], by['one pass, recorded together']);
    const rCtl = pairedRatio(by['control: one pass + 0.5 ms a view'], by['per view']);
    check(`${gpu}, ${views} views${tag}: one pass no slower than per view (fastest rounds, <= x${BOUND})`, rOp <= BOUND, `x${rOp.toFixed(3)} (medians ${op.toFixed(2)} vs ${pv.toFixed(2)} ms)`);
    /* each view sent to the GPU as it ends (WebGPU submitted, GL flushed) must beat every view recorded first: the
       overlap it is for. GL only: there every view recorded first runs the CPU and the GPU one after the other (the
       frame v0.57.0 drew); this small scene submits as fast together on WebGPU, where racing scenes gain (v0.56.0) */
    if (gpu === 'gl') check(`${gpu}, ${views} views${tag}: each view flushed as it ends is faster than every view recorded first`, rTg < 1, `x${rTg.toFixed(3)} (medians ${op.toFixed(2)} vs ${tg.toFixed(2)} ms)`);
    check(`${gpu}, ${views} views${tag}: control (0.5 ms a view more) must fail the bound`, rCtl > BOUND, `x${rCtl.toFixed(3)} (medians ${ctl.toFixed(2)} vs ${pv.toFixed(2)} ms)`);
  } finally {
    await post('host', { op: 'shutdown' }, session).catch(() => {});
  }
}
console.log(fail ? `views-wall: ${fail} check(s) failed` : 'views-wall: ok');
process.exit(fail ? 1 : 0);
