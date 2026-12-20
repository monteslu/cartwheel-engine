// The CI test run: every gate that works without GPU hardware, on the native
// host, through Mesa's software renderers (CW_TEST_GPU=software: llvmpipe for
// GL, lavapipe for WebGPU). It runs
//   1. every app gate on GL (tests/gate.mjs --hosts native),
//   2. every gate with a "webgpu" entry on WebGPU (--gpu webgpu --hosts native),
//   3. the scripted gates below that need neither a GPU nor another host.
// Hosts CI does not have (romdev, Chromium, wasmcart-native, wasmcart-libretro)
// and anything that measures or guards real GPU hardware stay local: LOCAL_ONLY
// says why for each, and docs/guides/testing.md lists them.
//
//   CW_TEST_GPU=software node tests/ci.mjs [quick | gl | gl-<k>of<n> | webgpu | webgpu-<k>of<n>] [--list]
//
// Both runs by default. gl-<k>of<n> (webgpu-<k>of<n>) is the k-th of n shares of the GL
// (WebGPU) run, balanced by each gate's measured CI time in tests/ci-times.json (gates
// not in it count as DEFAULT_SECONDS), so CI spreads a run over n jobs. Refresh the times
// with `node tools/ci-times.mjs` after gates are added or get slower.
//
// Each gate runs in its own tests/gate.mjs process under a time limit scaled to its measured time
// (limitFor: 300 s + 4 x its seconds; UNMEASURED_LIMIT_S for a gate not in tests/ci-times.json), and the whole share under CW_CI_DEADLINE_S (CI sets it under the job's
// limit). A gate past its limit is a hang: what each of its processes was doing goes to the log (process tree,
// kernel wait channels, gdb backtraces of every thread, each Node process's JS stack and live libuv handles:
// tools/lib/gate-watchdog.mjs), the tree is killed, and the gate runs once more (CW_CI_RETRY_HUNG=0: never),
// the log saying so (HANG, RETRY, and a ::warning:: annotation; a second hang fails it by name). A share out of time
// fails the gate it was in by name and lists the gates it never reached. A cancelled job (SIGINT / SIGTERM) dumps
// the running gate's tree before it goes.
// CW_CI_ONLY=a,b: only these gates of the share (a loop over a few gates); CW_CI_GATE: a stand-in for
// tests/gate.mjs (tests/ci-watchdog.mjs), CW_CI_LIMIT_S every gate's limit.
import { quickGates } from './ci-quick.mjs';
import { runWatched } from '../tools/lib/gate-watchdog.mjs';
import { exitSafe } from '../tools/lib/node-exit.mjs';
import { readFileSync, readdirSync, statSync, mkdirSync, copyFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
exitSafe(); // no process.exit deadlock in this process or any it starts (tools/lib/node-exit.mjs)
if (process.env.CW_TEST_GPU !== 'software') {
  console.error('tests/ci.mjs runs on software rendering only: set CW_TEST_GPU=software');
  process.exit(2);
}

/** scripted gates that do not run in CI, and why */
export const LOCAL_ONLY = {
  'gi-perf': 'GPU timings on the test GPU',
  'r2d-perf': 'GPU timings on the test GPU',
  'quality-range': 'GPU timings on the test GPU at every preset',
  'quality-grounding': 'reads pixels of native runs at 1080p on the test GPU, High against Very Low',
  'quality-verylow-post': 'reads pixels of native runs on the test GPU, the passes fused against apart',
  'backdrop-checks': 'reads pixels of native runs on the test GPU (GL and WebGPU), one backdrop mode against another',
  'backdrop-env-checks': 'reads pixels of native runs on the test GPU (GL and WebGPU), a mirror lit by backdrops against one that is not',
  'fog-transparents-checks': 'reads pixels of about two hundred native and romdev runs on the test GPU (GL and WebGPU, every preset) in linear light',
  'auto-exposure': 'reads every frame of native runs on the test GPU, GL against WebGPU',
  'viewmodel-blur': 'reads pixels of native runs on the test GPU, blurred against plain',
  'looks': 'reads pixels of about sixty native runs on the test GPU (GL and WebGPU), and runs the flash check on romdev',
  'looks-display': 'reads pixels of about eighty native runs on the test GPU (GL and WebGPU) against a reference pass, and runs the flash check on romdev',
  'looks-tone-perf': 'GPU timings on the test GPU',
  'shell-selection': 'reads pixels of native runs on the test GPU (GL and WebGPU), each selection style against the default',
  'r2d-one-bit': 'reads pixels of about sixty native and romdev runs on the test GPU (GL and WebGPU), each against its two colours and a blended reference',
  'terrain-detail': 'reads pixels of about eighty native and romdev runs at 1080p on the test GPU (GL and WebGPU), each against its control',
  'terrain-detail-perf': 'GPU timings on the test GPU',
  'terrain-uv-split': 'reads pixels of native and romdev runs at 1080p on the test GPU (GL and WebGPU), one terrain program against the other, and their GPU timings',
  'shell-two-colour': 'reads pixels of about a hundred and forty native runs on the test GPU (GL and WebGPU), each against its two colours and a blended reference',
  'motion-vectors': 'reads pixels of native runs on the test GPU against a frame rendered at 36 times the pixels',
  'gi-probe': 'reads pixels of native runs on the test GPU (GL and WebGPU) against known answers',
  'reversed-depth': 'reads pixels of WebGPU runs on the test GPU, forward depth against reversed',
  'gpu-guard': 'tests the GPU guards against a real card (VRAM, kernel log)',
  'gpu-no-display': 'runs wasmcart-native',
  'quality-lock': 'Chromium and wasmcart-native',
  'display-resolution': 'Chromium and romdev',
  'warm-water': 'Chromium (Playwright) loading and shader traces',
  'navigation-watch': 'live navigation commands in romdev',
  'wcnative-pads': 'runs wasmcart-native',
  'gpu-cleanup': 'runs wasmcart-native',
  'pipeline-perf': 'GPU timings, and romdev and Chromium legs',
  'fx-perf-report': 'GPU timings, and romdev and Chromium legs',
  'fx-gpu-report': 'GPU frame-time budgets (100k particles in two frames)',
  'vis-perf-report': 'GPU timings, and romdev and Chromium legs',
  'nav-perf-report': 'timings, and Chromium legs',
  'tiles2d-perf-report': 'timings, and a romdev leg',
  'stream-perf': 'frame times and memory on romdev and wasmcart-native',
  'nav-determinism': 'Chromium and wasmcart-native',
  'cloth-determinism': 'Chromium and wasmcart-native',
  'ik-determinism': 'Chromium',
  'froxel-determinism': 'Chromium and wasmcart-native',
  'vis-city-batch': 'Chromium (the leg compares against the native run on one machine)',
  'no-gl-only-carts': 'the built cart tree: it runs in the carts job, after the carts are built',
  'cart-version-order': 'the cart tree build graph: it runs in the carts job',
  'cart-controls': 'a built cart (plugin_demo.wasc): it runs in the carts job, after the carts are built',
  'showcase-perf': 'GPU timings on romdev, Chromium and wasmcart-native',
  'profile-lighting': 'CPU timings of the lights pass against the test GPU (with software rendering the cascades\' shadow draws are CPU work and swamp the ratio)',
  'editor-channel': 'romdev',
  'editor-play': 'romdev',
  net: 'romdev, Chromium and wasmcart-native',
  'project-templates': 'romdev, Chromium and wasmcart-native',
  'editor-import': 'romdev, Chromium and wasmcart-native',
  'a11y-channel': 'romdev',
  'screen-track': 'romdev',
  'profile-cart': 'romdev',
  'why-cart': 'romdev',
  'views-wall': 'wall-time timings of a release cart on romdev against the test GPU',
  'cart-audio-ring': 'romdev',
  'sdk-rebuild': 'an unpacked linux-x64 SDK from a game repository (CW_TEST_SDK)',
  'project-export': 'romdev, wasmcart-native and the export toolchains',
  export: 'the export toolchains, an Android emulator, Wine, Chromium, romdev',
  plugins: 'romdev, Chromium and wasmcart-native',
  docs: 'Chromium',
  tutorials: 'romdev and wasmcart-native',
  'noise-gpu': 'romdev and Chromium legs',
  'text-floor': 'romdev (tools/check-text.mjs runs each screen of the sample on romdev)',
  'warm-states': 'romdev (a cart loaded with no seed, as a player\'s host runs it)',
  'shadow-hold-warm': 'romdev (a cart loaded with no seed, as a player\'s host runs it)',
  'water-surface': 'romdev and Chromium legs',
  'water-open-sea-surface': 'romdev and Chromium legs',
  'water-see-through': 'romdev (GL and WebGPU frames of the water_see_through sample)',
  'water-contact': 'romdev (GL and WebGPU frames of the water_contact sample)',
  'water-contact-edge': 'romdev (GL and WebGPU frames of the water_contact sample)',
  'water-contact-surface': 'romdev (GL and WebGPU frames of the water_contact sample)',
  'water-storm-flash': 'romdev (GL and WebGPU flash checks of the water_storm sample)',
  'waterline': 'romdev (GL and WebGPU frames of the waterline sample)',
  'water-night': 'romdev legs (GL and WebGPU frames of the water_night and water_see_through carts)',
  'boom-perf': 'GPU timing reports (GL and WebGPU on the test GPU)',
  spikes: 'WebGPU timestamp queries on the test GPU',
  'fx-explosion-kit': 'the pinned GPU sandbox (renders on GL and WebGPU and diffs them)',
  'fx-distort-regions': 'the pinned GPU sandbox (renders on GL and WebGPU and diffs them)',
  'fx-distort-fringe': 'romdev (fx_distort\'s cart on GL and WebGPU)',
  'overlay-full-res': 'romdev (overlay_full_res\'s cart on GL and WebGPU)',
  fsr1: 'reads pixels of native and romdev runs of fsr1_check on the test GPU (GL and WebGPU) against a CPU version of FSR 1',
  'loading-phase': 'romdev (loading_phase\'s cart on GL and WebGPU)',
  'touch-host-pad': 'romdev (input_demo\'s cart on GL and WebGPU)',
  'decal-first-image': 'romdev (frame timing of decal_late\'s cart on the test GPU, GL and WebGPU)',
  'surface-inputs': 'romdev (surface_inputs\'s cart on GL and WebGPU, beside the native runs)',
  'gpu-first-error': 'romdev (an injected WebGPU fault in a cart, beside the native run)',
  'r2d-stream-pieces': 'romdev (r2d_bench\'s cart on romdev\'s WebGPU host, the streams written in pieces against every byte each time)',
  'hud-determinism': 'romdev (arena_game\'s cart, four deterministic loads against each other, beside the native runs)',
  'backdrop-look-prewarm': 'romdev (frame timing of style_switch\'s cart on the test GPU, GL and WebGPU)',
  'look-fade-end': 'romdev (frame timing of style_switch\'s cart on the test GPU, GL and WebGPU)',
  'look-env-end-timing': 'romdev (frame timing of look_env_end\'s cart on the test GPU, GL and WebGPU)',
  'pass-timing': 'WebGPU timestamp queries on the test GPU',
  'r2d-normal-turn': 'the pinned GPU sandbox (renders on GL and WebGPU and compares them)',
  'custom-surface-lighting': 'reads pixels of native runs at 1080p on the test GPU (GL and WebGPU), plain materials against surfaces, and romdev and Chromium legs',
  'r2d-big-stream': 'the pinned GPU sandbox (renders on GL and WebGPU and diffs them)',
};

/** measured seconds per gate in CI on llvmpipe / lavapipe (tools/ci-times.mjs), for balancing the shares */
const TIMES = JSON.parse(readFileSync(join(ROOT, 'tests/ci-times.json'), 'utf8'));
// Estimate unmeasured software captures from the same scene's frame cost.
// Successful full runs replace these estimates on the next timing refresh.
const scatterFrame = (TIMES.gl['scatter-layers'] ?? 354) / 80;
TIMES.gl.forest ??= Math.ceil(520 * scatterFrame);
TIMES.gl['forest-branches'] ??= Math.ceil(154 * scatterFrame);
TIMES.gl['stream-predict'] ??= 2 * (TIMES.gl['open-world-fly'] ?? 1147);
const DEFAULT_SECONDS = 30;

const gates = JSON.parse(readFileSync(join(ROOT, 'tests/gates.json'), 'utf8'));
const unknown = Object.keys(LOCAL_ONLY).filter((n) => !gates.some((g) => g.name === n));
if (unknown.length) { console.error(`tests/ci.mjs: LOCAL_ONLY names no gate: ${unknown.join(', ')}`); process.exit(2); }
const native = (g) => !g.hosts || g.hosts.includes('native');
const gl = gates.filter((g) => g.app && g.gl !== false && native(g)).map((g) => g.name);
const wgpu = gates.filter((g) => g.app && g.webgpu && native(g)).map((g) => g.name); // a romdev-only gate stays local
const scripts = gates.filter((g) => g.script && !LOCAL_ONLY[g.name]).map((g) => g.name);

const list = process.argv.includes('--list'); // print the share's gates and their measured seconds, run nothing
const part = process.argv.slice(2).find((a) => a !== '--list') || '';
const shard = /^(gl|webgpu)-(\d+)of(\d+)$/.exec(part);
const kind = shard ? shard[1] : part;
if (part && part !== 'quick' && part !== 'gl' && part !== 'webgpu' && !(shard && +shard[2] >= 1 && +shard[2] <= +shard[3])) {
  console.error('usage: ci.mjs [quick | gl | gl-<k>of<n> | webgpu | webgpu-<k>of<n>]');
  process.exit(2);
}
const glAll = [...gl, ...scripts];
/** the k-th (1-based) of n shares: longest first, each to the share with the least time so far */
function share(names, times, k, n) {
  const load = new Array(n).fill(0), pick = new Set();
  const order = names.map((name, i) => ({ name, i, t: times[name] ?? DEFAULT_SECONDS })).sort((a, b) => b.t - a.t || a.i - b.i);
  for (const g of order) {
    const j = load.indexOf(Math.min(...load));
    load[j] += g.t;
    if (j === k - 1) pick.add(g.name);
  }
  return names.filter((name) => pick.has(name));
}
// A NUL-delimited diff keeps odd filenames out of shell arguments and workflow outputs.
const quick = part === 'quick' ? quickGates(
  readFileSync(process.env.CW_CI_CHANGED, 'utf8').split('\0').filter(Boolean), gates, glAll, wgpu, TIMES
) : null;
function namesFor(axis, names) {
  if (quick) return names.filter(name => quick.has(name));
  if (shard && kind === axis) return share(names, TIMES[axis], +shard[2], +shard[3]);
  return names;
}
const glNames = namesFor('gl', glAll);
const wgpuNames = namesFor('webgpu', wgpu);
const runs = [
  ['GL', [...glNames, '--hosts', 'native']],
  ['WebGPU', [...wgpuNames, '--gpu', 'webgpu', '--hosts', 'native']],
].filter(([what]) => !part || quick || (what === 'GL' ? kind === 'gl' : kind === 'webgpu'));
if (list) {
  const lines = [];
  for (const [what, args] of runs) {
    const names = args.filter((a) => !a.startsWith('--') && !['native', 'webgpu'].includes(a));
    const t = what === 'GL' ? TIMES.gl : TIMES.webgpu;
    lines.push(`${what}: ${names.length} gates, about ${names.reduce((a, n) => a + (t[n] ?? DEFAULT_SECONDS), 0)} s`);
    for (const n of names) lines.push(`  ${String(t[n] ?? DEFAULT_SECONDS).padStart(5)} s  ${n}`);
  }
  // The CI reader may be slower than a pipe's buffer. Flush the full
  // inventory before exiting, including the last GL and WebGPU gates.
  await new Promise((resolve, reject) =>
    process.stdout.write(lines.join('\n')+'\n', error => error ? reject(error) : resolve()));
  process.exit(0);
}
/** a gate's limit in seconds: generous over its measured time (a slow runner took 3.7 x once); a gate with no measured
 * time yet gets UNMEASURED_LIMIT_S (a new gate can be slow on CI: scatter-layers counted as 30 s and took 40 minutes) */
const UNMEASURED_LIMIT_S = 3600;
const limitFor = (t) => (t === undefined ? UNMEASURED_LIMIT_S : Math.round(300 + 4 * t));
const only = process.env.CW_CI_ONLY ? new Set(process.env.CW_CI_ONLY.split(',')) : null;
// CW_CI_DEADLINE_S counts from CW_CI_JOB_T0 (the job's start, epoch seconds, set by its first step) when it is set, else
// from now: a slow setup (apt-get once took 43 of the job's 90 minutes) leaves the gates less time, never more than the
// job has, so a share runs out of time as a named failure here and not as a cancel at the job's limit
const deadlineS = +(process.env.CW_CI_DEADLINE_S || 0);
const deadlineFrom = process.env.CW_CI_JOB_T0 ? +process.env.CW_CI_JOB_T0 * 1000 : Date.now();
const deadline = deadlineS ? deadlineFrom + deadlineS * 1000 : 0;
if (deadline && process.env.CW_CI_JOB_T0) console.log(`ci: the share's deadline is ${Math.round((deadline - Date.now()) / 1000)} s from now (CW_CI_DEADLINE_S ${deadlineS} from the job's start)`);
const retryHung = process.env.CW_CI_RETRY_HUNG !== '0';
const reportDir = join(ROOT, 'out', 'ci-watchdog');
const gateScript = process.env.CW_CI_GATE || join(ROOT, 'tests/gate.mjs');
// A failed gate's evidence (CI uploads out/ci-failed when the job fails): its whole output (gate.log) and every file
// under out/ it wrote while it ran (files/: its pictures, states and logs, wherever under out/ the gate keeps them), the
// smallest first up to EVIDENCE_MAX_MB a gate (CW_CI_EVIDENCE_MAX_MB; what did not fit is listed in left-out.txt), so a
// failure that does not come back on a rerun leaves its pictures behind. CW_CI_EVIDENCE=0: none kept (the control of
// tests/ci-evidence.mjs).
// (CW_CI_EVIDENCE_DIR: another folder for it, tests/ci-evidence.mjs's)
const OUT_DIR = join(ROOT, 'out'), gateLogs = join(OUT_DIR, 'ci-gate-logs');
const evidenceDir = process.env.CW_CI_EVIDENCE_DIR ? resolve(process.env.CW_CI_EVIDENCE_DIR) : join(OUT_DIR, 'ci-failed');
const evidence = process.env.CW_CI_EVIDENCE !== '0';
const EVIDENCE_MAX_MB = +(process.env.CW_CI_EVIDENCE_MAX_MB || 300);
const slug = (s) => s.replace(/[^A-Za-z0-9._-]+/g, '_');
/** every file under dir (but the CI's own folders) changed since t0 (ms), as {path, size} */
function writtenSince(dir, t0, list = []) {
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return list; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (![evidenceDir, gateLogs, reportDir].includes(p)) writtenSince(p, t0, list); continue; }
    if (!e.isFile()) continue;
    try { const st = statSync(p); if (st.mtimeMs >= t0) list.push({ path: p, size: st.size }); } catch { /* gone meanwhile */ }
  }
  return list;
}
function keepEvidence(label, logFile, t0) {
  const dir = join(evidenceDir, slug(label));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'files'), { recursive: true });
  if (existsSync(logFile)) copyFileSync(logFile, join(dir, 'gate.log'));
  const files = writtenSince(OUT_DIR, t0).sort((a, b) => a.size - b.size);
  let bytes = 0, kept = 0;
  const left = [];
  for (const f of files) {
    if (bytes + f.size > EVIDENCE_MAX_MB * 2 ** 20) { left.push(`${relative(OUT_DIR, f.path)} (${f.size} bytes)`); continue; }
    const to = join(dir, 'files', relative(OUT_DIR, f.path));
    mkdirSync(dirname(to), { recursive: true });
    try { copyFileSync(f.path, to); bytes += f.size; kept++; } catch { left.push(`${relative(OUT_DIR, f.path)} (could not be copied)`); }
  }
  if (left.length) writeFileSync(join(dir, 'left-out.txt'), left.join('\n') + '\n');
  console.log(`ci: ${label}: its log and ${kept} file(s) it wrote (${(bytes / 2 ** 20).toFixed(1)} MB${left.length ? `, ${left.length} left out` : ''}) kept in ${relative(ROOT, dir)}`);
}
let running = null; // the gate run in flight, for a cancel
for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, async () => {
    console.log(`ci: ${sig} (the job was cancelled or ran out of time)${running ? ` in gate ${running.name}` : ''}`);
    if (running) await running.run.abort(`cancelled (${sig})`);
    process.exit(130);
  });
