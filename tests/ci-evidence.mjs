// tests/ci.mjs keeps a failed gate's evidence for CI to upload (the "Failed gates' evidence" step of ci.yml): its whole
// output and every file under out/ it wrote while it ran, so a failure that does not come back on a rerun still leaves
// its pictures and logs. tests/ci.mjs runs with a stand-in for tests/gate.mjs (CW_CI_GATE: this file,
// CW_EVIDENCE_STANDIN set) on two real gate names (CW_CI_ONLY); the first stand-in writes a picture and passes, the
// second writes a picture and a log under out/ and fails. Checked:
//   - the failed gate's folder holds its output (gate.log, with the stand-in's FAIL line and its stderr) and the two
//     files it wrote, at their paths under out/;
//   - a file under out/ from before the gate ran is left out (one from a minute before, and one the gate before wrote half
//     a second before it started), and the passing gate has no folder;
//   - with a limit of 0.01 MB (CW_CI_EVIDENCE_MAX_MB) the small file is kept and the large one is listed in
//     left-out.txt;
//   - the share still fails, and the run's log names the folder.
// CONTROL: CW_CI_EVIDENCE=0 keeps nothing, so the first check must fail.
//   node tests/ci-evidence.mjs
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, rmSync, mkdirSync, readFileSync, utimesSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'ci-evidence-test');
const KEPT = join(OUT, 'kept');
const PASS = 'perf-nodes', FAIL = 'timing-144'; // two GL gates of the share (their names only: the stand-in runs)

// ---- the stand-in gate (tests/ci.mjs runs this file as CW_CI_GATE) ----
if (process.env.CW_EVIDENCE_STANDIN) {
  const name = process.argv[2];
  mkdirSync(join(OUT, name), { recursive: true });
  writeFileSync(join(OUT, name, 'shot.png'), Buffer.alloc(64, 7));
  if (name === FAIL) {
    writeFileSync(join(OUT, name, 'big.log'), 'x'.repeat(64 * 1024));
    console.error(`stand-in stderr of ${name}`);
    console.log(`FAIL ${name} (stand-in): texture against on: 100.000% of pixels over 2/255`);
    process.exit(1);
  }
  console.log(`ok   ${name} (stand-in)`);
  process.exit(0);
}

function ci(env) {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  // a file from before the gates ran: never the failed gate's
  const old = join(OUT, 'before.txt');
  writeFileSync(old, 'older');
  const past = new Date(Date.now() - 60000);
  utimesSync(old, past, past);
  // and one the gate before finished just before (half a second before this run starts: a share's gates follow each
  // other at once): not this gate's either
  const just = join(OUT, 'just-before.txt');
  writeFileSync(just, 'the gate before');
  const half = new Date(Date.now() - 500);
  utimesSync(just, half, half);
  return new Promise((res) => {
    const p = spawn('node', [join(ROOT, 'tests/ci.mjs'), 'gl'], {
      // (GITHUB_ACTIONS left out: the stand-in's failure must not become an error annotation on the real run)
      env: { ...process.env, GITHUB_ACTIONS: '', CW_CI_DEADLINE_S: '', CW_TEST_GPU: 'software', CW_CI_GATE: fileURLToPath(import.meta.url),
        CW_EVIDENCE_STANDIN: '1', CW_CI_ONLY: `${PASS},${FAIL}`, CW_CI_EVIDENCE_DIR: KEPT, ...env },
      stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => res({ code, out }));
  });
}

let fail = 0;
const check = (ok, what, out) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) { fail++; if (out) console.log('  ' + out.trim().split('\n').slice(-15).join('\n  ')); }
  return ok;
};
const dirOf = (name) => join(KEPT, `${name}_GL_`);
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
function firstCheck(r) {
  const log = read(join(dirOf(FAIL), 'gate.log'));
  return /FAIL timing-144 \(stand-in\): texture against on/.test(log) && log.includes('stand-in stderr of timing-144');
}

{
  const r = await ci({});
  check(firstCheck(r), 'the failed gate\'s folder holds its whole output (gate.log: its FAIL line and its stderr)', r.out);
  const files = join(dirOf(FAIL), 'files', 'ci-evidence-test', FAIL);
  check(existsSync(join(files, 'shot.png')) && existsSync(join(files, 'big.log')), 'the files it wrote under out/ are kept at their paths', r.out);
  check(!existsSync(join(dirOf(FAIL), 'files', 'ci-evidence-test', 'before.txt')), 'a file from before the gate ran is left out', r.out);
  check(!existsSync(join(dirOf(FAIL), 'files', 'ci-evidence-test', 'just-before.txt')), 'a file the gate before wrote half a second before this one started is left out', r.out);
  check(!existsSync(dirOf(PASS)), 'the passing gate has no folder', r.out);
  check(r.code !== 0 && /FAILED \(timing-144 \[GL\]\)/.test(r.out) && /timing-144 \[GL\]: its log and \d+ file\(s\) it wrote/.test(r.out),
    `the share fails (exit ${r.code}) and the log names what was kept`, r.out);
}
{
  const r = await ci({ CW_CI_EVIDENCE_MAX_MB: '0.01' });
  const files = join(dirOf(FAIL), 'files', 'ci-evidence-test', FAIL);
  check(existsSync(join(files, 'shot.png')) && !existsSync(join(files, 'big.log')) && /big\.log \(65536 bytes\)/.test(read(join(dirOf(FAIL), 'left-out.txt'))),
    'over the limit: the small file is kept, the large one listed in left-out.txt', r.out);
}
{
  const r = await ci({ CW_CI_EVIDENCE: '0' });
  const caught = !firstCheck(r);
  check(caught, `CONTROL: with CW_CI_EVIDENCE=0 nothing is kept, so the first check fails (${caught ? 'it does' : 'it PASSED: the check sees nothing'})`, r.out);
}
rmSync(OUT, { recursive: true, force: true });
console.log(fail ? `FAIL ci-evidence: ${fail} check(s)` : 'ok   ci-evidence');
process.exit(fail ? 1 : 0);
