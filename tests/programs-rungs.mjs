// Auto's rungs between the presets draw. Auto walks a ladder of single changes (cartwheel/quality.h: High; High with
// shadows Medium; Medium; Medium with ambient occlusion off; Low; Low with effects Very Low; Very Low), and the rungs
// between the presets ask for program states no preset asks for: Low's local shadows with Very Low's plain lighting
// model, say. tools/programs.mjs switched only between presets, so a table it surveyed lacked them, and a game Auto
// stepped onto such a rung drew those meshes with near programs (no shadows, no fog) and logged an error for each.
// The survey now walks every rung (tools/lib/programs-args.mjs qualityRuns): each from the start, High to each and
// back, and every step of the ladder both ways; `quality rung <n>` (and natively CW_QUALITY=rung<n>) puts a run on one.
//
// One scene (tests/unit/test_programs_switch.c: two shadow-casting omni lights added on High), two tables:
// unit_programs_rungs's surveyed as the tool ships, unit_programs_rungs_off's with --no-rungs (the presets alone).
//   1. no GPU: the runs the survey makes (every rung from the start, the ladder's steps both ways; --no-rungs is the
//      old preset-only set exactly) and the requests that put a run on a rung;
//   2. natively on GL and WebGPU: unit_programs_rungs on every preset and rung from the start (the rung applied:
//      cw.quality_rung) and High then each in-between rung at frame 20: 0 missing states; CW_QUALITY=rung5 holds rung 5;
//   3. the survey itself (--dry, native GL and WebGPU): on unit_programs_rungs_off it reports the rung's state its table
//      lacks;
//   4. the dual cart through romdev on a GL and a WebGPU host, High then Low with effects Very Low, and the cart survey
//      (--carts --dry) reporting the same state (when build/cart-wgpu has both carts; --no-cart skips it).
// CONTROLS that must fail: unit_programs_rungs_off (surveyed without the rungs) misses standard+instbig+shadow+l1200+xplain
// on High then rung 5, natively and as the cart; the survey with --no-rungs (native and --carts) reports nothing missing.
//
//   node tests/programs-rungs.mjs [--no-cart]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESETS, RUNGS, LADDER, qualityRuns, qualityCmd } from '../tools/lib/programs-args.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'programs-rungs');
const APPS = ['unit_programs_rungs', 'unit_programs_rungs_off'];
const RUNG_STATE = 'standard+instbig+shadow+l1200+xplain'; // Low's omni shadows with Very Low's plain lighting (rung 5)
let failed = 0;
const fail = (m) => { failed++; console.log(`FAIL ${m}`); };
const ok = (m) => console.log(`ok   ${m}`);
const J = JSON.stringify;

// 1. the runs, no GPU
{
  const runs = qualityRuns([...PRESETS, ...RUNGS]);
  const has = (a, b) => runs.some(([x, y]) => x === a && y === b);
  const want = [...RUNGS.map((r) => [r, null]), ...RUNGS.flatMap((r) => [['high', r], [r, 'high']])];
  for (let i = 1; i + 1 < LADDER.length; i++) want.push([LADDER[i], LADDER[i + 1]], [LADDER[i + 1], LADDER[i]]);
  const lack = want.filter(([a, b]) => !has(a, b));
  if (lack.length) fail(`the survey's runs lack ${J(lack)}`);
  else ok(`the survey's ${runs.length} runs start on every rung, switch High to each and back, and take every step of Auto's ladder both ways`);
  if (new Set(runs.map(J)).size !== runs.length) fail(`a run twice: ${J(runs)}`);
  // the survey before: each preset, High to each other preset and back
  const old = (p) => [...p.map((q) => [q, null]), ...p.filter((q) => q !== 'high').flatMap((q) => [['high', q], [q, 'high']])];
  if (J(qualityRuns([...PRESETS, ...RUNGS], { noRungs: true })) === J(old(PRESETS))) ok('--no-rungs is the presets alone, as the survey was');
  else fail(`--no-rungs: ${J(qualityRuns([...PRESETS, ...RUNGS], { noRungs: true }))}`);
  if (J(qualityRuns(PRESETS, { noSwitch: true })) === J(PRESETS.map((q) => [q, null])) && qualityRuns(['rung5'], { noSwitch: true }).length === 1)
    ok('--no-switch: each state from the start only');
  else fail('--no-switch');
  if (qualityCmd('rung5') === 'quality rung 5' && qualityCmd('verylow') === 'quality verylow') ok('the requests: quality rung 5, quality verylow');
  else fail(`the requests: ${qualityCmd('rung5')} / ${qualityCmd('verylow')}`);
  let threw = false;
  try { qualityRuns(['high', 'rung7']); } catch { threw = true; }
  if (threw) ok('an unknown state (rung7) is refused'); else fail('rung7 was taken');
}