const annotate = (kind, text) => { if (process.env.GITHUB_ACTIONS) console.log(`::${kind}::${text}`); };
let failed = 0;
const hung = [], failedNames = [], notRun = [], ran = [];
for (const [what, args] of runs) {
  const names = args.filter((a) => !a.startsWith('--') && !['native', 'webgpu'].includes(a)).filter((n) => !only || only.has(n));
  const flags = args.filter((a, i) => a.startsWith('--') || ['native', 'webgpu'].includes(a) && args[i - 1]?.startsWith('--'));
  const times = what === 'GL' ? TIMES.gl : TIMES.webgpu;
  console.log(`\n== ${what}: ${names.length} gates`);
  let bad = 0;
  ran.push(`${what} ${names.length}`);
  for (const [i, name] of names.entries()) {
    if (deadline && Date.now() >= deadline) { notRun.push(...names.slice(i).map((n) => `${n} [${what}]`)); bad++; break; }
    // CW_CI_LIMIT_S: every gate's limit (tests/ci-watchdog.mjs); CW_TEST_CI_WATCHDOG_OFF=1: no limit (its control)
    const limitS = process.env.CW_TEST_CI_WATCHDOG_OFF === '1' ? 0 : +(process.env.CW_CI_LIMIT_S || 0) || limitFor(times[name]);
    let r;
    // (a file's mtime comes from the kernel's coarse clock, a tick or so behind this one: 50 ms of slack, not more, or the
    // last files of the gate before land in this one's evidence)
    const t0 = Date.now() - 50;
    const logFile = evidence ? join(gateLogs, `${slug(`${name} [${what}]`)}.log`) : null;
    if (logFile) rmSync(logFile, { force: true }); // (each try appends: a hung first try's output stays)
    for (let attempt = 1; ; attempt++) {
      const run = runWatched('node', [gateScript, name, ...flags], { name: `${name} [${what}]`, limitS, deadline, reportDir, logFile });
      running = { name, run };
      r = await run;
      running = null;
      if (!r.timedOut) break;
      hung.push(`${name} [${what}] (try ${attempt}, ${Math.round(r.seconds)} s)`);
      if (attempt === 1 && retryHung) {
        console.log(`RETRY ${name} [${what}]: it hung (no result within ${limitS} s; its processes above). Treated as a hang on the runner: running the gate once more`);
        annotate('warning', `gate ${name} [${what}] hung (no result within ${limitS} s) and was run once more: see HANG in the log`);
        continue;
      }
      console.log(`FAIL ${name} [${what}]: hung, no result within ${limitS} s (${attempt} tries; the stacks are above)`);
      break;
    }
    if (r.deadline) {
      console.log(`FAIL ${name} [${what}]: the share ran out of its time (CW_CI_DEADLINE_S ${deadlineS}) while this gate ran (its limit ${limitS} s; the stacks are above)`);
      notRun.push(...names.slice(i + 1).map((n) => `${n} [${what}]`));
    }
    if (r.code) {
      bad++;
      failedNames.push(`${name} [${what}]`);
      annotate('error', `gate ${name} [${what}] failed${r.why ? `: ${r.why}` : ''}`);
      if (evidence) keepEvidence(`${name} [${what}]`, logFile, t0);
    } else if (hung.some((h) => h.startsWith(`${name} [${what}]`))) console.log(`ok   ${name} [${what}] on its second try (the first hung: HANG above)`);
    if (logFile) rmSync(logFile, { force: true });
    if (r.deadline) break;
  }
  if (bad) { failed++; console.log(`== ${what}: FAILED (${failedNames.filter((n) => n.endsWith(`[${what}]`)).join(', ') || 'none failed'}${notRun.length ? `; never reached: ${notRun.join(', ')}` : ''})`); }
}
if (hung.length) console.log(`ci: hung gate run(s), each dumped and killed at its limit: ${hung.join(', ')}`);
console.log(failed ? `ci: ${failed} run(s) failed` : `ok   ci ${part || 'all'} (${ran.join(', ')}; ${Object.keys(LOCAL_ONLY).length} scripted gates local only)`);
process.exit(failed ? 1 : 0);
