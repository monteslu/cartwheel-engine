// The same run gives the same picture, to the last level of the last pixel: samples/arena_game (a 3D arena with a
// moving player, physics crates and text on screen: score, timer) driven by the arena-game input script for FRAMES
// frames, RUNS times on romdev (a deterministic load: the fixed clock and seed) and on the native host, on the backend
// given. Every run of a host must match that host's first run byte for byte, pixels and debug fields alike: a draw that
// takes a stale world matrix, a glyph cached across runs or a race in the job pool shows as a level or two on a glyph's
// edge, which a picture bound would let through.
//   CONTROL: a run stopped one frame earlier must differ from the first run (the capture follows the game).
//   CONTROL: the first run's picture with one channel of one pixel moved by one level must not compare equal (the
//            comparison sees a one-level change).
//   node tests/hud-determinism.mjs [--gpu gl|webgpu] [--runs N]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'hud-determinism');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const gpu = opt('--gpu', 'gl'), RUNS = +opt('--runs', '4'), FRAMES = 240;
const FIELDS = ['score', 'time_left', 'player.pos', 'crate0.pos', 'ticks'];

function run(host, name, frames = FRAMES) {
  const png = join(OUT, `${gpu}.${host}.${name}.png`), st = join(OUT, `${gpu}.${host}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--gpu', gpu, '--app', 'arena_game', '--frames',
    String(frames), '--input', join(ROOT, 'tests', 'arena-game-input.json'), '--shot', png, '--state', st], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${host} ${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), fields: JSON.stringify(FIELDS.map((f) => s[f])) };
}
/* pixels that differ at all, and the largest difference of a channel */
function exact(a, b) {
  if (a.w !== b.w || a.h !== b.h) return { px: Infinity, max: Infinity };
  let px = 0, max = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(a.rgba[i + c] - b.rgba[i + c]));
    if (d) px++, max = Math.max(max, d);
  }
  return { px, max };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
for (const host of ['romdev', 'native']) {
  const first = run(host, 'r0');
  for (let i = 1; i < RUNS; i++) {
    const r = run(host, `r${i}`), d = exact(first.img, r.img);
    if (d.px) bad(`${host} run ${i}: ${d.px} pixel(s) differ from run 0 (up to ${d.max} levels)`);
    if (r.fields !== first.fields) bad(`${host} run ${i}: debug fields ${r.fields} differ from run 0's ${first.fields}`);
  }
  const early = exact(first.img, run(host, 'early', FRAMES - 1).img);
  if (!early.px) bad(`CONTROL PASSED: ${host}: the run stopped a frame earlier draws the same picture`);
  const moved = { ...first.img, rgba: Uint8Array.from(first.img.rgba) };
  const at = 4 * ((first.img.h >> 1) * first.img.w + (first.img.w >> 1));
  moved.rgba[at] = moved.rgba[at] === 255 ? 254 : moved.rgba[at] + 1;
  if (exact(first.img, moved).px !== 1) bad(`CONTROL PASSED: ${host}: a one-level change of one pixel compares equal`);
  console.log(`${gpu} ${host}: ${RUNS} runs of ${FRAMES} frames, fields ${first.fields}; a frame earlier ${early.px} pixel(s) differ`);
}
console.log(fail ? `FAIL hud-determinism (${fail})` : 'ok   hud-determinism');
process.exit(fail ? 1 : 0);
