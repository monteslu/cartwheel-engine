// Measure a clean native build, rebuilding unchanged targets and a clean launch.
// Dependencies are already downloaded. No system caches are flushed.
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { cpus } from 'node:os';
import assert from 'node:assert/strict';

const out = resolve('out/iteration');
mkdirSync(out, { recursive: true });
const build = mkdtempSync(resolve('build/timing-'));
const report = { cpu: cpus()[0].model, jobs: +(process.argv[2] ?? 4) };
assert(Number.isSafeInteger(report.jobs) && report.jobs > 0);
function measure(name, command, args, env = {}) {
  const start = performance.now();
  const stdout = execFileSync(command, args, { env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 8*1024*1024 });
  report[name] = performance.now() - start;
  console.log(name, report[name]);
  return stdout;
}
try {
  measure('configureMs', 'cmake', ['-G','Ninja','-S','.','-B',build,'-DCMAKE_BUILD_TYPE=Release',
    '-DCW_NATIVE_DAWN=' + resolve('deps/native-dawn')]);
  const args = ['-C',build,'-j',String(report.jobs),'cwhot','hot_demo_hot.so','platformer3d'];
  measure('cleanBuildMs','ninja',args);
  assert.match(measure('warmBuildMs','ninja',args), /no work to do/);
  for (const [name, exe, args] of [['platformer', 'games/platformer3d', []],
    ['spin','cwhot',[join(build,'samples/hot_demo_hot.so')]]]) {
    const file = join(build, name+'.json');
    measure(name+'LaunchMs',join(build,exe),args,{ CW_SIMULATE:'1', CW_FRAMES:'1', CW_WORKERS:'0', CW_DEBUG_DUMP:file });
    assert.equal(JSON.parse(readFileSync(file))['cw.simulation'],1);
  }
  writeFileSync(join(out,'build-times.json'),JSON.stringify(report,null,2)+'\n');
} finally { rmSync(build, { recursive: true, force: true }); }
