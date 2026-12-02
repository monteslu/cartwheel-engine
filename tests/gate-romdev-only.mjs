// tests/gate.mjs on a gate whose "hosts" is romdev alone, run without --hosts (a games repository's gate file run
// whole): the gate has no native run, so its romdev run is the reference, judged on its own expectations and its
// control (run on romdev, the control's environment sent as the cart's env request). Before v0.93.1 the reference
// was the native run alone: undefined here, and the run died on it, taking every gate after it with it.
//
// A scratch project (out/gate/gate-romdev-only/proj, CW_PROJECT_ROOT) holds romdev-only gates and a stand-in for
// tools/run-cart.mjs (CW_TEST_RUN_CART) that draws a small picture and writes the state the gate's environment says:
//   (1) a run of four gates: ro-pass passes, ro-fail fails naming "romdev t.ok = 1, expected 2", ro-blind (a control
//       with nothing different) fails with CONTROL PASSED, ro-after (after them) still runs and passes; every run,
//       controls too, went to romdev, and ro-pass's control got its controlEnv
//   (2) a romdev-only gate whose app has no cart (ro-nocart: no build/cart-wgpu/carts/nocart.wasc, as in a tree with
//       only build/native current) has no host left: it fails naming the missing cart, nothing runs for it, and
//       ro-after, after it, still runs and passes (before v0.94.1 the run threw reading the reference's shot)
// CONTROLS, which must fail: (1)'s ro-pass with CW_TEST_GATE_NATIVE_REF=1 (the native run alone is the reference,
// as before); (2) with CW_TEST_GATE_NO_HOST_CHECK=1 (no check for a gate with no host, as before v0.94.1).
//
//   node tests/gate-romdev-only.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = join(ROOT, 'out', 'gate', 'gate-romdev-only');
const PROJ = join(BASE, 'proj');
rmSync(BASE, { recursive: true, force: true });
mkdirSync(join(PROJ, 'tests'), { recursive: true });
mkdirSync(join(PROJ, 'build', 'cart-wgpu', 'carts'), { recursive: true });
writeFileSync(join(PROJ, 'build', 'cart-wgpu', 'carts', 'ro.wasc'), ''); // romdev runs a dual cart: the gate looks for it
const REC = join(BASE, 'runs.txt');
const FAKE = join(BASE, 'fake-run-cart.mjs');

// the stand-in for run-cart: a 4-colour 8x8 picture, state t.ok = 0 when the cart's env says T_DROP, else 1
writeFileSync(FAKE, `import { appendFileSync, writeFileSync } from 'node:fs';
import { writePng } from ${JSON.stringify(join(ROOT, 'tools', 'lib', 'png.mjs'))};
const a = process.argv.slice(2), arg = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : undefined);
const env = arg('--env') ? JSON.parse(arg('--env')) : {};
const px = new Uint8Array(8 * 8 * 4);
for (let i = 0; i < 64; i++) px.set([(i % 4) * 60, 90, 200, 255], i * 4);
writePng(arg('--shot'), 8, 8, px);
writeFileSync(arg('--state'), JSON.stringify({ 't.ok': env.T_DROP ? 0 : 1, 't.frames': Number(arg('--frames')) }));
appendFileSync(process.env.CW_TEST_RO_REC, arg('--host') + ' ' + arg('--frames') + ' ' + JSON.stringify(env) + '\\n');
`);
const gateOf = (name, extra) => ({ name, app: 'ro', frames: 10, env: { T_SEED: '1' }, controlEnv: { T_DROP: '1' }, hosts: ['romdev'], fields: ['t.ok'], expect: { 't.ok': 1 }, textFloor: false, ...extra });
writeFileSync(join(PROJ, 'tests', 'ro-gates.json'), JSON.stringify([
  gateOf('ro-pass'),
  gateOf('ro-fail', { expect: { 't.ok': 2 } }),
  gateOf('ro-blind', { controlEnv: {} }),
  gateOf('ro-nocart', { app: 'nocart' }),
  gateOf('ro-after'),
], null, 1));

function gate(names, env = {}) {
  if (existsSync(REC)) rmSync(REC);
  const r = spawnSync(process.execPath, [join(ROOT, 'tests', 'gate.mjs'), ...names, '--gates-file', 'ro-gates.json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 300000,
    env: { ...process.env, CW_PROJECT_ROOT: PROJ, CW_TEST_RUN_CART: FAKE, CW_TEST_RO_REC: REC, CW_TEST_GPU: 'software', ...env },
  });
  const runs = existsSync(REC) ? readFileSync(REC, 'utf8').trim().split('\n').filter(Boolean) : [];
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), runs };
}

let fail = 0;
const ok = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fail++; };
const mustFail = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} control fails as it must: ${msg}`); if (!c) fail++; };

const r = gate([]);
const show = r.out.trim().split('\n').slice(-12).join(' | ');
ok(/^ok {3}ro-pass \(romdev\)$/m.test(r.out), `(1) ro-pass passes on its romdev run: ${show}`);
ok(/^FAIL ro-fail\n {2}romdev t\.ok = 1, expected 2$/m.test(r.out), '(1) ro-fail fails naming its expectation');
ok(/^FAIL ro-blind\n {2}CONTROL PASSED/m.test(r.out), '(1) ro-blind fails: its control cannot be told apart');
ok(/^ok {3}ro-after \(romdev\)$/m.test(r.out), '(1) ro-after, after them, still runs and passes');
ok(r.code === 1, `(1) the run exits 1 (three gates failed): exit ${r.code}`);
ok(/^FAIL ro-nocart: no host can run it \(its hosts \["romdev"\]; romdev needs build\/cart-wgpu\/carts\/nocart\.wasc\)$/m.test(r.out), '(2) ro-nocart fails naming its missing cart');
ok(!/TypeError/.test(r.out), '(2) no TypeError in the run');
ok(r.runs.length === 8 && r.runs.every((l) => l.startsWith('romdev ')), `(1) every run went to romdev: [${r.runs.join('; ')}]`);
ok(r.runs.includes('romdev 9 {"T_SEED":"1","T_DROP":"1"}'), '(1) ro-pass\'s control ran 9 frames with its controlEnv as the cart\'s env');
const n = gate(['ro-nocart', 'ro-after'], { CW_TEST_GATE_NO_HOST_CHECK: '1' });
mustFail(!(n.code === 1 && /^FAIL ro-nocart: no host can run it/m.test(n.out) && /^ok {3}ro-after/m.test(n.out)), `CW_TEST_GATE_NO_HOST_CHECK=1 (no check for a gate with no host): exit ${n.code}, ${n.out.trim().split('\n').filter((l) => /TypeError|ro-nocart|ro-after/.test(l)).slice(0, 2).join(' | ')}`);
const c = gate(['ro-pass'], { CW_TEST_GATE_NATIVE_REF: '1' });
mustFail(!(c.code === 0 && /^ok {3}ro-pass/m.test(c.out)), `CW_TEST_GATE_NATIVE_REF=1 (the native run alone as the reference): exit ${c.code}, ${c.out.trim().split('\n').filter((l) => /TypeError|ok {3}ro-pass|FAIL/.test(l)).slice(0, 2).join(' | ')}`);
process.exit(fail ? 1 : 0);
