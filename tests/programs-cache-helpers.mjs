// The capture cache of a program table follows the helper modules its extensions import from directories under them
// (tools/programs.mjs): a game keeps its surfaces' shared graph in shaders/lib/*.mjs, and an edit there must be
// captured again, not served from the cache made before it. Captures run on three.c's mock GPU: Node only.
//
//   a table of one state whose part (tint.mjs) takes its colour from lib/tint-value.mjs is regenerated, the helper's
//   value is changed, and the table regenerated again: its program must carry the new value.
// CONTROL that must fail: CW_TEST_PROGRAMS_HASH_FLAT=1 (the cache keyed by the extensions' own directories only, as
// before v0.97.0) keeps the first capture, so the second table still carries the old value.
//
//   node tests/programs-cache-helpers.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'programs-cache-helpers');
let failed = 0;
const fail = (m) => { failed++; console.log(`FAIL ${m}`); };
const ok = (m) => console.log(`ok   ${m}`);
const STATE = 'standard+l0001+xtint';

/** the table's generated WebGPU C after a regeneration with the helper's value set to `v` */
function regen(v, env = {}) {
  writeFileSync(join(OUT, 'parts', 'lib', 'tint-value.mjs'), `export const TINT = ${v};\n`);
  const manifest = join(OUT, 'table', 'tint.txt');
  writeFileSync(manifest, [`# extend: ${join(OUT, 'parts', 'tint.mjs')}`, '# closure: off', STATE].join('\n') + '\n');
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'programs.mjs'), '--table', manifest, '--build', join(OUT, 'build'), '--fast', '--no-wgsl-check'],
    { encoding: 'utf8', timeout: 600000, maxBuffer: 256 << 20, env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`regeneration failed: ${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-6).join(' | ')}`);
  return readFileSync(join(OUT, 'table', 'tint_wgpu.c'), 'utf8');
}
/** the table's programs carry the value: the WGSL text is deflated in the C, so the emitted tables are compared */
function run(label, env) {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, 'parts', 'lib'), { recursive: true });
  mkdirSync(join(OUT, 'table'), { recursive: true });
  writeFileSync(join(OUT, 'parts', 'tint.mjs'), [
    '// a part whose colour lives in a helper module one directory down (tests/programs-cache-helpers.mjs)',
    "import { TINT } from './lib/tint-value.mjs';",
    "export const name = 'tint';",
    'export async function apply({ TSL, mat, kind }) {',
    "  if (kind === 'depth') return;",
    '  mat.emissiveNode = TSL.materialEmissive.add(TSL.vec3(TINT, 0.0, 0.0));',
    '}', ''].join('\n'));
  const a = regen(0.125, env), b = regen(0.375, env);
  const fresh = regen(0.375, { ...env, CW_TEST_PROGRAMS_HASH_FLAT: '0' }); // reference: what 0.375 captures (cache keyed by it)
  return { label, changed: a !== b, matchesFresh: b === fresh, differsFromOld: a !== fresh };
}
const r = run('v0.97 cache key', {});
if (!r.differsFromOld) fail('the two helper values capture the same program: the test cannot tell a stale capture');
else if (r.changed && r.matchesFresh) ok('a helper edited under the part\'s directory is captured again (the table follows lib/tint-value.mjs)');
else fail(`the table regenerated after the helper changed is stale (changed ${r.changed}, as a fresh capture ${r.matchesFresh})`);
const c = run('control', { CW_TEST_PROGRAMS_HASH_FLAT: '1' });
if (c.changed) fail('CONTROL: the flat cache key (the extensions\' directories only) captured the edited helper again: the control cannot fail');
else ok('CONTROL fails as it must: with the flat cache key the edited helper is served from the old capture');
rmSync(OUT, { recursive: true, force: true });
console.log(failed ? `programs-cache-helpers: ${failed} FAILED` : 'programs-cache-helpers: ok');
process.exit(failed ? 1 : 0);
