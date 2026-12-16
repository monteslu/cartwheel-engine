// What two runs' debug states disagree on (tests/gate.mjs: a gate's hosts and GPUs against each other).
// Fields that describe the machine rather than the run are left out: every `host.*` field (the adapter,
// job threads, which texture formats the device samples: host.gpu.*, host.jobs.*, host.terrain.*), so a
// field that is a fact of the host goes under host. and never fails a GL against WebGPU comparison. Between GL and
// WebGPU (vsGlFields) the backend's own facts are left out too: cw.gpu.* (the API, the pipelines and passes it built:
// cw.gpu.pass_builds), so a field that counts what one backend does goes under cw.gpu.
// Unit test: tests/state-diff.mjs.

// a byte field of text (cw.gpu.first_error): a native dump gives its bytes as hex, romdev as the text; both compare as the
// text up to its first NUL
const asText = (v) => (typeof v !== 'string' ? v
  : (v.length >= 64 && v.length % 2 === 0 && /^[0-9a-f]*$/.test(v) ? Buffer.from(v, 'hex').toString('latin1') : v).replace(/\0[\s\S]*$/, ''));
export function unitFailure(st) {
  const detail = asText(st['unit.first_failure']);
  return st['unit.failed'] > 0 && detail ? 'line ' + st['unit.failure_line'] + ' in ' + detail : '';
}
export function stateDiff(a, b, tol, fields) {
  const diffs = [];
  // the debug channel's mailboxes are transport, not state
  // host.* fields describe the machine (adapter, job threads), never the run
  // text.*_where name the smallest string for a person (a byte field romdev's state does not carry); the shares are compared
  const keys = fields || Object.keys(a).filter((k) => !k.startsWith('dbg.') && !k.startsWith('host.') && !/^text\..*_where$/.test(k));
  for (const k of keys) {
    const va = asText(a[k]), vb = asText(b[k]);
    if (vb === undefined) { diffs.push(`${k}: missing`); continue; }
    const xa = [].concat(va), xb = [].concat(vb);
    if (xa.length !== xb.length) { diffs.push(`${k}: length ${xa.length} vs ${xb.length}`); continue; }
    for (let i = 0; i < xa.length; i++) {
      const d = typeof xa[i] === 'number' ? Math.abs(xa[i] - xb[i]) : xa[i] === xb[i] ? 0 : Infinity;
      const scale = Math.max(1, Math.abs(xa[i]));
      if (d > tol * scale) { diffs.push(`${k}[${i}]: ${xa[i]} vs ${xb[i]}`); break; }
    }
  }
  return diffs;
}

/** the fields a GL run and a WebGPU run of the same game are compared on: the gate's own list, else every field of
 *  the GL state but the debug channel's (dbg.), the machine's (host.), the graphics backend's (cw.gpu.) and the
 *  text-size sources (text.*_where) */
export function vsGlFields(glState, g = {}) {
  return g.fields || Object.keys(glState).filter((k) => !/^(dbg|host|cw\.gpu)\./.test(k) && !/^text\..*_where$/.test(k));
}
