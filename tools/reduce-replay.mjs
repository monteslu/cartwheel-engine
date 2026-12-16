// Reduce a scripted failure while preserving its exact first observed state.
// Example: node tools/reduce-replay.mjs platformer3d tests/platformer3d-input.json 400 '{"player.jumps":1}' out/jump
import { mkdirSync, readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { snapshots } from './state-trace.mjs';

const [app, script, max, query, dir, envJSON = '{}'] = process.argv.slice(2);
if (!dir || !(+max > 0 && Number.isSafeInteger(+max))) throw Error('Expected APP INPUT.json FRAMES MATCH_JSON OUT_DIR [ENV_JSON]');
const out = resolve(dir), want = JSON.parse(query), fields = Object.keys(want);
if (!fields.length || fields.some(k => !/^[\w.\-]+$/.test(k))) throw Error('Supply one or more named debug fields');
const env = JSON.parse(envJSON);
let input = JSON.parse(readFileSync(script));
if (!Array.isArray(input) || input.some(e => !Number.isSafeInteger(e.frame) || e.frame < 1))
  throw Error('Expected frame-indexed input events');
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(out, 'trial-')), trace = join(tmp, 'trace.jsonl'), path = join(tmp, 'input.json');
const runner = join(dirname(fileURLToPath(import.meta.url)), 'run-cart.mjs');
let trials = 0;
function play(events, frames, keep = false) {
  trials++;
  writeFileSync(path, JSON.stringify(events));
  execFileSync(process.execPath, [runner, '--host', 'native', '--simulate', '--app', app, '--frames', String(frames),
    '--input', path, '--env', JSON.stringify({ ...env, CW_STATE_TRACE: trace, CW_TRACE_FIELDS: fields.join(' ') }),
    ...(keep ? ['--end-cmds', 'why recent 32', '--end-out', join(out, 'events.json')] : [])],
    { env: { ...process.env, CW_WORKERS: '0', CW_TRACE_EVENTS: keep ? '1' : '0' }, stdio: ['ignore','ignore','inherit'] });
}
async function firstMatch() {
  for await (const rec of snapshots(trace))
    if (isDeepStrictEqual(rec.state, want)) return rec;
  return null;
}
try {
  play(input, +max);
  const failure = await firstMatch();
  if (!failure) throw Error('Input never reaches the requested signature');
  const initial = input.length;
  input = input.filter(e => e.frame <= failure.frame);
  // A failure can disappear on a later tick. Inspect the whole prefix, never binary-search the last frame.
  async function reproduces(candidate, keep = false) {
    play(candidate, failure.frame, keep);
    return isDeepStrictEqual(await firstMatch(), failure);
  }
  // Delta debugging, finishing with single deletions until no event is removable.
  for (let width = Math.max(1, Math.ceil(input.length / 2)); ; width = Math.ceil(width / 2)) {
    for (let i = 0; i < input.length;) {
      const candidate = [...input.slice(0,i), ...input.slice(i + width)];
      if (await reproduces(candidate)) { input = candidate; i = 0; }
      else i += width;
    }
    if (width === 1) break;
  }
  if (!await reproduces(input) || !await reproduces(input, true)) throw Error('Unstable reproduction');
  const manifest = { app, env, failure, initial, retained: input.length, trials,
    replay: ['node','tools/run-cart.mjs','--host','native','--simulate','--app',app,'--frames',String(failure.frame),
      '--input',join(out,'input.json'),'--env',envJSON,'--state',join(out,'state.json')] };
  writeFileSync(join(out, 'input.json'), JSON.stringify(input, null, 2) + '\n');
  writeFileSync(join(out, 'repro.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify(manifest));
} finally { rmSync(tmp, { recursive: true, force: true }); }
