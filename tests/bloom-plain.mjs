// Bloom's programs without the scene exposure's multiply (src/render/pipeline_post.c, bloom.down+plain,
// bloom.down4+plain, bloom.composite+plain) draw the picture of the programs with it byte for byte: a scale of 1
// multiplies exactly. Native post_scene_grade (bloom on), 60 frames, GL and WebGPU:
//   - its own exposure pass (SG_MODE=pass, no scene exposure set): every bloom pass drawn with the plain programs
//     (render.bloom_plain: the levels and the composite), the picture of CW_TEST_BLOOM_PRE=1 byte for byte;
//   - the scene exposure set (SG_MODE=fused): the first level keeps the multiply (render.bloom_plain one under the
//     levels), the picture of CW_TEST_BLOOM_PRE=1 byte for byte;
//   - CONTROL: CW_TEST_BLOOM_PRE=1 (the multiply everywhere, as before) draws none with them;
//   - the pictures are not blind to the exposure: SG_MODE=pass against SG_MODE=none must differ.
//   node tests/bloom-plain.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'bloom-plain');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const gpu = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl';
const FRAMES = 60;

function run(name, env) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'post_scene_grade',
    '--frames', String(FRAMES), '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  const s = JSON.parse(readFileSync(st, 'utf8'));
  return { img: readImage(png), plain: s['render.bloom_plain'] };
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const pass = run('pass', { SG_MODE: 'pass' }), passPre = run('pass.pre', { SG_MODE: 'pass', CW_TEST_BLOOM_PRE: '1' });
const fused = run('fused', { SG_MODE: 'fused' }), fusedPre = run('fused.pre', { SG_MODE: 'fused', CW_TEST_BLOOM_PRE: '1' });
const none = run('none', { SG_MODE: 'none' });
const dp = diffImages(pass.img, passPre.img), df = diffImages(fused.img, fusedPre.img), dn = diffImages(pass.img, none.img);
const pct = (d) => (d.comparable ? (100 * d.any).toFixed(4) + '%' : d.reason);
console.log(`${gpu}: no scene exposure: ${pass.plain} bloom passes plain (control ${passPre.plain}), picture ${pct(dp)} apart; ` +
  `scene exposure: ${fused.plain} plain (control ${fusedPre.plain}), picture ${pct(df)} apart; own exposure against none ${pct(dn)} apart`);
if (!(pass.plain >= 3)) bad(`no scene exposure: ${pass.plain} bloom passes drawn plain (the levels and the composite expected)`);
if (!(fused.plain >= 1 && fused.plain < pass.plain)) bad(`scene exposure: ${fused.plain} passes plain (one under ${pass.plain}: the exposed first level keeps the multiply)`);
if (passPre.plain !== 0 || fusedPre.plain !== 0) bad(`CONTROL: CW_TEST_BLOOM_PRE=1 drew ${passPre.plain} / ${fusedPre.plain} passes plain`);
if (!(pass.plain > passPre.plain)) bad('CONTROL PASSED: the plain programs and the control drew the same number of plain passes');
if (!dp.comparable || dp.any !== 0) bad(`no scene exposure: the picture changed (${pct(dp)}, max ${dp.max})`);
if (!df.comparable || df.any !== 0) bad(`scene exposure: the picture changed (${pct(df)}, max ${df.max})`);
if (!(dn.comparable && dn.any > 0.01)) bad(`CONTROL PASSED: the exposure pass and no exposure draw nearly the same picture (${pct(dn)}): the comparison is blind`);
console.log(fail ? `FAIL bloom-plain (${fail})` : 'ok   bloom-plain');
process.exit(fail ? 1 : 0);
