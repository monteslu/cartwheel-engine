// The first WebGPU error of a run is kept (cartwheel/gpu.h cw_gpu_first_error; debug fields cw.gpu.first_error and
// cw.gpu.first_error_frame; the `gpu_errors` debug command), so a cascade of errors never hides the cause.
//
// hello on WebGPU with CW_TEST_GPU_FAULT=20: at frame 20 the engine makes an invalid buffer (labelled
// cw-test-fault-first), then three invalid textures (cw-test-fault-later). On every host given:
//   - the run counts at least 4 errors, its first_error names cw-test-fault-first, and the frame it arrived in is
//     20 or a few frames later (a cart host delivers errors between frames);
//   - natively the `gpu_errors` command answers the same count and first error;
//   - a run without the fault has no error and an empty first_error;
//   - on GL the fault switch does nothing (no WebGPU) and the field stays empty.
// Control: CW_TEST_GPU_FIRST_ERROR_LAST=1 keeps the latest error instead of the first: the first-error check must
// FAIL (the field then names cw-test-fault-later).
//
//   node tests/gpu-first-error.mjs [--hosts native,romdev]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enterGpuSandbox } from '../tools/lib/gpu-sandbox.mjs';
import { testEnv } from '../tools/lib/wgpu-pin.mjs';
await enterGpuSandbox();
testEnv(process.env);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'gate');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2);
const hosts = argv.includes('--hosts') ? argv[argv.indexOf('--hosts') + 1].split(',') : ['native', 'romdev'];
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} gpu-first-error: ${msg}`); if (!ok) fail++; };
const FAULT = 20;

function run(host, gpu, tag, env) {
  const state = join(OUT, `gpu-first-error.${host}.${tag}.json`), shot = join(OUT, `gpu-first-error.${host}.${tag}.png`);
  const endOut = join(OUT, `gpu-first-error.${host}.${tag}.end.txt`);
  const a = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--gpu', gpu, '--app', 'hello', '--frames', '40', '--state', state,
    '--shot', shot, '--allow-gpu-errors', ...(Object.keys(env).length ? ['--env', JSON.stringify(env)] : []),
    ...(host === 'native' ? ['--end-cmds', 'gpu_errors', '--end-out', endOut] : []),
    ...(host === 'romdev' && gpu === 'gl' ? ['--dual-gl'] : [])];
  const r = spawnSync(process.execPath, a, { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 600000 });
  if (r.status !== 0) return { err: (r.stdout + r.stderr).trim().split('\n').slice(-3).join(' | ') };
  const st = JSON.parse(readFileSync(state, 'utf8'));
  // 512 NUL-padded bytes: hex from a native dump, the text from romdev
  const v = st['cw.gpu.first_error'];
  const first = typeof v !== 'string' ? null
    : (v.length === 1024 && /^[0-9a-f]*$/i.test(v) ? Buffer.from(v, 'hex').toString('utf8') : v).replace(/\0[\s\S]*$/, '');
  let cmd = null;
  if (existsSync(endOut)) try { cmd = JSON.parse(readFileSync(endOut, 'utf8').trim().split('\n')[0]); } catch { cmd = null; }
  return { st, first, frame: st['cw.gpu.first_error_frame'], count: st['cw.gpu.errors'], cmd };
}
const firstOk = (r) => r.count >= 4 && /cw-test-fault-first/.test(r.first || '') && r.frame >= FAULT && r.frame <= FAULT + 5;

for (const host of hosts) {
  const f = run(host, 'webgpu', 'fault', { CW_TEST_GPU_FAULT: String(FAULT) });
  if (f.err) { say(false, `${host} webgpu fault run failed: ${f.err}`); continue; }
  say(firstOk(f), `${host} webgpu: ${f.count} errors, the first (frame ${f.frame}): ${JSON.stringify((f.first || '').slice(0, 120))}`);
  if (host === 'native') {
    const c = f.cmd && (f.cmd.reply || f.cmd);
    say(!!c && c.count === f.count && c.first === f.first && c.first_frame === f.frame && c.api === 'webgpu',
      `${host}: the gpu_errors command answers ${JSON.stringify(c).slice(0, 160)}`);
  }
  const h = run(host, 'webgpu', 'healthy', {});
  if (h.err) say(false, `${host} webgpu healthy run failed: ${h.err}`);
  else say(h.count === 0 && h.first === '' && h.frame === 0, `${host} webgpu without the fault: ${h.count} errors, first_error ${JSON.stringify(h.first)}`);
  const g = run(host, 'gl', 'gl', { CW_TEST_GPU_FAULT: String(FAULT) });
  if (g.err) say(false, `${host} gl run failed: ${g.err}`);
  else say(g.count === 0 && g.first === '', `${host} gl with the fault switch: ${g.count} errors, first_error ${JSON.stringify(g.first)}`);
  const c = run(host, 'webgpu', 'control', { CW_TEST_GPU_FAULT: String(FAULT), CW_TEST_GPU_FIRST_ERROR_LAST: '1' });
  if (c.err) say(false, `${host} control run failed: ${c.err}`);
  else say(!firstOk(c), `${host} control (the latest error kept) must fail the first-error check: ${JSON.stringify((c.first || '').slice(0, 80))}${firstOk(c) ? ' CONTROL PASSED' : ''}`);
}
process.exit(fail ? 1 : 0);
