// One gate's process under a time limit (tests/ci.mjs). At the limit, before anything is killed, what every process
// under it is doing goes to the log: each process (state, command line; a zombie is named as one), each thread's
// kernel wait channel, a native backtrace of every thread through gdb (when gdb can attach), and for each Node
// process its JavaScript stack and live libuv handles (a Node diagnostic report: the children it still waits for,
// the pipes and timers that keep it alive). Then the whole tree is killed and the run ends as a named failure, in
// minutes, where a hang used to run into the CI job's limit and leave no log at all.
//
//   const r = await runWatched('node', [gate.mjs, name, ...], { name, limitS, env });
//   r: { code, timedOut, seconds, dump }   (code is 1 when it timed out)
//
// Node processes write their report on SIGUSR2 when NODE_OPTIONS holds watchdogNodeOptions(dir) (runWatched adds
// it to the environment it starts the gate with). gdb attaching to a process that is not its child needs
// /proc/sys/kernel/yama/ptrace_scope 0 (CI sets it) or root; without it the dump says so and keeps the rest.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, existsSync, createWriteStream } from 'node:fs';
import { dirname } from 'node:path';
import { join } from 'node:path';

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

/** {pid, ppid, state, comm} of one process (or task) from its stat line, or null when it is gone */
function stat(path) {
  const s = read(path);
  if (!s) return null;
  const close = s.lastIndexOf(')');
  const f = s.slice(close + 2).split(' ');
  return { comm: s.slice(s.indexOf('(') + 1, close), state: f[0], ppid: +f[1], startTicks: +f[19] };
}

/** every process under `root`, root first, each with its depth: [{pid, ppid, depth, comm, state, cmd}] */
export function procTree(root) {
  const kids = new Map(), info = new Map();
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue;
    const st = stat(`/proc/${p}/stat`);
    if (!st) continue;
    info.set(+p, st);
    if (!kids.has(st.ppid)) kids.set(st.ppid, []);
    kids.get(st.ppid).push(+p);
  }
  const out = [];
  const walk = (pid, depth) => {
    const st = info.get(pid);
    if (!st) return;
    const cmd = (read(`/proc/${pid}/cmdline`) || '').split('\0').filter(Boolean).join(' ');
    out.push({ pid, ppid: st.ppid, depth, comm: st.comm, state: st.state, cmd });
    for (const c of kids.get(pid) || []) walk(c, depth + 1);
  };
  walk(root, 0);
  return out;
}

const isNode = (p) => /(^|\/)node$/.test(p.cmd.split(' ')[0] || '') || p.comm === 'node' || p.comm === 'MainThread';
const STATES = { R: 'running', S: 'sleeping', D: 'uninterruptible wait', Z: 'ZOMBIE (exited, never reaped by its parent)', T: 'stopped', t: 'traced', I: 'idle' };

/** the NODE_OPTIONS that make every Node process under a gate write a diagnostic report into `dir` on SIGUSR2 */
export const watchdogNodeOptions = (dir) => `--report-on-signal --report-signal=SIGUSR2 --report-directory=${dir} --report-exclude-env --report-exclude-network`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** a Node process's report (SIGUSR2), summed up: its JavaScript stack and the libuv handles still active */
async function nodeReport(pid, dir) {
  if (!dir || !existsSync(dir)) return '    (no report directory)';
  const mine = () => readdirSync(dir).filter((f) => f.includes(`.${pid}.`) && f.endsWith('.json'));
  const before = new Set(mine());
  try { process.kill(pid, 'SIGUSR2'); } catch { return '    (gone before its report)'; }
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    const f = mine().find((x) => !before.has(x));
    if (!f) continue;
    await sleep(200); // written in one go, but give it the moment
    let r;
    try { r = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    const lines = [`    node report ${join(dir, f)}`];
    const js = (r.javascriptStack && r.javascriptStack.stack) || [];
    lines.push(`    JS stack (${(r.javascriptStack && r.javascriptStack.message) || ''}):`, ...js.slice(0, 12).map((l) => '      ' + String(l).trim()));
    const handles = (r.libuv || []).filter((h) => h.is_active);
    lines.push(`    active libuv handles (${handles.length}):`);
    for (const h of handles.slice(0, 30)) {
      const extra = ['pid', 'fd', 'signum', 'firesInMsFromNow', 'localEndpoint', 'remoteEndpoint', 'filename', 'writeQueueSize', 'readable', 'writable']
        .filter((k) => h[k] !== undefined).map((k) => `${k}=${typeof h[k] === 'object' ? JSON.stringify(h[k]) : h[k]}`).join(' ');
      lines.push(`      ${h.type}${h.is_referenced ? '' : ' (unref)'} ${extra}`);
    }
    return lines.join('\n');
  }
  return '    (no report within 5 s: the process may be stuck outside its event loop)';
}

