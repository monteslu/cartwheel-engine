// tests/ci.mjs's per-gate watchdog (tools/lib/gate-watchdog.mjs): a gate that hangs becomes a named failure with
// its processes' stacks in the log, in seconds here (minutes in CI), not a job cancelled at its limit with no log.
// tests/ci.mjs runs with a stand-in for tests/gate.mjs (CW_CI_GATE: this file, CW_WATCHDOG_STANDIN set) on one or two
// real gate names (CW_CI_ONLY) and a limit of a few seconds (CW_CI_LIMIT_S). The stand-in hangs as a gate's run does:
// a Node process waiting on a native child that never ends.
//   - hang once: HANG names the gate, the dump holds the process tree with the native child, every thread's wait
//     channel, the Node process's JS stack and its live libuv handles (the child it waits for), and a gdb backtrace
//     (or says why gdb could not attach); RETRY says the gate runs once more, the second try passes, the share
//     passes, and nothing of the hung tree is left running;
//   - hang every time: the gate FAILs by name after two tries, the share fails;
//   - an ordinary failure is not retried;
//   - out of the share's time (CW_CI_DEADLINE_S): the gate in flight FAILs by name and the gate after it is named as
//     never reached; the time counts from the job's start (CW_CI_JOB_T0) when CI gives it, so a slow setup shortens it.
//   CONTROL: no watchdog (CW_TEST_CI_WATCHDOG_OFF=1): the hung share does not end on its own (killed from here after
//   15 s), so the first check must fail.
//   node tests/ci-watchdog.mjs
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, rmSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'ci-watchdog-test');
const SLEEP = '3599.25'; // the stand-in's native child: a duration no other process here uses

