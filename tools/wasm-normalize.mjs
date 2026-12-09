#!/usr/bin/env node
// A cart's code without the build machine in it (cmake/app.cmake runs it after every cart's link, after
// wasm-opt), so the same game builds the same cart on every development host:
//
//   node tools/wasm-normalize.mjs <cart.wasm>
//
// - The producers section goes: it names the clang that compiled each object, and wasi-sdk's Windows
//   build calls itself "22.1.0" where its Linux and macOS builds say "22.1.0-wasi-sdk" (the same
//   compiler, the same code).
// - ThinLTO's module hashes come out of the name section:
//   ThinLTO renames a static function it moves across modules to <name>.llvm.<hash>, the hash of the
//   bitcode module it came from, and that bitcode names its source file by its absolute path. So two
//   machines (or two checkouts) building the same game got the same code and data but different names
//   in the name section, and a different .wasc. This drops the ".llvm.<hash>" from every name in the
//   section's name maps (functions, globals, data segments and the rest); the code is not touched.
//   Names need not be unique there: they only label functions in stack traces and profiles.
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('usage: wasm-normalize.mjs <cart.wasm>'); process.exit(2); }
const buf = readFileSync(file);
if (buf.readUInt32LE(0) !== 0x6d736100) { console.error(`wasm-normalize: ${file} is not a wasm module`); process.exit(1); }
const section = (b) => { const [n, q] = leb(b, 0); return b.subarray(q, q + n).toString('utf8'); };

function leb(b, p) { // unsigned LEB128: [value, next position]
  let v = 0, shift = 0, byte;
  do { byte = b[p++]; v += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80);
  return [v, p];
}
function encLeb(v) {
  const out = [];
  do { let byte = v % 128; v = Math.floor(v / 128); if (v) byte |= 0x80; out.push(byte); } while (v);
  return Buffer.from(out);
}
const PROMOTED = /\.llvm\.\d+/g;
// name-map subsections (vec of index and name): types 4, tables 5, memories 6, globals 7, elements 8,
// data segments 9, tags 11, functions 1; the others (module 0, locals 2, labels 3, fields 10) stay as they are
const MAPS = new Set([1, 4, 5, 6, 7, 8, 9, 11]);
let changed = 0;
function rewriteMap(b) {
  let [n, p] = leb(b, 0);
  const parts = [encLeb(n)];
  for (let i = 0; i < n; i++) {
    let idx, len;
    [idx, p] = leb(b, p);
    [len, p] = leb(b, p);
    const name = b.subarray(p, p + len).toString('utf8');
    p += len;
    const clean = name.replace(PROMOTED, '');
    if (clean !== name) changed++;
    const nb = Buffer.from(clean, 'utf8');
    parts.push(encLeb(idx), encLeb(nb.length), nb);
  }
  if (p !== b.length) throw new Error('name map: trailing bytes');
  return Buffer.concat(parts);
}

const out = [buf.subarray(0, 8)];
let p = 8;
while (p < buf.length) {
  const start = p, id = buf[p++];
  let size;
  [size, p] = leb(buf, p);
  const body = buf.subarray(p, p + size);
  p += size;
  if (id !== 0) { out.push(buf.subarray(start, p)); continue; }
  const sname = section(body);
  if (sname === 'producers') { changed++; continue; }
  if (sname !== 'name') { out.push(buf.subarray(start, p)); continue; }
  const [nlen, q] = leb(body, 0);
  const subs = [body.subarray(0, q + nlen)];
  let s = q + nlen;
  while (s < body.length) {
    const sid = body[s++];
    let slen;
    [slen, s] = leb(body, s);
    const sb = body.subarray(s, s + slen);
    s += slen;
    const nb = MAPS.has(sid) ? rewriteMap(sb) : sb;
    subs.push(Buffer.from([sid]), encLeb(nb.length), nb);
  }
  const nbody = Buffer.concat(subs);
  out.push(Buffer.from([0]), encLeb(nbody.length), nbody);
}
if (changed) writeFileSync(file, Buffer.concat(out));
if (process.env.CW_CART_PACK_VERBOSE) console.log(`wasm-normalize: ${file}: ${changed} change(s)`);
