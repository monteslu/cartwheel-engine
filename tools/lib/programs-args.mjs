// tools/programs.mjs's arguments that need more than a lookup: the scene runs (--scenes, --scene) and which tree a
// --carts survey reads (its carts, gates and tables). Kept apart so tests/programs-args.mjs checks them without a GPU.
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * The environments each app runs once with: one object per run ({} when no scene was asked for).
 *   --scenes NAME=a,b,c     a run per value, split at commas
 *   --scenes 'NAME=a;b'     split at semicolons instead when the list has one, so a value keeps its commas
 *                           ("HEX_BOARD_SEATS=-1,0,1,2;-2,-2" is two runs, each with four or two seats)
 *   --scene NAME=value      one run with the whole value, commas and semicolons kept; give it as often as needed
 *                           (several names may differ: each --scene is its own run)
 * @param {string[]} argv
 * @returns {Record<string, string>[]}
 */
export function sceneEnvs(argv) {
  const runs = [];
  const nameOf = (s, flag) => {
    const eq = s.indexOf('=');
    if (eq < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(s.slice(0, eq))) throw new Error(`${flag} wants NAME=value (got '${s}')`);
    return [s.slice(0, eq), s.slice(eq + 1)];
  };
  argv.forEach((a, i) => {
    if (a !== '--scenes' && a !== '--scene') return;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${a} wants NAME=value`);
    const [name, rest] = nameOf(v, a);
    const values = a === '--scene' ? [rest] : rest.split(rest.includes(';') ? ';' : ',');
    if (values.some((x) => x === '')) throw new Error(`${a} '${v}' has an empty value`);
    for (const x of values) runs.push({ [name]: x });
  });
  return runs.length ? runs : [{}];
}

/** a short label for a scene run, for logs and failures */
export const sceneLabel = (env) => Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ');

/**
 * The project a survey belongs to and the build whose app list (build/<dir>/apps/*.json: each app's tables) it reads.
 *   CW_PROJECT_ROOT names the project (an override); else --build <project>/build/native names it; else, for --carts,
 *   the nearest directory at or above the working directory with a build (build/cart-wgpu/carts, build/cart-wgpu/apps
 *   or build/native/apps: a game's own checkout, built against a prebuilt SDK whose tools sit in its deps/), looking
 *   no higher than the checkout's root (the first directory with a .git), else the engine tree itself.
 *   The build: --build when given; for a native survey this tree's build/native (as before); for --carts the
 *   project's build/native when it has an app list, else its build/cart-wgpu (a project that builds only carts).
 * @param {{ root: string, cwd: string, env: Record<string, string | undefined>, build: string | null, carts: boolean }} o
 * @returns {{ proj: string, build: string }}
 */
const BUILT = [['build', 'cart-wgpu', 'carts'], ['build', 'cart-wgpu', 'apps'], ['build', 'native', 'apps']];
export function surveyTree({ root, cwd, env, build, carts }) {
  const named = build ? resolve(build) : null;
  let proj = root;
  if (env.CW_PROJECT_ROOT) proj = resolve(env.CW_PROJECT_ROOT);
  else if (named && basename(named) === 'native' && basename(dirname(named)) === 'build') proj = dirname(dirname(named));
  else if (carts && !named) {
    for (let d = resolve(cwd); ; d = dirname(d)) {
      if (BUILT.some((p) => existsSync(join(d, ...p)))) { proj = d; break; }
      if (existsSync(join(d, '.git')) || dirname(d) === d) break; // a checkout's root: never a parent tree's build
    }
  }
  let out = named;
  if (!out && !carts) out = join(root, 'build', 'native'); // a native survey: this tree's build, as before
  if (!out) {
    const nat = join(proj, 'build', 'native');
    out = carts && !existsSync(join(nat, 'apps')) && existsSync(join(proj, 'build', 'cart-wgpu', 'apps')) ? join(proj, 'build', 'cart-wgpu') : nat;
  }
  return { proj, build: out };
}

/**
 * The graphics states a survey run starts on or switches between (cartwheel/quality.h): the five presets, and the rungs
 * of Auto's ladder between them, which Auto reaches in play and no preset draws (High with shadows Medium, Medium with
 * ambient occlusion off, Low with effects Very Low). LADDER is Auto's ladder top first, as src/render/quality.c's.
 */
export const PRESETS = ['verylow', 'low', 'medium', 'high', 'ultra'];
export const RUNGS = ['rung1', 'rung3', 'rung5'];
export const LADDER = ['high', 'rung1', 'medium', 'rung3', 'low', 'rung5', 'verylow'];
const RUNG_NAMES = { rung1: 'High with shadows Medium', rung3: 'Medium with ambient occlusion off', rung5: 'Low with effects Very Low' };
/** a state as people read it: "Low with effects Very Low (rung5)", "verylow" */
export const qualityLabel = (q) => (RUNG_NAMES[q] ? `${RUNG_NAMES[q]} (${q})` : q);
/** the debug request that puts a run on the state (CW_START_CMDS / run-cart --start-cmds): "quality low", "quality rung 5" */
export const qualityCmd = (q) => (/^rung\d$/.test(q) ? `quality rung ${q.slice(4)}` : `quality ${q}`);

/**
 * The runs of one app: [start, switchTo | null] pairs. Each state from the start; then, unless noSwitch, each state
 * switched to half way through from High and back to High (content a game built on one state drawn with another's
 * renderer state), and every step Auto takes along its ladder, down and up (High to High with shadows Medium, it to
 * Medium, ...), between states both listed. noRungs leaves the in-between rungs out (the survey before v0.126.4: a
 * test's control).
 * @param {string[]} states  presets and rungs (--presets; default PRESETS and RUNGS)
 * @param {{ noSwitch?: boolean, noRungs?: boolean }} [o]
 * @returns {[string, string | null][]}
 */
export function qualityRuns(states, { noSwitch = false, noRungs = false } = {}) {
  const list = states.filter((q) => !noRungs || !RUNGS.includes(q));
  for (const q of list) if (!PRESETS.includes(q) && !RUNGS.includes(q)) throw new Error(`--presets: unknown state ${q} (${[...PRESETS, ...RUNGS].join(', ')})`);
  const runs = list.map((q) => [q, null]);
  if (noSwitch) return runs;
  const pairs = list.filter((q) => q !== 'high' && list.includes('high')).flatMap((q) => [['high', q], [q, 'high']]);
  for (let i = 0; i + 1 < LADDER.length; i++) {
    const [a, b] = [LADDER[i], LADDER[i + 1]];
    if (a === 'high' || !list.includes(a) || !list.includes(b)) continue; // High's steps are among the pairs above
    pairs.push([a, b], [b, a]);
  }
  return [...runs, ...pairs];
}
