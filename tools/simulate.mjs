// Run a seed range in isolated native processes. One JSON result per seed, in seed order.
// node tools/simulate.mjs build/native/samples/hex_board --frames 600 --count 100 --seed-key HEX_BOARD_SEED --jobs 4 --fields cw.tick,input.hash
import { validateInput, nativeInput } from './lib/input-script.mjs';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { availableParallelism, tmpdir, cpus } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';

const { positionals, values: v } = parseArgs({ allowPositionals: true, options: {
  ...Object.fromEntries(['frames','count','jobs','seed','seed-key','fields','expect','env','input','out','timeout','against']
    .map(k => [k, { type: 'string' }])), repeat: { type: 'boolean' }
} });
const exe = positionals.length === 1 && resolve(positionals[0]);
if (!exe || !v.frames || !v.fields) throw Error('simulate.mjs EXE --frames N --fields a,b [--count N --jobs N --seed N --seed-key NAME --repeat --out FILE]');
function integer(x, max = 2147483647) {
  if (!Number.isSafeInteger(+x) || +x <= 0 || +x > max) throw Error('Expected positive integer <= ' + max + ', got ' + x);
  return +x;
}
const count = integer(v.count ?? 1), frames = integer(v.frames), seed = integer(v.seed ?? 1);
integer(seed + count - 1);
const jobs = Math.min(count, integer(v.jobs ?? Math.min(4, availableParallelism()), availableParallelism()));
const timeout = integer(v.timeout ?? 120000);
const key = v['seed-key'] ?? 'CW_SEED', expect = JSON.parse(v.expect ?? '{}'), env = JSON.parse(v.env ?? '{}');
if (count > 1 && !v['seed-key']) throw Error('Supply the seed variable that the game reads with --seed-key');
if (!/^[A-Z_][A-Z_0-9]*$/.test(key)) throw Error('Invalid seed variable');
const fields = [...new Set([...v.fields.split(','), ...Object.keys(expect)])].sort();
const hash = data => createHash('sha256').update(data).digest('hex');
const binary = readFileSync(exe);
if (!binary.includes('CW_SIMULATE')) throw Error('Rebuild the executable with simulation support');
const input = v.input && resolve(v.input);
const reference = v.against && JSON.parse(readFileSync(v.against));
const report = { exe, binary: hash(binary), cpu: cpus()[0].model, jobs, frames, count, seed, key, env, fields,
  input, inputHash: input && hash(readFileSync(input)), expect, repeat: !!v.repeat, rows: [] };
if (reference) for (const k of ['frames','count','seed','key','env','fields','inputHash','expect'])
  if (!isDeepStrictEqual(reference[k], report[k])) throw Error('Reference settings differ: ' + k);
const events = input && nativeInput(validateInput(JSON.parse(readFileSync(input))));
const dir = mkdtempSync(join(tmpdir(), 'cw-simulation-'));
const running = new Set();
let cancelled = false;
function stop() {
  cancelled = true;
  for (const child of running) child.kill('SIGKILL');
}
for (const sig of ['SIGINT','SIGTERM']) process.once(sig, stop);

async function run(n, trial) {
  const path = join(dir, n + '-' + trial + '.json');
  const config = { ...process.env, ...env, [key]: String(n), CW_SIMULATE: '1', CW_FRAMES: String(frames),
    CW_WORKERS: '0', CW_WARMUP_SPREAD: '0', CW_DEBUG_DUMP: path, SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' };
  for (const k of ['CW_SCREENSHOT','CW_FRAME_DUMP','CW_INPUT','CW_REMOTE','CW_PLAYER_TIMING','CW_STATE_TRACE','CW_START_PAUSED','CW_START_CMDS','CW_DEBUG_CMDS']) delete config[k];
  if (input) config.CW_INPUT = join(dir, 'input.txt');
  const start = performance.now();
  const child = spawn(exe, [], { env: config, stdio: ['ignore','ignore','pipe'], timeout, killSignal: 'SIGKILL' });
  running.add(child);
  let log = '', errors = false;
  child.stderr.on('data', b => { log = (log + b).slice(-4096); errors ||= log.includes('[error]'); });
  try {
    await new Promise((ok, fail) => {
      child.once('error', fail);
      child.once('close', (code, signal) => code === 0 && !errors ? ok() : fail(Error('exit ' + (signal || code) + ' ' + log)));
    });
    const s = JSON.parse(readFileSync(path));
    if (s['cw.simulation'] !== 1 || s['cw.frame'] !== frames || !(s['cw.tick'] > 0) || 'cw.gpu.api' in s)
      throw Error('Missing simulation marker, wrong clock or active GPU');
    const state = Object.fromEntries(fields.map(k => {
      if (!Object.hasOwn(s, k)) throw Error('Missing gameplay field ' + k);
      if (Object.hasOwn(expect, k) && !isDeepStrictEqual(expect[k], s[k])) throw Error(k + ' expected ' + expect[k] + ', got ' + s[k]);
      return [k, s[k]];
    }));
    const digest = hash(JSON.stringify([s['cw.tick'], s['input.hash'], state]));
    return { seed: n, ticks: s['cw.tick'], inputDigest: s['input.hash'], state, digest, ms: performance.now() - start };
  } finally {
    running.delete(child);
    rmSync(path, { force: true });
  }
}
let next = 0;
async function worker() {
  while (!cancelled && next < count) {
    const i = next++, n = seed + i;
    try {
      const row = await run(n, 0);
      report.rows[i] = row;
      if (v.repeat) {
        const again = await run(n, 1);
        row.repeatMs = again.ms;
        if (row.digest !== again.digest) throw Error('Replay diverged ' + JSON.stringify(again));
      }
      if (reference && reference.rows[i]?.digest !== row.digest) throw Error('Reference diverged ' + JSON.stringify(reference.rows[i]));
    } catch (e) { report.rows[i] = { ...report.rows[i], seed: n, error: e.message }; }
  }
}
const start = performance.now();
try {
  if (input) writeFileSync(join(dir, 'input.txt'), events);
  await Promise.all(Array.from({ length: jobs }, worker));
}
finally { rmSync(dir, { recursive: true, force: true }); }
report.ms = performance.now() - start;
report.cancelled = cancelled;
const failures = report.rows.filter(r => r.error);
report.passed = report.rows.filter(r => r && !r.error).length;
report.verifiedTicksPerSecond = report.rows.reduce((n, r) => n + (r.error ? 0 : r.ticks), 0) * 1000 / report.ms;
if (v.out) {
  mkdirSync(dirname(resolve(v.out)), { recursive: true });
  writeFileSync(v.out, JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify({ ...report, rows: v.out ? undefined : report.rows, firstFailure: failures[0] }));
if (cancelled || report.passed !== count) process.exitCode = 1;
