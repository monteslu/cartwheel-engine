// Run the real installer against tiny archives with the SDK's directory layout.
//   node tests/deps-sysroot.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'cartwheel sysroot '));
const deps = join(root, 'deps');
const sdk = join(deps, 'wasi-sdk');
const cache = join(deps, '.dl');
const target = join(sdk, 'share/wasi-sysroot');
const lock = join(root, 'scripts/deps.lock');
const installed = () => readFileSync(join(target, 'include/check.h'), 'utf8');
const archive = (name, ver, files) => {
  const dir = join(root, name);
  for (const [file, contents] of Object.entries(files)) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  const file = name + '-' + ver + '.tar.gz';
  const path = join(cache, file);
  execFileSync('tar', ['-czf', path, '-C', root, name]);
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
  return [name, 'https://fixture.invalid/' + file, ver, digest].join(' ');
};
const fetch = (args = [], ok = true, force = false) => {
  const { status, stdout, stderr } = spawnSync('bash', ['scripts/fetch-deps.sh', '--only', 'wasi-sdk', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, WASI_SDK: '', FORCE: force ? '1' : '0' }
  });
  assert.ok(ok ? status === 0 : status > 0, stdout + stderr);
  return stdout + stderr;
};

try {
  mkdirSync(cache, { recursive: true });
  mkdirSync(join(root, 'scripts'));
  copyFileSync(fileURLToPath(new URL('../scripts/fetch-deps.sh', import.meta.url)), join(root, 'scripts/fetch-deps.sh'));
  const host = archive('wasi-sdk', '1', { 'share/wasi-sysroot/local.h': 'host', 'lib/clang/17/lib/host': 'host' });
  const libs = archive('wasi-sdk-builtins', '1+m', { 'wasi/libclang.a': 'common' });
  const sys = v => archive('wasi-sdk-sysroot', v, { 'include/check.h': v, 'lib/libc.a': v });
  const pin = line => writeFileSync(lock, [host, line, libs, ''].join('\n'));
  pin(sys('1+m'));
  fetch();
  assert.equal(installed(), '1+m');
  assert.equal(readFileSync(join(sdk, 'lib/clang/17/lib/wasi/libclang.a'), 'utf8'), 'common');
  assert.ok(!existsSync(join(target, 'local.h')) && !existsSync(join(target, '.version')));
  assert.ok(!existsSync(join(deps, 'wasi-sdk-sysroot')));
  fetch(['--verify']);
  // A previously installed SDK has the same combined stamp. A read
  // from the cache must be unnecessary, even without the old extra tree.
  const tar = join(cache, 'wasi-sdk-sysroot-1+m.tar.gz');
  const original = readFileSync(tar);
  writeFileSync(tar, 'incomplete');
  fetch();
  assert.equal(installed(), '1+m');
  writeFileSync(tar, original);
  const next = sys('2+m');
  pin(next.replace(/ [0-9a-f]{64}$/, ' ' + '0'.repeat(64)));
  assert.match(fetch(['--verify'], false), /DRIFT wasi-sdk-sysroot/);
  assert.match(fetch([], false), /sha256 mismatch/);
  assert.equal(installed(), '1+m');
  // A host refresh must also keep its previous compiler and sysroot
  // when one of the two shared archives fails.
  writeFileSync(join(sdk, 'previous'), 'untouched');
  assert.match(fetch([], false, true), /sha256 mismatch/);
  assert.equal(readFileSync(join(sdk, 'previous'), 'utf8'), 'untouched');
  assert.ok(!readdirSync(deps).some(name => name.startsWith('.sdk.')));
  assert.equal(installed(), '1+m');
  const savedArchive = readFileSync(join(cache, 'wasi-sdk-sysroot-2+m.tar.gz'));
  const bad = Buffer.from('truncated archive');
  writeFileSync(join(cache, 'wasi-sdk-sysroot-2+m.tar.gz'), bad);
  pin(next.replace(/ [0-9a-f]{64}$/, ' ' + createHash('sha256').update(bad).digest('hex')));
  fetch([], false);
  assert.equal(installed(), '1+m');
  assert.deepEqual(readdirSync(join(sdk, 'share')), ['wasi-sysroot']);
  writeFileSync(join(cache, 'wasi-sdk-sysroot-2+m.tar.gz'), savedArchive);
  pin(next);
  fetch();
  assert.equal(installed(), '2+m');
  rmSync(target, { recursive: true });
  assert.match(fetch(['--verify'], false), /DRIFT wasi-sdk-sysroot/);
  assert.ok(!existsSync(target));
  fetch();
  assert.equal(installed(), '2+m');
  writeFileSync(join(target, 'include/check.h'), 'changed');
  fetch([], true, true);
  assert.ok(!existsSync(join(sdk, 'previous')));
  assert.ok(!readdirSync(deps).some(name => name.startsWith('.sdk.')));
  assert.equal(installed(), '2+m');
  assert.ok(!existsSync(join(deps, 'wasi-sdk-sysroot')));
  fetch(['--verify']);
  console.log('WASI sysroot passed install, reuse, checksum, failed extraction, upgrade, repair and forced refresh.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
