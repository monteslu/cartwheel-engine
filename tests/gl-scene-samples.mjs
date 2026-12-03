// The GL scene pass reads its target's samples from the pipeline (the MSAA framebuffer's, read once when it is made)
// instead of glGetIntegerv(GL_SAMPLES) every frame, which on a WebGL host is a round trip to the GPU process behind
// the frame's queued work (src/render/pipeline_post.c scene_exec). samples/gi_room natively on GL, 60 frames, SSR's
// G-buffer written by the scene pass beside a multisampled colour (msaa 4) and beside a single-sampled one:
//   - the picture is the one the per-frame query draws (CW_TEST_GL_SAMPLES=query), byte for byte (gi_room on native GL
//     does not always draw the same picture run to run: up to three runs of each, a pair the same passes);
//   - CONTROL: the multisampled scene taken as single-sampled (CW_TEST_GL_SAMPLES=0) must change the picture.
//   node tests/gl-scene-samples.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gl-scene-samples');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');

function run(name, env, cmds) {
  const png = join(OUT, `${name}.png`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', 'gl', '--app', 'gi_room', '--frames', '60',
    '--shot', png, ...(cmds ? ['--start-cmds', cmds] : [])], { encoding: 'utf8', env: { ...process.env, GI_SSGI: '0', ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}
let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
for (const [label, cmds] of [['msaa4', 'set Room/Post msaa 4'], ['single', null]]) {
  const as = [], bs = [];
  let d;
  for (let k = 0; k < 3; k++) {
    as.push(run(`${label}.kept${k}`, {}, cmds));
    bs.push(run(`${label}.query${k}`, { CW_TEST_GL_SAMPLES: 'query' }, cmds));
    d = as.flatMap((x) => bs.map((y) => diffImages(x, y))).sort((x, y) => x.any - y.any)[0];
    if (d.comparable && d.any === 0) break;
  }
  const a = as[0];
  let line = `gl ${label}: samples kept against queried each frame: ${(100 * d.any).toFixed(4)}% of pixels differ (max ${d.max})`;
  if (!d.comparable || d.any !== 0) bad(`${label}: the kept samples change the picture`);
  if (cmds) {
    const c = run(`${label}.ctl`, { CW_TEST_GL_SAMPLES: '0' }, cmds), dc = diffImages(a, c);
    line += `; control (taken as single-sampled): ${(100 * dc.any).toFixed(4)}%`;
    if (!dc.comparable || !(dc.any > 0)) bad('CONTROL PASSED: the multisampled scene taken as single-sampled changes nothing');
  }
  console.log(line);
}
console.log(fail ? `FAIL gl-scene-samples (${fail})` : 'ok   gl-scene-samples');
process.exit(fail ? 1 : 0);
