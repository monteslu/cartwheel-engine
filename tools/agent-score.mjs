// Aggregate anonymized task receipts. Usage and price come from the client or provider.
// node tools/agent-score.mjs attempts.jsonl
import { readFileSync } from 'node:fs';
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
  console.log(JSON.stringify(t));
}