/** every thread's native backtrace through gdb (attaching stops the process for the moment it reads) */
function gdbStacks(pid) {
  const has = spawnSync('gdb', ['--version'], { encoding: 'utf8' });
  if (has.error) return '    (no gdb on this machine: no native backtrace)';
  const r = spawnSync('gdb', ['-p', String(pid), '-batch', '-nx', '-ex', 'set pagination off', '-ex', 'set print frame-arguments none',
    '-ex', 'thread apply all bt 40'], { encoding: 'utf8', timeout: 90000, maxBuffer: 1 << 26 });
  const text = ((r.stdout || '') + (r.stderr || '')).split('\n')
    .filter((l) => l.trim() && !/^\[New LWP|^\[Thread debugging|^Using host libthread_db|^warning: (Could not load|Unable to find libthread|Target and debugger)|^Download failed|^\[Inferior .* detached\]/.test(l));
  if (r.error) text.push(`(gdb: ${r.error.code || r.error.message})`);
  if (/ptrace: Operation not permitted|Could not attach to process/.test(text.join('\n')))
    return '    (gdb may not attach: /proc/sys/kernel/yama/ptrace_scope is not 0 and this is not root)';
  return text.map((l) => '    ' + l).join('\n');
}

/**
 * What every process under `root` is doing: the tree, each thread's wait channel and kernel state, gdb backtraces
 * of every thread and, for Node processes, their report. `quick` leaves out gdb and the reports (a cancel gives
 * seconds, not minutes).
 */
export async function dumpTree(root, { reportDir = null, quick = false } = {}) {
  const tree = procTree(root);
  const out = [`process tree under ${root} (${tree.length} process(es)):`];
  for (const p of tree)
    out.push(`${'  '.repeat(p.depth)}${p.pid} [${p.comm}] ${STATES[p.state] || p.state}: ${p.cmd.slice(0, 300) || '(no command line)'}`);
  for (const p of tree) {
    out.push(`--- ${p.pid} [${p.comm}] ${STATES[p.state] || p.state}`);
    if (p.state === 'Z') continue; // nothing left of it but its exit status
    let tasks = [];
    try { tasks = readdirSync(`/proc/${p.pid}/task`); } catch { out.push('    (gone)'); continue; }
    for (const t of tasks) {
      const st = stat(`/proc/${p.pid}/task/${t}/stat`);
      if (!st) continue;
      const wchan = (read(`/proc/${p.pid}/task/${t}/wchan`) || '').trim() || '-';
      const kstack = read(`/proc/${p.pid}/task/${t}/stack`); // root only
      out.push(`    thread ${t} [${st.comm}] ${st.state} wchan=${wchan}${kstack ? ' kernel: ' + kstack.trim().split('\n').map((l) => l.replace(/^\[<0>\] /, '')).slice(0, 6).join(' < ') : ''}`);
    }
    if (quick) continue;
    if (isNode(p)) out.push(await nodeReport(p.pid, reportDir));
    out.push(gdbStacks(p.pid));
  }
  return out.join('\n');
}

/** SIGKILL every process under `root` and root itself, deepest first */
export function killTreeOf(root) {
  const tree = procTree(root).reverse();
  for (const p of tree) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } }
  return tree.length;
}

/**
 * Run `cmd args` (stdio inherited) bounded by `limitS` seconds and, when given, an absolute `deadline` (ms since the
 * epoch; limitS 0: none). At either, dump the tree (dumpTree) to `log`, kill it, and resolve with timedOut (or deadline) set.
 * `abort` (a function the caller may call, e.g. on a cancel signal) dumps quickly and kills.
 */
export function runWatched(cmd, args, { name, limitS, deadline = 0, env = process.env, log = console.log, reportDir = null, logFile = null } = {}) {
  if (reportDir) mkdirSync(reportDir, { recursive: true });
  const t0 = Date.now();
  const childEnv = reportDir ? { ...env, NODE_OPTIONS: [env.NODE_OPTIONS, watchdogNodeOptions(reportDir)].filter(Boolean).join(' ') } : env;
  // logFile: the run's output goes to the log as before and to this file too (tests/ci.mjs keeps a failed gate's)
  const child = spawn(cmd, args, { stdio: logFile ? ['inherit', 'pipe', 'pipe'] : 'inherit', env: childEnv });
  let tee = null;
  if (logFile) {
    mkdirSync(dirname(logFile), { recursive: true });
    tee = createWriteStream(logFile, { flags: 'a' });
    child.stdout.on('data', (d) => { process.stdout.write(d); tee.write(d); });
    child.stderr.on('data', (d) => { process.stderr.write(d); tee.write(d); });
  }
  let fired = null, closed = false;
  const done = new Promise((res) => child.on('close', (code, signal) => {
    closed = true;
    if (tee) tee.end(() => res({ code, signal }));
    else res({ code, signal });
  }));
  const fire = async (why, quick = false) => {
    if (fired || closed) return;
    fired = why;
    const secs = Math.round((Date.now() - t0) / 1000);
    log(`HANG ${name}: ${why} after ${secs} s; what its processes were doing:`);
    let dump = '';
    try { dump = await dumpTree(child.pid, { reportDir, quick }); } catch (e) { dump = `(the dump failed: ${e.message})`; }
    log(dump);
    const n = killTreeOf(child.pid);
    log(`HANG ${name}: killed ${n} process(es)`);
    return dump;
  };
  const limitMs = limitS ? limitS * 1000 : Infinity; // 0: no limit
  const wait = Math.max(0, deadline ? Math.min(limitMs, deadline - t0) : limitMs);
  const why = () => (deadline && deadline - t0 < limitMs ? 'the share ran out of time (CW_CI_DEADLINE_S)' : `no result within its limit of ${limitS} s`);
  let dumpP = null;
  const timer = Number.isFinite(wait) ? setTimeout(() => { dumpP = fire(why()); }, wait) : null;
  const result = (async () => {
    const { code } = await done;
    clearTimeout(timer);
    const dump = dumpP ? await dumpP : '';
    return { code: fired ? 1 : code ?? 1, timedOut: !!fired && !fired.startsWith('the share') && !fired.startsWith('cancel'),
      deadline: !!fired && fired.startsWith('the share'), why: fired, seconds: (Date.now() - t0) / 1000, dump };
  })();
  result.abort = (why = 'cancelled') => { clearTimeout(timer); return fire(why, true); };
  return result;
}
