// tests/gate.mjs's WebGPU axis for tool gates (a gate with a "script"): asked to run on WebGPU, each runs its WebGPU leg
// or the run fails naming it. Before v0.91, --gpu webgpu left every tool gate out in silence (a run of one passed having
// run nothing) and a native --gpu both ran the GL axis alone.
//
// A scratch project (out/gate/gate-webgpu-axis/proj, CW_PROJECT_ROOT) holds tool gates that record how they were run:
//   (1) --gpu both over a gate taking --gpu, one taking --gpus and one with "webgpu": false: exit 0, the first two ran
//       their default (GL) leg and a webgpu one ("--gpu webgpu", "--gpus webgpu"), the third its default leg alone
//   (2) --gpu webgpu over the first two alone: exit 0, each ran with webgpu and nothing else
//   (3) --gpu both over a gate that takes no backend argument: exit nonzero, naming it
// CONTROL, which must fail: (1) with CW_TEST_GATE_SCRIPT_SKIP=1 (tool gates out of the WebGPU axis, as before): the
// WebGPU legs did not run.
//
//   node tests/gate-webgpu-axis.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = join(ROOT, 'out', 'gate', 'gate-webgpu-axis');
const PROJ = join(BASE, 'proj');
rmSync(BASE, { recursive: true, force: true });
mkdirSync(join(PROJ, 'tests'), { recursive: true });
const REC = join(BASE, 'runs.txt');

// a tool gate that appends "<name> <how it was told its backend>" to the record
const recorder = (name, flag) => `import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
${flag ? `const i = a.indexOf('${flag}');\nconst how = i >= 0 ? '${flag} ' + a[i + 1] : 'default';` : `const how = a.length ? 'args ' + a.join(' ') : 'default';`}
appendFileSync(process.env.CW_TEST_AXIS_REC, '${name} ' + how + '\\n');
console.log('ok   ${name} ' + how);
`;
writeFileSync(join(PROJ, 'tests', 'rec-gpu.mjs'), recorder('rec-gpu', '--gpu'));
writeFileSync(join(PROJ, 'tests', 'rec-gpus.mjs'), recorder('rec-gpus', '--gpus'));
writeFileSync(join(PROJ, 'tests', 'rec-glonly.mjs'), recorder('rec-glonly', null));
writeFileSync(join(PROJ, 'tests', 'rec-noarg.mjs'), recorder('rec-noarg', null));
writeFileSync(join(PROJ, 'tests', 'gates.json'), JSON.stringify([
  { name: 'rec-gpu', script: 'tests/rec-gpu.mjs' },
  { name: 'rec-gpus', script: 'tests/rec-gpus.mjs' },
  { name: 'rec-glonly', script: 'tests/rec-glonly.mjs', webgpu: false },
  { name: 'rec-noarg', script: 'tests/rec-noarg.mjs' },
], null, 1));

function gate(names, gpu, env = {}) {
  if (existsSync(REC)) rmSync(REC);
  const r = spawnSync(process.execPath, [join(ROOT, 'tests', 'gate.mjs'), ...names, '--gpu', gpu], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, CW_PROJECT_ROOT: PROJ, CW_TEST_AXIS_REC: REC, ...env }, timeout: 300000,
  });
  const runs = existsSync(REC) ? readFileSync(REC, 'utf8').trim().split('\n').filter(Boolean).sort() : [];
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), runs };
}

let fail = 0;
const ok = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fail++; };
const mustFail = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} control fails as it must: ${msg}`); if (!c) fail++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify([...b].sort());

const want1 = ['rec-gpu default', 'rec-gpu --gpu webgpu', 'rec-gpus default', 'rec-gpus --gpus webgpu', 'rec-glonly default'];
const r1 = gate(['rec-gpu', 'rec-gpus', 'rec-glonly'], 'both');
ok(r1.code === 0 && same(r1.runs, want1), `(1) --gpu both: exit ${r1.code}, ran [${r1.runs.join('; ')}] (want [${[...want1].sort().join('; ')}])`);
const r2 = gate(['rec-gpu', 'rec-gpus'], 'webgpu');
const want2 = ['rec-gpu --gpu webgpu', 'rec-gpus --gpus webgpu'];
ok(r2.code === 0 && same(r2.runs, want2), `(2) --gpu webgpu: exit ${r2.code}, ran [${r2.runs.join('; ')}]`);
const r3 = gate(['rec-noarg'], 'both');
ok(r3.code !== 0 && /FAIL rec-noarg \[webgpu\]/.test(r3.out), `(3) --gpu both over a tool gate with no backend argument: exit ${r3.code}, named: ${/FAIL rec-noarg \[webgpu\]/.test(r3.out)}`);
const c = gate(['rec-gpu', 'rec-gpus', 'rec-glonly'], 'both', { CW_TEST_GATE_SCRIPT_SKIP: '1' });
mustFail(!(c.code === 0 && same(c.runs, want1)), `CW_TEST_GATE_SCRIPT_SKIP=1 (tool gates out of the WebGPU axis): ran [${c.runs.join('; ')}]`);
process.exit(fail ? 1 : 0);
