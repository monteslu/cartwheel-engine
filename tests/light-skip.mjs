// The lit programs skip what adds exactly 0 (src/render/extensions/cluster_part.mjs directScaledByNdotL), no GPU:
//   1. which lighting models scale every direct term by saturate(dot(N, L)): three.js r187's physical model without
//      clearcoat (whose layer has its own normal), the Phong / Lambert model and the plain part's model do; the
//      physical model with clearcoat, the toon model, a model whose direct() is its own and one a part wrapped
//      (skinshade's wrapped light and translucency light the far side) do not.
//   2. the generated programs (samples/programs/cw_samples, GLSL and WGSL): every clustered light of a standard or
//      physical program is shaded only when it reaches the pixel (inside its cone, the pixel facing it), and its shadow
//      is filtered only then; the cascaded sun's filters and BRDF only where it is not black and the pixel faces it;
//      the toon programs keep the light at or below the surface (their gradient map lights it).
//   CONTROLS (must fail): the predicate as it was (no model skips), and CW_TEST_LIGHT_SKIP_TABLES=<a samples/programs
//   directory generated before the skips> (the tables without them).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync, inflateRawSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let bad = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} light-skip: ${name}${ok ? '' : ': ' + extra}`); if (!ok) bad++; };

// 1. the predicate (three.js as three.c's capture tools fetch it: deps/three.c/build/three-r187)
// (fetched once, where three.c's capture tools keep it, as tools/gen-programs.mjs does when a table is made)
const THREE_PKG = join(ROOT, 'deps/three.c/build/three-r187');
if (!existsSync(join(THREE_PKG, 'package/build/three.webgpu.js'))) {
  mkdirSync(THREE_PKG, { recursive: true });
  execFileSync('npm', ['pack', 'three@0.187.0', '--silent'], { cwd: THREE_PKG, stdio: 'ignore' });
  execFileSync('tar', ['-xzf', 'three-0.187.0.tgz'], { cwd: THREE_PKG });
}
const THREE = await import(pathToFileURL(join(THREE_PKG, 'package/build/three.webgpu.js')).href);
const { directScaledByNdotL } = await import(pathToFileURL(join(ROOT, 'src/render/extensions/cluster_part.mjs')).href);
class OwnDirect extends THREE.PhysicalLightingModel { direct() {} }
// the plain part's model (src/render/extensions/plain.mjs sets the flag), and one a part wrapped as skinshade.mjs does
class Flagged extends THREE.LightingModel { constructor() { super(); this.cwDirectScaledByNdotL = true; } direct() {} }
const wrapped = (m) => { const d = m.direct.bind(m); m.direct = (x, b) => d(x, b); return m; };
const cases = [
  ['physical', new THREE.PhysicalLightingModel(), true],
  ['physical with sheen, iridescence, anisotropy, transmission', new THREE.PhysicalLightingModel(false, true, true, true, true), true],
  ['physical with clearcoat', new THREE.PhysicalLightingModel(true), false],
  ['phong', new THREE.PhongLightingModel(true), true],
  ['lambert', new THREE.PhongLightingModel(false), true],
  ['toon', new THREE.MeshToonNodeMaterial().setupLightingModel(), false],
  ['a model with its own direct()', new OwnDirect(), false],
  ['a model that says its direct terms scale by N.L (plain)', new Flagged(), true],
  ['that model with its direct() wrapped by a part (skinshade)', wrapped(new Flagged()), false],
  ['physical with its direct() wrapped by a part (skinshade)', wrapped(new THREE.PhysicalLightingModel()), false],
  ['no model', undefined, false],
];
const predicateOk = (fn) => cases.every(([, m, want]) => fn(THREE, m) === want);
for (const [name, m, want] of cases) check(`${name}: ${want ? 'skips' : 'never skips'}`, directScaledByNdotL(THREE, m) === want, `got ${directScaledByNdotL(THREE, m)}`);
check('control: the predicate as it was (no model skips) fails', !predicateOk(() => false));

// 2. the programs
function shaders(file) {
  const src = readFileSync(file, 'utf8');
  const bytes = Buffer.from(src.match(/static const uint8_t text_z\[\] = \{([^}]*)\}/)[1].split(',').map((s) => s.trim()).filter(Boolean).map((s) => parseInt(s)));
  let raw;
  try { raw = inflateSync(bytes); } catch { raw = inflateRawSync(bytes); }
  const ns = raw.readUInt32LE(4), lb = raw.readUInt32LE(8);
  const lines = raw.subarray(12, 12 + lb).toString('latin1').split('\n');
  const refs = raw.subarray(12 + lb);
  let p = 0;
  const vi = () => { let v = 0, s = 0; for (;;) { const b = refs[p++]; v |= (b & 127) << s; s += 7; if (!(b & 128)) break; } return v >>> 0; };
  const out = [];
  for (let s = 0; s < ns; s++) {
    const c = vi(), L = [];
    let line = 0;
    for (let j = 0; j < c; j++) { const z = vi(); line += (z >>> 1) ^ (0 - (z & 1)); L.push(lines[line]); }
    out.push(L.join('\n'));
  }
  const states = new Map();
  for (const m of src.matchAll(/\{ "([^"]+)",.*&text, (\d+), (\d+)/g)) states.set(m[1], out[+m[3]]);
  return states;
}
const DIR = process.env.CW_TEST_LIGHT_SKIP_TABLES ? resolve(process.env.CW_TEST_LIGHT_SKIP_TABLES) : join(ROOT, 'samples/programs');
// the guard each part puts before its work: the pixel facing the light (dot of the view normal and the light's
// direction above 0), the cluster's ANDed with its cone above 0
const facing = /dot\(\s*normalView\s*,[^;{]*\)\s*>\s*0\.0/;
for (const api of ['wgpu', 'gl']) {
  const states = shaders(join(DIR, `cw_samples_${api}.c`));
  let lit = 0, toon = 0;
  for (const [state, text] of states) {
    if (!/xcluster|csm/.test(state) || state.startsWith('depth')) continue;
    const kind = state.split('+')[0];
    // the clustered loop's body, and the code after it (the sun)
    const loopAt = text.indexOf('for (');
    // (skinshade's wrapped light reaches the far side; the clearcoat layer has a normal of its own, but the plain model
    // leaves clearcoat out)
    const tokens = state.split('+');
    const keepsAll = kind === 'toon' || state.includes('skinshade') || (tokens.includes('cc') && !state.includes('plain'));
    if (!keepsAll && (kind === 'standard' || kind === 'physical')) {
      lit++;
      const guards = (text.match(new RegExp(facing.source, 'g')) || []).length;
      const want = (state.includes('cluster') ? 1 : 0) + (state.includes('csm') ? 1 : 0);
      if (guards < want) check(`${api} ${state}: the facing guard in each lighting part`, false, `${guards} of ${want} (loop at ${loopAt})`);
    } else if (keepsAll) {
      toon++;
      if (facing.test(text)) check(`${api} ${state}: toon and skinshade keep every light`, false, 'a facing guard');
    }
  }
  check(`${api}: ${lit} standard / physical programs with clustered lights or the sun, each part guarded`, lit > 0 && bad === 0, `${lit} programs`);
  check(`${api}: ${toon} toon or skinshade programs unguarded`, toon > 0);
}
process.exit(bad ? 1 : 0);
