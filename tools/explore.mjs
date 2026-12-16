// Bounded search over input sequences. Each candidate starts from a fresh native process.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { snapshots } from './state-trace.mjs';

const [config, directory] = process.argv.slice(2);
if (!directory) throw Error('Expected PLAN.json NEW_DIRECTORY');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const plan = read(config);
const { app, actions, goal, avoid, rewards = {}, budget = 24, depth = 5, start = 1, seed = 1 } = plan;
const integer = n => Number.isSafeInteger(n) && n > 0;
if (!app || ![budget,depth,start].every(integer) || !Array.isArray(actions) || !actions.length ||
    !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
    !actions.every(a => integer(a.frames) && (!('hold' in a) || (integer(a.hold) && a.hold <= a.frames))) ||
    ![goal, ...(avoid ? [avoid] : [])].every(g => g?.field && Number.isFinite(g.atLeast)) ||
    !Object.values(rewards).every(Number.isFinite)) throw Error('Invalid search plan');
const fields = [...new Set([goal.field, ...(avoid ? [avoid.field] : []), ...Object.keys(rewards)])];
if (!fields.every(k => /^[\w.-]+$/.test(k))) throw Error('Invalid debug field');
const out = resolve(directory);
mkdirSync(resolve(out, '..'), { recursive: true });
mkdirSync(out);
const path = name => resolve(out, name);
const save = (name, value) => writeFileSync(path(name), JSON.stringify(value, null, 2) + '\n');
const runner = fileURLToPath(new URL('./run-cart.mjs', import.meta.url));
const exe = plan.exe && resolve(plan.exe);
const time = performance.now();
let runs = 0, ticks = 0;
const attempts = [];
function script(route) {
  const input = [];
  let frame = start;
  for (const index of route) {
    const { frames, hold = frames, ...event } = actions[index];
    input.push({ ...event, frame });
    if (hold < frames) input.push({ frame: frame + hold });
    frame += frames;
  }
  return { input, frames: Math.max(1, frame - 1) };
}
async function play(input, frames) {
  runs++;
  ticks += frames;
  save('trial.json', input);
  const trace = path('trial.jsonl');
  writeFileSync(trace, '');
  const r = spawnSync(process.execPath, [runner, '--host', 'native', '--simulate', '--app', app,
    ...(exe ? ['--exe', exe] : []), '--frames', String(frames), '--input', path('trial.json'), '--env', JSON.stringify(plan.env ?? {}),
    ...(plan.commands ? ['--start-cmds', plan.commands] : [])], { timeout: 60000,
    env: { ...process.env, CW_WORKERS: '0', CW_SEED: String(seed), CW_STATE_TRACE: trace, CW_TRACE_FIELDS: fields.join(' ') } });
  if (r.error || r.status !== 0) save('interrupted.json', { plan, input, frames, status: r.status,
    error: r.error?.message || r.stderr.toString().slice(-1500) });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error(r.stderr.toString().slice(-1500));
  let last, hit, failure;
  for await (const row of snapshots(trace)) {
    last = row;
    for (const k of fields) if (!Number.isFinite(row.state[k])) throw Error('Expected scalar ' + k);
    if (!hit && row.state[goal.field] >= goal.atLeast) hit = row;
    if (avoid && !failure && row.state[avoid.field] >= avoid.atLeast) failure = row;
  }
  if (last.frame !== frames) throw Error('Incomplete run');
  return { last, hit, failure };
}
const queue = [{ route: [], score: 0 }];
let solution, bug;
while (queue.length && attempts.length < budget && !solution) {
  const { route } = queue.shift();
  for (let index = 0; index < actions.length && attempts.length < budget; index++) {
    const next = [...route, index];
    const { input, frames } = script(next);
    const { last, hit, failure } = await play(input, frames);
    const score = Object.entries(rewards).reduce((n,[k,w]) => n + last.state[k]*w, last.state[goal.field]);
    attempts.push({ route: next, frames, score, state: last.state, failure: failure?.frame });
    if (failure) {
      if (!bug || failure.frame < bug.row.frame) bug = { input, row: failure };
    } else if (hit) {
      solution = { input, row: hit };
      break;
    } else if (next.length < depth) queue.push({ route: next, score });
  }
  queue.sort((a,b) => b.score - a.score || a.route.length - b.route.length);
}
// Preserve the exact first observed signature and frame. Try deleting every
// transition until no individual deletion works or the reduction budget runs out.
async function reduce(name, candidate, key) {
  if (!candidate) return;
  const { row } = candidate;
  let input = candidate.input.filter(e => e.frame <= row.frame);
  let trials = 0;
  for (let i = 0; i < input.length && trials < budget; ) {
    const fewer = input.filter((_,j) => j !== i);
    const run = await play(fewer, row.frame);
    trials++;
    if (isDeepStrictEqual(run[key], row) && (key === 'failure' || !run.failure)) {
      input = fewer;
      i = 0;
    } else i++;
  }
  const replay = await play(input, row.frame);
  if (!isDeepStrictEqual(replay[key], row) || (key === 'hit' && replay.failure))
    throw Error('Replay diverged for ' + name);
  save(name + '.json', input);
  return { ...row, events: input.length, trials, originalEvents: candidate.input.length };
}
const failure = await reduce('failure', bug, 'failure');
const success = await reduce('replay', solution, 'hit');
const report = { plan, binary: exe && createHash('sha256').update(readFileSync(exe)).digest('hex'),
  success, failure, runs, ticks, elapsedMs: performance.now() - time };
save('report.json', { ...report, attempts });
console.log(JSON.stringify({ app, success, failure, runs, ticks, elapsedMs: report.elapsedMs }));
if (!success || failure) process.exitCode = 1;
