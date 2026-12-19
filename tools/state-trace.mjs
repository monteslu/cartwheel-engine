// Compare gameplay traces or inspect a tick without loading a long run into memory.
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export async function* snapshots(file,start=0) {
  const source = createReadStream(file);
  const input = String(file).endsWith('.gz') ? source.pipe(createGunzip()) : source;
  if (input!==source) source.on('error',err=>input.destroy(err));
  const lines = createInterface({ input, crlfDelay: Infinity });
  let frame = start, tick = 0;
  try {
    for await (const line of lines) {
      const record = JSON.parse(line);
      if (typeof record.state?.error==='string' && record.state.error.startsWith("no debug field '"))
        throw Object.assign(Error(record.state.error),{code:'MISSING_FIELD',details:{frame:frame+1}});
      if (record.frame !== ++frame || !Number.isSafeInteger(record.tick) || record.tick < tick ||
          !record.state || record.state.error || !Object.keys(record.state).length)
        throw Error(file + ' invalid snapshot ' + frame + ': ' + line.slice(0, 200));
      tick = record.tick;
      yield record;
    }
    if (frame===start) throw Error('Empty trace ' + file);
  } finally {
    lines.close();
    input.destroy();
    if (input!==source) source.destroy();
  }
}

export async function compare(a, b, limit = Infinity, onMatch) {
  return compareSnapshots(snapshots(a),snapshots(b),limit,onMatch);
}

export async function compareSnapshots(first,second,limit=Infinity,onMatch) {
  const digest = createHash('sha256');
  let frames = 0, ticks = 0;
  try {
    for (;;) {
      if (frames === limit) return { match: true, frames, ticks, sha256: digest.digest("hex") };
      const [left, right] = await Promise.all([first.next(), second.next()]);
      if (left.done && right.done) return { match: true, frames, ticks, sha256: digest.digest('hex') };
      const x = left.value, y = right.value;
      if (left.done || right.done) return { match: false, frame: frames + 1, reason: 'length', left: x, right: y };
      const keys = [...new Set([...Object.keys(x.state), ...Object.keys(y.state)])].sort();
      const changed = keys.filter(k => !isDeepStrictEqual(x.state[k], y.state[k]));
      if (!!x.quit!==!!y.quit)
        return {match:false,frame:x.frame,reason:'quit',quit:[!!x.quit,!!y.quit]};
      if (changed.length || x.tick !== y.tick)
        return { match: false, frame: x.frame, tick: [x.tick, y.tick],
          fields: Object.fromEntries(changed.map(k => [k, [x.state[k], y.state[k]]])) };
      if (onMatch) onMatch(y, x);
      ticks = x.tick;
      frames++;
      if (x.quit) digest.update('quit\n');
      digest.update(JSON.stringify([x.frame, x.tick, keys.map(k => [k, x.state[k]])]) + '\n');
    }
  } finally {
    await Promise.all([first.return(), second.return()]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [a, b, tick] = process.argv.slice(2);
  if (!a || !b) throw Error('Expected TRACE OTHER_TRACE or TRACE --tick N');
  if (b === '--tick') {
    if (!Number.isSafeInteger(+tick) || +tick < 0) throw Error('Expected a nonnegative tick');
    for await (const r of snapshots(a)) {
      if (r.tick === +tick) { process.exitCode = 0; console.log(JSON.stringify(r)); break; }
      if (r.tick > +tick) throw Error('Tick skipped between frames');
      process.exitCode = 1;
    }
    if (process.exitCode === 1) throw Error('Tick not recorded: ' + tick);
  } else {
    const result = await compare(a, b);
    console.log(JSON.stringify(result));
    if (!result.match) process.exitCode = 1;
  }
}
