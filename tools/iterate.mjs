// One JSON request per line. Keep engine state alive across C edits and build failures.
// node tools/iterate.mjs build/native samples/hot_demo_hot.so
import { createInterface } from 'node:readline';
import { resolve, join, basename } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch } from './lib/channel.mjs';
import { enterGpuSandbox } from './lib/gpu-sandbox.mjs';

const [dir, file, mode] = process.argv.slice(2);
if (!file || (mode && mode !== '--render')) throw Error('Expected BUILD MODULE_RELATIVE_TO_BUILD [--render]');
if (mode) await enterGpuSandbox();
const build = resolve(dir), module = resolve(build, file), host = join(build, 'cwhot');
const edit = module.replace(/_hot\.so$/, '_edit.so');
if (edit === module) throw Error('Expected an app_hot.so module');
const report = join(build, 'iteration');
mkdirSync(report, { recursive: true });
const env = { CW_HOT_MANUAL: '1', CW_START_PAUSED: '1', CW_FRAMES: '2147483647', CW_WORKERS: '0' };
if (!mode) Object.assign(env, { CW_SIMULATE: '1', SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' });
const binary = module.slice(0, -'_hot.so'.length);
for (const [key, suffix] of [['CW_ASSETS','.assets'], ['CW_PAK','.cwpak']])
  if (!process.env[key] && existsSync(binary + suffix)) env[key] = binary + suffix;
const send = value => console.log(JSON.stringify(value));
let app, digest, programs, sequence = 0;
async function close() {
  if (!app) return;
  app.child.kill('SIGTERM');
  await app.close();
  app = undefined;
}

async function request({ rebuild, restart, commands = [], steps = 0, fields = [], expect = {} }) {
  if (rebuild !== undefined && typeof rebuild !== 'boolean' && rebuild !== 'programs')
    throw Error('rebuild must be boolean or "programs"');
  if (!Array.isArray(commands) || !Array.isArray(fields) || !Number.isSafeInteger(steps) || steps < 0)
    throw Error('Expected commands and fields arrays, and nonnegative steps');
  const result = { ok: true };
  const codeOnly = app && !restart && rebuild === true;
  const path = codeOnly ? edit : module;
  const target = basename(path, '.so');
  if (rebuild) {
    const t = performance.now();
    const proc = spawnSync('cmake', ['--build', build, '--target', target], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', GCC_COLORS: '' }, maxBuffer: 32*1024*1024
    });
    result.buildMs = performance.now()-t;
    if (proc.status !== 0) {
      const log = join(report, 'build-' + process.pid + '-' + (++sequence) + '.log');
      const output = [proc.stdout, proc.stderr, proc.error?.message].filter(Boolean).join('\n');
      writeFileSync(log, output);
      const diagnostics = [...output.matchAll(/^(.+?):(\d+):(\d+): (fatal error|error|warning|note): (.+)$/gm)]
        .slice(0, 12).map(([,file,line,column,severity,message]) => ({ file, line:+line, column:+column, severity, message }));
      return { ...result, ok: false, phase: 'compile', log, diagnostics, error: diagnostics.length ? undefined : output.slice(-600) };
    }
  }
  if (restart) await close();
  if (!app || rebuild) {
    const next = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (!app) {
      if (!mode && !readFileSync(host).includes('CW_SIMULATE')) throw Error('Rebuild cwhot with simulation support');
      app = await launch(host, [module], env);
    } else if (next !== digest) {
      result.reload = await app.call(codeOnly ? 'hot_code ' + JSON.stringify(edit) : 'hot_reload');
      if (result.reload.error) return { ...result, ok: false, phase: 'reload' };
    }
    digest = next;
    if (!codeOnly) programs = next;
  }
  if (commands.length) {
    result.replies = [];
    for (const command of commands) {
      const reply = await app.call(command);
      result.replies.push(reply);
      if (reply.error) return { ...result, ok: false, phase: 'command', command };
    }
  }
  if (steps) {
    const step = await app.call('step ' + steps);
    if (step.error) throw Error(step.error);
  }
  const keys = [...new Set([...fields, ...Object.keys(expect)])];
  if (keys.length) {
    result.state = await app.call('fields ' + keys.join(' '));
    result.failed = keys.filter(k => !Object.hasOwn(result.state, k) ||
      (Object.hasOwn(expect, k) && result.state[k] !== expect[k]));
    result.ok = !result.failed.length;
    if (!result.ok) result.expected = expect;
  }
  return result;
}

try {
  for await (const line of createInterface({ input: process.stdin })) {
    const start = performance.now();
    let reply;
    try { reply = await request(JSON.parse(line)); }
    catch (err) { reply = { ok: false, error: err.message }; }
    send({ ...reply, digest, programs, elapsedMs: performance.now() - start });
  }
} finally { await close(); }