for (const a of APPS)
  if (!existsSync(join(ROOT, 'build', 'native', 'tests', 'unit', a))) { console.log(`FAIL build ${a} first (scripts/build.sh)`); process.exit(1); }
const CART = !process.argv.includes('--no-cart') && APPS.every((a) => existsSync(join(ROOT, 'build', 'cart-wgpu', 'carts', `${a}.wasc`)));
if (!CART) console.log('note: no dual carts of the two apps in build/cart-wgpu (or --no-cart): the romdev legs do not run');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

function run(app, cmds, host = 'native', gpu = 'gl', tag = '', env = {}) {
  const state = join(OUT, `${app}.${host}.${gpu}.${tag}.json`);
  const args = [join(ROOT, 'tools', 'run-cart.mjs'), '--host', host, '--app', app, '--frames', '40', '--gpu', gpu, '--state', state, '--allow-skipped'];
  if (host === 'romdev' && gpu === 'gl') args.push('--dual-gl');
  if (cmds.length) args.push('--start-cmds', cmds.join(';'));
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 300000, env: { ...process.env, ...env } });
  if (r.status !== 0) return { error: (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ') };
  const s = JSON.parse(readFileSync(state, 'utf8'));
  // cw.three.missing_states is a byte field: hex in the state file, the states one per line
  const raw = String(s['cw.three.missing_states'] || '');
  const states = /^[0-9a-f]+$/i.test(raw) ? Buffer.from(raw, 'hex').toString('utf8').replace(/\0+$/, '') : raw;
  return { missing: s['cw.three.missing'] ?? -1, states: states.trim(), rung: s['cw.quality_rung'], omni: s['switch.omni'] };
}
const show = (r) => (r.error ? `run failed: ${r.error}` : `${r.missing} missing, rung ${r.rung}, ${r.omni} omni${r.states ? ' (' + r.states.replace(/\n/g, ', ') + ')' : ''}`);

// 2. natively: every state from the start, High then each in-between rung, CW_QUALITY=rung5
for (const gpu of ['gl', 'webgpu']) {
  let bad = 0;
  for (const q of [...PRESETS, ...RUNGS]) {
    const r = run('unit_programs_rungs', q === 'high' ? [] : [qualityCmd(q)], 'native', gpu, q);
    const rung = /^rung\d$/.test(q) ? +q.slice(4) : null;
    if (r.error || r.missing !== 0 || (rung !== null && r.rung !== rung)) { bad++; fail(`unit_programs_rungs on ${q} from the start (native ${gpu}): ${show(r)}`); }
  }
  if (!bad) ok(`unit_programs_rungs on every preset and rung from the start, each rung applied (native ${gpu}): 0 missing`);
  for (const q of RUNGS) {
    const r = run('unit_programs_rungs', [`@20 ${qualityCmd(q)}`], 'native', gpu, `high-${q}`);
    if (r.error || r.missing !== 0 || r.rung !== +q.slice(4) || r.omni !== 2) fail(`unit_programs_rungs, High then ${q} at frame 20 (native ${gpu}): ${show(r)}`);
    else ok(`unit_programs_rungs, High then ${q} at frame 20 (native ${gpu}): ${show(r)}`);
  }
  const c = run('unit_programs_rungs_off', ['@20 quality rung 5'], 'native', gpu, 'control');
  if (!c.error && c.missing > 0 && c.states.split('\n').includes(RUNG_STATE)) ok(`control (native ${gpu}): the table surveyed without the rungs misses ${show(c)}`);
  else fail(`CONTROL PASSED (native ${gpu}): the table surveyed without the rungs drew High then rung 5: ${show(c)}`);
}
{
  const r = run('unit_programs_rungs', [], 'native', 'gl', 'env', { CW_QUALITY: 'rung5' });
  if (!r.error && r.rung === 5 && r.missing === 0) ok(`CW_QUALITY=rung5 holds Auto on rung 5 for the whole run: ${show(r)}`);
  else fail(`CW_QUALITY=rung5: ${show(r)}`);
}

// 3. the survey finds the rung's state the table lacks (and, the control, not without the rungs)
function survey(extra) {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'programs.mjs'), 'unit_programs_rungs_off', '--frames', '40', '--dry', ...extra],
    { encoding: 'utf8', timeout: 900000 });
  if (r.status !== 0) return { error: (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ') };
  return { states: JSON.parse(readFileSync(join(ROOT, 'out', 'programs-survey.json'), 'utf8')).unit_programs_rungs_off || [] };
}
{
  const s = survey([]);
  if (!s.error && s.states.includes(RUNG_STATE)) ok(`the survey reports what unit_programs_rungs_off lacks: ${s.states.join(', ')}`);
  else fail(`the survey of unit_programs_rungs_off: ${s.error || 'reported ' + J(s.states)}`);
  const c = survey(['--no-rungs']);
  if (!c.error && !c.states.length) ok('control: the survey with --no-rungs (the presets alone) finds nothing missing on it');
  else fail(`CONTROL: the survey with --no-rungs: ${c.error || 'reported ' + J(c.states)}`);
}

// 4. the dual cart through romdev, on a GL host and a WebGPU host
if (CART)
  for (const gpu of ['gl', 'webgpu']) {
    const r = run('unit_programs_rungs', ['@20 quality rung 5'], 'romdev', gpu, 'rung5');
    if (r.error || r.missing !== 0 || r.rung !== 5 || r.omni !== 2) fail(`cart through romdev (${gpu}), High then rung 5: ${show(r)}`);
    else ok(`cart through romdev (${gpu}), High then Low with effects Very Low at frame 20: ${show(r)}`);
    const c = run('unit_programs_rungs_off', ['@20 quality rung 5'], 'romdev', gpu, 'rung5');
    if (!c.error && c.missing > 0 && c.states.split('\n').includes(RUNG_STATE)) ok(`control, cart through romdev (${gpu}): ${show(c)}`);
    else fail(`CONTROL PASSED, cart through romdev (${gpu}): ${show(c)}`);
  }
// and the cart survey (--carts: each rung through `quality rung <n>` on the GL and the WebGPU host)
if (CART) {
  const s = survey(['--carts']);
  if (!s.error && s.states.includes(RUNG_STATE)) ok(`the cart survey reports what unit_programs_rungs_off lacks: ${s.states.join(', ')}`);
  else fail(`the cart survey of unit_programs_rungs_off: ${s.error || 'reported ' + J(s.states)}`);
  const c = survey(['--carts', '--no-rungs']);
  if (!c.error && !c.states.length) ok('control: the cart survey with --no-rungs finds nothing missing on it');
  else fail(`CONTROL: the cart survey with --no-rungs: ${c.error || 'reported ' + J(c.states)}`);
}

process.exit(failed ? 1 : 0);
