// A release cart computes what native computes. Cart code compiles with -fno-vectorize because
// wasi-sdk's clang loop vectorizer miscompiles some loops under -msimd128 (tests/repro/
// wasm-loop-vectorize.c), but a release cart links with ThinLTO, which runs the optimization
// pipeline again at the link where -fno-vectorize does not reach: the link must turn the loop
// vectorizer off itself (cmake/flags.cmake). Without that a game's procedural textures differed
// between its dev cart and its release cart (and native).
//
//   1. the repro built as a cart with the real cmake/flags.cmake (ThinLTO on, as releases link),
//      then through wasm-opt as cw_add_app does, run in node's WASI: each prints what the same
//      source prints natively (the scalar answer).
// CONTROL that must fail: the same project with a copy of cmake/flags.cmake without the link's
// -vectorize-loops=false: its cart prints another answer.
//
//   node tests/cart-lto-vectorize.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WASI } from 'node:wasi';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'cart-lto-vectorize');
const REPRO = join(ROOT, 'tests', 'repro', 'wasm-loop-vectorize.c');
const FLAGS = join(ROOT, 'cmake', 'flags.cmake');
const WASM_OPT = join(ROOT, 'deps', 'binaryen', 'bin', 'wasm-opt');
for (const p of [join(ROOT, 'deps', 'wasi-sdk', 'bin', 'clang'), WASM_OPT])
  if (!existsSync(p)) { console.log(`FAIL no ${p}: run scripts/fetch-deps.sh`); process.exit(1); }
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let failed = 0;
const fail = (m) => { failed++; console.log(`FAIL ${m}`); };
const ok = (m) => console.log(`ok   ${m}`);
const fwd = (p) => p.replace(/\\/g, '/');

// the answer native code gives (the host's compiler, the determinism flags)
const nat = join(OUT, 'native');
let r = spawnSync('cc', ['-O2', '-ffp-contract=off', '-fno-fast-math', REPRO, '-o', nat, '-lm'], { encoding: 'utf8' });
if (r.status !== 0) { console.log(`FAIL native build: ${r.stderr}`); process.exit(1); }
const want = spawnSync(nat, { encoding: 'utf8' }).stdout.trim();
if (!/^rings = /.test(want)) { console.log(`FAIL native run printed ${JSON.stringify(want)}`); process.exit(1); }

// run a wasm32-wasip1-threads program: its shared memory imported, no thread ever spawned
async function run(file) {
  let text = '';
  const wasi = new WASI({ version: 'preview1', args: ['r'], stdout: 1, returnOnExit: true });
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 256, shared: true });
  const mod = await WebAssembly.compile(readFileSync(file));
  const imports = { wasi_snapshot_preview1: wasi.wasiImport, env: { memory }, wasi: { 'thread-spawn': () => -1 } };
  // capture fd_write on stdout
  const fdWrite = wasi.wasiImport.fd_write;
  imports.wasi_snapshot_preview1 = { ...wasi.wasiImport, fd_write: (fd, iovs, n, nwritten) => {
    if (fd !== 1) return fdWrite(fd, iovs, n, nwritten);
    const dv = new DataView(memory.buffer);
    let total = 0;
    for (let i = 0; i < n; i++) {
      const p = dv.getUint32(iovs + 8 * i, true), len = dv.getUint32(iovs + 8 * i + 4, true);
      text += Buffer.from(new Uint8Array(memory.buffer).slice(p, p + len)).toString('utf8');
      total += len;
    }
    dv.setUint32(nwritten, total, true);
    return 0;
  } };
  const inst = await WebAssembly.instantiate(mod, imports);
  wasi.start(inst);
  return text.trim();
}

// the repro as a cart project: the given flags.cmake, the cart toolchain, a release build
async function cart(flagsFile, tag) {
  const src = join(OUT, `${tag}-src`), tree = join(OUT, tag);
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.20)\nproject(t C)\n' +
    `set(CW_ROOT ${JSON.stringify(fwd(ROOT))})\ninclude(${JSON.stringify(fwd(flagsFile))})\n` +
    'if(NOT CW_CART_LTO)\n  message(FATAL_ERROR "flags.cmake left ThinLTO off")\nendif()\n' +
    `add_executable(r ${JSON.stringify(fwd(REPRO))})\n` +
    'target_link_libraries(r m)\ntarget_link_options(r PRIVATE -Wl,--initial-memory=16777216 -Wl,--max-memory=16777216)\n');
  r = spawnSync('cmake', ['-S', src, '-B', tree, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', `-DCMAKE_TOOLCHAIN_FILE=${join(ROOT, 'cmake', 'cart.cmake')}`], { encoding: 'utf8' });
  if (r.status !== 0) return { error: `configure: ${r.stdout}${r.stderr}` };
  r = spawnSync('ninja', ['-C', tree], { encoding: 'utf8' });
  if (r.status !== 0) return { error: `build: ${r.stdout}${r.stderr}` };
  const ninja = readFileSync(join(tree, 'build.ninja'), 'utf8');
  if (!/-flto=thin/.test(ninja)) return { error: 'the build compiled without -flto=thin' };
  const wasm = join(tree, 'r'), opt = join(tree, 'r-opt.wasm');
  const file = existsSync(wasm) ? wasm : `${wasm}.wasm`;
  r = spawnSync(WASM_OPT, ['-O3', '-g', '--enable-threads', '--enable-simd', file, '-o', opt], { encoding: 'utf8' });
  if (r.status !== 0) return { error: `wasm-opt: ${r.stderr}` };
  return { linked: await run(file), optimized: await run(opt) };
}

const now = await cart(FLAGS, 'fixed');
if (now.error) fail(`cmake/flags.cmake: ${now.error}`);
else {
  for (const [k, v] of Object.entries(now)) {
    if (v === want) ok(`cmake/flags.cmake, ThinLTO cart (${k}): ${v}`);
    else fail(`cmake/flags.cmake, ThinLTO cart (${k}): ${JSON.stringify(v)}, native ${JSON.stringify(want)}`);
  }
}

// control: flags.cmake without the link's vectorizer switch
const src = readFileSync(FLAGS, 'utf8');
const ctlSrc = src.split('\n').filter((l) => !/vectorize-loops=false/.test(l)).join('\n');
if (ctlSrc === src) fail('cmake/flags.cmake has no -vectorize-loops=false line to take out for the control');
else {
  const ctlFlags = join(OUT, 'flags-control.cmake');
  writeFileSync(ctlFlags, ctlSrc);
  const ctl = await cart(ctlFlags, 'control');
  if (ctl.error) fail(`control: ${ctl.error}`);
  else if (ctl.linked !== want) ok(`control: without -vectorize-loops=false the ThinLTO cart prints ${ctl.linked} (native ${want})`);
  else fail('CONTROL PASSED: the ThinLTO cart without -vectorize-loops=false matches native, so this check cannot see the miscompile');
}

rmSync(OUT, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