// ---- the stand-in gate (tests/ci.mjs runs this file as CW_CI_GATE) ----
if (process.env.CW_WATCHDOG_STANDIN) {
  const name = process.argv[2];
  const mode = process.env.CW_WATCHDOG_MODE;
  const marker = join(OUT, `tried-${name}`);
  const hang = mode === 'hang' || (mode === 'hang-once' && !existsSync(marker)) || (mode === 'hang-first' && name === process.env.CW_WATCHDOG_FIRST);
  writeFileSync(marker, '1');
  if (mode === 'fail') { console.log(`FAIL ${name} (stand-in)`); process.exit(1); }
  if (hang) {
    // a run-cart waiting on its native app, which never returns
    const child = spawn('sleep', [SLEEP], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((r) => child.on('close', r));
  }
  console.log(`ok   ${name} (stand-in)`);
  process.exit(0);
}

mkdirSync(OUT, { recursive: true });
const leftovers = () => readdirSync('/proc').filter((p) => /^\d+$/.test(p)).filter((p) => {
  try { const c = readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0'); return c[0].endsWith('sleep') && c[1] === SLEEP; } catch { return false; }
});
function ci(env, killAfterMs = 120000) {
  for (const f of readdirSync(OUT)) rmSync(join(OUT, f), { force: true });
  return new Promise((res) => {
    const p = spawn('node', [join(ROOT, 'tests/ci.mjs'), 'gl'], {
      // (GITHUB_ACTIONS left out: the stand-in's hangs must not become warnings and errors on the real run)
      env: { ...process.env, GITHUB_ACTIONS: '', CW_CI_DEADLINE_S: '', CW_CI_JOB_T0: '', CW_TEST_GPU: 'software', CW_CI_GATE: fileURLToPath(import.meta.url), CW_WATCHDOG_STANDIN: '1', CW_CI_LIMIT_S: '3',
        CW_CI_EVIDENCE: '0', ...env }, // (no evidence kept: the stand-in's failures are not the real run's)
      stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, killAfterMs);
    p.on('close', (code, signal) => { clearTimeout(t); res({ code, signal, out }); });
  });
}

let fail = 0;
const check = (ok, what, out) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) { fail++; if (out) console.log('  ' + out.trim().split('\n').slice(-25).join('\n  ')); }
  return ok;
};
let ptraceOk = process.getuid() === 0;
try { ptraceOk ||= readFileSync('/proc/sys/kernel/yama/ptrace_scope', 'utf8').trim() === '0'; } catch { ptraceOk = true; }

/** the hang-once case's checks; false when any fails (the control expects that) */
function hangOnceChecks(r, say) {
  const c = (ok, what) => (say ? check(ok, what, r.out) : ok);
  const results = [
    c(r.code === 0, `hang once: the share passes (exit ${r.code ?? r.signal})`),
    c(/^HANG perf-nodes \[GL\]: no result within its limit of 3 s/m.test(r.out), 'hang once: HANG names the gate and its limit'),
    c(new RegExp(`sleep ${SLEEP.replace('.', '\\.')}`).test(r.out) && /thread \d+ \[sleep\] S wchan=/.test(r.out), 'hang once: the dump holds the native child and its threads\' wait channels'),
    c(/JS stack/.test(r.out) && /active libuv handles \(\d+\):\n(.*\n)*?\s+process pid=\d+/.test(r.out), 'hang once: the Node process\'s JS stack and its libuv handles (the child it waits for)'),
    c(ptraceOk ? /#0 .*\n(.*\n)*.*nanosleep|clock_nanosleep/.test(r.out) : /gdb may not attach|no gdb/.test(r.out), `hang once: ${ptraceOk ? 'a gdb backtrace of the native child' : 'gdb cannot attach here (ptrace_scope), and the dump says so'}`),
    c(/^RETRY perf-nodes \[GL\]: it hung/m.test(r.out) && /^ok   perf-nodes \[GL\] on its second try/m.test(r.out), 'hang once: RETRY says so and the second try passes'),
    c(!leftovers().length, 'hang once: nothing of the hung tree is left running'),
  ];
  return results.every(Boolean);
}

// the control first: without the watchdog the same hang never ends by itself
const ctl = await ci({ CW_WATCHDOG_MODE: 'hang-once', CW_CI_ONLY: 'perf-nodes', CW_TEST_CI_WATCHDOG_OFF: '1' }, 15000);
for (const p of leftovers()) { try { process.kill(+p, 'SIGKILL'); } catch {} }
check(!hangOnceChecks(ctl, false) && ctl.signal === 'SIGKILL', `CONTROL: without the watchdog the hang ran until it was killed from outside (15 s) and the checks fail (${ctl.signal || 'exit ' + ctl.code})`);

hangOnceChecks(await ci({ CW_WATCHDOG_MODE: 'hang-once', CW_CI_ONLY: 'perf-nodes' }), true);

const always = await ci({ CW_WATCHDOG_MODE: 'hang', CW_CI_ONLY: 'perf-nodes' });
check(always.code === 1 && /^FAIL perf-nodes \[GL\]: hung, no result within 3 s \(2 tries/m.test(always.out) && /::error::|ci: 1 run\(s\) failed/.test(always.out),
  'hang every time: FAIL names the gate after two tries, the share fails', always.out);

const plain = await ci({ CW_WATCHDOG_MODE: 'fail', CW_CI_ONLY: 'perf-nodes' });
check(plain.code === 1 && !/RETRY|HANG/.test(plain.out), 'an ordinary failure fails at once, no retry', plain.out);

const late = await ci({ CW_WATCHDOG_MODE: 'hang-first', CW_WATCHDOG_FIRST: 'shell-start-second', CW_CI_ONLY: 'shell-start-second,input-players', CW_CI_LIMIT_S: '60', CW_CI_DEADLINE_S: '4' });
check(late.code === 1 && /^FAIL shell-start-second \[GL\]: the share ran out of its time/m.test(late.out) && /never reached: input-players \[GL\]/.test(late.out),
  'out of the share\'s time: the gate in flight fails by name and the next is named as never reached', late.out);
for (const p of leftovers()) { try { process.kill(+p, 'SIGKILL'); } catch {} }

// the deadline counts from the job's start (CW_CI_JOB_T0): a job whose setup took 10 of its 12 s has 2 s for its gates,
// so the first gate (hanging) is stopped at that, not at 12 s from the share's start
const setupT0 = Math.floor(Date.now() / 1000) - 10;
const slow = await ci({ CW_WATCHDOG_MODE: 'hang-first', CW_WATCHDOG_FIRST: 'shell-start-second', CW_CI_ONLY: 'shell-start-second,input-players', CW_CI_LIMIT_S: '60',
  CW_CI_DEADLINE_S: '12', CW_CI_JOB_T0: String(setupT0) });
const slowS = +(/^HANG shell-start-second \[GL\]: the share ran out of time \(CW_CI_DEADLINE_S\) after (\d+) s/m.exec(slow.out)?.[1] ?? NaN);
check(slow.code === 1 && slowS <= 4 && /never reached: input-players \[GL\]/.test(slow.out),
  `a slow setup: the deadline counts from the job's start (CW_CI_JOB_T0), the hung gate stopped after ${slowS} s (at most 4, not 12)`, slow.out);
for (const p of leftovers()) { try { process.kill(+p, 'SIGKILL'); } catch {} }

console.log(fail ? `FAIL ci-watchdog (${fail})` : 'ok   ci-watchdog');
process.exit(fail ? 1 : 0);
