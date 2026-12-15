// A real source edit, incremental C compile, link, load and behavior probe.
// Reuses the native build's program table. No changes to tracked sources.
import { launch } from './agent/channel.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { cpus } from 'node:os';

const count = Number(process.argv[2] ?? 30);
assert(Number.isSafeInteger(count) && count >= 2);
const build = resolve('build/native'), out = resolve('out/iteration');
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(out, 'run-'));
const module = join(tmp, 'spin.so'), source = join(tmp, 'spin.c');
const original = readFileSync('samples/hot_demo/main.c', 'utf8');
const template = JSON.parse(readFileSync(join(build, 'compile_commands.json')))
  .find(e => e.command.includes('/hot_demo_hot.dir/') && e.file.endsWith('/hot_demo/main.c'));
const flags = template.command.split(' -o ')[0].split(/\s+/);
const cc = flags.shift();
const host = join(build, 'cwhot');
const base = join(build, 'samples/hot_demo_hot.so');
const env = { CW_START_PAUSED: '1', CW_WORKERS: '0', CW_SIMULATE: '1', CW_FRAMES: '10000000',
  SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' };
const probe = 'fields spin.ticks spin.speed spin.angle';
const now = () => performance.now();
function residentKiB(pid) {
  if (process.platform !== 'linux') return null;
  return +readFileSync('/proc/'+pid+'/status','utf8').match(/VmRSS:\s+(\d+)/)[1];
}
const launchMs = [], samples = [];
const quantile = (a, q) => [...a].sort((a,b) => a-b)[Math.ceil(q * a.length)-1];
let app;
async function close() {
  if (app) {
    app.child.kill('SIGTERM');
    await app.close();
    app = undefined;
  }
}
function buildModule(code) {
  writeFileSync(source, code);
  return spawnSync(cc, [...flags, '-shared', source, '-o', module], { encoding: 'utf8' });
}
try {
  for (let i = 0; i < 5; i++) {
    await close();
    const t = now();
    app = await launch(host, [base], env);
    await app.call('step 1');
    const state = await app.call(probe);
    assert.equal(state['spin.speed'], Math.fround(0.01));
    launchMs.push(now() - t);
  }
  const startKiB = residentKiB(app.child.pid);
  let prev = await app.call(probe);
  const start = await app.call('hot_status');
  let generation = start.generation;
  for (let i = 0; i < count; ++i) {
    if (i === 1) {
      // Compile and ABI failures must leave both the old code and its state intact.
      assert.notEqual(buildModule('#error intentional').status, 0);
      const bad = buildModule(original + '\nunsigned cw_hot_schema(void) { return 99; }\n');
      assert.equal(bad.status, 0, bad.stderr);
      const refused = await app.call('hot_code ' + module);
      assert.match(JSON.stringify(refused), /requires restart/);
      assert.equal((await app.call('hot_status')).generation, generation);
      assert.deepEqual(await app.call(probe), prev);
    }
    const speed = i % 2 ? 0.03 : 0.02;
    const code = original.replace('#define SPIN_SPEED 0.01f', '#define SPIN_SPEED ' + speed + 'f');
    const t0 = now();
    const compile = buildModule(code);
    const ready = now();
    assert.equal(compile.status, 0, compile.stderr);
    const reload = await app.call('hot_code ' + module);
    assert.equal(reload.generation, ++generation, JSON.stringify(reload));
    await app.call('step 1');
    const s = await app.call(probe);
    const end = now();
    assert.equal(s['spin.ticks'], prev['spin.ticks'] + 1);
    assert.equal(s['spin.speed'], Math.fround(speed));
    assert.equal(s['spin.angle'], Math.fround(prev['spin.angle'] + Math.fround(speed)));
    samples.push({ residentKiB: residentKiB(app.child.pid), compileMs: ready-t0, loadMs: reload.load_ms, verifyMs: end-ready, elapsedMs: end-t0 });
    prev = s;
  }
  assert(!readdirSync(tmp).some(f => f.includes('.gen')));
  const summary = { cpu: cpus()[0].model, compiler: execFileSync(cc, ['--version'], { encoding: 'utf8' }).split('\n')[0],
    count, startKiB, endKiB: samples.at(-1).residentKiB, launchMs, p50: quantile(samples.map(x => x.elapsedMs), .5), p95: quantile(samples.map(x => x.elapsedMs), .95) };
  writeFileSync(join(out, 'report.json'), JSON.stringify({ ...summary, samples }, null, 2) + '\n');
  console.log(summary);
  if (startKiB) assert(summary.endKiB - startKiB < 16384 + count * 128, 'excess resident growth');
  assert(summary.p95 < 1000, 'edit-to-verified-tick p95 exceeded one second');
} finally {
  await close();
  rmSync(tmp, { recursive: true, force: true });
}
