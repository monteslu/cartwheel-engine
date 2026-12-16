// Revisit a recorded tick in a clean game, checking every preceding frame.
// node tools/seek.mjs out/simulation/report.json 0 168 [new-executable]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshots, compare } from './state-trace.mjs';

const [file, index, tick, candidate] = process.argv.slice(2);
if (!file || !Number.isSafeInteger(+tick) || +tick < 0) throw Error('Expected REPORT INDEX TICK [EXE]');
const report = JSON.parse(readFileSync(file)), row = report.rows[index];
if (!report.complete || !row?.env.CW_STATE_TRACE) throw Error('Expected complete bench-gates --trace report and row index');
const input = row.input && join(row.root, 'tests', row.input);
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
if (input && sha(input) !== row.inputHash) throw Error('Recorded input has changed');
if (!candidate && sha(row.exe) !== row.binary) throw Error('Binary has changed. Supply EXE to compare explicitly');
const tmp = mkdtempSync(join(tmpdir(), 'cw-seek-'));
const runner = join(dirname(fileURLToPath(import.meta.url)), 'run-cart.mjs');
try {
  const trace = join(tmp, 'trace'), notes = join(tmp, 'notes');
  let target;
  for await (const r of snapshots(row.env.CW_STATE_TRACE)) {
    if (r.tick === +tick) { target = r; break; }
    if (r.tick > +tick) break;
  }
  if (!target) throw Error('Requested tick is not a recorded frame boundary');
  function replay(frame) {
    execFileSync(process.execPath, [runner, '--host','native','--simulate','--app',row.app,
      '--exe',candidate ? resolve(candidate) : row.exe,'--frames',String(frame),
      '--env',JSON.stringify({ ...row.env, CW_TRACE_EVENTS:'1', CW_STATE_TRACE: trace }),
      ...(input ? ['--input', input] : []), ...(row.frameHz ? ['--frame-hz', String(row.frameHz)] : []),
      ...(row.commands?.length ? ['--start-cmds',row.commands.join(';')] : []),
      '--end-cmds','why recent 32','--end-out',notes],
      { env: { ...process.env, CW_PROJECT_ROOT: row.root, CW_WORKERS: '0' }, stdio: ['ignore','ignore','inherit'] });
  }
  replay(target.frame);
  const result = await compare(row.env.CW_STATE_TRACE, trace, target.frame);
  if (!result.match) {
    if (result.frame < target.frame) replay(result.frame);
    process.exitCode = 1;
  }
  const history = JSON.parse(readFileSync(notes));
  const events = history.events.filter(e => e.frame >= (result.frame ?? target.frame) - 5);
  const lastDecision = events.findLast(e => e.kind === 'decision');
  console.log(JSON.stringify({ target, result, events, decision: lastDecision || null,
    observedThrough: events.at(-1)?.kind || 'no events recorded' }));
} finally { rmSync(tmp, { recursive: true, force: true }); }
