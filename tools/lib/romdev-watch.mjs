// What a script's romdev use looked like, told to whoever runs it. Loaded by romdev-url.mjs, which every script that
// talks to romdev imports (tools/run-cart.mjs too), so no script has to call it. tests/gate.mjs adds up the counts
//
// - Every request to the romdev server (fetch or node:http, /tool/<name> or /mcp) is counted, and at the end of the run
//   `romdev calls: N` goes to stderr.
// - romdev answers a session that loops (a request per frame, a step and a read per look) with a `floodWarning` that
//   names the ranged form (input sequence/timeline, frame step with fields and stopWhen, input({op:'policy'}) for a bot
//   that reacts to the screen). A script never shows it, so the first one of a run goes to stderr, prefixed `romdev:`.
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { writeSync } from 'node:fs';

const KEY = Symbol.for('cartwheel.romdev-watch');

/** @param {string} base the server's base URL, no trailing slash */
export function watchRomdev(base) {
  if (globalThis[KEY]) return globalThis[KEY];
  const u = new URL(base);
  const host = u.hostname, port = Number(u.port) || 80;
  const state = { calls: 0, warned: false };
  globalThis[KEY] = state;
  const say = (s) => { try { writeSync(2, s + '\n'); } catch {} };
  const look = (text) => {
    if (state.warned || typeof text !== 'string' || !text.includes('floodWarning')) return;
    let w = null;
    try { w = JSON.parse(text).floodWarning; } catch { const m = /"floodWarning"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text); if (m) w = JSON.parse(`"${m[1]}"`); }
    if (w) { state.warned = true; say(`romdev: ${w}`); }
  };
  const ours = (h, p, path) => (h === host || (h === 'localhost' && host === '127.0.0.1') || (h === '127.0.0.1' && host === 'localhost'))
    && (Number(p) || 80) === port && /^\/(tool\/|mcp)/.test(path || '');

  const realFetch = globalThis.fetch;
  if (typeof realFetch === 'function') {
    globalThis.fetch = async function (input, init) {
      let url = null;
      try { url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url); } catch {}
      const mine = url && ours(url.hostname, url.port, url.pathname);
      if (mine) state.calls++;
      const r = await realFetch.call(this, input, init);
      if (mine && !state.warned) r.clone().text().then(look, () => {});
      return r;
    };
  }

  const realRequest = http.request;
  http.request = function (...args) {
    const req = realRequest.apply(this, args);
    const o = typeof args[0] === 'string' || args[0] instanceof URL ? new URL(args[0]) : args[0] || {};
    const h = o.hostname || o.host || 'localhost', p = o.port, path = o.pathname || o.path;
    if (ours(String(h).replace(/:\d+$/, ''), p, path)) {
      state.calls++;
      req.prependListener('response', (res) => {
        if (state.warned) return;
        /* tap the body as the caller reads it: no listener of our own, so the stream's flow is the caller's */
        let text = '';
        const emit = res.emit;
        res.emit = function (ev, c, ...rest) {
          if (ev === 'data' && text.length < 1 << 20) text += c;
          else if (ev === 'end') look(text);
          return emit.call(this, ev, c, ...rest);
        };
      });
    }
    return req;
  };
  syncBuiltinESMExports();

  process.on('exit', () => { if (state.calls) say(`romdev calls: ${state.calls}`); });
  return state;
}

/** this run's romdev requests so far */
export const romdevCalls = () => globalThis[KEY]?.calls ?? 0;
