// Aggregate anonymized task receipts. Usage and price come from the client or provider.
// node tools/agent-score.mjs attempts.jsonl
import { verifyEvidence } from './lib/agent-evidence.mjs';
import { pairedTrials } from './lib/paired-trials.mjs';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const verify = process.argv.includes('--verify-evidence');
if (verify && !process.argv.includes('--suite')) throw Error('--verify-evidence requires --suite');
if (process.argv.includes('--suite') && !process.argv.includes('--paired')) throw Error('--suite requires --paired');
const raw = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(line => JSON.parse(line));
const totals = new Map(), seen = new Set();
for (const a of raw) {
  for (const k of ['engine','revision','model','task','trial','evidence'])
    if (typeof a[k] !== 'string' || !a[k].trim()) throw Error('Missing ' + k);
  if (typeof a.accepted !== 'boolean') throw Error('Missing grading decision');
  for (const k of ['inputTokens','outputTokens','cachedInputTokens','tools','interventions','costUSD','elapsedMs','limitMs'])
    if (!Number.isFinite(a[k]) || a[k] < 0 || (k !== 'costUSD' && !Number.isSafeInteger(a[k]))) throw Error('Invalid ' + k);
  if (a.cachedInputTokens > a.inputTokens || a.limitMs <= 0 || a.elapsedMs <= 0 || (a.accepted && a.elapsedMs > a.limitMs))
    throw Error('Invalid time or cache accounting');
  const key = JSON.stringify([a.engine, a.revision, a.model]), id = JSON.stringify([key, a.task, a.trial]);
  if (seen.has(id)) throw Error('Duplicate ' + id);
  seen.add(id);
  const t = totals.get(key) || { engine: a.engine, revision: a.revision, model: a.model, attempts: 0, accepted: 0,
    tokens: 0, cachedInputTokens: 0, costUSD: 0, chargedMs: 0, tools: 0, interventions: 0, byTask: {} };
  t.attempts++;
  t.accepted += +a.accepted;
  t.tokens += a.inputTokens + a.outputTokens;
  t.chargedMs += a.accepted ? a.elapsedMs : a.limitMs;
  for (const k of ['cachedInputTokens','costUSD','tools','interventions']) t[k] += a[k];
  if (!Object.hasOwn(t.byTask, a.task)) Object.defineProperty(t.byTask, a.task, { value: { attempts: 0, accepted: 0, tokens: 0 }, enumerable: true });
  const task = t.byTask[a.task];
  task.attempts++;
  task.accepted += +a.accepted;
  task.tokens += a.inputTokens + a.outputTokens;
  totals.set(key, t);
}
for (const t of totals.values()) {
  t.perAccepted = t.accepted ? { tokens: t.tokens/t.accepted, costUSD: t.costUSD/t.accepted, chargedMs: t.chargedMs/t.accepted } : null;
  if (!process.argv.includes('--paired')) console.log(JSON.stringify(t));
}

// Require the same trial matrix before showing paired results. A rejected
// attempt still consumes resources and contributes to the acceptance rate.
if (process.argv.includes('--paired')) {
  const sides = [...totals.values()];
  if (sides.length !== 2 || sides[0].engine === sides[1].engine || sides[0].model !== sides[1].model)
    throw Error('Expected exactly two engines, one revision each and one shared model');
  const pairs = new Map();
  for (const a of raw) {
    for (const k of ['protocol', 'machine', 'promptHash'])
      if (typeof a[k] !== 'string' || !a[k].trim()) throw Error('Missing ' + k);
    if (!/^[a-f0-9]{64}$/.test(a.promptHash)) throw Error('Expected a SHA-256 promptHash');
    const key = JSON.stringify([a.task, a.trial]);
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key)[a.engine === sides[0].engine ? 0 : 1] = a;
  }
  if (process.argv.includes('--suite')) {
    const suite = JSON.parse(readFileSync(new URL('../tests/agent-tasks.json', import.meta.url)));
    if (pairs.size !== suite.length * 3) throw Error('Expected three trials per suite task');
    for (const { task, prompt, checks } of suite) {
      const hash = createHash('sha256').update(prompt).digest('hex');
      for (const trial of ['1', '2', '3']) {
        const pair = pairs.get(JSON.stringify([task, trial]));
        if (!pair) throw Error('Missing suite trial ' + task + ' ' + trial);
        for (const a of pair) {
          if (!a || a.promptHash !== hash || a.limitMs !== 1800000 ||
              !Array.isArray(a.checks) || a.checks.length !== checks.length ||
              a.checks.some(v => typeof v !== 'boolean') || a.accepted !== a.checks.every(Boolean))
            throw Error('Invalid suite receipt ' + task + ' ' + trial);
        }
      }
    }
  }
  for (const field of ['protocol','machine'])
    if (new Set(raw.map(a=>a[field])).size!==1) throw Error('Mixed '+field+' across trials');
  const tasks = [];
  for (const [key, [left, right]] of pairs) {
    if (!left || !right) throw Error('Missing paired attempt ' + key);
    for (const k of ['limitMs','protocol','machine','promptHash'])
      if (left[k] !== right[k]) throw Error('Mismatched ' + k + ' for ' + key);
    const row = { task: left.task, trial: left.trial, accepted: [left.accepted, right.accepted],
      evidence: [left.evidence, right.evidence] };
    if (process.argv.includes('--suite')) row.checks = [left.checks, right.checks];
    if (left.accepted && right.accepted) {
      row.elapsedMs = [left.elapsedMs, right.elapsedMs];
      row.tokens = [left, right].map(a => a.inputTokens + a.outputTokens);
    }
    tasks.push(row);
  }
  const evidence = verify ? await verifyEvidence(process.argv[2],raw) : undefined;
  const comparison = pairedTrials([...pairs.values()]);
  console.log(JSON.stringify({ sides, tasks, comparison, evidence }));
}
