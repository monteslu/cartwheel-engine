// tools/run-cart.mjs stops a native run that never ends: SIGTERM at CW_RUN_TIMEOUT_MS, then SIGKILL after
// CW_RUN_KILL_GRACE_MS. The engine catches SIGTERM and only sets the quit flag its frame loop reads, so an app stuck
// inside one frame never quit, and the run (spawnSync, SIGTERM alone) waited on it forever: a gate run and its pool
// job hung until the job's limit.
//
// No GPU: --exe is a stand-in app (a node script) that catches SIGTERM as the engine does and spins at 100% CPU in
// one "frame", writing its pid first.
//   (1) the spinning run fails by the timeout: run-cart exits 1 within timeout + grace + slack, says "timed out" and
//       "killed (SIGKILL)", and the spinning process is gone
//   (2) an app that quits on SIGTERM (the frame loop reads the flag) is stopped at the timeout too, not killed
//   (3) an app that finishes in time still passes (exit 0)
//   (4) run-cart sent SIGTERM from outside while the spinning app runs ends it (its signal handler is reached)
// CONTROLS, which must fail: (1) and (4) with CW_TEST_RUNCART_TERM_ONLY=1 (spawnSync with SIGTERM alone, as before
// v0.94.1): the run is still going at this test's own limit, and the spinning process is stopped by pid here.
//
//   node tests/run-cart-timeout.mjs
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = join(ROOT, 'out', 'gate', 'run-cart-timeout');
rmSync(BASE, { recursive: true, force: true });
mkdirSync(BASE, { recursive: true });
const TIMEOUT = 1500, GRACE = 1000;

// mode spin: SIGTERM caught and ignored, spins; mode quit: SIGTERM ends it cleanly; mode ok: prints a GL line, exits
const app = (mode) => {
  const f = join(BASE, `app-${mode}.mjs`);
  writeFileSync(f, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(BASE, `app-${mode}.pid`))}, String(process.pid));
process.stderr.write('GL: test | llvmpipe | stand-in\\n');
${mode === 'ok' ? 'process.exit(0);' : mode === 'quit' ? "process.on('SIGTERM', () => process.exit(0));\nsetInterval(() => {}, 1000);" : "let quit = false;\nprocess.on('SIGTERM', () => { quit = true; });\nfor (;;) { /* one frame that never ends: quit is never read */ }"}
`);
  chmodSync(f, 0o755);
  return f;
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pidOf = (mode) => { try { return +readFileSync(join(BASE, `app-${mode}.pid`), 'utf8'); } catch { return 0; } };

function runCart(mode, env = {}, limit = 30000) {
  rmSync(join(BASE, `app-${mode}.pid`), { force: true });
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--app', 'timeout_standin', '--frames', '2', '--exe', app(mode)], {
    cwd: ROOT, encoding: 'utf8', timeout: limit, killSignal: 'SIGKILL',
    env: { ...process.env, CW_TEST_GPU: 'software', CW_PROJECT_ROOT: BASE, CW_RUN_TIMEOUT_MS: String(TIMEOUT), CW_RUN_KILL_GRACE_MS: String(GRACE), ...env },
  });
  const ms = Date.now() - t0, pid = pidOf(mode);
  const res = { code: r.status, hung: r.error?.code === 'ETIMEDOUT', ms, out: (r.stdout || '') + (r.stderr || ''), pid, alive: pid ? alive(pid) : false };
  if (res.alive) process.kill(pid, 'SIGKILL'); // ours, by pid: never left spinning
  return res;
}

let fail = 0;
const ok = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fail++; };
const mustFail = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} control fails as it must: ${msg}`); if (!c) fail++; };
const line = (r) => r.out.trim().split('\n').filter((l) => /timed out|exited|Error/.test(l)).slice(0, 1).join(' ').slice(0, 220);

const s = runCart('spin');
ok(s.pid > 0, `(1) the spinning stand-in started (pid ${s.pid})`);
ok(s.code === 1 && !s.hung, `(1) run-cart failed instead of hanging: exit ${s.code} in ${s.ms} ms`);
ok(s.ms < TIMEOUT + GRACE + 8000, `(1) it ended by the timeout plus the grace (${TIMEOUT} + ${GRACE} ms): ${s.ms} ms`);
ok(/timed out after 1500 ms/.test(s.out) && /killed \(SIGKILL\)/.test(s.out), `(1) it says timed out and killed: ${line(s)}`);
ok(!s.alive, '(1) the spinning process is gone');
const q = runCart('quit');
ok(q.code === 1 && /timed out after 1500 ms/.test(q.out) && !/SIGKILL/.test(q.out) && q.ms < TIMEOUT + GRACE, `(2) an app that quits on SIGTERM is stopped at the timeout, not killed: exit ${q.code} in ${q.ms} ms, ${line(q)}`);
const k = runCart('ok');
ok(k.code === 0, `(3) an app that finishes in time passes: exit ${k.code}${k.code ? ': ' + k.out.slice(-300) : ''}`);
async function stopMidRun(env = {}) {
  rmSync(join(BASE, 'app-spin.pid'), { force: true });
  const p = spawn(process.execPath, [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--app', 'timeout_standin', '--frames', '2', '--exe', app('spin')], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, CW_TEST_GPU: 'software', CW_PROJECT_ROOT: BASE, CW_RUN_TIMEOUT_MS: '60000', ...env },
  });
  const t0 = Date.now();
  while (!pidOf('spin') && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 50));
  const pid = pidOf('spin');
  p.kill('SIGTERM');
  const code = await new Promise((r) => { const t = setTimeout(() => r('hung'), 5000); p.on('close', (c) => { clearTimeout(t); r(c); }); });
  if (code === 'hung') p.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 200));
  const left = pid && alive(pid);
  if (left) process.kill(pid, 'SIGKILL');
  return { pid, code, left };
}
const m = await stopMidRun();
ok(m.pid > 0 && m.code === 143 && !m.left, `(4) run-cart stopped with SIGTERM mid-run ends its spinning app: exit ${m.code}, app ${m.left ? 'still running' : 'gone'}`);
const mc = await stopMidRun({ CW_TEST_RUNCART_TERM_ONLY: '1' });
mustFail(mc.code === 'hung' || mc.left, `(4) with CW_TEST_RUNCART_TERM_ONLY=1: run-cart ${mc.code === 'hung' ? 'still running 5 s after SIGTERM' : 'exit ' + mc.code}, app ${mc.left ? 'still spinning (stopped here by pid)' : 'gone'}`);
const c = runCart('spin', { CW_TEST_RUNCART_TERM_ONLY: '1' }, 10000);
mustFail(c.hung || c.alive, `CW_TEST_RUNCART_TERM_ONLY=1 (SIGTERM alone): ${c.hung ? `still running at this test's 10 s limit` : `exit ${c.code} in ${c.ms} ms`}, stand-in ${c.alive ? 'still spinning (stopped here by pid)' : 'gone'}`);
if (existsSync(BASE)) rmSync(BASE, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
