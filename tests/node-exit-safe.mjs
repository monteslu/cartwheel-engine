// No test process can deadlock in process.exit (tools/lib/node-exit.mjs): a Node process started with the environment
// tests/ci.mjs and tests/gate.mjs give their children runs no concurrent Sparkplug compile job once its own code runs.
// gdb counts the jobs (breakpoints on ConcurrentBaselineCompiler::JobDispatcher::Run) in runs of a child started as
// the gates start theirs (spawn with exitSafe()'s environment). Node's own start, before the preload runs, makes a few
// (1 to 3 seen; STARTUP allows 4 a start):
//   - an empty script: Node's start alone (reported);
//   - a script that makes 20000 functions hot and ends with process.exit, as a gate does: at most STARTUP jobs;
//   - a grandchild of it started through process.execPath (the preload reaches it through NODE_OPTIONS): at most
//     STARTUP for each of the two starts;
//   - CONTROL in the same run: the hot script without the preload (Node as it is) must run more than two starts'
//     worth (10 to 172 seen), or the count cannot see what the fix removes.
//   CONTROL: CW_TEST_EXIT_SAFE=0 (no fix anywhere) must fail.
// Needs gdb (CI installs it).
//   node tests/node-exit-safe.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exitSafe } from '../tools/lib/node-exit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'node-exit-safe');
mkdirSync(OUT, { recursive: true });
const control = process.env.CW_TEST_EXIT_SAFE === '0';

// ---- the hot script (this file run with CW_EXIT_SAFE_HOT=1) ----
if (process.env.CW_EXIT_SAFE_HOT) {
  if (process.env.CW_EXIT_SAFE_HOT === 'grandchild') {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { stdio: 'inherit', env: { ...process.env, CW_EXIT_SAFE_HOT: '1' } });
    process.exit(r.status ?? 1);
  }
  const fns = [];
  for (let i = 0; i < 20000; i++) fns.push(new Function('a', `let s = ${i}; for (let k = 0; k < a; k++) s = (s * 31 + k) | ${i & 7}; return [s];`));
  let acc = 0;
  for (const f of fns) for (let j = 0; j < 12; j++) acc += f(8)[0];
  process.exit(acc === 0.5 ? 1 : 0);
}

const gdb = spawnSync('gdb', ['--version'], { encoding: 'utf8' });
if (gdb.error) { console.log('FAIL node-exit-safe: no gdb (it counts the compile jobs)'); process.exit(1); }
const gdbScript = join(OUT, 'count.gdb');
writeFileSync(gdbScript, ['set pagination off', 'set debuginfod enabled off', 'handle SIGUSR1 SIGUSR2 SIGPIPE nostop noprint',
  'set follow-fork-mode parent', 'set detach-on-fork off', 'set schedule-multiple on',
  'break v8::internal::baseline::ConcurrentBaselineCompiler::JobDispatcher::Run', 'commands 1', 'silent', 'printf "CW-JOB\\n"', 'continue', 'end', 'run', ''].join('\n'));
const env = exitSafe({ ...process.env });
// Node as it is: NODE_OPTIONS without the preload
const plainOptions = (process.env.NODE_OPTIONS || '').split(' ').filter((o) => !o.includes('node-exit-safe')).join(' ');
/** concurrent Sparkplug jobs gdb saw in a Node run of `args` (and of any Node process it started) */
function jobs(label, args, extra = {}, plain = false) {
  const r = spawnSync('gdb', ['-batch', '-nx', '-x', gdbScript, '--args', process.execPath, ...args], { encoding: 'utf8', timeout: 180000,
    env: { ...env, ...extra, ...(plain ? { NODE_OPTIONS: plainOptions } : {}) } });
  const out = (r.stdout || '') + (r.stderr || '');
  if (r.error || !/exited (normally|with code)/.test(out)) {
    console.log(`FAIL node-exit-safe: ${label}: gdb did not see the run end (${r.error?.code || 'no exit line'}): ${out.trim().split('\n').slice(-3).join(' | ')}`);
    process.exit(1);
  }
  if (!/Breakpoint 1 at/.test(out)) { console.log(`FAIL node-exit-safe: ${label}: gdb found no ConcurrentBaselineCompiler::JobDispatcher::Run in this Node`); process.exit(1); }
  return out.split('\n').filter((l) => l.trim() === 'CW-JOB').length;
}
const empty = join(OUT, 'empty.mjs');
writeFileSync(empty, '');
const self = fileURLToPath(import.meta.url);
const base = jobs('empty script', [empty]);
const hot = jobs('hot script', [self], { CW_EXIT_SAFE_HOT: '1' });
const grand = jobs('hot grandchild', [self], { CW_EXIT_SAFE_HOT: 'grandchild' });
const plain = jobs('hot script, Node as it is', [self], { CW_EXIT_SAFE_HOT: '1' }, true);
console.log(`${control ? 'CONTROL (CW_TEST_EXIT_SAFE=0, no fix): ' : ''}concurrent Sparkplug jobs: Node's start ${base}, hot script ${hot}, hot grandchild through process.execPath ${grand} (its parent's start included); hot script without the preload ${plain}`);
let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const STARTUP = 4;
if (plain <= 2 * STARTUP) bad(`control: the hot script without the preload ran ${plain} job(s), not more than ${2 * STARTUP}: the count cannot see concurrent Sparkplug`);
if (hot > STARTUP) bad(`the hot script ran ${hot} concurrent Sparkplug job(s), more than Node's start makes (${STARTUP}): concurrent Sparkplug is on in the gates' children`);
if (grand > 2 * STARTUP) bad(`the grandchild started through process.execPath ran ${grand} job(s) with its parent, more than two starts make (${2 * STARTUP})`);
console.log(fail ? `FAIL node-exit-safe (${fail})` : 'ok   node-exit-safe');
process.exit(fail ? 1 : 0);
