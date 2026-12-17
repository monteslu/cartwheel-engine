// Check a local, portable trial bundle without executing submitted code.
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

function inside(root, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path)) throw Error('Expected relative evidence path');
  const file = realpathSync(resolve(root, path));
  const rel = relative(root, file);
  if (!rel || rel === '..' || rel.startsWith('..'+sep) || isAbsolute(rel)) throw Error('Outside evidence directory');
  return file;
}

export async function verifyEvidence(receipts, rows) {
  const root = realpathSync(dirname(receipts));
  const sessions = new Set();
  for (const a of rows) {
    const dir = inside(root, a.evidence);
    const hashes = a.sha256;
    if (!hashes || typeof hashes !== 'object') throw Error('Missing evidence hashes');
    async function artifact(name, json = true) {
      const file = inside(dir, name);
      const stat = statSync(file);
      if (!stat.isFile() || !stat.size || (json && stat.size > 16*1024*1024))
        throw Error('Invalid evidence file '+file);
      const digest = createHash('sha256');
      const bytes = json ? readFileSync(file) : null;
      if (json) digest.update(bytes);
      else for await (const chunk of createReadStream(file)) digest.update(chunk);
      if (digest.digest('hex') !== hashes[name]) throw Error('Evidence checksum mismatch '+file);
      if (json) return JSON.parse(bytes);
    }
    const usage = await artifact('usage.json');
    for (const k of ['engine','revision','model','task','trial','machine','protocol','promptHash',
                     'limitMs','elapsedMs','inputTokens','cachedInputTokens','outputTokens',
                     'tools','interventions','costUSD'])
      if (usage[k] !== a[k]) throw Error('Usage mismatch '+k+' in '+dir);
    if (typeof usage.session !== 'string' || !usage.session.trim() || sessions.has(usage.session))
      throw Error('Missing or reused session in '+dir);
    sessions.add(usage.session);
    if (!a.accepted && !Object.hasOwn(hashes,'report.json')) {
      // Timeouts and failed builds still count. Preserve the failure log.
      await artifact('failure.log', false);
      continue;
    }
    const report = await artifact('report.json');
    if (report.version !== 1 || report.task !== a.task || report.engine !== a.engine ||
        typeof report.ok !== 'boolean' || (a.accepted && !report.ok) ||
        !Array.isArray(report.results) || !report.results.length ||
        (a.task === 'repair' && report.mode !== 'fixed'))
      throw Error('Incompatible grader report in '+dir);
    await artifact('build', false);
    if (a.accepted && a.task === 'repair') {
      const starter = await artifact('starter.json');
      if (starter.version !== 1 || starter.engine !== a.engine || starter.task !== a.task ||
          starter.mode !== 'starter' || starter.ok !== true || !Array.isArray(starter.results) || !starter.results.length)
        throw Error('Missing original bug reproduction in '+dir);
    }
  }
  return {verifiedAttempts: sessions.size};
}
