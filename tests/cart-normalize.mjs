// Unit test: what makes the same game's cart the same bytes on every development host (docs/sdk.md,
// "Development hosts"):
// - tools/wasm-normalize.mjs drops the producers section and ThinLTO's ".llvm.<module hash>" name suffixes,
//   and the module still compiles with the same code; CONTROL: the two modules (one per "machine": another
//   producer string, other module hashes) differ before it runs;
// - tools/lib/wasc-normalize.mjs gives every zip entry one time and one mode; CONTROL: two packs of the same
//   files with other times and modes differ before it runs (and the entries read back the same after).
//   node tests/cart-normalize.mjs
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync, createWriteStream, chmodSync, utimesSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeWasc } from '../tools/lib/wasc-normalize.mjs';
import { readNamedEntries } from '../tools/lib/wasc-splice.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'cart-normalize');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) fail = 1; };
const same = (a, b) => Buffer.compare(readFileSync(a), readFileSync(b)) === 0;

// ── a module as two machines link it ──
const leb = (v) => { const o = []; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; o.push(b); } while (v); return o; };
const str = (s) => { const b = [...Buffer.from(s)]; return [...leb(b.length), ...b]; };
const section = (id, body) => [id, ...leb(body.length), ...body];
function module(producer, hashA, hashB) {
  const type = section(1, [1, 0x60, 0, 1, 0x7f]);                    // () -> i32
  const func = section(3, [2, 0, 0]);
  const exp = section(7, [1, ...str('f'), 0, 1]);
  const code = section(10, [2, 4, 0, 0x41, 1, 0x0b, 4, 0, 0x41, 2, 0x0b]); // i32.const 1, i32.const 2
  const fnames = [2, 0, ...str(`helper.llvm.${hashA}`), 1, ...str(`main_step.llvm.${hashB}`)];
  const gnames = [1, 0, ...str('__stack_pointer')];
  const names = section(0, [...str('name'), 1, ...leb(fnames.length), ...fnames, 7, ...leb(gnames.length), ...gnames]);
  const prod = section(0, [...str('producers'), 1, ...str('processed-by'), 1, ...str('clang'), ...str(producer)]);
  return Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...type, ...func, ...exp, ...code, ...names, ...prod]);
}
const a = join(OUT, 'a.wasm'), b = join(OUT, 'b.wasm');
writeFileSync(a, module('22.1.0-wasi-sdk', '12375424209825477604', '17612377075565275080'));
writeFileSync(b, module('22.1.0', '8230985709753738866', '1759718868986287907'));
ok(!same(a, b), 'CONTROL: the two machines\' modules differ before normalizing');
for (const f of [a, b]) spawnSync('node', [join(ROOT, 'tools/wasm-normalize.mjs'), f], { stdio: 'inherit' });
ok(same(a, b), 'after tools/wasm-normalize.mjs the two modules are byte for byte the same');
const out = readFileSync(a);
ok(!out.includes(Buffer.from('producers')) && !out.includes(Buffer.from('.llvm.')), 'no producers section, no .llvm.<hash> in the names');
ok(out.includes(Buffer.from('helper')) && out.includes(Buffer.from('main_step')) && out.includes(Buffer.from('__stack_pointer')), 'the names themselves are kept');
let valid = false;
try { new WebAssembly.Module(out); valid = true; } catch (e) { console.log(e.message); }
ok(valid, 'the normalized module still compiles');

// ── a cart packed on two machines ──
const require = createRequire(join(ROOT, 'deps/wasmcart/package.json'));
const yazl = require('yazl');
function pack(dir, zip, time, mode) {
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'cart.wasm'), out);
  writeFileSync(join(dir, 'assets', 'level.txt'), 'the same level\n'.repeat(200));
  for (const f of ['cart.wasm', 'assets/level.txt']) { chmodSync(join(dir, f), mode); utimesSync(join(dir, f), time, time); }
  return new Promise((res) => {
    const z = new yazl.ZipFile();
    z.addBuffer(Buffer.from('{"name":"t"}'), 'manifest.json', { mtime: time });
    z.addFile(join(dir, 'cart.wasm'), 'cart.wasm');
    z.addFile(join(dir, 'assets/level.txt'), 'assets/level.txt');
    z.outputStream.pipe(createWriteStream(zip)).on('close', res);
    z.end();
  });
}
const za = join(OUT, 'a.wasc'), zb = join(OUT, 'b.wasc');
await pack(join(OUT, 'pa'), za, new Date('2026-12-09T10:00:00Z'), 0o664);
await pack(join(OUT, 'pb'), zb, new Date('2027-03-01T23:59:58Z'), 0o755);
ok(!same(za, zb), 'CONTROL: the two machines\' carts differ before normalizing (entry times and modes)');
ok(normalizeWasc(za) === true && normalizeWasc(zb) === true, 'tools/lib/wasc-normalize.mjs normalizes both');
ok(same(za, zb), 'after it the two carts are byte for byte the same');
const e = readNamedEntries(za, ['cart.wasm', 'assets/level.txt']);
ok(e.get('cart.wasm')?.equals(out) && e.get('assets/level.txt')?.toString() === 'the same level\n'.repeat(200), 'the entries read back unchanged');
rmSync(OUT, { recursive: true, force: true });
process.exit(fail);
