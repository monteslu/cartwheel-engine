// Triangle culling in a cart (three.c t3_renderer_set_triangle_culling, gen_wgpu_cull.inc): samples/procedural_lod's
// dual cart through romdev on WebGPU, the walk down the slot (its chunks of 8,192 triangles culled in the compute pass
// and drawn indirectly), frames captured along it, against the same walk with culling off (T3_TRIANGLE_CULL=0).
//   - culling on, the scratch buffers made again at every run (T3_TEST_TRICULL_REGROW=1, so the cart's allocator hands
//     their handles out again): every frame byte for byte the reference's, with culled draws made
//   - culling on with the scratch buffers kept: the same
// Every culled leg sets T3_TRIANGLE_CULL_RENDER=0 (the walk's chunks hold fewer triangles than the default render minimum).
// CONTROL, which must differ: T3_TEST_TRICULL_UNHELD=1 with the regrow (the culling's cached bind groups hold no
// reference to their buffers, as before three.c 0.187.49: a scratch buffer's handle came back as the next one, the
// compute wrote into the old buffer and the draws read indirect arguments nobody wrote; Erosion drew wrong triangles
// and cost the 780M up to 25 ms a frame). A native run cannot show it: there a bind group keeps its buffer alive.
//
//   node tests/triangle-cull-cart.mjs [--gpu webgpu]   (127.0.0.1:7331; ROMDEV_URL overrides)
import { request as httpRequest } from 'node:http';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { readImage, diffImages } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CART = process.env.TC_CART || join(ROOT, 'build/cart-wgpu/carts/procedural_lod.wasc');
const OUT = join(ROOT, 'out', 'gate', 'triangle-cull-cart');
const BASE = new URL(process.env.ROMDEV_URL || 'http://127.0.0.1:7331');
const AT = [40, 90, 150, 220, 300];
const arg = (n) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
if ((arg('--gpu') || 'webgpu') !== 'webgpu') { console.log('triangle-cull-cart: WebGPU only (GL has no triangle culling)'); process.exit(0); }
if (!existsSync(CART)) { console.error(`no cart ${CART} (TARGETS=cart-wgpu scripts/build.sh procedural_lod)`); process.exit(2); }
mkdirSync(OUT, { recursive: true });

function post(tool, args, session) {
  const body = JSON.stringify(args);
  return new Promise((ok, fail) => {
    const req = httpRequest({ host: BASE.hostname, port: BASE.port || 80, path: `/tool/${tool}`, method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-romdev-session': session,
        'x-romdev-agent': process.env.CW_ROMDEV_AGENT || 'cartwheel-triangle-cull-cart' } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        clearTimeout(timer);
        let b;
        try { b = JSON.parse(text); } catch { b = text; }
        if (b && Array.isArray(b.content)) {
          const t = b.content.find((c) => c.type === 'text');
          if (b.isError) return fail(new Error(`romdev ${tool}: ${t ? t.text : JSON.stringify(b)}`));
          try { b = JSON.parse(t.text); } catch { b = t ? t.text : b; }
        }
        if (res.statusCode < 200 || res.statusCode >= 300 || (b && b.isError)) fail(new Error(`romdev ${tool}: ${typeof b === 'string' ? b : JSON.stringify(b).slice(0, 1500)}`));
        else ok(b);
      });
    });
    const timer = setTimeout(() => req.destroy(new Error(`romdev ${tool}: no reply in 900 s`)), 900000);
    req.on('error', (e) => { clearTimeout(timer); fail(new Error(`romdev at ${BASE.origin} ${tool}: ${e.message} (is the server running?)`)); });
    req.end(body);
  });
}

/** one deterministic load of the walk: a shot at each frame of AT, and the culled draws there */
async function run(label, env) {
  const session = `cw-triangle-cull-cart-${process.pid}-${label}`;
  const pin = wgpuPin();
  const loaded = await post('loadMedia', { platform: 'wasmcart', path: CART, deterministicSeed: 1, deterministicStepMs: 1000 / 60,
    ...(Object.keys(env).length ? { firstCommand: `env ${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ')}` } : {}), gpuPower: pin.power, wgpu: true }, session);
  try {
    if (Object.keys(env).length && loaded.firstCommandReply === undefined) throw new Error('romdev: firstCommand was not delivered (romdev too old for it)');
    if (loaded.gpu !== 'webgpu') throw new Error(`romdev: the cart runs on ${loaded.gpu}, not webgpu`);
    pin.check('romdev', loaded.gpuAdapter && (loaded.gpuAdapter.device || loaded.gpuAdapter.description));
    const looks = AT.map((f) => ({ frame: f - 1, shot: join(OUT, `${label}-${f}.png`), fields: ['render.triangle_cull_draws', 'render.meshlets_tested'] }));
    const r = await post('frame', { op: 'step', frames: Math.max(...AT), looks }, session);
    return AT.map((f, k) => ({ frame: f, img: readImage(join(OUT, `${label}-${f}.png`)), meshlets: (r.lookResults[k].fields || {})['render.meshlets_tested'], draws: (r.lookResults[k].fields || {})['render.triangle_cull_draws'] }));
  } finally {
    await post('host', { op: 'shutdown' }, session).catch(() => {});
  }
}

let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} triangle-cull-cart: ${msg}`); if (!ok) fail++; };
const ref = await run('off', { T3_TRIANGLE_CULL: 0 });
say(ref.every((s) => !s.draws), `the reference draws nothing culled (culled draws ${ref.map((s) => s.draws).join(', ')})`);
// The unchunked walls each draw their whole index range, eligible for variable clusters.
const full = await run('full-off', { PL_CHUNKS: 0, T3_TRIANGLE_CULL: 0 });
const clustered = await run('full-meshlets', { PL_CHUNKS: 0, PL_MESHLETS: 1, T3_TRIANGLE_CULL_RENDER: 0 });
say(clustered.every((s, k) => {
  const d = diffImages(full[k].img, s.img);
  return d.comparable && !d.any && s.draws > 0 && s.meshlets > 0 && full[k].meshlets === 0;
}), `meshlets match unculled full draws at every frame (clusters ${clustered.map(s => s.meshlets).join(', ')})`);
const legs = [
  ['regrow', { T3_TRIANGLE_CULL_RENDER: 0, T3_TEST_TRICULL_REGROW: 1 }, false],
  ['on', { T3_TRIANGLE_CULL_RENDER: 0 }, false],
  ['control', { T3_TRIANGLE_CULL_RENDER: 0, T3_TEST_TRICULL_REGROW: 1, T3_TEST_TRICULL_UNHELD: 1 }, true],
];
for (const [label, env, control] of legs) {
  const got = await run(label, env);
  const diffs = got.map((s, k) => diffImages(ref[k].img, s.img));
  const differ = diffs.filter((d) => !d.comparable || d.any > 0).length;
  const detail = got.map((s, k) => `frame ${s.frame}: ${diffs[k].comparable ? (diffs[k].any * 100).toFixed(3) + '% differ, max ' + diffs[k].max : diffs[k].reason}, culled draws ${s.draws}`).join('; ');
  if (control) say(differ > 0, `control (${Object.keys(env).join(', ')}) differs from the reference as it must: ${detail}`);
  else say(differ === 0 && got.every((s) => s.draws > 0), `${label}: every frame the reference's byte for byte, with culled draws: ${detail}`);
}
process.exit(fail ? 1 : 0);
