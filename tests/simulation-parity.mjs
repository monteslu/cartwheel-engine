// Run in an engine checkout with an external project built against the same source.
// node tests/simulation-parity.mjs ../cartwheel-boardgames build/agent lampline-newcomer ...
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { compare } from '../tools/state-trace.mjs';
const [project, build, ...names] = process.argv.slice(2);
if (!names.length) throw Error('Expected PROJECT BUILD GATE ...');
const dir = 'out/gate/simulation';
for (const name of names) {
  const rows = [];
  for (const mode of ['cpu', 'render']) {
    const out = dir + '/' + mode + '/' + name;
    execFileSync(process.execPath, ['tools/bench-gates.mjs', '--project', project, '--build', build,
      '--out', out, '--trace', ...(mode === 'cpu' ? ['--simulate'] : []), name],
      { env: { ...process.env, CW_WORKERS: '0' }, stdio: 'inherit' });
    const row = JSON.parse(readFileSync(out + '/report.json')).rows[0];
    rows.push(row);
  }
  const [cpu, render] = rows, result = await compare(cpu.env.CW_STATE_TRACE, render.env.CW_STATE_TRACE);
  console.log(JSON.stringify({ name, result, speedup: render.elapsedMs / cpu.elapsedMs }));
  if (!result.match || cpu.inputDigest !== render.inputDigest || cpu.binary !== render.binary ||
      result.frames !== cpu.frames || result.ticks !== cpu.ticks) throw Error('Divergence in ' + name);
}
