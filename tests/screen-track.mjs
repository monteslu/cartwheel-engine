// The `screen` debug command (src/scene/screen_cmd.c) on the screen_track cart in romdev: the boxes it gives hold the
// things they name, on the picture romdev captures, while they move.
//   node tests/screen-track.mjs [--gpu gl|webgpu]
// One view: `screen watch Runner Card` fills the debug field screen.box at every frame's end; at 8 points 15 frames
// apart the field and the frame's picture are read together, and the magenta piece's pixels must lie inside Runner's
// box (and fill a good part of it), the green card's inside Card's. A one-shot `screen Runner Card` asked after a
// frame must give that frame's boxes (drawn_frame). Split screen (ST_MODE=split): the piece in each half lies in its
// view's box, and the one-shot reply lists both views.
// CONTROLS that must fail: the wrong node (Decoy's box against the magenta pixels), Runner's box moved its own width plus 20 px, and
// the boxes of 15 frames earlier (a box that does not follow the piece).
// Needs build/cart-wgpu/carts/screen_track.wasc and the romdev server (ROMDEV_URL).
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROMDEV_URL } from '../tools/lib/romdev-url.mjs';
import { wgpuPin } from '../tools/lib/wgpu-pin.mjs';
import { readImage } from '../tools/lib/png.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const gi = process.argv.indexOf('--gpu');
const GPU = gi > 0 ? process.argv[gi + 1] : 'gl';
if (!['gl', 'webgpu'].includes(GPU)) { console.error(`screen-track: --gpu ${GPU}: gl or webgpu`); process.exit(2); }
const CART = join(ROOT, 'build', 'cart-wgpu', 'carts', 'screen_track.wasc');
const OUT = join(ROOT, 'out', 'screen-track', GPU);
mkdirSync(OUT, { recursive: true });
if (!existsSync(CART)) { console.error(`screen-track: no ${CART} (scripts/build.sh screen_track)`); process.exit(1); }

