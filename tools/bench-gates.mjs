// Profile existing declarative gates using the same executable and controls on every run.
// node tools/bench-gates.mjs --project ../cartwheel-boardgames --out out/gate/baseline lampline-newcomer
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, statSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cpus, hostname, release } from 'node:os';

const { values: opts, positionals } = parseArgs({ allowPositionals: true, options: {
  build: { type: 'string' }, project: { type: 'string', default: '.' }, out: { type: 'string', default: 'out/gate/bench' },
  gpu: { type: 'string', default: 'gl' }, repeat: { type: 'string', default: '1' },
  trace: { type: 'boolean' }, control: { type: 'boolean' }, simulate: { type: 'boolean' }, inventory: { type: 'boolean' }
} });
const root = resolve(opts.project), out = resolve(opts.out), tests = join(root, 'tests');
const tools = dirname(fileURLToPath(import.meta.url));
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const gates = readdirSync(tests).filter(f => /(^|-)gates\.json$/.test(f)).flatMap(f =>
  read(join(tests, f)).map(g => ({ ...g, file: f })));
if (opts.inventory) {
  console.log(JSON.stringify(gates.map(({ name, app, frames, file, script, fields }) =>
    ({ name, app, frames, file, script, fields })), null, 2));
  process.exit(0);
}
if (!positionals.length || !Number.isSafeInteger(+opts.repeat) || +opts.repeat < 1)
  throw Error('Supply gate names and a positive --repeat count');
mkdirSync(out, { recursive: true });
rmSync(join(out, 'report.json'), { force: true });
const report = { complete: false, date: new Date().toISOString(), host: hostname(), cpu: cpus()[0].model,
  os: release(), node: process.version, options: opts, rows: [] };
for (const name of positionals) {
  const matches = gates.filter(g => g.name === name);
  if (matches.length !== 1 || !matches[0].frames || !matches[0].app || !matches[0].fields?.length || matches[0].script || !/^[\w.-]+$/.test(name))
    throw Error('Expected one declarative gate for ' + name);
  const g = matches[0], game = g.file.split('-')[0], build = opts.build ? resolve(opts.build) : join(root, 'build/native');
  const exe = ['project/games/' + game, 'games/' + game, 'games', 'samples', 'tests/unit', 'editor'].map(d => join(build, d, g.app))
    .find(p => existsSync(p) && statSync(p).isFile()) ?? read(join(build, 'apps', g.app + '.json')).binary;
  const file = join(tests, g.file);
  const signature = { binary: sha(exe), gateFile: sha(file) };
  for (let i = 0; i < +opts.repeat; ++i) {
    const prefix = join(out, name + '-' + i);
    const runs = [];
    for (const control of opts.control ? [false, true] : [false]) {
      if (control && !(g.controlEnv || g.controlInput || g.controlFrames || g.controlStartCmds)) throw Error('Missing control for ' + name);
      const base = prefix + (control ? '-control' : '');
      const input = control && g.controlInput || g.input;
      const env = { ...g.env, ...(control ? g.controlEnv : {}) };
      if (opts.trace) {
        env.CW_STATE_TRACE = base + '.jsonl';
        env.CW_TRACE_FIELDS = g.fields.join(' ');
      }
      const frames = control && g.controlFrames || g.frames;
      const args = [join(tools, 'run-cart.mjs'), '--host', 'native', '--app', g.app, '--exe', exe,
        '--frames', String(frames), '--env', JSON.stringify(env), '--state', base + '.json',
        '--end-cmds', 'perf 2048', '--end-out', base + '.perf', '--log', base + '.log'];
      const commands = control && g.controlStartCmds || g.startCmds;
      if (commands) args.push('--start-cmds', commands.join(';'));
      if (g.frameHz) args.push('--frame-hz', String(g.frameHz));
      if (opts.simulate) args.push('--simulate');
      else args.push('--gpu', opts.gpu, '--shot', base + '.png');
      if (input) args.push('--input', join(tests, input));
      for (const suffix of ['.json', '.perf', '.jsonl', '.usage', '.png']) rmSync(base + suffix, { force: true });
      const row = { name, app: g.app, exe, root, frameHz: g.frameHz, i, control, frames, env, input, commands, ...signature, inputHash: input && sha(join(tests, input)) };
      const start = performance.now();
      const time = process.platform === 'linux' && existsSync('/usr/bin/time');
      const proc = spawnSync(time ? '/usr/bin/time' : process.execPath,
        time ? ['-f', '%M %U %S', '-o', base + '.usage', process.execPath, ...args] : args,
        { encoding: 'utf8', env: { ...process.env, CW_PROJECT_ROOT: root, CW_RUN_TIMEOUT_MS: '900000' } });
      row.elapsedMs = performance.now() - start;
      if (proc.status !== 0) throw Error(proc.error?.message || proc.stderr || proc.stdout || String(proc.signal));
      if (time) [row.peakKiB, row.userSeconds, row.systemSeconds] = readFileSync(base + '.usage','utf8').trim().split(/\s+/).map(Number);
      const state = read(base + '.json');
      if (opts.simulate && state['cw.simulation'] !== 1) throw Error('Simulation flag missing');
      if (state['cw.frame'] !== frames) throw Error(name + ': wrong frame count');
      row.perf = read(base + '.perf');
      if (!row.perf.frames) throw Error('Missing frame timings');
      row.state = Object.fromEntries([...new Set([...g.fields, ...Object.keys(g.expect || {})])].map(k => {
        if (!(k in state)) throw Error(name + ': missing ' + k);
        return [k, state[k]];
      }));
      row.ticks = state['cw.tick'];
      row.inputDigest = state['input.hash'];
      row.ticksPerSecond = 1000 * row.ticks / row.elapsedMs;
      if (!opts.simulate) row.image = sha(base + '.png');
      if (!control) for (const [k,v] of Object.entries(g.expect || {})) {
        if (!isDeepStrictEqual(state[k], v)) throw Error(name + ': ' + k + ' expected ' + v + ', got ' + state[k]);
      }
      if (control && isDeepStrictEqual(runs[0].state, row.state)) throw Error(name + ': control did not change observed fields');
      if (!control && i && !isDeepStrictEqual(report.rows.find(r => r.name === name).state, row.state))
        throw Error(name + ': identical inputs diverged');
      runs.push(row);
      report.rows.push(row);
      writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
      console.log(JSON.stringify(row));
    }
  }
}
report.complete = true;
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