const SK = `screen-track-${GPU}-${process.pid}`;
async function tool(name, args) {
  const r = await fetch(`${ROMDEV_URL}/tool/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-romdev-session': SK }, body: JSON.stringify(args) });
  const j = await r.json();
  if (j && j.error) throw new Error(`${name} ${JSON.stringify(args).slice(0, 200)}: ${j.error}`);
  return j;
}
const cmd = async (text) => (await tool('wasm', { op: 'command', text })).reply;

// (the lit, tone-mapped colours: the magenta piece reads about 232,169,228, the green card about 180,230,170)
const MAGENTA = (r, g, b) => r > 170 && b > 160 && g < r - 35 && g < b - 35;
const GREEN = (r, g, b) => g > 170 && r < g - 30 && b < g - 30;
let fail = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail++; };

/** the share of the thing's pixels inside the box (padded 3 px) and the share of the box they fill */
function holds(img, box, isThing, region = null) {
  let all = 0, inside = 0;
  const x0 = box.x - 3, y0 = box.y - 3, x1 = box.x + box.w + 3, y1 = box.y + box.h + 3;
  const rx0 = region ? region.x : 0, rx1 = region ? region.x + region.w : img.w;
  for (let y = 0; y < img.h; y++) for (let x = rx0; x < rx1; x++) {
    const o = (y * img.w + x) * 4;
    if (!isThing(img.rgba[o], img.rgba[o + 1], img.rgba[o + 2])) continue;
    all++;
    if (x >= x0 && x < x1 && y >= y0 && y < y1) inside++;
  }
  return { px: all, inside: all ? inside / all : 0, fill: inside / Math.max(1, box.w * box.h) };
}
const boxAt = (vals, k) => ({ x: vals[k * 8], y: vals[k * 8 + 1], w: vals[k * 8 + 2], h: vals[k * 8 + 3], visible: vals[k * 8 + 6] === 1 });

async function load(env) {
  return tool('loadMedia', { platform: 'wasmcart', path: CART, isolatedSave: true, gpuPower: wgpuPin().power, deterministicSeed: 1, ...(GPU === 'gl' ? { wgpu: false } : {}), ...(env ? { firstCommand: `env ${env}` } : {}) });
}

try {
  // ── one view ──
  const l = await load(null);
  check(l.gpu === GPU, `loaded on ${l.gpu} (${l.glRenderer || l.gpuAdapter?.description || ''})`);
  await tool('frame', { op: 'step', frames: 4 });
  const w = await cmd('screen watch Runner Card');
  check(w && w.watching === 2, `screen watch: ${JSON.stringify(w).slice(0, 160)}`);
  const rows = [];
  for (let k = 0; k < 8; k++) {
    const st = await tool('frame', { op: 'step', frames: 15, fields: ['screen.box', 'screen.frame', 'st.frame'] });
    const shot = join(OUT, `one-${k}.png`);
    await tool('frame', { op: 'screenshot', path: shot });
    const img = readImage(shot);
    const vals = st.fields['screen.box'];
    rows.push({ k, img, runner: boxAt(vals, 0), card: boxAt(vals, 1), fieldFrame: st.fields['screen.frame'], frame: st.fields['st.frame'] });
  }
  const spread = Math.max(...rows.map((r) => r.runner.x)) - Math.min(...rows.map((r) => r.runner.x)) + Math.max(...rows.map((r) => r.runner.y)) - Math.min(...rows.map((r) => r.runner.y));
  check(spread > 150, `Runner moved ${spread.toFixed(0)} px over the points (a still piece would prove little)`);
  for (const r of rows) {
    check(r.fieldFrame === r.frame, `point ${r.k}: screen.frame ${r.fieldFrame} is the frame just drawn (${r.frame})`);
    const a = holds(r.img, r.runner, MAGENTA), c = holds(r.img, r.card, GREEN);
    check(a.px > 300 && a.inside >= 0.97 && a.fill >= 0.25, `point ${r.k}: Runner box ${JSON.stringify(r.runner)} holds ${(a.inside * 100).toFixed(1)}% of ${a.px} magenta px, fills ${(a.fill * 100).toFixed(0)}%`);
    check(c.px > 300 && c.inside >= 0.97 && c.fill >= 0.25, `point ${r.k}: Card box holds ${(c.inside * 100).toFixed(1)}% of ${c.px} green px, fills ${(c.fill * 100).toFixed(0)}%`);
  }
  // the one-shot command, asked now, answers in the next frame about the frame just read
  const last = rows[rows.length - 1];
  const one = await cmd('screen Runner Card Decoy');
  const r0 = one.nodes[0];
  check(one.drawn_frame === last.frame, `screen: drawn_frame ${one.drawn_frame} is the frame read last (${last.frame})`);
  check(Math.abs(r0.x - last.runner.x) < 0.6 && Math.abs(r0.w - last.runner.w) < 0.6, `screen Runner = the watched box of that frame (${r0.x},${r0.y} ${r0.w}x${r0.h})`);
  check(one.drawable && one.drawable[0] === last.img.w, `drawable ${one.drawable} is the captured picture's width ${last.img.w}`);
  // controls
  const decoy = one.nodes[2];
  const wrong = holds(last.img, decoy, MAGENTA);
  check(wrong.inside < 0.5, `CONTROL wrong node: Decoy's box holds ${(wrong.inside * 100).toFixed(1)}% of the magenta piece (must be under 50%)`);
  const shifted = rows.map((r) => holds(r.img, { ...r.runner, x: r.runner.x + r.runner.w + 20 }, MAGENTA).inside);
  check(shifted.every((s) => s < 0.5), `CONTROL offset: Runner's box moved its width + 20 px right holds at most ${(Math.max(...shifted) * 100).toFixed(1)}% (must be under 50%)`);
  const stale = rows.slice(1).map((r, i) => holds(r.img, rows[i].runner, MAGENTA).inside);
  check(stale.filter((s) => s >= 0.97).length <= 1, `CONTROL stale: the box of 15 frames earlier holds the piece on ${stale.filter((s) => s >= 0.97).length} of ${stale.length} points (must be at most 1)`);
  const nobody = await cmd('screen Nobody');
  check(nobody.nodes[0].error && nobody.nodes[0].visible === false, 'screen of a missing node says so');

  // ── split screen ──
  await load('ST_MODE=split');
  await tool('frame', { op: 'step', frames: 6 });
  await cmd('screen watch Runner@0 Runner@1');
  for (let k = 0; k < 3; k++) {
    const st = await tool('frame', { op: 'step', frames: 20, fields: ['screen.box'] });
    const shot = join(OUT, `split-${k}.png`);
    await tool('frame', { op: 'screenshot', path: shot });
    const img = readImage(shot);
    const half = img.w / 2;
    for (const v of [0, 1]) {
      const b = boxAt(st.fields['screen.box'], v);
      const region = { x: v ? Math.ceil(half) : 0, w: Math.floor(half) };
      const h = holds(img, b, MAGENTA, region);
      check(h.px > 100 && h.inside >= 0.95, `split point ${k} view ${v}: box ${JSON.stringify(b)} holds ${(h.inside * 100).toFixed(1)}% of ${h.px} magenta px in its half`);
    }
  }
  const sp = await cmd('screen Runner');
  check(sp.views === 2 && sp.nodes[0].views && sp.nodes[0].views.length === 2, `split: the one-shot reply lists ${sp.nodes[0].views?.length} views`);
  const half = sp.drawable[0] / 2;
  check(sp.nodes[0].views[0].cx < half && sp.nodes[0].views[1].cx >= half, `split: view 0's box is in the left half, view 1's in the right (${sp.nodes[0].views[0].cx}, ${sp.nodes[0].views[1].cx})`);
  const v1 = await cmd('screen Runner view=1');
  check(v1.view === 1 && v1.nodes[0].cx >= half && !v1.nodes[0].views, `split: view=1 boxes the node in the second view alone (cx ${v1.nodes[0].cx})`);
} catch (e) {
  fail++;
  console.log(`FAIL ${e.message}`);
} finally {
  if (!process.env.CW_KEEP_OUT) rmSync(OUT, { recursive: true, force: true });
}
console.log(fail ? `screen-track (${GPU}): ${fail} failures` : `ok   screen-track (${GPU})`);
process.exit(fail ? 1 : 0);
